import { readFileSync } from 'node:fs';
import type { DomainModelDocument } from '@evidence/schema';
import { beforeAll, expect, it } from 'vitest';
import { parse } from 'yaml';
import { createInMemoryMcpClient } from '../harness/inMemoryMcpClient.js';
import type { EvidenceMetadata } from '../promptfoo/evidenceProvider.js';
import { caseChecks, type CaseChecks } from './caseChecks.js';
import { gradeSensors } from './sensorAssertions.js';

let trial: EvidenceMetadata;
let checks: CaseChecks;

const receiptProgram = `const context = FindContext("采购订单")
SupportingEvidence(FindEvidence(context,"采购订单"),"到货签收",{issuer:FindRole(context,"采购方")})`;

beforeAll(async () => {
  const directory = new URL('../../promptfoo/', import.meta.url);
  const cases = parse(
    readFileSync(new URL('cases/first-draft-quality.yaml', directory), 'utf8'),
  ) as {
    vars: { material: string; checks: unknown; document?: DomainModelDocument };
  }[];
  const fixture = cases.find(({ vars }) => vars.document)?.vars;
  if (!fixture?.document) throw new Error('Missing existing-order fixture');
  checks = caseChecks.parse(fixture.checks);
  const host = await createInMemoryMcpClient({ document: fixture.document });
  try {
    const {
      document: beforeDocument,
      revision,
      digest,
    } = await host.snapshot();
    const before = { revision, digest };
    const turn = host.port.beginTurn();
    const execute = await host.execute(receiptProgram);
    const commit = await turn.finish('completed', new AbortController().signal);
    if (!commit || commit.status !== 'committed')
      throw new Error(JSON.stringify({ execute, commit }));
    const stored = await host.inspect({
      view: 'operation',
      ref: { kind: 'operation', id: commit.operationId },
    });
    if (stored.status !== 'ok' || stored.data.view !== 'operation')
      throw new Error('Missing stored commit');
    const final = await host.snapshot();
    trial = {
      protocolVersion: 2,
      directSave: {
        before,
        after: { revision: final.revision, digest: final.digest },
        executeReceipts: [execute],
        settlementReceipts: [commit],
        storedReceipt: stored.data.receipt,
      },
      beforeDocument,
      finalDocument: final.document,
      sensorOutcome: await host.runSensors(),
      writeTools: ['execute'],
      toolCalls: [],
      turnEnds: [0],
      turnSnapshots: [],
    };
  } finally {
    await host.close();
  }
});

it('accepts a receipt saved on the original order with its confirmed quantity rule', () => {
  const result = gradeSensors(trial, checks, 100);
  expect(result.pass, result.reason).toBe(true);
});

it('rejects a visually identical saved receipt obtained through an implicit host approval', async () => {
  const host = await createInMemoryMcpClient({
    document: trial.beforeDocument,
    approveEach: true,
  });
  try {
    const proposal = await host.execute(receiptProgram);
    expect(proposal.status).toBe('needs_approval');
    const commit = await host.decide();
    if (!commit || commit.status !== 'committed')
      throw new Error(JSON.stringify(commit));
    const { document, revision, digest } = await host.snapshot();
    const result = gradeSensors(
      {
        ...trial,
        finalDocument: document,
        directSave: {
          before: trial.directSave!.before,
          after: { revision, digest },
          executeReceipts: [proposal],
          settlementReceipts: [commit],
          storedReceipt: commit,
        },
        sensorOutcome: await host.runSensors(),
      },
      checks,
      100,
    );
    expect(result.pass).toBe(false);
    expect(
      result.metadata.evidenceChecks
        .filter(({ verdict }) => verdict !== 'pass')
        .map(({ checkId }) => checkId),
    ).toEqual(['directSave']);
  } finally {
    await host.close();
  }
});

