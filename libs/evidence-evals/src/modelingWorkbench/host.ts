import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ErrorCode } from '@modelcontextprotocol/sdk/types.js';
import {
  createModelingMcpServer,
  MODELING_MCP_CAPABILITIES,
  type ModelingPort,
} from '@evidence/mcp/modeling';
import { equalJsonData, type DomainModelDocument } from '@evidence/schema';
import type { RepresentationGrant } from '@evidence/model-core/change-plan';
import type {
  GatewayEvidence,
  ObservedGeneration,
  ObservedTurn,
} from './measurements.js';

// Narrow observation shapes, not MCP schemas. The composition root owns
// negotiation and validation with the exact shipped protocol definitions.
export interface WorkbookBase {
  revision: number;
  digest: string;
}
export interface WorkbookRef {
  kind: string;
  id: string;
}
export type ExecuteOutcome =
  | {
      status: 'committed';
      operationId: string;
      base: WorkbookBase;
      checkpoint: WorkbookRef;
    }
  | { status: 'invalid'; diagnostics: { code: string; guide?: string }[] }
  | {
      status:
        | 'previewed'
        | 'denied'
        | 'stale'
        | 'needs_facts'
        | 'needs_approval'
        | 'unknown'
        | 'unchanged';
    };
export type WorkbookState =
  | {
      status: 'ok';
      base: WorkbookBase;
      data: { mode: WorkbookGrant['mode']; guideVersion: string };
    }
  | { status: 'denied' | 'stale' };
type WorkbookGuide =
  | {
      status: 'ok';
      data: {
        version: string;
        path: string;
        title: string;
        kind: 'index' | 'guide' | 'example' | 'diagnostic';
        text: string;
        examples?: string[];
        related: { path: string; title: string; when: string }[];
      };
    }
  | {
      status: 'invalid_arguments';
      reason: 'guide.not_found';
      next: { path: string };
    }
  | { status: 'denied' | 'stale' };
export type WorkbookInspect =
  | { view: 'search'; items: { ref: WorkbookRef; title: string }[] }
  | { view: 'operation'; receipt: ExecuteOutcome }
  | { view: 'detail'; items: { name: string; value?: unknown }[] };
export type RehearsalChange =
  | { kind: 'input'; ref: WorkbookRef; field: string; value: unknown }
  | { kind: 'time'; ref: WorkbookRef; asOf: string }
  | { kind: 'missing_evidence'; ref: WorkbookRef };
export type RehearsalRequest = { ref: WorkbookRef } & (
  | { mode: 'replay' }
  | { mode: 'what_if'; changes: RehearsalChange[] }
);
type Verdicts = { steps: { ref: WorkbookRef; passed: boolean }[] };
export type Replay = {
  status: 'ok';
  passed: boolean;
  compiledCount: number;
  totalCount: number;
  gaps: { code: string }[];
  sources: { ref: WorkbookRef; field: string; value: unknown }[];
} & (
  | { mode: 'replay'; data: Verdicts }
  | {
      mode: 'what_if';
      data: Verdicts & {
        diff: { kind: string; ref: WorkbookRef; field: string }[];
      };
    }
);
export interface WorkbookCodec {
  version: number;
  state(value: unknown): WorkbookState;
  guide(value: unknown): WorkbookGuide | undefined;
  execute(value: unknown): ExecuteOutcome;
  inspect(value: unknown): WorkbookInspect | undefined;
  rehearsalRequest(value: unknown): RehearsalRequest | undefined;
  rehearsal(value: unknown): Replay | undefined;
  tools(mode: WorkbookGrant['mode']): readonly {
    name: string;
    inputSchema: object;
    outputSchema: object;
    annotations: { readOnlyHint: boolean };
  }[];
}

