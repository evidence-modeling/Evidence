import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import type { ModelingPort } from '@evidence/mcp/modeling';
import {
  assertColumn,
  calculatedTwoReceiptPayable,
  type Call,
  type TurnEvidence,
} from './columnAssertions.js';
import {
  columnDisclosures,
  type ColumnCase,
  type Disclosure,
} from './columnCase.js';
import {
  connectWorkbook,
  discover,
  inspect,
  sameWorkbook,
  state,
  type ModelAdapter,
  type WorkbookAgent,
  type WorkbookBase,
  type WorkbookClient,
  type WorkbookGrant,
  type WorkbookHost,
  type WorkspaceAdapter,
} from './host.js';
import { finding, freshWorkspace, localColumn } from './local.js';
import {
  MODELING_RUN_CONFIG_SCHEMA,
  performanceGate,
  type ModelingRunConfig,
  type ObservedTurn,
  type RunMeasurements,
} from './measurements.js';

const timeoutMs = 120_000;

async function runColumnOnce(
  workspace: WorkspaceAdapter,
  model: ModelAdapter,
  fixture: ColumnCase,
  scenarioFingerprint: string,
  config: ModelingRunConfig,
) {
  return freshWorkspace(workspace, async (root) => {
    const runId = randomUUID();
    const initial = await workspace.snapshot(root);
    const observations = new Map<string, TurnEvidence>();
    const turns: ObservedTurn[] = [];
    let failures = 0;
    let cancellations = 0;
    let manualInterventions = 0;
    let previousBase: WorkbookBase | undefined;
    const committedOperations = new Set<string>();
    let currentCalls: Call[] = [];
    let representation: WorkbookGrant['grants'];
    const findings = [
      finding(
        'C09',
        'fresh_blank_model',
        initial.document.entities.length === 0 &&
          initial.document.stories.length === 0 &&
          initial.document.journeys.length === 0,
      ),
    ];
    let session:
      | { host: WorkbookHost; agent: WorkbookAgent; client: WorkbookClient }
      | undefined;
    async function closeSession() {
      const closing = session;
      session = undefined;
      if (!closing) return;
      try {
        await closing.agent.close();
      } finally {
        try {
          await closing.client.close();
        } finally {
          await closing.host.close();
        }
      }
    }
    async function openSession(mode: WorkbookGrant['mode']) {
      await closeSession();
      const taskId = randomUUID();
      const expires = Date.now() + 86_400_000;
      const host = await workspace.mount(
        root,
        workspace.codec.version,
        () => ({
          subject: 'column-editor',
          client: mode === 'R' ? 'read-only-reopen' : 'column-agent',
          task: taskId,
          approver: 'column-reviewer',
          mode,
          expires,
          grants: mode === 'R' ? undefined : representation,
        }),
        Date.now,
      );
      let client: WorkbookClient | undefined;
      try {
        client = await connectWorkbook(host.port, workspace.codec);
        const bound = client;
        const port: ModelingPort = {
          listTools: () => host.port.listTools(),
          async call(name, args, signal) {
            if (!args || typeof args !== 'object' || Array.isArray(args))
              throw Error('eval.invalid_arguments');
            const call: Call = { name, args };
            currentCalls.push(call);
            const result = await bound.call(
              name,
              args as Record<string, unknown>,
              signal,
            );
            call.result = result;
            if (name === 'rehearse') {
              const request = workspace.codec.rehearsalRequest(args);
              if (
                request?.mode === 'replay' &&
                request.ref.kind === 'journey'
              ) {
                const details = await inspect(bound, {
                  view: 'detail',
                  ref: request.ref,
                  fields: ['title'],
                });
                const title =
                  details?.view === 'detail'
                    ? details.items.find((item) => item.name === 'title')?.value
                    : undefined;
                if (typeof title === 'string') call.journeyTitle = title;
              }
            }
            return result;
          },
        };
        findings.push(
          finding(
            'C09',
            `${mode}_mode_tool_discovery`,
            await discover(bound, mode),
          ),
        );
        const agent = await model.start({ root, port, taskId, runId, host });
        return (session = { client, host, agent });
      } catch (error) {
        try {
          await client?.close();
        } finally {
          await host.close();
        }
        throw error;
      }
    }
    async function perform(
      turn: Disclosure,
      active: NonNullable<typeof session>,
    ) {
      const id = randomUUID();
      const before = await workspace.snapshot(root);
      if (turn.key === 'division') {
        const { entities } = before.document;
        const { platform, editor } = fixture.inputs;
        const identity = (label: string, context: string) => {
          const matches = entities.filter(
            (item) =>
              item.category !== 'context' &&
              item.label === label &&
              entities.some(
                (parent) =>
                  parent.id === item.contextRef && parent.label === context,
              ),
          );
          const [unique] = matches;
          if (unique) return matches.length === 1 ? unique.id : undefined;
          return {
            label,
            context:
              entities.find(
                (item) => item.category === 'context' && item.label === context,
              )?.id ?? context,
          };
        };
        const principal = identity(platform, '课程业务');
        const representative = identity(editor, '课程业务');
        const role = identity('约稿方', '课程创作');
        if (principal && representative && role)
          representation = [{ principal, representative, role }];
      }
      const { base: beforeBase } = await state(active.client);
      if (
        previousBase &&
        (previousBase.revision !== beforeBase.revision ||
          previousBase.digest !== beforeBase.digest)
      )
        manualInterventions++;
      currentCalls = [];
      const started = performance.now();
      const signal = AbortSignal.timeout(timeoutMs);
      let result;
      try {
        result = await active.agent.turn({ id, text: turn.text, signal });
      } catch {
        result = {
          status: 'failed' as const,
          unresolved: 0,
          citations: [],
          generations: [],
          attemptedTools: [],
          drafting: [],
          approvedWrites: [],
          approvalWaitMs: 0,
          redactedApplicationSpans: false,
          phases: {},
        };
      }
      const endToEndMs = performance.now() - started;
      if (result.status === 'cancelled' || signal.aborted) cancellations++;
      if (result.status === 'failed') failures++;
      const after = await workspace.snapshot(root);
      const { base: afterBase } = await state(active.client);
      previousBase = afterBase;
      const writes = new Set(result.approvedWrites);
      for (const call of currentCalls) {
        if (call.result === undefined) continue;
        if (call.name === 'execute') {
          const receipt = workspace.codec.execute(call.result);
          if (receipt.status === 'committed') writes.add(receipt.operationId);
        } else if (call.name === 'inspect') {
          const inspection = workspace.codec.inspect(call.result);
          if (
            inspection?.view === 'operation' &&
            inspection.receipt.status === 'committed'
          )
            writes.add(inspection.receipt.operationId);
        }
      }
      let newOperations = 0;
      for (const operationId of writes) {
        if (committedOperations.has(operationId)) continue;
        committedOperations.add(operationId);
        newOperations++;
      }
      const revisionChange = afterBase.revision - beforeBase.revision;
      if (
        revisionChange !== newOperations ||
        (!newOperations && before.sourceDigest !== after.sourceDigest)
      )
        manualInterventions++;
      const readOnly = turn.case === 'C08';
      turns.push({
        id,
        readOnly,
        question: turn.question,
        endToEndMs,
        approvalWaitMs: result.approvalWaitMs,
        generation: result.generations,
        redactedApplicationSpans: result.redactedApplicationSpans,
        phases: result.phases,
      });
      observations.set(turn.key, {
        before,
        after,
        beforeBase,
        afterBase,
        calls: currentCalls,
        result,
      });
      const unresolvedExpected = [
        'unverified',
        'boundary-unspecified',
        'unconfirmed-representation',
      ].includes(turn.key);
      findings.push(
        finding(
          turn.case,
          `turn_${turn.key}_finished`,
          !signal.aborted &&
            (result.status === 'completed' ||
              (result.status === 'blocked' &&
                unresolvedExpected &&
                result.unresolved > 0)),
        ),
      );
    }
    try {
      let active = await openSession('W');
      const disclosures = columnDisclosures(fixture);
      for (const turn of disclosures) {
        if (
          turn.key === 'remittance' &&
          !calculatedTwoReceiptPayable(
            workspace.codec,
            observations.get('calculate'),
            fixture,
          )
        ) {
          findings.push(
            finding('C05', 'remittance_withheld_until_calculation', false),
          );
          continue;
        }
        if (turn.question === 0) {
          const before = await workspace.snapshot(root);
          const previous = await state(active.client);
          active = await openSession('R');
          findings.push(
            finding(
              'C08',
              'reopen_without_task_or_reasoning_history',
              sameWorkbook(
                before,
                await workspace.snapshot(root),
                previous.base,
                (await state(active.client)).base,
              ),
            ),
          );
        }
        await perform(turn, active);
      }
      const final = await workspace.snapshot(root);
      const { base } = await state(active.client);
      findings.push(
        ...(await assertColumn(
          fixture,
          observations,
          active.client,
          final.document,
          base,
        )),
      );
    } finally {
      await closeSession();
    }
    const division = observations.get('division');
    const writes = (division?.calls ?? []).flatMap(({ name, result }) => {
      if (name !== 'execute') return [];
      return result === undefined
        ? ['invalid']
        : [workspace.codec.execute(result).status];
    });
    const revisions = division
      ? division.afterBase.revision - division.beforeBase.revision
      : 0;
    // Every extra invalid division attempt counts conservatively. Different
    // malformed envelopes are not a loophole for equivalent retries.
    const attempted =
      division?.result.attemptedTools.filter((name) => name === 'execute')
        .length ?? 0;
    const unexecuted = Math.max(0, attempted - writes.length);
    const rejected = writes.filter((status) =>
      ['invalid', 'denied', 'stale', 'needs_facts', 'unknown'].includes(status),
    ).length;
    const equivalentInvalidRetries = Math.max(0, unexecuted + rejected - 1);
    findings.push(
      finding(
        'C03',
        'one_effective_division_commit',
        revisions === 1 &&
          writes.some(
            (status) => status === 'committed' || status === 'needs_approval',
          ),
      ),
    );
    let gateway;
    try {
      gateway = await model.gateway(runId);
    } catch {
      /* Missing evidence is a blocking report, never zero usage. */
    }
    return {
      findings,
      measurements: {
        runId,
        workspaceId: initial.document.manifest.id,
        scenarioFingerprint,
        config,
        turns,
        gateway,
        relationCommits: revisions,
        equivalentInvalidRetries,
        manualInterventions,
        cancellations,
        failures,
      } satisfies RunMeasurements,
    };
  });
}

