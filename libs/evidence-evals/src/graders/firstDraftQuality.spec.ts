import { readFileSync } from 'node:fs';
import { evaluateScenario } from '@evidence/fulfillment';
import type { DomainModelDocument } from '@evidence/schema';
import { beforeAll, expect, it } from 'vitest';
import { parse } from 'yaml';
import { createInMemoryMcpClient } from '../harness/inMemoryMcpClient.js';
import type { EvidenceMetadata } from '../promptfoo/evidenceProvider.js';
import { caseChecks, type CaseChecks } from './caseChecks.js';
import { sourceCreate } from './sourceSteps.js';
import { firstDraftFindings } from './firstDraftQuality.js';
import { gradeSensors } from './sensorAssertions.js';

let trial: EvidenceMetadata;
let checks: CaseChecks;

const receiptFor = (responsible: '采购方' | '供货方') =>
  `const context = FindContext("采购订单")
SupportingEvidence(FindEvidence(context,"采购订单"),"到货签收",{responsible:FindRole(context,"${responsible}")})`;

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
  trial = await saveReceipt(fixture.document, receiptFor('采购方'));
});

async function saveReceipt(
  document: DomainModelDocument,
  program: string,
): Promise<EvidenceMetadata> {
  const host = await createInMemoryMcpClient({ document });
  try {
    const {
      document: beforeDocument,
      revision,
      digest,
    } = await host.snapshot();
    const before = { revision, digest };
    const turn = host.port.beginTurn();
    const execute = await host.execute(program);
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
    return {
      modeling: true,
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
}

it('rejects a saved receipt from the supplier as proof the buyer received the goods', async () => {
  const wrongParty = await saveReceipt(
    trial.beforeDocument,
    receiptFor('供货方'),
  );
  const result = gradeSensors(wrongParty, checks, undefined);
  expect(result.pass).toBe(false);
  expect(
    result.metadata.evidenceChecks
      .filter(({ verdict }) => verdict !== 'pass')
      .map(({ checkId }) => checkId),
  ).toEqual(['firstDraftExistingOrder']);
});

it('accepts a saved receipt with its confirmed quantity rule even without provider usage data', () => {
  const result = gradeSensors(trial, checks, undefined);
  expect(result.pass, result.reason).toBe(true);
  const archived = gradeSensors(
    { ...trial, modeling: undefined, protocolVersion: 2 },
    checks,
    undefined,
  );
  expect(archived.reason).toBe('maxTotalTokens: missing');
  const archivedWithoutQuotas = gradeSensors(
    { ...trial, modeling: undefined, protocolVersion: 3 },
    checks,
    undefined,
  );
  expect(archivedWithoutQuotas.pass, archivedWithoutQuotas.reason).toBe(true);
});

it('rejects a visually identical saved receipt obtained through an implicit host approval', async () => {
  const host = await createInMemoryMcpClient({
    document: trial.beforeDocument,
    approveEach: true,
  });
  try {
    const proposal = await host.execute(receiptFor('采购方'));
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

it('grades the saved repair duties, payment choice and parts-dependent bill', async () => {
  const host = await createInMemoryMcpClient();
  try {
    const { document: before } = await host.snapshot();
    const turn = host.port.beginTurn();
    const proposal =
      await host.execute(`const d = Context("小修业务", {kind:"domain"})
const c = Context("维修合同", {kind:"contract"})
const customer = Role(c,"送修方",{kind:"party"})
const shop = Role(c,"维修方",{kind:"party"})
Assign(Person("李岚",{domain:d}),customer)
Assign(Party("启明维修",{domain:d}),shop)
const service = Product("咖啡机维修",{domain:d})
const contract = Contract(c,"维修协议",{buyer:customer,seller:shop,subject:service,id:Id()})
const bill = Request(contract,"维修账单",{responsible:shop,debtor:customer,id:Id(),partsFee:MoneyType("CNY"),total:MoneyType("CNY")})
Derive(bill.total, bill.partsFee + CNY(8000))
const story = Story("维修结算",{context:c,provenance:"simulation"})
const agreed = Create(story,contract,{id:"repair",actor:customer,target:shop,activity:"送修",asOf:"2026-09-01T09:00:00Z",values:{id:"contract-1"}})
const billed = Create(story,bill,{id:"bill",actor:shop,target:customer,activity:"开账单",asOf:"2026-09-01T12:00:00Z",values:{id:"bill-1",partsFee:CNY(3000),expiredAt:"2026-09-02T12:00:00Z"},basedOn:[agreed]})
Assume(billed,{impact:"medium",category:"evidence_sufficiency",summary:"如何留存已获银行转账凭证",rationale:"只约定转账，尚未决定怎么留档",currentChoice:"保留电子回单",alternatives:[{id:"print",label:"另存纸质回单",businessEffect:"凭证可在门店查阅"}]})`);
    const commit = await turn.finish('completed', new AbortController().signal);
    if (commit?.status !== 'committed')
      throw Error(JSON.stringify({ proposal, commit }));
    const { document: draft } = await host.snapshot();
    const [story] = draft.stories;
    const issues = (document: DomainModelDocument) =>
      firstDraftFindings(before, document, { ordinaryRepair: true })
        .filter(({ findings }) => findings.length > 0)
        .map(({ checkId }) => checkId);
    expect(issues(draft)).toEqual([]);
    for (const kind of ['party', 'domain'] as const) {
      const surplus = structuredClone(draft);
      surplus.entities.push({
        type: 'entity',
        id: 'unnecessary-role',
        key: 'role.unnecessary',
        category: 'role',
        kind,
        label: kind === 'party' ? '微信' : '计费',
        name: 'Unnecessary Role',
        contextRef: story!.contextRef!,
      });
      expect(issues(surplus)).toEqual(['firstDraftPartyRoles']);
    }
    expect(
      issues({
        ...draft,
        stories: [...draft.stories, { ...story!, id: 'alternative-payment' }],
      }),
    ).toEqual(['firstDraftSingleStory']);
    const withAlternative = structuredClone(draft);
    withAlternative.assumptions!.push({
      ...withAlternative.assumptions![0]!,
      id: 'pay-in-cash',
      category: 'variation_point',
      summary: '备选付款方式',
      currentChoice: '银行转账',
      alternatives: [
        { id: 'cash', label: '现金', businessEffect: '改为门店交款' },
      ],
    });
    expect(issues(withAlternative)).toEqual(['firstDraftPaymentMethod']);

    const fixed = structuredClone(draft);
    const billStep = sourceCreate(fixed.stories[0]!, 'bill')!;
    const bill = fixed.entities.find(({ id }) => id === billStep.objectRef)!;
    const total = bill.attributes!.find(({ name }) => name === 'total')!;
    fixed.rules = fixed.rules.filter(({ id }) => id !== total.derivedByRuleRef);
    delete total.derivedByRuleRef;
    billStep.values = {
      ...billStep.values,
      total: { currency: 'CNY', minorUnits: 11000 },
    };
    expect(evaluateScenario(fixed, story!.id).at(-1)).toMatchObject({
      status: 201,
      values: { total: { currency: 'CNY', minorUnits: 11000 } },
    });
    expect(issues(fixed)).toEqual(['firstDraftRepairPrice']);

    const wrongFormula = structuredClone(draft);
    const rule = wrongFormula.rules.find(
      ({ target }) => target?.attribute === 'total',
    )!;
    const [alias] = Object.keys(rule.bindings);
    const parts = `${alias}.parts_fee`;
    rule.expression = `cnyAdd(cnyAdd(${parts}, ${parts}), {"currency": dyn("CNY"), "minorUnits": dyn(5000)})`;
    expect(evaluateScenario(wrongFormula, story!.id).at(-1)).toMatchObject({
      status: 201,
      values: { total: { currency: 'CNY', minorUnits: 11000 } },
    });
    expect(issues(wrongFormula)).toEqual(['firstDraftRepairPrice']);
  } finally {
    await host.close();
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
