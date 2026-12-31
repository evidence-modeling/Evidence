import {
  ModelingExecuteResponseSchema,
  ModelingInspectResponseSchema,
  ModelingRehearseResponseSchema,
  type ModelingExecuteResponse,
  type ModelingBase,
  type ModelingRef,
  type ModelingToolName,
} from '@evidence/protocol/modeling';
import { equalJsonData, type DomainModelDocument } from '@evidence/schema';
import {
  createInMemoryMcpClient,
  type EvalHostSnapshot,
  type EvalModelingHost,
} from '../harness/inMemoryMcpClient.js';
import { modelingScenarios } from './modelingRegressionScenarios.js';

type ToolName = ModelingToolName;
type ToolStatus =
  | 'succeeded'
  | 'saved'
  | 'unchanged'
  | 'previewed'
  | 'pending'
  | 'rejected'
  | 'failed'
  | 'unknown'
  | 'cancelled';

type ToolObservation = {
  call: number;
  tool: ToolName;
  operation: number;
  attempt: number;
  write: boolean;
  status: ToolStatus;
  savedRevision?: number;
  evidence?: { operationStatus: string };
};

export type TaskOutcome =
  | 'saved'
  | 'verified-read'
  | 'rejected'
  | 'unknown'
  | 'wrong-target'
  | 'duplicate'
  | 'cancelled';

const taskOutcomes: readonly TaskOutcome[] = [
  'saved',
  'verified-read',
  'rejected',
  'unknown',
  'wrong-target',
  'duplicate',
  'cancelled',
];

export type ReplayFinding = { check: string; passed: boolean };

export type ReplaySample = {
  id: string;
  outcome: TaskOutcome;
  matchesExpectedDiff: boolean;
  expectedCalls: {
    toolCalls: number;
    duplicates?: number;
    failures?: number;
    unknown?: number;
    cancelled?: number;
    recoveredWrites?: number;
  };
  run: (replay: Replay) => Promise<{
    findings: ReplayFinding[];
    duplicatePosting?: boolean;
  }>;
};

export type ModelingScenario = {
  id: string;
  document: DomainModelDocument;
  expectedDiff: readonly { change: string; path: string }[];
  /** Pure fixture expectation. The execute program is run independently. */
  expectedDocument?: (before: DomainModelDocument) => DomainModelDocument;
  expectedCommits: number;
  mode?: 'R' | 'W';
  approveEach?: true;
  readOnly?: true;
  samples: readonly [ReplaySample, ...ReplaySample[]];
};

export interface ReplayCallOptions {
  operation?: string;
  signal?: AbortSignal;
}

interface ProcessCounts {
  toolCalls: number;
  writeAttempts: number;
  duplicates: number;
  failures: number;
  repeatedFailures: number;
  unknown: number;
  cancelled: number;
  affectedWrites: number;
  recoveredWrites: number;
}

interface ReplayProcess extends ProcessCounts {
  timeline: ToolObservation[];
  confirmedRevisions: ReadonlySet<number>;
}

export interface Replay {
  snapshot(): EvalHostSnapshot;
  call(
    name: ToolName,
    input: Record<string, unknown>,
    options?: ReplayCallOptions,
  ): Promise<unknown>;
  decide(approved?: boolean): Promise<ModelingExecuteResponse | undefined>;
  undo(ref: ModelingRef, base: ModelingBase): Promise<ModelingExecuteResponse>;
  commitCount(): number;
  process(): ReplayProcess;
  verifyRehearsals(): Promise<ReplayFinding>;
}

const writeTools: Readonly<Partial<Record<ToolName, true>>> = {
  execute: true,
};

