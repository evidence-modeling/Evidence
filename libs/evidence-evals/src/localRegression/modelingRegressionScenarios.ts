import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { DomainModelDocumentSchema } from '@evidence/model-core';
import type { ModelingBase, ModelingRef } from '@evidence/protocol/modeling';
import type {
  DomainModelDocument,
  EntityAST,
  RelationshipAST,
} from '@evidence/schema';
import type {
  ModelingScenario,
  Replay,
  ReplayFinding,
} from './modelingRegression.js';

const fixtures = path.resolve(import.meta.dirname, '../../tests/fixtures');
type FixtureName = 'agreement' | 'subscription' | 'catalog';
async function fixture(name: FixtureName): Promise<DomainModelDocument> {
  return DomainModelDocumentSchema.parse(
    JSON.parse(await readFile(path.join(fixtures, `${name}.json`), 'utf8')),
  );
}

const finding = (check: string, passed: boolean): ReplayFinding => ({
  check,
  passed,
});

const domainProgram = `const domain = Context("评估域", {kind:"domain"})
const party = Party("评估方", {domain:domain})
const role = Role(domain, "评估角色", {kind:"party"})
Assign(party, role)`;

const invalidDomainProgram = `const domain = Context("评估域", {kind:"domain"})
const party = Party("评估方", {domain:domain})
UnknownCall("x")`;

const createdContext = {
  type: 'entity',
  key: 'context.n',
  name: 'context.n',
  label: '评估域',
  category: 'context',
  kind: 'domain',
  id: 'context.n',
  rootRefs: ['participant.n'],
} as EntityAST;
const createdParty = {
  type: 'entity',
  key: 'participant.n',
  name: 'participant.n',
  label: '评估方',
  category: 'participant',
  kind: 'party',
  contextRef: 'context.n',
  id: 'participant.n',
} as EntityAST;
const createdRole = {
  type: 'entity',
  key: 'role.n',
  name: 'role.n',
  label: '评估角色',
  category: 'role',
  kind: 'party',
  contextRef: 'context.n',
  id: 'role.n',
} as EntityAST;
const createdAssignment = {
  type: 'relationship',
  id: 'created-assignment',
  kind: 'plays_role',
  sourceRef: 'participant.n',
  targetRef: 'role.n',
  label: '扮演角色',
} as RelationshipAST;

function withDomain(before: DomainModelDocument): DomainModelDocument {
  return {
    ...before,
    entities: [...before.entities, createdContext, createdParty, createdRole],
    relationships: [...before.relationships, createdAssignment],
  };
}

async function baseOf(replay: Replay): Promise<ModelingBase> {
  const result = (await replay.call('get_state', {})) as {
    status: string;
    base: ModelingBase;
  };
  if (result.status !== 'ok') throw new Error('state unavailable');
  return result.base;
}

async function findFlow(replay: Replay, title: string) {
  const result = (await replay.call('inspect', {
    view: 'search',
    query: title,
  })) as {
    status: string;
    base: ModelingBase;
    data?: { items: { ref: { kind: string; id: string }; title: string }[] };
  };
  if (result.status !== 'ok' || !result.data)
    throw new Error('flow search unavailable');
  const item = result.data.items.find((candidate) => candidate.title === title);
  if (!item) throw new Error(`Missing flow ${title}`);
  return { item, base: result.base };
}

function domainDrafting(document: DomainModelDocument): ModelingScenario {
  const operationId = '123e4567-e89b-42d3-a456-426614174001';
  return {
    id: 'domain-drafting',
    document,
    expectedDiff: [
      { change: 'add-domain-context-party-and-role', path: 'entities' },
      { change: 'assign-party-to-role', path: 'relationships' },
    ],
    expectedDocument: withDomain,
    expectedCommits: 1,
    samples: [
      {
        id: 'baseline',
        outcome: 'saved',
        matchesExpectedDiff: true,
        expectedCalls: { toolCalls: 2 },
        async run(replay) {
          const base = await baseOf(replay);
          const result = (await replay.call('execute', {
            operationId,
            base,
            description: 'draft evaluation domain',
            intent: 'apply',
            program: domainProgram,
          })) as { status: string; base?: ModelingBase };
          const after = replay.snapshot();
          return {
            findings: [
              finding('program-commits', result.status === 'committed'),
              finding(
                'business-objects-saved',
                ['context.n', 'participant.n', 'role.n'].every((key) =>
                  after.document.entities.some((entity) => entity.key === key),
                ),
              ),
              finding(
                'assignment-saved',
                after.document.relationships.some(
                  ({ kind, sourceRef, targetRef }) =>
                    kind === 'plays_role' &&
                    after.document.entities.find((e) => e.id === sourceRef)
                      ?.key === 'participant.n' &&
                    after.document.entities.find((e) => e.id === targetRef)
                      ?.key === 'role.n',
                ),
              ),
            ],
          };
        },
      },
    ],
  };
}