export type Proposal = {
  proposalRef: WorkbookRef;
  digest: string;
  base: WorkbookBase;
  expires: number;
};
export interface WorkbookHost {
  port: ModelingPort;
  close(): void | Promise<void>;
  proposal(): Proposal | undefined;
  decide(decision: {
    proposalRef: WorkbookRef;
    digest: string;
    approver: string;
    approved: boolean;
  }): Promise<ExecuteOutcome>;
  undo(ref: WorkbookRef, base: WorkbookBase): Promise<ExecuteOutcome>;
}
export interface WorkbookGrant {
  subject: string;
  client: string;
  task: string;
  approver: string;
  mode: 'R' | 'W' | 'A';
  approveEach?: boolean;
  grants?: readonly RepresentationGrant[];
  expires: number;
}
export interface WorkbookSnapshot {
  document: DomainModelDocument;
  sourceDigest: string;
  /** Digest of durable operation history; not a user-visible checkpoint list. */
  historyDigest: string;
}
export interface WorkspaceAdapter {
  codec: WorkbookCodec;
  create(root: string): Promise<void>;
  snapshot(root: string): Promise<WorkbookSnapshot>;
  mount(
    root: string,
    version: number,
    authorize: () => WorkbookGrant | undefined,
    now: () => number,
  ): Promise<WorkbookHost>;
}
export interface ClickedCitation {
  ref: WorkbookRef;
  field: string;
  value: unknown;
  origin: {
    flow: WorkbookRef;
    evidence: WorkbookRef;
    step: WorkbookRef;
    story: WorkbookRef;
    instancePath: readonly string[];
    valueSource: { kind: string };
  };
}
export type DraftingObservation = { generation: number } & (
  | { kind: 'draft' }
  | { kind: 'guide'; path: string }
);
export interface AgentTurnResult {
  status: 'completed' | 'blocked' | 'cancelled' | 'failed';
  answer?: string;
  unresolved: number;
  citations: readonly ClickedCitation[];
  generations: readonly ObservedGeneration[];
  attemptedTools: readonly string[];
  drafting: readonly DraftingObservation[];
  approvedWrites: readonly string[];
  approvalWaitMs: number;
  redactedApplicationSpans: boolean;
  phases: ObservedTurn['phases'];
}
export interface WorkbookAgent {
  turn(input: {
    id: string;
    text: string;
    signal: AbortSignal;
  }): Promise<AgentTurnResult>;
  close(): void | Promise<void>;
}
export interface ModelAdapter {
  start(input: {
    root: string;
    runId: string;
    taskId: string;
    port: ModelingPort;
    host: WorkbookHost;
  }): Promise<WorkbookAgent>;
  /** Called after all activity ends; no evidence is preferable to guessed timings. */
  gateway(runId: string): Promise<GatewayEvidence | undefined>;
}

export interface WorkbookClient {
  client: Client;
  codec: WorkbookCodec;
  close(): Promise<void>;
  call(
    name: string,
    args?: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown>;
}
export async function connectWorkbook(
  port: ModelingPort,
  codec: WorkbookCodec,
): Promise<WorkbookClient> {
  const server = createModelingMcpServer(port);
  const client = new Client(
    {
      name: 'evidence-workbook-acceptance',
      version: String(codec.version),
    },
    { capabilities: MODELING_MCP_CAPABILITIES },
  );
  try {
    const [remote, local] = InMemoryTransport.createLinkedPair();
    await server.connect(local);
    await client.connect(remote);
  } catch (error) {
    await Promise.allSettled([client.close(), server.close()]);
    throw error;
  }
  return {
    client,
    codec,
    async close() {
      try {
        await client.close();
      } finally {
        await server.close();
      }
    },
    async call(name, args = {}, signal) {
      const reply = await client.callTool(
        { name, arguments: args },
        undefined,
        { signal },
      );
      if (reply.isError || reply.structuredContent === undefined)
        throw Error('mcp.unstructured');
      return reply.structuredContent;
    },
  };
}
export async function state(client: WorkbookClient) {
  const result = client.codec.state(await client.call('get_state'));
  if (result.status !== 'ok') throw Error('mcp.state_unavailable');
  return result;
}
export async function replay(
  client: WorkbookClient,
  ref: WorkbookRef,
  base: WorkbookBase,
) {
  return client.codec.rehearsal(
    await client.call('rehearse', { mode: 'replay', ref, base }),
  );
}
export async function inspect(
  client: WorkbookClient,
  request: Record<string, unknown>,
) {
  return client.codec.inspect(await client.call('inspect', request));
}
export async function discover(
  client: WorkbookClient,
  mode: WorkbookGrant['mode'],
) {
  const expected = client.codec.tools(mode);
  const { tools } = await client.client.listTools();
  const byName = new Map(tools.map((tool) => [tool.name, tool]));
  return (
    tools.length === expected.length &&
    expected.every((tool) => {
      const actual = byName.get(tool.name);
      return (
        actual?.annotations?.readOnlyHint === tool.annotations.readOnlyHint &&
        equalJsonData(actual.inputSchema, tool.inputSchema) &&
        equalJsonData(actual.outputSchema, tool.outputSchema)
      );
    })
  );
}
export function sameWorkbookBase(left: WorkbookBase, right: WorkbookBase) {
  return left.revision === right.revision && left.digest === right.digest;
}
export function sameWorkbook(
  before: WorkbookSnapshot,
  after: WorkbookSnapshot,
  left: WorkbookBase,
  right: WorkbookBase,
) {
  return (
    sameWorkbookBase(left, right) &&
    before.sourceDigest === after.sourceDigest &&
    before.historyDigest === after.historyDigest
  );
}
export async function rejectedLegacyTool(client: WorkbookClient) {
  try {
    await client.call('get_domain_model');
  } catch (error) {
    if (typeof error === 'object' && error && 'code' in error)
      return error.code === ErrorCode.InvalidParams;
    return false;
  }
  return false;
}
export async function execute(
  client: WorkbookClient,
  request: Record<string, unknown>,
  signal?: AbortSignal,
) {
  return client.codec.execute(await client.call('execute', request, signal));
}
