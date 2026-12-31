import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  checkRepresentation,
  strictValidateDomainModel,
} from '@evidence/model-core';
import {
  ModelingExecuteResponseSchema,
  ModelingGetStateResponseSchema,
  ModelingInspectResponseSchema,
  ModelingRehearseResponseSchema,
  ModelingReviewResponseSchema,
  type ModelingBase,
  type ModelingExecuteResponse,
  type ModelingRef,
  type ModelingRequest,
  type ModelingResponse,
} from '@evidence/protocol/modeling';
import {
  createEmptyDomainModel,
  equalJsonData,
  type DomainModelDocument,
} from '@evidence/schema';
import {
  createWorkspace,
  readWorkspaceSnapshot,
  saveWorkspace,
  workspaceFingerprint,
} from '../workspaces.js';
import { openModelingWorkspace, type ModelingGrant } from './index.js';
import { openEditor } from '../editor.js';
import { openModelingWorkbench } from './workbench.js';
import * as rulePrograms from '../../tests/modeling/columnRules.js';
import * as p from '../../tests/modeling/columnPrograms.js';

const { expected } = parse(
  await readFile(
    new URL('../../tests/modeling/column-case.yaml', import.meta.url),
    'utf8',
  ),
);
const x = p.inputs;
type Host = Awaited<ReturnType<typeof openModelingWorkspace>>;
type Query = Extract<ModelingRequest, { name: 'inspect' }>['arguments'];
type Rehearsal = Extract<ModelingRequest, { name: 'rehearse' }>['arguments'];
type Change = Extract<Rehearsal, { mode: 'what_if' }>['changes'][number];
type Report = Extract<ModelingResponse, { mode: 'replay' | 'what_if' }>;
type ExecuteArgs = {
  base: ModelingBase;
  operationId: string;
  description: string;
  program: string;
  intent: 'apply';
};
type StepRef = { kind: 'step'; id: string };
const roots: string[] = [];
afterAll(async () => {
  await Promise.all(
    roots.map((root) => rm(root, { recursive: true, force: true })),
  );
});
async function workspace() {
  let now = Date.parse('2026-09-10T00:00:00Z');
  const root = await mkdtemp(join(tmpdir(), 'evidence-column-'));
  roots.push(root);
  await createWorkspace(
    root,
    createEmptyDomainModel({
      name: '专栏演练',
      description: '演练账务不是实际交易',
    }),
  );
  const grant: ModelingGrant = {
    subject: 'editor',
    task: 'column',
    client: 'workspace',
    mode: 'W',
    approver: 'reviewer',
    contexts: 'all',
    createContexts: true,
    expires: now + 3600000,
    grants: [],
  };
  return {
    root,
    grant,
    advanceClock: (milliseconds: number) => {
      now += milliseconds;
    },
    open: (overrides?: Partial<ModelingGrant>) =>
      openModelingWorkspace(
        root,
        () => ({ ...grant, ...overrides }),
        () => now,
      ),
  };
}
async function state(host: Host) {
  const result = ModelingGetStateResponseSchema.parse(
    await host.port.call('get_state', {}),
  );
  if (result.status !== 'ok') throw new Error(JSON.stringify(result));
  return result;
}
async function request(host: Host, program: string): Promise<ExecuteArgs> {
  return {
    base: (await state(host)).base,
    operationId: randomUUID(),
    description: '专栏业务事实',
    program,
    intent: 'apply' as const,
  };
}
async function execute(host: Host, args: ExecuteArgs, signal?: AbortSignal) {
  return ModelingExecuteResponseSchema.parse(
    await host.port.call('execute', args, signal),
  );
}
function requireValue<T>(value: T | undefined | null, label: string): T {
  if (value == null) throw new Error(`Missing ${label}`);
  return value;
}
function entityId(doc: DomainModelDocument, label: string, context?: string) {
  return requireValue(
    doc.entities.find(
      (e) =>
        e.label === label &&
        (!context || (e.category !== 'context' && e.contextRef === context)),
    ),
    label,
  ).id;
}
function approval(host: Host) {
  return {
    ...requireValue(host.proposal(), 'approval proposal'),
    approver: 'reviewer',
    approved: true,
  };
}
async function apply(host: Host, program: string, label: string) {
  const result = await execute(host, await request(host, program));
  const done =
    result.status === 'needs_approval'
      ? await host.decide(approval(host))
      : result;
  if (done.status !== 'committed')
    throw new Error(`${label}: ${JSON.stringify(done)}\n${program}`);
  return done;
}
async function inspect(host: Host, args: Query) {
  const result = ModelingInspectResponseSchema.parse(
    await host.port.call('inspect', args),
  );
  if (result.status !== 'ok') throw new Error(JSON.stringify(result));
  return result.data;
}
async function refOf(
  host: Host,
  title: string,
  target: ModelingRef['kind'] | 'composition' = 'composition',
) {
  const page = await inspect(host, { view: 'search', query: title, limit: 30 });
  if (page.view !== 'search') throw new Error(JSON.stringify(page));
  const matches = page.items.filter(
    (item) =>
      item.title === title &&
      (target === 'composition'
        ? item.ref.kind === 'story' && item.composition
        : item.ref.kind === target && !item.composition),
  );
  expect(matches, title).toHaveLength(1);
  return requireValue(matches[0], title).ref;
}
async function rehearsal(
  host: Host,
  ref: ModelingRef,
  changes?: Change[],
): Promise<Report> {
  if (ref.kind !== 'story' && ref.kind !== 'step') throw new Error(ref.kind);
  const args = {
    base: (await state(host)).base,
    ref: { kind: ref.kind, id: ref.id },
    ...(changes ? { mode: 'what_if', changes } : { mode: 'replay' }),
  } as Rehearsal;
  const report = ModelingRehearseResponseSchema.parse(
    await host.port.call('rehearse', args),
  );
  if (report.status !== 'ok') throw new Error(JSON.stringify(report));
  return report;
}
function complete(report: Report, atLeast: number, title: string) {
  expect({ passed: report.passed, gaps: report.gaps }, title).toEqual({
    passed: true,
    gaps: [],
  });
  expect(report.totalCount, title).toBeGreaterThanOrEqual(atLeast);
  expect(report.compiledCount, title).toBe(report.totalCount);
}
const sameRef = (a: ModelingRef, b: ModelingRef) =>
  a.kind === b.kind && a.id === b.id;