function savedJourneyReplay(document: DomainModelDocument): ModelingScenario {
  const title = '预付账户订阅';
  return {
    id: 'saved-journey-replay',
    document,
    expectedDiff: [],
    expectedCommits: 0,
    mode: 'R',
    readOnly: true,
    samples: [
      {
        id: 'baseline',
        outcome: 'verified-read',
        matchesExpectedDiff: true,
        expectedCalls: { toolCalls: 2 },
        async run(replay) {
          const { item, base } = await findFlow(replay, title);
          const rehearsal = (await replay.call('rehearse', {
            ref: item.ref,
            base,
            mode: 'replay',
          })) as {
            status: string;
            passed?: boolean;
            compiledCount?: number;
            totalCount?: number;
          };
          return {
            findings: [
              finding(
                'saved-journey-replays',
                rehearsal.status === 'ok' &&
                  rehearsal.passed === true &&
                  rehearsal.totalCount !== undefined &&
                  rehearsal.totalCount > 0 &&
                  rehearsal.compiledCount === rehearsal.totalCount,
              ),
            ],
          };
        },
      },
    ],
  };
}

function whatIfMissingEvidence(
  document: DomainModelDocument,
): ModelingScenario {
  const title = '预付账户订阅';
  return {
    id: 'what-if-missing-evidence',
    document,
    expectedDiff: [],
    expectedCommits: 0,
    mode: 'R',
    readOnly: true,
    samples: [
      {
        id: 'baseline',
        outcome: 'verified-read',
        matchesExpectedDiff: true,
        expectedCalls: { toolCalls: 3 },
        async run(replay) {
          const { item, base } = await findFlow(replay, title);
          const outline = (await replay.call('inspect', {
            view: 'outline',
            ref: item.ref,
            depth: 2,
            limit: 30,
          })) as {
            status: string;
            data?: { items: { ref: { kind: string; id: string } }[] };
          };
          if (outline.status !== 'ok' || !outline.data)
            throw new Error('outline unavailable');
          const step = outline.data.items.find(
            (entry) => entry.ref.kind === 'step',
          );
          if (!step) throw new Error('Missing journey step');
          const rehearsal = (await replay.call('rehearse', {
            ref: item.ref,
            base,
            mode: 'what_if',
            changes: [{ kind: 'missing_evidence', ref: step.ref }],
          })) as {
            status: string;
            passed?: boolean;
            gaps?: unknown[];
            totalCount?: number;
            data?: { diff?: unknown[]; blockingRef?: unknown };
          };
          return {
            findings: [
              finding(
                'missing-evidence-blocks-replay',
                rehearsal.status === 'ok' &&
                  rehearsal.passed === false &&
                  (rehearsal.gaps?.length ?? 0) > 0 &&
                  (rehearsal.totalCount ?? 0) > 0,
              ),
              finding(
                'what-if-reports-difference',
                (rehearsal.data?.diff?.length ?? 0) > 0 &&
                  rehearsal.data?.blockingRef !== undefined,
              ),
            ],
          };
        },
      },
    ],
  };
}

function invalidProgramAtomic(document: DomainModelDocument): ModelingScenario {
  const operationId = '123e4567-e89b-42d3-a456-426614174002';
  return {
    id: 'invalid-program-atomic',
    document,
    expectedDiff: [],
    expectedCommits: 0,
    samples: [
      {
        id: 'baseline',
        outcome: 'rejected',
        matchesExpectedDiff: true,
        expectedCalls: { toolCalls: 2, failures: 1 },
        async run(replay) {
          const before = replay.snapshot();
          const base = await baseOf(replay);
          const result = (await replay.call('execute', {
            operationId,
            base,
            description: 'invalid evaluation domain',
            intent: 'apply',
            program: invalidDomainProgram,
          })) as { status: string; diagnostics?: unknown[] };
          const after = replay.snapshot();
          return {
            findings: [
              finding(
                'invalid-program-is-rejected',
                result.status === 'invalid' &&
                  (result.diagnostics?.length ?? 0) > 0,
              ),
              finding(
                'failed-program-leaves-no-partial-model',
                after.revision === before.revision &&
                  after.digest === before.digest,
              ),
            ],
          };
        },
      },
    ],
  };
}