async function createReplay(
  document: DomainModelDocument,
  mode: 'R' | 'W',
  approveEach: boolean | undefined,
): Promise<Replay & { close(): Promise<void> }> {
  const host: EvalModelingHost = await createInMemoryMcpClient({
    document,
    mode,
    approveEach,
  });
  let cached = await host.snapshot();
  const history: ToolObservation[] = [];
  const operationNumbers = new Map<string, number>();
  const attempts = new Map<string, number>();
  const commits: { revision: number; operationId?: string }[] = [];
  const confirmedRevisions = new Set<number>();
  let calls = 0;

  async function refresh() {
    cached = await host.snapshot();
  }

  function record(entry: ToolObservation) {
    history.push(entry);
  }

  return {
    snapshot: () => cached,
    async call(name, input, options = {}) {
      const call = ++calls;
      const operation = options.operation ?? String(call);
      const ordinal =
        operationNumbers.get(operation) ?? operationNumbers.size + 1;
      operationNumbers.set(operation, ordinal);
      const key = `${ordinal}:${name}`;
      const attempt = (attempts.get(key) ?? 0) + 1;
      attempts.set(key, attempt);
      const write = writeTools[name] === true;
      let status: ToolStatus = 'failed';
      let savedRevision: number | undefined;
      let evidence: ToolObservation['evidence'];
      let value: unknown;
      if (options.signal?.aborted) status = 'cancelled';
      else {
        try {
          value = await host.call(name, input, options.signal);
          if (write) {
            const response = ModelingExecuteResponseSchema.parse(value);
            evidence = { operationStatus: response.status };
            switch (response.status) {
              case 'committed':
                status = 'saved';
                savedRevision = response.base.revision;
                confirmedRevisions.add(savedRevision);
                if (response.base.revision > cached.revision)
                  commits.push({ revision: response.base.revision });
                await refresh();
                break;
              case 'unchanged':
                status = 'unchanged';
                await refresh();
                break;
              case 'previewed':
                status = 'previewed';
                break;
              case 'needs_approval':
                status = 'pending';
                break;
              case 'unknown':
                status = 'unknown';
                break;
              case 'invalid':
              case 'needs_facts':
              case 'stale':
              case 'denied':
                status = 'rejected';
                break;
            }
          } else if (
            typeof value === 'object' &&
            value !== null &&
            'status' in value &&
            typeof value.status === 'string'
          ) {
            status = value.status === 'ok' ? 'succeeded' : 'rejected';
          }
        } catch {
          if (options.signal?.aborted) status = 'cancelled';
          else status = write ? 'unknown' : 'failed';
        }
      }
      record({
        call,
        tool: name,
        operation: ordinal,
        attempt,
        write,
        status,
        savedRevision,
        evidence,
      });
      return value;
    },
    async decide(approved = true) {
      const result = await host.decide(approved);
      if (result) {
        if (result.status === 'committed') {
          confirmedRevisions.add(result.base.revision);
          if (result.base.revision > cached.revision)
            commits.push({ revision: result.base.revision });
        }
        await refresh();
      }
      return result;
    },
    async undo(ref, base) {
      const result = await host.undo(ref, base);
      if (result.status === 'committed') {
        confirmedRevisions.add(result.base.revision);
        commits.push({ revision: result.base.revision });
      }
      await refresh();
      return result;
    },
    commitCount: () => commits.length,
    process() {
      const entries = history;
      const writes = entries.filter(({ write }) => write);
      const failures = entries.filter(
        ({ status }) => status === 'failed' || status === 'rejected',
      );
      const failedOperations = new Set(
        failures.map(({ operation }) => operation),
      );
      const affectedWrites = new Set(
        writes
          .filter(({ status }) => status === 'rejected' || status === 'unknown')
          .map(({ operation }) => operation),
      );
      const confirmed = entries.flatMap(({ operation, savedRevision }) =>
        savedRevision === undefined ? [] : [{ operation, savedRevision }],
      );
      const recoveredOperations = new Set(
        confirmed
          .flatMap(({ operation }) => [operation])
          .filter((operation) => affectedWrites.has(operation)),
      );
      return {
        timeline: entries,
        toolCalls: entries.length,
        writeAttempts: writes.length,
        duplicates: 0,
        failures: failures.length,
        repeatedFailures: failures.length - failedOperations.size,
        unknown: entries.filter(({ status }) => status === 'unknown').length,
        cancelled: entries.filter(({ status }) => status === 'cancelled')
          .length,
        affectedWrites: affectedWrites.size,
        recoveredWrites: recoveredOperations.size,
        confirmedRevisions: new Set([
          ...confirmedRevisions,
          ...confirmed.map(({ savedRevision }) => savedRevision),
        ]),
      };
    },
    async verifyRehearsals() {
      const { document, revision } = cached;
      const sensors = await host.runSensors();
      const report = sensors.report;
      const expected = new Set(
        (report.storyRehearsals ?? []).map(({ storyId }) => storyId),
      );
      const titleOf = (id: string) =>
        document.businessStories?.find((story) => story.id === id)?.title ??
        document.domainStories?.find((story) => story.id === id)?.title ??
        document.stories.find((story) => story.id === id)?.title ??
        document.readStories.find((story) => story.id === id)?.title;
      const titleToId = new Map<string, string>();
      for (const id of expected) {
        const title = titleOf(id);
        if (title) titleToId.set(title, id);
      }
      let passed =
        report.blockCount === 0 &&
        expected.size > 0 &&
        titleToId.size === expected.size;
      for (const title of titleToId.keys()) {
        const search = ModelingInspectResponseSchema.parse(
          await host.call('inspect', { view: 'search', query: title }),
        );
        if (search.status !== 'ok' || search.data.view !== 'search') {
          passed = false;
          continue;
        }
        const item = search.data.items.find(
          ({ title: found }) => found === title,
        );
        if (!item) {
          passed = false;
          continue;
        }
        const base = search.base;
        if (base.revision < revision) {
          passed = false;
          continue;
        }
        const rehearsal = ModelingRehearseResponseSchema.parse(
          await host.call('rehearse', {
            ref: item.ref,
            base,
            mode: 'replay',
          }),
        );
        if (
          rehearsal.status !== 'ok' ||
          rehearsal.mode !== 'replay' ||
          !rehearsal.passed ||
          rehearsal.totalCount === 0 ||
          rehearsal.compiledCount !== rehearsal.totalCount
        )
          passed = false;
      }
      return {
        check: 'all-executable-stories-and-journeys-replayed-without-blockers',
        passed,
      };
    },
    close: () => host.close(),
  };
}