function matchSource(report: Report, field: string, value: unknown) {
  const matches = report.sources.filter((source) => source.field === field);
  expect(matches, field).toContainEqual(expect.objectContaining({ value }));
  return requireValue(
    matches.find((item) => equalJsonData(item.value, value)),
    field,
  ).ref;
}
function checkValue(
  report: Report,
  ref: ModelingRef,
  field: string,
  value: unknown,
) {
  const deadline = field === 'expired_at';
  expect(report.sources, field).toContainEqual({
    ref,
    field: `values.${field}`,
    fieldLabel: deadline
      ? '截止时间'
      : field.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase()),
    valueType: deadline
      ? 'timestamp'
      : typeof value === 'boolean'
        ? 'bool'
        : typeof value === 'string'
          ? 'string'
          : 'money',
    value,
    provenance: 'simulation',
  });
}
function statusOf(report: Report, ref: ModelingRef) {
  return report.sources.find(
    (source) => sameRef(source.ref, ref) && source.field === 'status',
  )?.value;
}
const royaltyFields = [
  'revenue',
  'earned',
  'offset',
  'payable',
  'carry',
] as const;
function royalty(
  report: Report,
  row: Record<(typeof royaltyFields)[number], number>,
) {
  const settlement = matchSource(report, 'values.payable', p.cny(row.payable));
  for (const field of royaltyFields)
    checkValue(report, settlement, field, p.cny(row[field]));
}
function shift(time: string, seconds: number) {
  return new Date(Date.parse(time) + seconds * 1000).toISOString();
}
function askVariant(
  ref: StepRef,
  field: string,
  value: Extract<Change, { kind: 'input' }>['value'],
): Change {
  return { kind: 'input', ref, field, value };
}
async function stepOf(
  host: Host,
  flow: ModelingRef,
  id: string,
  contains?: string,
): Promise<StepRef> {
  const rows = [];
  let cursor: string | undefined;
  do {
    const page = await inspect(host, {
      view: 'outline',
      ref: flow,
      depth: 2,
      limit: 30,
      ...(cursor && { cursor }),
    });
    if (page.view !== 'outline') throw new Error(JSON.stringify(page));
    rows.push(
      ...page.items.filter(
        (item) =>
          item.ref.kind === 'step' &&
          item.title.endsWith(`#${id}`) &&
          (!contains || item.title.includes(contains)),
      ),
    );
    cursor = page.nextCursor;
  } while (cursor);
  expect(rows, id).toHaveLength(1);
  return { kind: 'step', id: requireValue(rows[0], id).ref.id };
}

let column: Awaited<ReturnType<typeof workspace>>;
let data: Map<string, { ref: ModelingRef; report: Report }>;
let beforeReceipt: Report;
let beforeTerms: Report;
let beforeRemittance: Report;
let refundBeforeCompensation: Report;
let withoutGrant: ModelingExecuteResponse;
let ambiguous: ModelingExecuteResponse;
let postCommitOperation: Extract<
  ModelingExecuteResponse,
  { status: 'committed' }
>;
let buildFailure: unknown;
beforeAll(async () => {
  try {
    column = await workspace();
    const host = await column.open();
    const applyAll = async (entries: [string, string][]) => {
      for (const [label, program] of entries)
        postCommitOperation = await apply(host, program, label);
    };
    await applyAll([
      ['identities', p.identityProgram],
      ['purchase definitions', p.saleDefinitions],
      ['purchase guards and wallet derivation', rulePrograms.saleRules],
      ['only the mobile order disclosed', p.mobileOrderProgram],
    ]);
    beforeReceipt = await rehearsal(host, await refOf(host, 'mobile_purchase'));
    await applyAll([
      ['actual mobile receipt and access', p.mobileOpeningProgram],
      ['top-up', p.topupProgram],
      ['wallet', p.walletProgram],
      ['pitch roles and negotiation channel', p.pitchDefinitions],
      ['pitch', p.pitchProgram],
    ]);
    beforeTerms = await rehearsal(
      host,
      await refOf(host, p.pitchStory, 'story'),
    );
    const unsigned = await readWorkspaceSnapshot(column.root);
    expect(unsigned.document.entities.map(({ label }) => label)).not.toContain(
      p.articleDefs.termsDef,
    );
    await applyAll([['editorial definitions', p.editorialDefinitions]]);
    const restricted = await column.open({ grants: [] });
    withoutGrant = await execute(
      restricted,
      await request(restricted, p.delegation),
    );
    restricted.close();
    if (x.pitch.representation.editorActsForPlatform) {
      const { document } = await readWorkspaceSnapshot(column.root);
      column.grant.grants = [
        {
          representative: entityId(document, x.editor),
          principal: entityId(document, x.platform),
          role: entityId(
            document,
            p.commissioning,
            entityId(document, p.editorial),
          ),
        },
      ];
    }
    // Two identities with the same label, in distinct domain contexts.
    const probe = await workspace();
    const ph = await probe.open();
    await apply(
      ph,
      `const one = Context("一号领域",{kind:"domain"})\nPerson(${JSON.stringify(x.editor)},{domain:one})\nconst two = Context("二号领域",{kind:"domain"})\nPerson(${JSON.stringify(x.editor)},{domain:two})`,
      'ambiguous identities',
    );
    ambiguous = await execute(
      ph,
      await request(
        ph,
        `Change(FindParty(${JSON.stringify(x.editor)}),{label:"不可猜测"})`,
      ),
    );
    ph.close();
    await applyAll([
      ['advance and weekly rules', rulePrograms.advanceAndWeeklyRules],
      ['delegation', p.delegation],
      ['agreement', p.agreementProgram],
      ['weekly', p.weekProgram],
      ['royalty definitions', p.royaltyDefinitions],
      ['remittance guard', rulePrograms.remittanceRules],
      ['two receipts', p.royaltyProgram(false)],
      ['one receipt', p.royaltyProgram(true)],
    ]);
    beforeRemittance = await rehearsal(host, await refOf(host, 'two_receipts'));
    await applyAll([
      ['actual remittance', p.remittanceProgram],
      ['interruption definitions', p.interruptionDefinitions],
      ['refund definitions', p.refundDefinitions],
      [
        'interruption and refund rules',
        rulePrograms.interruptionAndRefundRules,
      ],
      ['alternative purchase', p.alternativeProgram],
      ['interruption claim', p.interruptionProgram],
      ['refund and eligibility', p.refundProgram],
    ]);
    refundBeforeCompensation = await rehearsal(
      host,
      await refOf(host, 'refund_and_eligibility'),
    );
    await applyAll([
      ['compensation definitions', p.compensationDefinitions],
      ['compensation guard', rulePrograms.compensationRules],
      ['compensation after refund', p.compensationProgram],
      ...p.auditDefinitions.map((program, index): [string, string] => [
        `obligation audit definition ${index}`,
        program,
      ]),
      ...rulePrograms.auditRules.map((program, index): [string, string] => [
        `obligation audit rules ${index}`,
        program,
      ]),
    ]);
    for (const obligation of p.obligations)
      await apply(host, p.auditProgram(obligation), `audit ${obligation}`);
    host.close();
    const read = await column.open({ mode: 'R' });
    data = new Map();
    for (const { key } of expected.compositions) {
      const ref = await refOf(read, key);
      data.set(key, { ref, report: await rehearsal(read, ref) });
    }
    read.close();
  } catch (error) {
    buildFailure = error;
  }
}, 35_000);