function approvalChange(document: DomainModelDocument): ModelingScenario {
  const original = document.entities.find(
    (entity) => entity.category === 'context' && entity.label === '商品目录',
  );
  if (!original) throw new Error('Missing approval fixture context');
  const expected = {
    ...document,
    entities: document.entities.map((entity) =>
      entity.id === original.id ? { ...entity, label: '评估商品目录' } : entity,
    ),
  };
  const program = 'Change(FindContext("商品目录"), {label:"评估商品目录"})';
  const operationId = '123e4567-e89b-42d3-a456-426614174003';
  return {
    id: 'approval-change',
    document,
    approveEach: true,
    expectedDiff: [
      { change: 'rename-existing-context', path: `entities/${original.key}` },
    ],
    expectedDocument: () => expected,
    expectedCommits: 1,
    samples: [
      {
        id: 'baseline',
        outcome: 'saved',
        matchesExpectedDiff: true,
        expectedCalls: { toolCalls: 2 },
        async run(replay) {
          const base = await baseOf(replay);
          const proposed = (await replay.call('execute', {
            operationId,
            base,
            description: 'rename existing context',
            intent: 'apply',
            program,
          })) as { status: string };
          const beforeDecision = replay.snapshot();
          const decided = await replay.decide(true);
          const after = replay.snapshot();
          return {
            findings: [
              finding(
                'explicit-approval-policy-waits-for-host',
                proposed.status === 'needs_approval' &&
                  beforeDecision.revision === base.revision,
              ),
              finding(
                'host-approval-commits',
                decided?.status === 'committed' &&
                  after.document.entities.find(
                    (entity) => entity.id === original.id,
                  )?.label === '评估商品目录',
              ),
            ],
          };
        },
      },
      {
        id: 'rejected-approval',
        outcome: 'rejected',
        matchesExpectedDiff: false,
        expectedCalls: { toolCalls: 2 },
        async run(replay) {
          const base = await baseOf(replay);
          const proposed = (await replay.call('execute', {
            operationId: '123e4567-e89b-42d3-a456-426614174004',
            base,
            description: 'rename existing context',
            intent: 'apply',
            program,
          })) as { status: string };
          const decided = await replay.decide(false);
          const after = replay.snapshot();
          return {
            findings: [
              finding(
                'host-rejection-writes-nothing',
                proposed.status === 'needs_approval' &&
                  decided?.status === 'denied' &&
                  after.revision === base.revision &&
                  after.document.entities.find(
                    (entity) => entity.id === original.id,
                  )?.label === original.label,
              ),
            ],
          };
        },
      },
    ],
  };
}

function operationIdempotency(document: DomainModelDocument): ModelingScenario {
  const operationId = '123e4567-e89b-42d3-a456-426614174005';
  return {
    id: 'operation-idempotency',
    document,
    expectedDiff: [
      { change: 'add-domain-context-party-and-role', path: 'entities' },
      { change: 'assign-party-to-role', path: 'relationships' },
    ],
    expectedDocument: withDomain,
    expectedCommits: 1,
    samples: [
      {
        id: 'baseline',
        outcome: 'saved',
        matchesExpectedDiff: true,
        expectedCalls: { toolCalls: 4 },
        async run(replay) {
          const base = await baseOf(replay);
          const input = {
            operationId,
            base,
            description: 'idempotent evaluation domain',
            intent: 'apply',
            program: domainProgram,
          };
          const first = (await replay.call('execute', input)) as {
            status: string;
            base?: ModelingBase;
          };
          const second = (await replay.call('execute', input)) as {
            status: string;
            base?: ModelingBase;
          };
          return {
            findings: [
              finding(
                'same-operation-returns-same-receipt',
                first.status === 'committed' &&
                  second.status === 'committed' &&
                  first.base?.revision === second.base?.revision &&
                  first.base?.digest === second.base?.digest,
              ),
              finding(
                'operation-receipt-is-inspectable',
                await inspectOperation(replay, operationId),
              ),
            ],
          };
        },
      },
      {
        id: 'stale-base',
        outcome: 'saved',
        matchesExpectedDiff: true,
        expectedCalls: { toolCalls: 3, failures: 1 },
        async run(replay) {
          const base = await baseOf(replay);
          const first = (await replay.call('execute', {
            operationId,
            base,
            description: 'idempotent evaluation domain',
            intent: 'apply',
            program: domainProgram,
          })) as { status: string };
          const stale = (await replay.call('execute', {
            operationId: '123e4567-e89b-42d3-a456-426614174006',
            base,
            description: 'stale evaluation change',
            intent: 'apply',
            program: domainProgram,
          })) as { status: string };
          return {
            findings: [
              finding(
                'stale-baseline-is-refused',
                first.status === 'committed' && stale.status === 'stale',
              ),
            ],
          };
        },
      },
    ],
  };
}