/** Compare durable business facts while allowing independently assigned IDs. */
function normalizeDocument(document: DomainModelDocument) {
  const entityKey = new Map<string, string>();
  for (const entity of document.entities) {
    entityKey.set(entity.id, entity.key);
    entityKey.set(entity.key, entity.key);
  }
  const keyOf = (value: string) => entityKey.get(value) ?? value;
  const replace = <T>(value: T): T => {
    if (typeof value === 'string') return keyOf(value) as T;
    if (Array.isArray(value)) return value.map(replace) as T;
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, replace(item)]),
    ) as T;
  };
  const entities = document.entities
    .map((entity) => ({
      ...replace(entity),
      id: entity.key,
    }))
    .sort((a, b) => a.key.localeCompare(b.key));
  const relationships = document.relationships
    .map((relationship) => ({
      ...replace(relationship),
      id: [
        relationship.kind,
        keyOf(relationship.sourceRef),
        keyOf(relationship.targetRef),
        relationship.label ?? '',
      ].join(':'),
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
  const normalized = replace(document);
  // Compare compositions by ID without reordering standalone business stories.
  normalized.businessStories?.sort((a, b) => {
    if (!a.assembly) return b.assembly ? -1 : 0;
    if (!b.assembly) return 1;
    return a.id.localeCompare(b.id);
  });
  return {
    ...normalized,
    entities,
    relationships,
    readStories: document.readStories
      .map((story) => replace(story))
      .sort((a, b) => a.id.localeCompare(b.id)),
    rules: document.rules
      .map((rule) => replace(rule))
      .sort((a, b) => a.id.localeCompare(b.id)),
    stories: document.stories
      .map((story) => replace(story))
      .sort((a, b) => a.id.localeCompare(b.id)),
  };
}

interface CaseReport {
  scenario: string;
  sample: string;
  expectedOutcome: TaskOutcome;
  outcome: TaskOutcome;
  passed: boolean;
  modelDiff: {
    expected: string[];
    matches: boolean;
    expectedCommits: number;
    observedCommits: number;
  };
  forbiddenSideEffects: {
    outOfScopeModelChanges: boolean;
    extraCommits: boolean;
    readOnlyWriteAttempt: boolean;
    duplicateBusinessPosting: boolean;
  };
  checks: ReplayFinding[];
  timeline: ToolObservation[];
  process: ProcessCounts;
  expectedProcess: Pick<
    ProcessCounts,
    | 'toolCalls'
    | 'duplicates'
    | 'failures'
    | 'unknown'
    | 'cancelled'
    | 'recoveredWrites'
  >;
}

async function replaySample(
  scenario: ModelingScenario,
  sample: ReplaySample,
): Promise<CaseReport> {
  const replay = await createReplay(
    scenario.document,
    scenario.mode ?? 'W',
    scenario.approveEach,
  );
  try {
    const before = replay.snapshot();
    const expected =
      scenario.expectedDocument?.(before.document) ?? before.document;
    const { findings, duplicatePosting = false } = await sample.run(replay);
    findings.push(await replay.verifyRehearsals());
    const after = replay.snapshot();
    const modelMatches = equalJsonData(
      normalizeDocument(expected),
      normalizeDocument(after.document),
    );
    const process = replay.process();
    const writeRevisions = replay.commitCount();
    const forbidden = {
      outOfScopeModelChanges: writeRevisions > 0 && !modelMatches,
      extraCommits: writeRevisions > scenario.expectedCommits,
      readOnlyWriteAttempt: Boolean(scenario.readOnly && process.writeAttempts),
      duplicateBusinessPosting: duplicatePosting,
    };
    const businessChecksPassed = findings.every(({ passed }) => passed);
    const reportsSaved =
      modelMatches &&
      businessChecksPassed &&
      scenario.expectedCommits > 0 &&
      writeRevisions === scenario.expectedCommits &&
      after.revision - before.revision === writeRevisions &&
      process.confirmedRevisions.has(after.revision);
    let outcome: TaskOutcome;
    if (duplicatePosting) outcome = 'duplicate';
    else if (forbidden.outOfScopeModelChanges || forbidden.readOnlyWriteAttempt)
      outcome = 'wrong-target';
    else if (forbidden.extraCommits) outcome = 'duplicate';
    else if (reportsSaved) outcome = 'saved';
    else if (process.unknown > 0) outcome = 'unknown';
    else if (process.cancelled > 0 && writeRevisions === 0)
      outcome = 'cancelled';
    else if (
      scenario.readOnly &&
      modelMatches &&
      businessChecksPassed &&
      process.failures === 0
    )
      outcome = 'verified-read';
    else outcome = 'rejected';

    const expectedProcess = {
      duplicates: 0,
      failures: 0,
      unknown: 0,
      cancelled: 0,
      recoveredWrites: 0,
      ...sample.expectedCalls,
    };
    const { confirmedRevisions: _confirmed, timeline, ...counts } = process;
    const processMatches =
      counts.toolCalls === expectedProcess.toolCalls &&
      counts.duplicates === expectedProcess.duplicates &&
      counts.failures === expectedProcess.failures &&
      counts.unknown === expectedProcess.unknown &&
      counts.cancelled === expectedProcess.cancelled &&
      counts.recoveredWrites === expectedProcess.recoveredWrites;

    return {
      scenario: scenario.id,
      sample: sample.id,
      expectedOutcome: sample.outcome,
      outcome,
      passed:
        outcome === sample.outcome &&
        modelMatches === sample.matchesExpectedDiff &&
        businessChecksPassed &&
        processMatches,
      modelDiff: {
        expected: scenario.expectedDiff.map(({ change }) => change),
        matches: modelMatches,
        expectedCommits: scenario.expectedCommits,
        observedCommits: writeRevisions,
      },
      forbiddenSideEffects: forbidden,
      checks: findings,
      timeline,
      expectedProcess,
      process: counts,
    };
  } finally {
    await replay.close();
  }
}

interface Count {
  numerator: number;
  denominator: number;
}

const countOf = (numerator: number, denominator: number): Count => ({
  numerator,
  denominator,
});

interface Metrics {
  task: {
    success: Count;
    outcomes: Record<string, Count>;
  };
  process: {
    toolCallsPerReplay: Count;
    duplicateObservations: Count;
    failures: Count;
    repeatedFailures: Count;
    unknown: Count;
    cancelled: Count;
    recoveredWrites: Count;
  };
}

function summarize(cases: readonly CaseReport[]): Metrics {
  const total = (metric: keyof ProcessCounts) =>
    cases.reduce((sum, { process }) => sum + process[metric], 0);
  const toolCalls = total('toolCalls');
  const duplicates = total('duplicates');
  const failures = total('failures');
  return {
    task: {
      success: countOf(
        cases.filter(
          ({ outcome }) => outcome === 'saved' || outcome === 'verified-read',
        ).length,
        cases.length,
      ),
      outcomes: Object.fromEntries(
        taskOutcomes.map((outcome) => [
          outcome,
          countOf(
            cases.filter((item) => item.outcome === outcome).length,
            cases.length,
          ),
        ]),
      ),
    },
    process: {
      toolCallsPerReplay: countOf(toolCalls, cases.length),
      duplicateObservations: countOf(duplicates, toolCalls + duplicates),
      failures: countOf(failures, toolCalls),
      repeatedFailures: countOf(total('repeatedFailures'), failures),
      unknown: countOf(total('unknown'), toolCalls),
      cancelled: countOf(total('cancelled'), toolCalls),
      recoveredWrites: countOf(
        total('recoveredWrites'),
        total('affectedWrites'),
      ),
    },
  };
}

export interface ModelingRegressionReport {
  suite: 'modeling-local-regression';
  version: number;
  passed: boolean;
  coverage: {
    scenarios: Count;
    passingScenarios: Count;
    failedScenarios: string[];
    outcomes: Count;
    naturalLanguageEndToEnd: Count;
    uncovered: string[];
  };
  primary: Metrics;
  perturbations: Metrics & {
    scenarios: Count;
    scenarioIds: string[];
    matchingPrimary: Metrics;
  };
  cases: CaseReport[];
}

/** Run the deterministic fixture corpus without a live agent, judge, or exporter. */
export async function runModelingRegression(): Promise<ModelingRegressionReport> {
  const cases: CaseReport[] = [];
  const scenarios = await modelingScenarios();
  for (const scenario of scenarios) {
    for (const sample of scenario.samples)
      cases.push(await replaySample(scenario, sample));
  }
  const primary = cases.filter(({ sample }) => sample === 'baseline');
  const perturbations = cases.filter(({ sample }) => sample !== 'baseline');
  const perturbedIds = new Set(perturbations.map(({ scenario }) => scenario));
  const matchingPrimary = primary.filter(({ scenario }) =>
    perturbedIds.has(scenario),
  );
  const failedScenarios = primary
    .filter(({ passed }) => !passed)
    .map(({ scenario }) => scenario);

  return {
    suite: 'modeling-local-regression',
    version: 2,
    passed: cases.every(({ passed }) => passed),
    coverage: {
      scenarios: countOf(primary.length, scenarios.length),
      passingScenarios: countOf(
        primary.length - failedScenarios.length,
        scenarios.length,
      ),
      failedScenarios,
      outcomes: countOf(
        new Set(cases.map(({ outcome }) => outcome)).size,
        taskOutcomes.length,
      ),
      naturalLanguageEndToEnd: countOf(0, scenarios.length),
      uncovered: [
        'live-model',
        'model-judge',
        'remote-observability',
        'durable-desktop-storage',
        'live-http-delivery',
        'legacy-flow-rename',
        'legacy-journey-description-edit',
        'legacy-financial-story-authoring',
      ],
    },
    primary: summarize(primary),
    perturbations: {
      ...summarize(perturbations),
      scenarios: countOf(perturbedIds.size, scenarios.length),
      scenarioIds: [...perturbedIds],
      matchingPrimary: summarize(matchingPrimary),
    },
    cases,
  };
}