const signingFixture = `const d = Context("采购主体", {kind:"domain"})
const c = Context("采购合同", {kind:"contract"})
const buyer = Role(c,"采购方",{kind:"party"})
const seller = Role(c,"供应方",{kind:"party"})
Assign(Party("公司甲",{domain:d}),buyer)
Assign(Party("公司乙",{domain:d}),seller)
Contract(c,"采购协议",{buyer:buyer,seller:seller,subject:Product("货物",{domain:d})})`;
it('saves a high-impact assumption directly and keeps it pending, including after reopen', async () => {
  const purchase = await workspace();
  const setup = await purchase.open();
  await apply(setup, signingFixture, 'procurement definition');
  const newFields =
    'DeclareFields(FindEvidence(FindContext("采购合同"),"采购协议"),{quantity:Integer(),totalMinorUnits:Integer()})';
  const probe = await purchase.open({ task: 'duplicate-field-probe' });
  expect(await execute(setup, await request(setup, newFields))).toMatchObject({
    status: 'committed',
  });
  expect(await execute(probe, await request(probe, newFields))).toMatchObject({
    status: 'invalid',
    diagnostics: [{ code: 'field.duplicate' }],
  });
  probe.close();
  setup.close();
  const { document, sourceDigest } = await readWorkspaceSnapshot(purchase.root);
  document.stories.push({
    type: 'story',
    id: 'signed-purchase',
    kind: 'primary',
    title: '签署采购协议',
    contextRef: entityId(document, '采购合同'),
    inputs: {},
    scenes: [
      {
        id: 'main',
        title: '签署采购协议',
        steps: [
          {
            kind: 'operation',
            operation: { action: 'create' },
            id: 'signed',
            sequence: 1,
            actorRef: entityId(document, '采购方'),
            targetActorRef: entityId(document, '供应方'),
            objectRef: entityId(document, '采购协议'),
            activity: '签署',
            asOf: '2026-03-31T10:00:00Z',
            basedOn: [],
            values: { quantity: 1, total_minor_units: 100 },
          },
        ],
      },
    ],
  });
  await saveWorkspace(purchase.root, document, sourceDigest);
  const host = await purchase.open();
  const supporting = `const c = FindContext("采购合同")
const contract = FindEvidence(c,"采购协议")
SupportingEvidence(contract,"采购询价原件",{issuer:FindRole(c,"采购方"),reference:Text()})`;
  await apply(
    host,
    supporting,
    'retain a supporting original separate from fulfillment',
  );
  const before = await readWorkspaceSnapshot(purchase.root);
  const original = entityId(before.document, '采购询价原件');
  expect(
    before.document.entities.find(({ id }) => id === original),
  ).toMatchObject({
    kind: 'other_evidence',
    attributes: expect.arrayContaining([
      {
        name: 'created_at',
        timeRole: 'occurrence',
        label: expect.any(String),
        meaning: expect.any(String),
        valueType: 'timestamp',
        required: true,
        keyData: true,
        source: { kind: 'fact' },
      },
    ]),
  });
  expect(before.document.relationships).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        kind: 'references',
        sourceRef: entityId(before.document, '采购协议'),
        targetRef: original,
      }),
    ]),
  );
  const story = requireValue(before.document.stories[0], 'signed story');
  const program = `Assume(Step(FindStory("签署采购协议"),"signed"),{impact:"high",category:"pricing_and_derivation",summary:"现付不计折扣",rationale:"折扣条件尚待确认。",currentChoice:"不计折扣",alternatives:[{id:"discount",label:"计入折扣",businessEffect:"结算金额减少。"}]})`;
  const limited = await purchase.open({
    mode: 'A',
    targets: [{ id: story.id, fields: ['steps'] }],
  });
  expect(await execute(limited, await request(limited, program))).toMatchObject(
    { status: 'denied', reason: 'scope.denied' },
  );
  limited.close();
  expect(
    await execute(
      host,
      await request(
        host,
        program.replace('{impact:', '{status:"user_confirmed",impact:'),
      ),
    ),
  ).toMatchObject({
    status: 'invalid',
    diagnostics: [{ code: 'field.unknown' }],
  });
  const applyArgs = await request(host, program);
  const granted = await execute(host, applyArgs);
  if (granted.status !== 'committed') throw new Error(JSON.stringify(granted));
  const saved = await readWorkspaceSnapshot(purchase.root);
  expect(saved.document.assumptions).toMatchObject([
    {
      status: 'ai_assumed',
      summary: '现付不计折扣',
      targetRefs: [{ storyId: story.id, stepId: 'signed' }],
    },
  ]);
  expect(saved.document.stories).toEqual(before.document.stories);
  const read = await purchase.open({ mode: 'R' });
  expect((await state(read)).data.pending).toMatchObject([
    { ref: { kind: 'assumption' }, title: '现付不计折扣' },
  ]);
  read.close();
  const review = await purchase.open();
  expect(
    ModelingReviewResponseSchema.parse(
      await review.port.call('review', { view: 'pending' }),
    ),
  ).toMatchObject({
    status: 'ok',
    data: { items: [{ ref: { kind: 'assumption' }, title: '现付不计折扣' }] },
  });
  review.close();
  expect(
    await execute(
      host,
      await request(host, 'Remove(FindStory("签署采购协议"))'),
    ),
  ).toMatchObject({ status: 'invalid' });
  expect((await readWorkspaceSnapshot(purchase.root)).sourceDigest).toBe(
    saved.sourceDigest,
  );
  expect(await host.undo(granted.checkpoint, granted.base)).toMatchObject({
    status: 'committed',
  });
  expect((await readWorkspaceSnapshot(purchase.root)).document).toEqual(
    before.document,
  );
  const disputeHost = await purchase.open({ task: 'dispute' });
  const dispute = `const step = Step(FindStory("签署采购协议"),"signed")
Dispute(step,{title:"采购账款争议",challengerRole:"采购方",claim:"应计折扣",field:"totalMinorUnits",evidence:[{step:step,evidenceLabel:"采购协议",field:"totalMinorUnits",explanation:"核对原始条款"}],verdict:"折扣待核对"})`;
  expect(
    await execute(
      disputeHost,
      await request(
        disputeHost,
        dispute.replace('explanation:', 'proofValue:999,explanation:'),
      ),
    ),
  ).toMatchObject({
    status: 'invalid',
    diagnostics: [{ code: 'field.unknown' }],
  });
  await apply(
    disputeHost,
    dispute,
    'pending dispute with existing signed evidence',
  );
  disputeHost.close();
  const reviewSnapshot = await readWorkspaceSnapshot(purchase.root);
  expect(reviewSnapshot.document.disputes).toMatchObject([
    {
      status: 'pending_review',
      fieldTarget: {
        targetStepRef: { storyId: story.id, stepId: 'signed' },
        fieldName: 'total_minor_units',
      },
    },
  ]);
  expect(
    reviewSnapshot.document.disputes?.[0]?.evidenceChain[0],
  ).not.toHaveProperty('proofValue');
  host.close();
});