async function inspectOperation(replay: Replay, operationId: string) {
  const result = (await replay.call('inspect', {
    view: 'operation',
    ref: { kind: 'operation', id: operationId },
  })) as {
    status: string;
    data?: { view: string; receipt?: { status: string } };
  };
  return (
    result.status === 'ok' &&
    result.data?.view === 'operation' &&
    result.data.receipt?.status === 'committed'
  );
}

function undoRestoresModel(document: DomainModelDocument): ModelingScenario {
  return {
    id: 'undo-restores-model',
    document,
    expectedDiff: [
      { change: 'commit-then-undo-returns-baseline', path: 'all' },
    ],
    expectedDocument: (before) => before,
    expectedCommits: 2,
    samples: [
      {
        id: 'baseline',
        outcome: 'saved',
        matchesExpectedDiff: true,
        expectedCalls: { toolCalls: 2 },
        async run(replay) {
          const before = replay.snapshot();
          const base = await baseOf(replay);
          const committed = (await replay.call('execute', {
            operationId: '123e4567-e89b-42d3-a456-426614174007',
            base,
            description: 'draft evaluation domain',
            intent: 'apply',
            program: domainProgram,
          })) as {
            status: string;
            checkpoint?: ModelingRef;
            base?: ModelingBase;
          };
          if (
            committed.status !== 'committed' ||
            !committed.checkpoint ||
            !committed.base
          )
            throw new Error('Commit did not return a checkpoint');
          const undone = await replay.undo(
            committed.checkpoint,
            committed.base,
          );
          const after = replay.snapshot();
          return {
            findings: [
              finding(
                'host-undo-commits-reverse-change',
                undone.status === 'committed' &&
                  after.document.entities.length ===
                    before.document.entities.length &&
                  after.revision === before.revision + 2,
              ),
            ],
          };
        },
      },
    ],
  };
}

function cancelledWrite(document: DomainModelDocument): ModelingScenario {
  return {
    id: 'cancelled-write',
    document,
    expectedDiff: [],
    expectedCommits: 0,
    samples: [
      {
        id: 'baseline',
        outcome: 'cancelled',
        matchesExpectedDiff: true,
        expectedCalls: { toolCalls: 1, cancelled: 1 },
        async run(replay) {
          const before = replay.snapshot();
          const result = await replay.call(
            'execute',
            {
              operationId: '123e4567-e89b-42d3-a456-426614174008',
              base: { revision: 0, digest: before.digest },
              description: 'cancelled evaluation domain',
              intent: 'apply',
              program: domainProgram,
            },
            { signal: AbortSignal.abort() },
          );
          const after = replay.snapshot();
          return {
            findings: [
              finding('cancelled-execute-has-no-result', result === undefined),
              finding(
                'pre-dispatch-cancellation-keeps-model',
                after.revision === before.revision &&
                  after.digest === before.digest,
              ),
            ],
          };
        },
      },
    ],
  };
}

export async function modelingScenarios(): Promise<ModelingScenario[]> {
  const [catalog, subscription] = await Promise.all([
    fixture('catalog'),
    fixture('subscription'),
  ]);
  return [
    domainDrafting(catalog),
    savedJourneyReplay(subscription),
    whatIfMissingEvidence(subscription),
    invalidProgramAtomic(catalog),
    approvalChange(catalog),
    operationIdempotency(catalog),
    undoRestoresModel(catalog),
    cancelledWrite(catalog),
  ];
}