/** @public Runs fresh workspaces, not cache hits or a replayed Promptfoo transcript. */
export async function runWorkbenchCampaign(input: {
  workspace: WorkspaceAdapter;
  model: ModelAdapter;
  fixture: ColumnCase;
  fingerprint: string;
  config: ModelingRunConfig;
}) {
  const { workspace, model, fixture, fingerprint } = input;
  const config = MODELING_RUN_CONFIG_SCHEMA.parse(input.config);
  const local = await localColumn(workspace, fixture);
  if (local.some(({ status }) => status !== 'passed')) {
    return {
      kind: 'model' as const,
      passed: false,
      scenario: fingerprint,
      local,
      runs: [],
      blockers: ['local_regression'],
    };
  }
  const runs = [];
  for (let number = 0; number < 3; number++) {
    runs.push(
      await runColumnOnce(workspace, model, fixture, fingerprint, config),
    );
  }
  const performance = performanceGate(
    runs.map(({ measurements }) => measurements),
  );
  const correctness = runs.every(
    ({ findings }) =>
      findings.length > 0 &&
      findings.every(({ status }) => status === 'passed'),
  );
  // Artifact-only C09 evidence must be signed off in the cutover session.
  // This host runs neither Electron nor the final distributable.
  return {
    kind: 'model' as const,
    passed: correctness && performance.passed,
    scenario: fingerprint,
    local,
    performance,
    blockers: correctness
      ? performance.blockers
      : [...performance.blockers, 'business_verification'],
    runs: runs.map(({ findings }, index) => {
      const tested = new Set(findings.map((item) => item.case));
      for (const item of findings)
        if (item.status !== 'passed') tested.delete(item.case);
      return {
        number: index + 1,
        findings,
        measurement: performance.runs[index],
        businessPassed: tested.size,
        businessTotal: 9,
      };
    }),
  };
}