it('requires approval to change a rule used by a confirmed decision and refuses deletion of its referenced definition', async () => {
  const purchase = await workspace();
  const host = await purchase.open();
  await apply(host, p.identityProgram, 'purchase identities');
  await apply(host, p.saleDefinitions, 'purchase definitions');
  await apply(host, rulePrograms.saleRules, 'purchase rules');
  await apply(host, p.mobileOrderProgram, 'purchase order');
  await apply(host, p.mobileOpeningProgram, 'purchase opening');
  const valid = await rehearsal(host, await refOf(host, 'mobile_purchase'));
  complete(valid, 6, 'before rule change');
  const opened = `const c = FindContext(${JSON.stringify(p.sales)})\nconst opened = FindEvidence(c,${JSON.stringify(p.saleDefs.openedDef)})`;
  const original = await readWorkspaceSnapshot(purchase.root);
  const rule = requireValue(
    original.document.rules.find(({ label }) => label === '开通期限和账号匹配'),
    'opening guard',
  );
  const story = requireValue(
    original.document.stories.find(({ scenes }) =>
      scenes.some(({ steps }) => steps.some(({ id }) => id === 'opened')),
    ),
    'opening story',
  );
  original.document.assumptions = [
    {
      type: 'assumption',
      id: 'opening-deadline',
      impact: 'high',
      category: 'deadline_and_breach',
      status: 'user_confirmed',
      summary: '开通期限和账号匹配',
      rationale: '业务方已核对开通期限。',
      currentChoice: '沿用原单时限',
      alternatives: [
        {
          id: 'extension',
          label: '延长时限',
          businessEffect: '延后开通截止。',
        },
      ],
      targetRefs: [{ storyId: story.id, stepId: 'opened', ruleIds: [rule.id] }],
    },
  ];
  await saveWorkspace(purchase.root, original.document, original.sourceDigest);
  const before = await readWorkspaceSnapshot(purchase.root);
  expect(
    await execute(host, await request(host, `${opened}\nRemove(opened)`)),
  ).toMatchObject({
    status: 'invalid',
    diagnostics: [{ code: 'entity.referenced' }],
  });
  const change = `${opened}\nChangeRule(FindRule(c,"开通期限和账号匹配"), LessThan(Clock(), opened.confirmedAt))`;
  expect(await execute(host, await request(host, change))).toMatchObject({
    status: 'needs_approval',
    impact: expect.arrayContaining([
      {
        ref: { kind: 'rule', id: expect.any(String) },
        summary: '修改 · 开通期限和账号匹配',
      },
    ]),
  });
  expect((await readWorkspaceSnapshot(purchase.root)).sourceDigest).toBe(
    before.sourceDigest,
  );
  const granted = await host.decide(approval(host));
  if (granted.status !== 'committed') throw new Error(JSON.stringify(granted));
  const changed = await rehearsal(host, await refOf(host, 'mobile_purchase'));
  expect(changed.compiledCount).toBeLessThan(valid.compiledCount);
  expect(changed.gaps).not.toHaveLength(0);
  const saved = await readWorkspaceSnapshot(purchase.root);
  expect(saved.document.rules.map(({ id }) => id)).toEqual(
    before.document.rules.map(({ id }) => id),
  );
  host.close();
});

it('revokes only the approved representative and removes only the located relationship', async () => {
  const draft = await workspace();
  const host = await draft.open();
  await apply(
    host,
    `${signingFixture}\nPerson("代表乙",{domain:d})`,
    'procurement and agent',
  );
  await apply(host, p.identityProgram, 'column identities');
  await apply(
    host,
    p.pitchDefinitions,
    'two channel definitions and reference',
  );
  const { document } = await readWorkspaceSnapshot(draft.root);
  const authority = {
    representative: entityId(document, '代表乙'),
    principal: entityId(document, '公司乙'),
    role: entityId(document, '供应方', entityId(document, '采购合同')),
  };
  draft.grant.grants = [authority];
  const args =
    'FindParty("代表乙"),FindParty("公司乙"),FindRole(FindContext("采购合同"),"供应方")';
  await apply(host, `Represent(${args})`, 'trusted representation grant');
  const authorization = {
    representativeRef: authority.representative,
    principalRef: authority.principal,
    roleRef: authority.role,
  };
  const before = await readWorkspaceSnapshot(draft.root);
  expect(checkRepresentation(before.document, authorization).authorized).toBe(
    true,
  );
  const revokeAndUnlink = `RevokeRepresentation(${args})
const c = FindContext(${JSON.stringify(p.pitchContext)})
Remove(FindLink("references", FindEvidence(c,"合审评议"), FindEvidence(c,"试写投稿")))`;
  expect(
    await execute(host, await request(host, revokeAndUnlink)),
  ).toMatchObject({ status: 'needs_approval' });
  expect((await readWorkspaceSnapshot(draft.root)).sourceDigest).toBe(
    before.sourceDigest,
  );
  expect(await host.decide(approval(host))).toMatchObject({
    status: 'committed',
  });
  const after = await readWorkspaceSnapshot(draft.root);
  expect(checkRepresentation(after.document, authorization).authorized).toBe(
    false,
  );
  expect(after.document.entities).toEqual(before.document.entities);
  expect(after.document.relationships).toEqual(
    before.document.relationships.flatMap((edge) => {
      if (
        edge.sourceRef === entityId(document, '合审评议') &&
        edge.targetRef === entityId(document, '试写投稿')
      )
        return [];
      if (
        edge.sourceRef === authority.principal &&
        edge.targetRef === authority.role
      ) {
        const assignment = { ...edge };
        delete assignment.representativeRefs;
        return [assignment];
      }
      return [edge];
    }),
  );
  host.close();
});

function flow(key: string) {
  if (buildFailure) throw buildFailure;
  return requireValue(data.get(key), key);
}

