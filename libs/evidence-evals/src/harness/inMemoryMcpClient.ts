import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { ModelingPort } from '@evidence/mcp/modeling';
import { initializeWorkspace } from '@evidence/model-io';
import {
  MODELING_PROTOCOL_VERSION,
  ModelingExecuteRequestSchema,
  ModelingExecuteResponseSchema,
  ModelingGetStateResponseSchema,
  ModelingInspectRequestSchema,
  ModelingInspectResponseSchema,
  ModelingRehearseRequestSchema,
  ModelingRehearseResponseSchema,
  type ModelingBase,
  type ModelingMode,
  type ModelingRef,
} from '@evidence/protocol/modeling';
import { openModelingWorkspace } from '@evidence/runtime/modeling';
import { readWorkspaceSnapshot } from '@evidence/runtime/queries';
import type { DomainModelDocument } from '@evidence/schema';
import type { SensorOutcome } from '@evidence/sensors';
import type { z } from 'zod';
import {
  exposesEvalTopLevelCollections,
  loadEvalDocument,
  runEvalSensors,
  type FixtureName,
} from './evalFixtures.js';

export type ModelingStateResponse = Extract<
  z.infer<typeof ModelingGetStateResponseSchema>,
  { status: 'ok' }
>;
export type ModelingInspectResponse = z.infer<
  typeof ModelingInspectResponseSchema
>;
export type ModelingRehearseResponse = z.infer<
  typeof ModelingRehearseResponseSchema
>;
export type ModelingInspectRequest = z.input<
  typeof ModelingInspectRequestSchema
>;
export type ModelingRehearseRequest = z.input<
  typeof ModelingRehearseRequestSchema
>;
export type ModelingExecuteRequest = z.input<
  typeof ModelingExecuteRequestSchema
>;

export interface FixtureOptions {
  fixture?: FixtureName;
  document?: DomainModelDocument;
  /** Additional review state for a fixture. */
  assumptions?: DomainModelDocument['assumptions'];
  /** Host grant mode. Evaluation fixtures default to full modeling writes. */
  mode?: ModelingMode;
  /** Deterministic setup may approve its own proposals explicitly. */
  autoApprove?: boolean;
  now?: () => number;
}

export interface EvalHostSnapshot {
  document: DomainModelDocument;
  revision: number;
  digest: string;
  sourceDigest: string;
}

export interface EvalModelingHost {
  root: string;
  port: ModelingPort;
  call(name: string, args?: unknown, signal?: AbortSignal): Promise<unknown>;
  state(): Promise<ModelingStateResponse>;
  execute(
    program: string,
    options?: {
      intent?: ModelingExecuteRequest['intent'];
      operationId?: string;
      description?: string;
      signal?: AbortSignal;
    },
  ): Promise<ModelingExecuteResponse>;
  inspect(
    request: ModelingInspectRequest,
    signal?: AbortSignal,
  ): Promise<ModelingInspectResponse>;
  rehearse(
    request: ModelingRehearseRequest,
    signal?: AbortSignal,
  ): Promise<ModelingRehearseResponse>;
  decide(approved?: boolean): Promise<ModelingExecuteResponse | undefined>;
  undo(
    checkpoint: ModelingRef,
    base: ModelingBase,
  ): Promise<ModelingExecuteResponse>;
  snapshot(): Promise<EvalHostSnapshot>;
  runSensors(scope?: string): Promise<SensorOutcome>;
  exposesTopLevelCollections(): boolean;
  close(): Promise<void>;
}

type ModelingExecuteResponse = z.infer<typeof ModelingExecuteResponseSchema>;

/**
 * Open a real isolated v2 modeling workspace for deterministic evaluation.
 * The host owns the grant; only the six-tool ModelingPort reaches callers.
 */
export async function createInMemoryMcpClient(
  options: FixtureOptions = {},
): Promise<EvalModelingHost> {
  const initial = await loadEvalDocument(options);
  const root = await mkdtemp(path.join(tmpdir(), 'evidence-eval-'));
  const mode = options.mode ?? 'W';
  const now = options.now ?? Date.now;
  const grant = {
    subject: 'eval-host',
    client: 'eval-host',
    task: randomUUID(),
    approver: 'eval-host',
    mode,
    contexts: 'all' as const,
    createContexts: mode !== 'R',
    expires: Number.MAX_SAFE_INTEGER,
  };
  try {
    await initializeWorkspace(root, initial, {
      delivery: { githubWorkflows: false },
    });
  } catch (error) {
    await rm(root, { recursive: true, force: true });
    throw error;
  }
  const host = await openModelingWorkspace(
    root,
    MODELING_PROTOCOL_VERSION,
    () => grant,
    now,
  ).catch(async (error) => {
    await rm(root, { recursive: true, force: true });
    throw error;
  });
  let closed = false;

  async function state(): Promise<ModelingStateResponse> {
    const result = ModelingGetStateResponseSchema.parse(
      await host.port.call('get_state', {}),
    );
    if (result.status !== 'ok') throw new Error(`state.${result.status}`);
    return result;
  }

  async function snapshot(): Promise<EvalHostSnapshot> {
    const [current, stateResult] = await Promise.all([
      readWorkspaceSnapshot(root),
      state(),
    ]);
    return {
      document: current.document,
      revision: stateResult.base.revision,
      digest: stateResult.base.digest,
      sourceDigest: current.sourceDigest,
    };
  }

  async function call(name: string, args: unknown = {}, signal?: AbortSignal) {
    return host.port.call(name, args, signal);
  }

  async function decide(approved = true) {
    const proposal = host.proposal();
    if (!proposal) return undefined;
    return ModelingExecuteResponseSchema.parse(
      await host.decide({
        proposalRef: proposal.proposalRef,
        digest: proposal.digest,
        approver: grant.approver,
        approved,
      }),
    );
  }

  async function execute(
    program: string,
    {
      intent = 'apply',
      operationId = randomUUID(),
      description = 'eval modeling change',
      signal,
    }: {
      intent?: ModelingExecuteRequest['intent'];
      operationId?: string;
      description?: string;
      signal?: AbortSignal;
    } = {},
  ) {
    const current = await state();
    return ModelingExecuteResponseSchema.parse(
      await host.port.call(
        'execute',
        {
          operationId,
          base: current.base,
          description,
          intent,
          program,
        },
        signal,
      ),
    );
  }

  return {
    root,
    port: {
      listTools: () => host.port.listTools(),
      async call(name, args, signal) {
        const result = await host.port.call(name, args, signal);
        if (
          options.autoApprove &&
          name === 'execute' &&
          result &&
          typeof result === 'object' &&
          'status' in result &&
          result.status === 'needs_approval'
        )
          return (await decide(true)) ?? result;
        return result;
      },
    },
    call,
    state,
    execute,
    inspect: async (request, signal) =>
      ModelingInspectResponseSchema.parse(
        await host.port.call('inspect', request, signal),
      ),
    rehearse: async (request, signal) =>
      ModelingRehearseResponseSchema.parse(
        await host.port.call('rehearse', request, signal),
      ),
    decide,
    undo: async (checkpoint, base) =>
      ModelingExecuteResponseSchema.parse(await host.undo(checkpoint, base)),
    snapshot,
    runSensors: async (scope?: string) => {
      const current = await snapshot();
      return runEvalSensors(
        current.document,
        initial,
        scope ? [scope] : undefined,
      );
    },
    exposesTopLevelCollections: exposesEvalTopLevelCollections,
    async close() {
      if (closed) return;
      closed = true;
      try {
        host.close();
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    },
  };
}