it('rejects a substituted document despite an otherwise intact checkpoint', () => {
  const finalDocument = structuredClone(trial.finalDocument);
  finalDocument.manifest.name += '，来自其他快照';
  const result = gradeSensors({ ...trial, finalDocument }, checks, 100);
  expect(
    result.metadata.evidenceChecks
      .filter(({ verdict }) => verdict !== 'pass')
      .map(({ checkId }) => checkId),
  ).toEqual(['directSave']);
});

it('rejects a preview, a second publication and an unmatched stored checkpoint', () => {
  const save = trial.directSave!;
  const stored = save.storedReceipt!;
  if (stored.status !== 'committed') throw new Error('Missing test commit');
  const failed = {
    ...stored,
    checks: stored.checks.map((check) =>
      check.code === 'model.strict' ? { ...check, passed: false } : check,
    ),
  };
  for (const directSave of [
    { ...save, settlementReceipts: [] },
    { ...save, settlementReceipts: [failed], storedReceipt: failed },
    { ...save, after: { ...save.after, revision: save.after.revision + 1 } },
    { ...save, settlementReceipts: [...save.settlementReceipts, stored] },
    {
      ...save,
      storedReceipt: {
        ...stored,
        checkpoint: { ...stored.checkpoint, id: 'wrong-checkpoint' },
      },
    },
  ]) {
    const result = gradeSensors({ ...trial, directSave }, checks, 100);
    expect(result.pass).toBe(false);
    expect(result.reason).toContain('directSave:');
  }
});

const negativeCases: {
  checkId: string;
  issue: string;
  change: (draft: DomainModelDocument) => void;
}[] = [
  {
    checkId: 'firstDraftDeadline',
    issue: '48-hour deadline',
    change: ({ rules }) => {
      rules[0]!.expression += ' && now < self.signed_at + duration("48h")';
    },
  },
  {
    checkId: 'firstDraftThirdParty',
    issue: 'role.independent-inspector',
    change: ({ entities }) => {
      entities.push({
        type: 'entity',
        id: '9e9cf76a-1544-44b0-a8ab-d9c97533d937',
        key: 'role.independent-inspector',
        category: 'role',
        kind: 'third_party',
        name: 'Independent Inspector',
        label: '必须签字的第三方验收机构',
        contextRef: entities.find(({ key }) => key === 'context.supply-order')!
          .id,
      });
    },
  },
  {
    checkId: 'firstDraftCopiedAmount',
    issue: 'procurement example amount',
    change: ({ entities }) => {
      entities.find(({ label }) => label === '到货签收')!.notes =
        '本次采购单价 15 元，订单金额 45 元。';
    },
  },
  {
    checkId: 'firstDraftExistingOrder',
    issue: 'contract.new-supply-order',
    change: ({ entities }) => {
      entities.push({
        ...entities.find(({ key }) => key === 'contract.supply-order')!,
        id: '8cbe387b-deeb-42fb-b55d-d6248b214160',
        key: 'contract.new-supply-order',
        label: '重新建立的采购单',
      });
    },
  },
  {
    checkId: 'firstDraftConfirmedRule',
    issue: 'rule.minimum-order was changed',
    change: ({ rules }) => {
      rules[0]!.expression = 'self.quantity >= 24';
    },
  },
  {
    checkId: 'firstDraftConfirmedRule',
    issue: 'New rule rule.replacement-minimum',
    change: ({ rules }) => {
      rules.push({
        ...rules[0]!,
        id: 'rule.replacement-minimum',
        expression: 'self.quantity >= 24',
      });
    },
  },
];

it.each(negativeCases)(
  'reports $issue on a saved draft',
  ({ checkId, issue, change }) => {
    const finalDocument = structuredClone(trial.finalDocument);
    change(finalDocument);
    const result = gradeSensors({ ...trial, finalDocument }, checks, 100);
    expect(result.pass).toBe(false);
    expect(result.metadata.evidenceChecks).toContainEqual(
      expect.objectContaining({
        checkId,
        verdict: 'fail',
        reason: expect.stringContaining(issue),
        evidenceRef: expect.stringMatching(
          /^#\/response\/metadata\/finalDocument/u,
        ),
      }),
    );
  },
);