it('C01 computes two deadlines and cannot open without an in-window payment', async () => {
  const { report } = flow('mobile_purchase');
  complete(report, 6, 'mobile_purchase');
  complete(beforeReceipt, 2, 'only the order has been disclosed');
  expect(beforeReceipt.totalCount).toBe(2);
  expect(beforeReceipt.sources.map(({ field }) => field)).not.toContain(
    'values.received_amount',
  );
  const host = await column.open({ mode: 'R' });
  const ref = await refOf(host, 'mobile_purchase');
  const saved = await rehearsal(host, ref);
  const order = await stepOf(host, ref, 'order');
  const access = await stepOf(host, ref, 'access');
  const stamp = (ref: ModelingRef) =>
    saved.sources.find(
      (v) => sameRef(v.ref, ref) && v.field === 'values.expired_at',
    )?.value;
  checkValue(saved, order, 'order_number', x.sales.A.order);
  expect(Date.parse(String(stamp(order)))).toBe(
    Date.parse(expected.paymentDeadlineA),
  );
  expect(Date.parse(String(stamp(access)))).toBe(
    Date.parse(expected.accessDeadlineA),
  );
  const payment = await stepOf(host, ref, 'payment');
  const receipt = await stepOf(host, ref, 'receipt');
  const opened = await stepOf(host, ref, 'opened');
  checkValue(saved, opened, 'account', x.sales.A.account);
  const old = await workspaceFingerprint(column.root);
  const missing = await rehearsal(host, ref, [
    { kind: 'missing_evidence', ref: receipt },
  ]);
  expect(missing.passed).toBe(false);
  expect(missing.gaps).toContainEqual(
    expect.objectContaining({ code: 'missing_evidence', ref: receipt }),
  );
  expect(statusOf(missing, opened)).not.toBe(201);
  for (const seconds of [-1, 0, 1]) {
    const timed = await rehearsal(host, payment, [
      {
        kind: 'time',
        ref: payment,
        asOf: shift(expected.paymentDeadlineA, seconds),
      },
    ]);
    expect(timed.passed, `payment deadline ${seconds}`).toBe(seconds <= 0);
  }
  const late = await rehearsal(host, ref, [
    { kind: 'time', ref: payment, asOf: shift(expected.paymentDeadlineA, 1) },
  ]);
  expect(late.passed).toBe(false);
  expect(statusOf(late, opened)).not.toBe(201);
  const wrongAccount = await rehearsal(host, ref, [
    askVariant(opened, 'account', x.sales.B.account),
  ]);
  expect(wrongAccount.passed).toBe(false);
  expect(await workspaceFingerprint(column.root)).toBe(old);
  expect(await rehearsal(host, ref)).toEqual(saved);
  host.close();
});

it('C02 uses the distinct balance debit, not the recharge or the mobile order', async () => {
  const { report } = flow('wallet_purchase');
  complete(report, 10, 'wallet_purchase');
  matchSource(report, 'values.order_number', x.sales.B.order);
  matchSource(report, 'values.amount', p.cny(x.sales.B.priorTopUp));
  matchSource(report, 'values.debited', p.cny(x.sales.B.received));
  const host = await column.open({ mode: 'R' });
  const ref = await refOf(host, 'wallet_purchase');
  const receipt = await stepOf(host, ref, 'receipt');
  const variant = await rehearsal(host, ref, [
    { kind: 'missing_evidence', ref: receipt },
  ]);
  expect(variant.passed).toBe(false);
  expect(variant.sources.map(({ field }) => field)).not.toContain(
    'values.debited',
  );
  host.close();
});

it('C03 distinguishes the returned draft, accepted resubmission, signed terms and delegated authority', async () => {
  flow('editorial_week');
  complete(beforeTerms, 4, 'pitch without signed terms');
  matchSource(beforeTerms, 'values.decision', x.pitch.first.decision);
  matchSource(beforeTerms, 'values.count', x.pitch.second.total);
  matchSource(beforeTerms, 'values.revised', x.pitch.second.outlineRevised);
  matchSource(beforeTerms, 'values.decision', x.pitch.second.decision);
  expect(beforeTerms.sources.map(({ field }) => field)).not.toContain(
    'values.royalty_rate',
  );
  expect(withoutGrant).toMatchObject({
    status: 'needs_facts',
    committed: false,
  });
  expect(ambiguous).toMatchObject({ status: 'needs_facts', committed: false });
  const { document } = await readWorkspaceSnapshot(column.root);
  const authorization = {
    principalRef: entityId(document, x.platform),
    representativeRef: entityId(document, x.editor),
    roleRef: entityId(
      document,
      p.commissioning,
      entityId(document, p.editorial),
    ),
  };
  expect(checkRepresentation(document, authorization).authorized).toBe(true);
  expect(
    checkRepresentation(document, {
      ...authorization,
      representativeRef: entityId(document, x.author),
    }).authorized,
  ).toBe(false);
  expect(
    checkRepresentation(document, {
      ...authorization,
      roleRef: entityId(
        document,
        p.commissioning,
        entityId(document, p.pitchContext),
      ),
    }).authorized,
  ).toBe(false);
  const host = await column.open({ mode: 'R' });
  const ref = await refOf(host, p.agreementStory, 'story');
  const report = await rehearsal(host, ref);
  complete(report, 5, 'agreement');
  matchSource(report, 'values.royalty_rate', x.agreement.royaltyBasisPoints);
  matchSource(report, 'values.remaining', p.cny(x.agreement.advancePaid));
  host.close();
});

it('C04 counts the received fourth manuscript against the approved goals only', async () => {
  const { report } = flow('editorial_week');
  complete(report, 15, 'editorial_week');
  matchSource(report, 'values.reserve', x.publishing.reserveAtLaunch);
  matchSource(report, 'values.decision', x.weeklyReview.initialDecision);
  matchSource(report, 'values.article', expected.weeklyCompleted[0]);
  const check = matchSource(report, 'values.fourth_complete', true);
  checkValue(report, check, 'outline_complete', false);
  const host = await column.open({ mode: 'R' });
  const ref = await refOf(host, 'editorial_week');
  const approved = await stepOf(host, ref, 'approved');
  const variant = await rehearsal(host, ref, [
    askVariant(approved, 'decision', x.weeklyReview.initialDecision),
  ]);
  expect(variant.passed).toBe(false);
  expect(variant.sources.map(({ field }) => field)).not.toContain(
    'values.fourth_complete',
  );
  host.close();
});

it('keeps the earliest original navigable in a long compensation replay', async () => {
  const host = await column.open({ mode: 'R' });
  const ref = await refOf(host, 'compensation_after_refund');
  const last = await host.locate(
    await stepOf(host, ref, 'compensation'),
    (await state(host)).base,
  );
  host.close();
  if (last?.kind !== 'step') throw Error('Missing compensation');
  let firstNotified: string | undefined;
  const editor = await openEditor(column.root, { readOnly: true });
  const taskId = randomUUID();
  try {
    const task = await openModelingWorkbench(editor, {
      taskId,
      selection: { flowId: last.flowId },
      authorize: () => ({
        ...column.grant,
        task: taskId,
        mode: 'R',
        createContexts: false,
        expires: Number.MAX_SAFE_INTEGER,
      }),
      notify(event) {
        if (event.kind === 'source.resolved')
          firstNotified ??= event.sources.find(
            (source) => source.jump && source.location?.kind === 'step',
          )?.ref.id;
      },
    });
    try {
      await task.run(randomUUID(), { kind: 'replay' });
      const event = task
        .snapshot()
        .events.find((e) => e.kind === 'source.resolved');
      if (!event) throw Error('Missing original evidence');
      const first = event.sources.find(
        (s) => s.jump && s.location?.kind === 'step',
      );
      if (!first) throw Error('Missing step source');
      expect(first.ref.id).toBe(firstNotified);
      expect(await task.locate(event.base, first.ref, first.field)).toEqual(
        first.location,
      );
      expect(
        await task.locate(event.base, first.ref, 'unreported'),
      ).toBeUndefined();
    } finally {
      await task.close();
    }
  } finally {
    await editor.close();
  }
});

it('rehearses only up to the selected settlement even after actual remittance, leaving the bank advice intact', async () => {
  const host = await column.open({ mode: 'R' });
  const ref = await refOf(host, 'two_receipts');
  const base = (await state(host)).base;
  const settlement = await host.locate(
    await stepOf(host, ref, 'settlement'),
    base,
  );
  const second = await host.locate(
    await stepOf(host, ref, 'receipt', 'wallet'),
    base,
  );
  host.close();
  if (settlement?.kind !== 'step' || second?.kind !== 'step')
    throw Error('Missing settlement or receipt');
  const before = await workspaceFingerprint(column.root);
  const editor = await openEditor(column.root, { readOnly: true });
  const taskId = randomUUID();
  try {
    const task = await openModelingWorkbench(editor, {
      taskId,
      selection: { flowId: settlement.flowId, stepRef: settlement.stepRef },
      authorize: () => ({
        subject: 'reviewer',
        client: taskId,
        task: taskId,
        mode: 'R',
        contexts: 'all',
        createContexts: false,
        expires: Number.MAX_SAFE_INTEGER,
      }),
      notify(event) {
        if (event.kind === 'task.blocked') throw Error(JSON.stringify(event));
      },
    });
    try {
      await task.run(randomUUID(), { kind: 'what_if', omit: [second.stepRef] });
      expect(
        task
          .snapshot()
          .events.find((event) => event.kind === 'rehearsal.finished'),
      ).toMatchObject({
        mode: 'what_if',
        passed: true,
        gaps: [],
        differences: expect.arrayContaining([
          expect.objectContaining({
            field: 'values.payable',
            before: p.cny(840),
            after: p.cny(0),
          }),
          expect.objectContaining({ field: 'values.carry', after: p.cny(330) }),
        ]),
      });
      await task.run(randomUUID(), { kind: 'replay', wholeFlow: true });
      expect(
        task
          .snapshot()
          .events.findLast((event) => event.kind === 'rehearsal.finished'),
      ).toMatchObject({ mode: 'replay', passed: true, gaps: [] });
      expect(
        task
          .snapshot()
          .events.flatMap((event) =>
            event.kind === 'source.resolved' ? event.sources : [],
          ),
      ).toContainEqual(
        expect.objectContaining({
          field: 'values.reference',
          value: x.remittance.reference,
        }),
      );
    } finally {
      await task.close();
    }
  } finally {
    await editor.close();
  }
  expect(await workspaceFingerprint(column.root)).toBe(before);
});

it('C05 recomputes one/two/changed receipts and rejects duplicate, wrong course and wrong currency', async () => {
  const two = flow('two_receipts').report;
  const one = flow('one_receipt').report;
  complete(beforeRemittance, 14, 'before the bank advice is disclosed');
  complete(two, 15, 'two_receipts');
  complete(one, 10, 'one_receipt');
  royalty(beforeRemittance, expected.royalty[0]);
  royalty(two, expected.royalty[0]);
  royalty(one, expected.royalty[1]);
  expect(beforeRemittance.sources.map(({ field }) => field)).not.toContain(
    'values.reference',
  );
  expect(one.sources.map(({ field }) => field)).not.toContain(
    'values.reference',
  );
  matchSource(two, 'values.reference', x.remittance.reference);
  const host = await column.open({ mode: 'R' });
  const ref = await refOf(host, 'two_receipts');
  const settlement = await stepOf(host, ref, 'settlement');
  const baseline = await rehearsal(host, settlement);
  matchSource(baseline, 'values.order_number', x.sales.B.order);
  // The unbound root alone would read A twice. It is not interchangeable
  // with the persisted composition that overrides the wallet occurrence.
  const standalone = await rehearsal(
    host,
    await refOf(host, p.royaltyStory, 'story'),
  );
  expect(standalone.passed).toBe(false);
  expect(standalone.sources.map(({ field }) => field)).not.toContain(
    'values.payable',
  );
  const receipts = baseline.sources.filter(
    ({ field, value }) =>
      field === 'values.received_amount' &&
      equalJsonData(value, p.cny(x.sales.B.received)),
  );
  expect(receipts).toHaveLength(2);
  const b = await stepOf(host, ref, 'receipt', 'wallet');
  checkValue(baseline, b, 'transaction', x.sales.B.transaction);
  const debit = await stepOf(host, ref, 'payment', 'wallet');
  const changed = await rehearsal(host, settlement, [
    askVariant(b, 'received_amount', p.cny(2900)),
  ]);
  complete(changed, 14, 'repriced receipt');
  royalty(changed, {
    revenue: 6800,
    earned: 2040,
    offset: 1500,
    payable: 540,
    carry: 0,
  });
  const absent = await rehearsal(host, settlement, [
    { kind: 'missing_evidence', ref: b },
  ]);
  complete(absent, 13, 'one original remaining');
  royalty(absent, expected.royalty[1]);
  const a = await stepOf(host, ref, 'receipt', 'mobile');
  const empty = await rehearsal(host, settlement, [
    { kind: 'missing_evidence', ref: a },
    { kind: 'missing_evidence', ref: b },
  ]);
  expect(empty.passed).toBe(false);
  expect(empty.sources.some(({ field }) => field === 'values.revenue')).toBe(
    false,
  );
  for (const [label, rejectedStep, guard, changes] of [
    [
      'duplicate',
      settlement,
      '交易唯一',
      [
        askVariant(b, 'transaction', x.sales.A.transaction),
        askVariant(debit, 'transaction', x.sales.A.transaction),
      ],
    ],
    [
      'wrong course',
      settlement,
      '同课实收',
      [askVariant(b, 'course', 'other-course')],
    ],
    [
      'cross currency',
      b,
      `${p.saleDefs.receiptDef}·receivedAmount 币种`,
      [askVariant(b, 'received_amount', { currency: 'USD', minorUnits: 3900 })],
    ],
  ] as const) {
    const invalid = await rehearsal(host, settlement, [...changes]);
    expect(invalid.passed, label).toBe(false);
    expect(invalid.sources, label).toContainEqual({
      ref: rejectedStep,
      field: 'rejectedBy',
      value: await refOf(host, guard, 'rule'),
      provenance: 'simulation',
    });
    expect(
      invalid.sources.map(({ field }) => field),
      label,
    ).not.toContain('values.payable');
  }
  host.close();
});

it('C06 traces the interruption, refund and later compensation independently from main settlement', async () => {
  complete(flow('alternative_purchase').report, 6, 'alternative_purchase');
  const interruption = flow('interruption_claim').report;
  complete(interruption, 19, 'interruption_claim');
  complete(
    refundBeforeCompensation,
    27,
    'refund before any author compensation',
  );
  complete(flow('refund_and_eligibility').report, 27, 'refund_and_eligibility');
  complete(
    flow('compensation_after_refund').report,
    28,
    'compensation_after_refund',
  );
  matchSource(interruption, 'values.interrupted', false);
  matchSource(interruption, 'values.interrupted', true);
  matchSource(
    refundBeforeCompensation,
    'values.reference',
    x.alternative.refundReference,
  );
  matchSource(
    flow('compensation_after_refund').report,
    'values.amount',
    p.cny(x.alternative.compensationReceived),
  );
  const host = await column.open({ mode: 'R' });
  const ref = await refOf(host, 'refund_and_eligibility');
  const eligibility = await stepOf(host, ref, 'eligibility');
  const base = await rehearsal(host, ref);
  checkValue(base, eligibility, 'waived', true);
  expect(await stepOf(host, ref, 'opened')).not.toEqual(eligibility);
  expect(
    base.sources.filter(
      ({ field, ref }) =>
        field === 'values.account' && sameRef(ref, eligibility),
    ),
  ).toHaveLength(1);
  for (const item of expected.futureEligibility) {
    const variant = await rehearsal(host, ref, [
      askVariant(eligibility, 'account', item.account),
      askVariant(eligibility, 'course', item.course),
    ]);
    complete(variant, 27, 'eligibility by original account and course');
    checkValue(variant, eligibility, 'waived', item.waived);
  }
  for (const [field, value] of [
    ['cancelled', true],
    ['relisted', false],
  ] as const) {
    const variant = await rehearsal(host, ref, [
      askVariant(eligibility, field, value),
    ]);
    checkValue(variant, eligibility, 'waived', false);
  }
  royalty(
    await rehearsal(host, await refOf(host, 'two_receipts')),
    expected.royalty[0],
  );
  host.close();
});

it('C07 at each deadline plus one minute distinguishes missing confirmation from settlement', async () => {
  flow('two_receipts');
  const host = await column.open({ mode: 'R' });
  const fingerprint = await workspaceFingerprint(column.root);
  const version = (await state(host)).base;
  for (const item of expected.missingConfirmations as {
    obligation: p.Obligation;
    breached: boolean;
    settled: boolean;
  }[]) {
    const key = item.obligation;
    const ref = await refOf(
      host,
      key === 'royalty' ? 'two_receipts' : p.auditTitle(key),
      key === 'royalty' ? 'composition' : 'story',
    );
    const receipt = await stepOf(
      host,
      ref,
      {
        advance: 'advance',
        royalty: 'remittance',
        refund: 'refund',
        compensation: 'compensation',
      }[key],
    );
    const audit = await stepOf(host, ref, 'audit');
    const due = await stepOf(
      host,
      ref,
      {
        advance: 'advance_due',
        royalty: 'settlement',
        refund: 'refund_due',
        compensation: 'compensation_due',
      }[key],
    );
    const baseline = await rehearsal(host, ref);
    complete(baseline, 2, `actual confirmations: ${key}`);
    checkValue(baseline, audit, 'settled', true);
    const variant = await rehearsal(host, ref, [
      { kind: 'missing_evidence', ref: receipt },
      { kind: 'time', ref: audit, asOf: shift(x.obligationDeadlines[key], 60) },
    ]);
    complete(variant, 2, `missing ${key} confirmation`);
    checkValue(variant, audit, 'breached', item.breached);
    checkValue(variant, audit, 'settled', item.settled);
    expect(statusOf(variant, receipt)).not.toBe(201);
    checkValue(variant, due, 'expired_at', x.obligationDeadlines[key]);
    expect(variant.mode === 'what_if' && variant.data.diff).toContainEqual({
      kind: 'removed',
      ref: receipt,
      field: 'evidence',
      before: true,
    });
  }
  expect(await workspaceFingerprint(column.root)).toBe(fingerprint);
  expect((await state(host)).base).toEqual(version);
  host.close();
});

it('C08 opens each actual original after a cache-free read-only reopen', async () => {
  flow('two_receipts');
  const host = await column.open({ mode: 'R' });
  const version = (await state(host)).base;
  const fingerprint = await workspaceFingerprint(column.root);
  const op = {
    view: 'operation',
    ref: { kind: 'operation', id: postCommitOperation.operationId },
  } as const;
  const history = await inspect(host, op);
  const s = p.saleDefs,
    w = p.articleDefs;
  const originals: Record<
    string,
    [
      flow: string,
      authoredStory: string,
      evidence: string,
      field: string,
      value: unknown,
    ]
  > = {
    order_A: [
      'mobile_purchase',
      p.purchaseStory,
      s.billDef,
      'order_number',
      x.sales.A.order,
    ],
    receipt_A: [
      'mobile_purchase',
      p.purchaseStory,
      s.receiptDef,
      'transaction',
      x.sales.A.transaction,
    ],
    access_A: [
      'mobile_purchase',
      p.purchaseStory,
      s.openedDef,
      'account',
      x.sales.A.account,
    ],
    receipt_B: [
      'two_receipts',
      p.purchaseStory,
      s.receiptDef,
      'transaction',
      x.sales.B.transaction,
    ],
    agreement: [
      'two_receipts',
      p.agreementStory,
      w.termsFactDef,
      'royalty_rate',
      x.agreement.royaltyBasisPoints,
    ],
    advance_paid: [
      'two_receipts',
      p.agreementStory,
      w.advanceDef,
      'remaining',
      p.cny(x.agreement.advancePaid),
    ],
    settlement: [
      'two_receipts',
      p.royaltyStory,
      w.royaltyDueDef,
      'payable',
      p.cny(x.remittance.amount),
    ],
    remittance: [
      'two_receipts',
      p.royaltyStory,
      w.remittanceDef,
      'reference',
      x.remittance.reference,
    ],
    order_C: [
      'refund_and_eligibility',
      p.alternativeStory,
      s.billDef,
      'order_number',
      x.alternative.order,
    ],
    refund_C: [
      'refund_and_eligibility',
      p.refundStory,
      s.refundDef,
      'reference',
      x.alternative.refundReference,
    ],
    eligibility_C: [
      'refund_and_eligibility',
      p.refundStory,
      s.eligibilityDef,
      'waived',
      true,
    ],
  };
  let originalReceipt: ModelingRef | undefined;
  for (const { prompt, sources } of expected.questions) {
    for (const key of sources) {
      const [composition, authoredStory, label, field, value] = requireValue(
        originals[key],
        key,
      );
      const flow = await refOf(host, composition);
      const entries = [];
      let cursor: string | undefined;
      do {
        const page = await inspect(host, {
          view: 'sources',
          ref: flow,
          fields: [`values.${field}`],
          limit: 30,
          ...(cursor && { cursor }),
        });
        if (page.view !== 'sources') throw new Error(JSON.stringify(page));
        entries.push(...page.items);
        cursor = page.nextCursor;
      } while (cursor);
      const found = entries.filter(
        (row) => row.origin && equalJsonData(row.value, value),
      );
      // Transaction numbers can also appear on payment instructions. Select the
      // exact original by evidence definition, not the first matching value.
      const definition = await refOf(host, label, 'entity');
      const matches = found.filter(
        (row) => row.origin && sameRef(row.origin.evidence, definition),
      );
      expect(matches, `${prompt}: ${key}`).toHaveLength(1);
      const original = requireValue(matches[0], key);
      expect(original.origin?.flow).toEqual(flow);
      expect(original.origin?.instancePath.length).toBeGreaterThan(0);
      expect(original.origin?.story).toEqual(
        await refOf(host, authoredStory, 'story'),
      );
      if (key === 'receipt_B') {
        originalReceipt = original.ref;
        expect(original.origin?.instancePath).toContain('wallet');
        expect(original.origin?.valueSource.kind).toBe('instance');
      }
      const details = await inspect(host, {
        view: 'sources',
        ref: original.ref,
        fields: [`values.${field}`],
        limit: 30,
      });
      expect(details).toMatchObject({ view: 'sources', items: [original] });
    }
  }
  expect(await workspaceFingerprint(column.root)).toBe(fingerprint);
  expect((await state(host)).base).toEqual(version);
  expect(await inspect(host, op)).toEqual(history);
  expect(originalReceipt).toBeDefined();
  const other = await (await workspace()).open({ mode: 'R' });
  expect(
    await other.port.call('inspect', { view: 'sources', ref: originalReceipt }),
  ).toMatchObject({ status: 'stale' });
  other.close();
  host.close();
});

it('C09 refuses partial changes, stale approval and cross-subject replays; duplicate approval creates one checkpoint', async () => {
  const { root, open, advanceClock } = await workspace();
  const h = await open({ approveEach: true });
  await apply(h, p.identityProgram, 'transaction baseline');
  const original = await workspaceFingerprint(root);
  const base = (await state(h)).base;
  const broken = await execute(
    h,
    await request(
      h,
      `const c = FindContext("课程业务")\nPerson("尚未保存课程",{domain:c})\nFindParty("不存在")`,
    ),
  );
  expect(broken).toMatchObject({ status: 'invalid', committed: false });
  if (broken.status !== 'invalid') throw new Error(JSON.stringify(broken));
  expect(
    await h.port.call('execute', {
      base,
      operationId: randomUUID(),
      description: '局部修正',
      intent: 'apply',
      editId: broken.editId,
      editVersion: broken.editVersion,
      edits: [
        { find: '不存在', replace: x.platform },
        { find: '课程', replace: '专栏' },
      ],
    }),
  ).toMatchObject({
    status: 'invalid',
    editVersion: broken.editVersion,
    diagnostics: [{ matches: 2 }],
  });
  expect(await workspaceFingerprint(root)).toBe(original);
  expect((await state(h)).base).toEqual(base);
  const readonly = await open({ mode: 'R' });
  const rename = `Change(FindParty(${JSON.stringify(x.platform)}),{label:"新平台"})`;
  expect(
    await execute(readonly, await request(readonly, rename)),
  ).toMatchObject({ status: 'denied', committed: false });
  const abort = new AbortController();
  abort.abort();
  const cancelled = await execute(h, await request(h, rename), abort.signal);
  expect(cancelled).toMatchObject({ committed: false });
  expect(await workspaceFingerprint(root)).toBe(original);
  const first = await request(h, rename);
  const secondHost = await open({ approveEach: true });
  const second = await request(
    secondHost,
    rename.replace('新平台', '另一窗口'),
  );
  const [a, b] = await Promise.all([
    execute(h, first),
    execute(secondHost, second),
  ]);
  expect(a.status).toBe('needs_approval');
  expect(b.status).toBe('needs_approval');
  const approve = approval(h);
  const committed = await h.decide(approve);
  expect(committed).toMatchObject({
    status: 'committed',
    base: { revision: base.revision + 1 },
  });
  expect(await h.decide(approve)).toEqual(committed);
  expect((await state(h)).base).toMatchObject({ revision: base.revision + 1 });
  expect(await secondHost.decide(approval(secondHost))).toMatchObject({
    status: 'stale',
  });
  const other = await open({ subject: 'another editor' });
  expect(await execute(other, first)).toMatchObject({ status: 'denied' });
  expect(await execute(secondHost, first)).toEqual(committed);
  const doc = (await readWorkspaceSnapshot(root)).document;
  expect(doc.entities.map(({ label }) => label)).toContain('新平台');
  expect(doc.entities.map(({ label }) => label)).not.toContain('尚未保存课程');
  expect(strictValidateDomainModel(doc).issues).toEqual([]);
  if (committed.status !== 'committed')
    throw new Error(JSON.stringify(committed));
  expect(await h.undo(committed.checkpoint, committed.base)).toMatchObject({
    status: 'committed',
    base: { digest: base.digest },
  });
  expect(await workspaceFingerprint(root)).toBe(original);
  expect(await execute(h, await request(h, rename))).toMatchObject({
    status: 'needs_approval',
  });
  const expired = approval(h);
  advanceClock(31 * 60_000);
  expect(await h.decide(expired)).toMatchObject({
    status: 'denied',
    committed: false,
    reason: 'proposal.expired',
  });
  expect(await workspaceFingerprint(root)).toBe(original);
  for (const host of [h, readonly, secondHost, other]) host.close();
});
