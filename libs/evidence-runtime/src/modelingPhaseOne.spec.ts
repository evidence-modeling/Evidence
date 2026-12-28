import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { expect, it } from 'vitest';
import { compileSource, type CompileScope } from '@evidence/compiler';
import { evaluateRuleOnExample } from '@evidence/cel';
import {
  analyzeTraceability,
  buildFmCheckReport,
  buildKeyDataLedger,
  checkRepresentation,
  strictValidateDomainModel,
} from '@evidence/model-core';
import { createModelSession, type ModelSession } from '@evidence/model-session';
import { readModelDirectory, writeModelDirectory } from '@evidence/model-io';
import {
  createEmptyDomainModel,
  type DomainModelDocument,
} from '@evidence/schema';

const { inputs, expected } = parse(
  await readFile(
    new URL('../tests/modeling/column-case.yaml', import.meta.url),
    'utf8',
  ),
);
const all: CompileScope = { contexts: 'all', createContexts: true };
const authorized: CompileScope = {
  ...all,
  grants: [
    {
      representative: { label: inputs.editor, context: '课程业务' },
      principal: { label: inputs.platform, context: '课程业务' },
      role: { label: '约稿方', context: '课程创作' },
    },
  ],
};
const domain = `const domain = Context("课程业务", {kind:"domain"})
const platform = Party("${inputs.platform}", {domain:domain})
const editor = Person("${inputs.editor}", {domain:domain})
const author = Person("${inputs.author}", {domain:domain})
const writing = Context("课程创作", {kind:"pre_contract"})
const commissioning = Role(writing, "约稿方", {kind:"party"})
const writer = Role(writing, "试写作者", {kind:"party"})`;
const assignments = `Assign(platform, commissioning)
Represent(editor, platform, commissioning)
Assign(author, writer)`;
const pitch = `${domain}\n${assignments}`;
const purchase = `const domain = FindContext("课程业务")
const sales = Context("课程销售", {kind:"contract"})
const buyer = Role(sales, "读者", {kind:"party"})
const seller = Role(sales, "课程销售方", {kind:"party"})
const shop = FindParty("${inputs.platform}")
Assign(shop, seller)
const course = Product("${inputs.course.title}", {domain:domain, price:CNY(${inputs.course.price})})
const sale = Contract(sales,"课程购买",{buyer:buyer,seller:seller,subject:course})
const bill = Request(sale,"购课账单",{issuer:seller,debtor:buyer,amount:MoneyType("CNY"),account:Text()})
Deadline(bill,{after:bill.startedAt,within:Hours(${inputs.deadlines.paymentHours})})
const payment = Confirmation(bill,"读者付款凭证",{issuer:buyer,transaction:Text()})
const paid = Confirmation(payment,"购课付款回执",{issuer:seller,transaction:Text(),receivedAmount:MoneyType("CNY"),receivedAt:Timestamp()})
const access = Request(sale,"课程开通申请",{issuer:buyer,debtor:seller,basedOn:paid})
Deadline(access,{after:paid.receivedAt,within:Minutes(${inputs.deadlines.accessMinutesAfterReceipt})})
const opened = Confirmation(access,"课程开通记录",{issuer:seller,account:Text(),openedAt:Timestamp()})`;
function session() {
  return createModelSession({
    document: createEmptyDomainModel({ description: '原有项目说明' }),
  });
}
function compile(s: ModelSession, source: string, scope = all) {
  return compileSource(source, {
    base: s.version(),
    model: s.getDocument(),
    scope,
  });
}
function planFor(s: ModelSession, source: string, scope = all) {
  const result = compile(s, source, scope);
  if (result.status !== 'ready') throw Error(JSON.stringify(result));
  return result.plan;
}
function apply(s: ModelSession, source: string, scope = all) {
  const result = s.applyPlan(planFor(s, source, scope), scope);
  if (result.status !== 'applied') throw Error(JSON.stringify(result));
  return result.document;
}
function byLabel(doc: DomainModelDocument, label: string) {
  const e = doc.entities.find((e) => e.label === label);
  if (!e) throw Error(`Missing ${label}`);
  return e;
}
async function reopen(doc: DomainModelDocument) {
  const root = await mkdtemp(join(tmpdir(), 'eml-'));
  try {
    await writeModelDirectory(root, doc);
    const { document, issues } = await readModelDirectory(root);
    expect(issues).toEqual([]);
    expect(strictValidateDomainModel(document).issues).toEqual([]);
    expect(document.manifest.description).toBe('原有项目说明');
    return createModelSession({ document });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

it('M1-01–05,12,13: persists only the confirmed delegation and reuses an existing assignment without creating history', async () => {
  const s = session();
  const plan = planFor(s, pitch, authorized);
  expect(s.applyPlan(plan, all)).toMatchObject({
    status: 'invalid',
    diagnostics: [{ origin: { kind: 'eml', line: 9, column: 1 } }],
  });
  expect(s.getDocument().entities).toEqual([]);
  expect(s.canUndo()).toBe(false);
  const reopened = await reopen(apply(s, pitch, authorized));
  const doc = reopened.getDocument();
  const id = (label: string) => byLabel(doc, label).id;
  for (const name of [inputs.platform, inputs.editor, inputs.author])
    expect(byLabel(doc, name)).toMatchObject({
      category: 'participant',
      kind: 'party',
      contextRef: id('课程业务'),
    });
  for (const label of ['约稿方', '试写作者'])
    expect(byLabel(doc, label)).toMatchObject({
      category: 'role',
      kind: 'party',
      contextRef: id('课程创作'),
    });
  expect(doc.relationships).toHaveLength(2);
  expect(doc.relationships).toContainEqual(
    expect.objectContaining({
      kind: 'plays_role',
      sourceRef: id(inputs.author),
      targetRef: id('试写作者'),
    }),
  );
  const permission = {
    principalRef: id(inputs.platform),
    representativeRef: id(inputs.editor),
    roleRef: id('约稿方'),
  };
  expect(checkRepresentation(doc, permission).authorized).toBe(true);
  expect(
    checkRepresentation(doc, {
      ...permission,
      representativeRef: id(inputs.author),
    }).authorized,
  ).toBe(false);
  expect(
    checkRepresentation(doc, { ...permission, roleRef: id('试写作者') })
      .authorized,
  ).toBe(false);
  const existing = `Assign(FindParty("溪桥课堂"), FindRole(FindContext("课程创作"), "约稿方"))`;
  const before = reopened.version();
  expect(() =>
    reopened.dispatch({
      operator: 'delete_entities',
      input: { entityRefs: [id(inputs.editor)], cascade: true },
    }),
  ).toThrow(
    expect.objectContaining({
      code: 'entity.referenced',
      details: expect.arrayContaining([
        expect.stringContaining('representativeRefs'),
      ]),
    }),
  );
  const repeat = planFor(reopened, existing);
  expect(reopened.applyPlan(repeat, all).status).toBe('unchanged');
  expect(reopened.version()).toEqual(before);
  expect(reopened.canUndo()).toBe(false);
  expect(
    compile(reopened, existing, {
      contexts: [id('课程创作')],
      createContexts: false,
    }),
  ).toMatchObject({
    status: 'invalid',
    diagnostics: [{ code: 'participant.notFound' }],
  });
  expect(
    compile(reopened, 'Person("小林", {domain:FindContext("课程业务")})'),
  ).toMatchObject({ status: 'needs_facts' });
});

it('M1-08–10,12: reopens and checks the fixed price, currency, 24-hour payment and 30-minute receipt rules', async () => {
  const s = session();
  apply(s, pitch, authorized);
  const reopened = await reopen(apply(s, purchase));
  const doc = reopened.getDocument();
  expect(buildFmCheckReport({ model: doc }).report).toMatchObject({
    valid: true,
    errors: [],
  });
  const id = (label: string) => byLabel(doc, label).id;
  expect(byLabel(doc, '课程购买')).toMatchObject({
    kind: 'contract',
    roleRefs: [id('读者'), id('课程销售方')],
  });
  expect(byLabel(doc, '课程销售')).toMatchObject({
    rootRefs: [id('课程购买')],
  });
  expect(byLabel(doc, inputs.course.title)).toMatchObject({
    kind: 'thing',
    contextRef: id('课程业务'),
  });
  for (const [name, actor] of [
    ['购课账单', '课程销售方'],
    ['读者付款凭证', '读者'],
    ['购课付款回执', '课程销售方'],
    ['课程开通申请', '读者'],
    ['课程开通记录', '课程销售方'],
  ])
    expect(byLabel(doc, name)).toMatchObject({ responsibleRoleRef: id(actor) });
  for (const [from, to] of [
    ['课程购买', inputs.course.title],
    ['购课账单', '课程购买'],
    ['读者付款凭证', '购课账单'],
    ['购课付款回执', '读者付款凭证'],
    ['课程开通申请', '课程购买'],
    ['课程开通申请', '购课付款回执'],
    ['课程开通记录', '课程开通申请'],
  ])
    expect(doc.relationships).toContainEqual(
      expect.objectContaining({
        kind: 'references',
        sourceRef: id(from),
        targetRef: id(to),
      }),
    );
  const derivation = (label: string, attribute: string) => {
    const rule = doc.rules.find(
      (r) =>
        r.target?.entityRef === id(label) && r.target.attribute === attribute,
    );
    if (!rule) throw Error(`Missing derivation for ${label}.${attribute}`);
    return rule;
  };
  const sale = inputs.sales.A;
  const asOf = sale.openedAt;
  expect(
    evaluateRuleOnExample(doc, derivation(inputs.course.title, 'price'), {
      asOf,
      bindings: {},
    }),
  ).toEqual({ minorUnits: 3900, currency: 'CNY' });
  const currency = doc.rules.find(
    (r) =>
      r.trigger?.subjectRef === id('购课付款回执') && r.kind === 'invariant',
  );
  if (!currency) throw Error('Missing receipt currency constraint');
  for (const code of ['CNY', 'USD'])
    expect(
      evaluateRuleOnExample(doc, currency, {
        asOf,
        bindings: {
          receipt: {
            received_amount: { minorUnits: sale.received, currency: code },
          },
        },
      }),
    ).toBe(code === 'CNY');
  const deadline = (
    label: string,
    source: string,
    origin: Record<string, string>,
  ) => {
    const rule = derivation(label, 'expired_at');
    expect(rule.bindings).toEqual({ origin: { ref: id(source) } });
    return Date.parse(
      String(evaluateRuleOnExample(doc, rule, { asOf, bindings: { origin } })),
    );
  };
  expect(deadline('购课账单', '购课账单', { started_at: sale.billed })).toBe(
    Date.parse(expected.paymentDeadlineA),
  );
  expect(
    deadline('课程开通申请', '购课付款回执', {
      received_at: sale.paidAt,
      confirmed_at: sale.openedAt,
    }),
  ).toBe(Date.parse(expected.accessDeadlineA));
  expect(
    deadline('课程开通申请', '购课付款回执', {
      received_at: inputs.sales.B.paidAt,
    }),
  ).toBe(Date.parse('2026-08-12T09:32:00+08:00'));
});

it('traces a fixed product price changed to a calculation without reclassifying a custom price', async () => {
  const initial = apply(
    session(),
    `const d = Context("图书销售", {kind:"domain"})
Product("目录原价", {domain:d, price:CNY(3900)})
Product("目录折扣价", {domain:d, price:CNY(3500)})
Product("自定义参考价", {domain:d, price:CNY(3000)})`,
  );
  const custom = byLabel(initial, '自定义参考价');
  const oldDocument = structuredClone(initial);
  // A user-owned, non-key price can look identical except for its provenance.
  const customRule = oldDocument.rules.find(
    (r) => r.kind === 'derivation' && r.target.entityRef === custom.id,
  );
  if (customRule?.kind !== 'derivation') throw Error('Missing custom rule');
  delete customRule.declaredValue;
  const reopened = await reopen(oldDocument);
  const original = byLabel(oldDocument, '目录原价');
  const discounted = byLabel(oldDocument, '目录折扣价');
  const changed = apply(
    reopened,
    `const source = FindProduct("目录原价")
const d = FindContext("图书销售")
ChangeRule(FindRule(d, "目录折扣价·price"), Percentage(source.price, 8000))
ChangeRule(FindRule(d, "自定义参考价·price"), Percentage(source.price, 8000))`,
  );
  expect(
    buildKeyDataLedger(changed).entries.map(({ entityRef, attribute }) => [
      entityRef,
      attribute,
    ]),
  ).toEqual([[discounted.id, 'price']]);
  const { errors, document: lineage } = analyzeTraceability(changed);
  expect(errors).toEqual([]);
  expect(lineage.edges).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        source: `${original.id}#price`,
        target: `${discounted.id}#price`,
      }),
    ]),
  );
  const rule = changed.rules.find(
    (r) => r.kind === 'derivation' && r.target.entityRef === discounted.id,
  );
  if (!rule) throw Error('Missing updated price');
  const [binding] = Object.keys(rule.bindings);
  expect(rule).not.toHaveProperty('declaredValue');
  expect(
    evaluateRuleOnExample(changed, rule, {
      asOf: '2026-08-10T00:00:00Z',
      bindings: {
        [binding!]: { price: { minorUnits: 3900, currency: 'CNY' } },
      },
    }),
  ).toEqual({ minorUnits: 3120, currency: 'CNY' });
});

it('M1-06,11: neither compiler errors nor final graph errors publish a valid prefix; success is one undo step', () => {
  const s = session();
  const baseline = s.getDocument(),
    base = s.version();
  expect(
    compile(
      s,
      `${pitch}\nAssign(platform, FindRole(writing,"不存在"))`,
      authorized,
    ),
  ).toMatchObject({
    status: 'invalid',
    diagnostics: [{ line: 11, code: 'role.notFound' }],
  });
  const broken = planFor(
    s,
    `${pitch}\nContext("未完成",{kind:"contract"})`,
    authorized,
  );
  expect(s.applyPlan(broken, authorized)).toMatchObject({
    status: 'invalid',
    diagnostics: [
      {
        origin: { kind: 'eml', line: 11, column: 1 },
        code: 'entity.contextRoots.required',
      },
    ],
  });
  expect(s.getDocument()).toBe(baseline);
  expect(s.version()).toEqual(base);
  expect(s.canUndo()).toBe(false);
  const valid = planFor(s, pitch, authorized);
  expect(s.applyPlan(valid, authorized).status).toBe('applied');
  expect(s.version().revision).toBe(1);
  expect(s.undo()).toBe(true);
  expect(s.getDocument()).toEqual(baseline);
  expect(s.canUndo()).toBe(false);
  expect(s.applyPlan(valid, authorized).status).toBe('stale');
  expect(s.canRedo()).toBe(true);
});

it('M1-07,13,14: resolves scoped handles; manual and compiled assignments have the same endpoints and preserve other facts', async () => {
  const start = apply(session(), domain);
  const manual = createModelSession({ document: start }),
    eml = createModelSession({ document: start });
  const sourceRef = byLabel(start, inputs.platform).id,
    targetRef = byLabel(start, '约稿方').id;
  manual.dispatch({
    operator: 'upsert_relationships',
    input: {
      relationships: [
        { kind: 'plays_role', sourceRef, targetRef, label: '扮演角色' },
      ],
    },
  });
  const scope = {
    ...all,
    subject: 'host',
    handles: new Map([
      [
        'selection',
        {
          subject: 'host',
          base: eml.version(),
          modelId: start.manifest.id,
          kind: 'entity' as const,
          key: sourceRef,
        },
      ],
    ]),
  };
  const source =
    'Assign(Ref("selection"),FindRole(FindContext("课程创作"),"约稿方"))';
  expect(
    compile(eml, source, { ...scope, subject: 'someone-else' }),
  ).toMatchObject({ status: 'invalid' });
  const plan = planFor(eml, source, scope);
  expect(
    eml.applyPlan(plan, { contexts: [], createContexts: false }).status,
  ).toBe('invalid');
  const actual = apply(eml, source, scope);
  expect(compile(eml, source, scope)).toMatchObject({
    status: 'invalid',
    diagnostics: [{ code: 'reference.invalid' }],
  });
  expect(actual).toEqual(manual.getDocument());
  expect((await reopen(actual)).getDocument()).toEqual(
    (await reopen(manual.getDocument())).getDocument(),
  );
  const updated = apply(
    eml,
    'Change(FindParty("溪桥课堂"),{label:"溪桥学院"})',
  );
  expect(byLabel(updated, '溪桥学院').id).toBe(sourceRef);
  expect(updated.relationships).toEqual(actual.relationships);
});

it('preserves session-only notes, detects ambiguous party names and scopes by domain', () => {
  const s = createModelSession({
    document: { ...createEmptyDomainModel(), readme: '保留会话说明' },
  });
  const document = apply(
    s,
    `${domain}\nconst other = Context("另一个领域",{kind:"domain"})\nPerson("小林",{domain:other})`,
  );
  expect(document.readme).toBe('保留会话说明');
  expect(compile(s, 'FindParty("小林")')).toMatchObject({
    status: 'needs_facts',
    questions: [{ code: 'identity.ambiguous' }],
  });
  expect(
    planFor(s, 'FindParty("小林")', {
      createContexts: false,
      contexts: [byLabel(document, '课程业务').id],
    }).reads,
  ).toEqual([byLabel(document, '小林').id]);
});

it('only signs from a real proposal and resolves references using host-issued identities', () => {
  const s = session();
  const { document } = s.dispatch({
    operator: 'grow_contract',
    input: {
      preContract: {
        key: 'channel.quote',
        label: '报价',
        roles: [{ key: 'role.sales', label: '销售方' }],
        evidences: [
          {
            key: 'quote.offer',
            label: '方案',
            kind: 'proposal',
            responsibleRoleRef: 'role.sales',
          },
        ],
      },
      contracts: [
        {
          key: 'sales.agreement',
          label: '交易',
          roles: [
            { key: 'role.buyer', label: '买方' },
            { key: 'role.seller', label: '卖方' },
          ],
          contractEvidence: { key: 'evidence.sale', label: '原合同' },
          signedFromProposalRef: 'quote.offer',
        },
      ],
    },
  });
  const proposal = byLabel(document, '方案');
  const scope = {
    ...all,
    subject: 'host',
    handles: new Map([
      [
        'offer',
        {
          modelId: document.manifest.id,
          subject: 'host',
          base: s.version(),
          kind: 'entity' as const,
          key: proposal.id,
        },
      ],
    ]),
  };
  const model = apply(
    s,
    `${domain}\n${purchase.slice(purchase.indexOf('const sales'), purchase.indexOf('const bill'))}\nSign(Ref("offer"), sale)\nReference(sale,course)`,
    scope,
  );
  const sale = byLabel(model, '课程购买');
  expect(
    model.relationships.filter(
      (e) =>
        e.sourceRef === sale.id &&
        e.targetRef === byLabel(model, inputs.course.title).id,
    ),
  ).toHaveLength(1);
  expect(model.relationships).toContainEqual(
    expect.objectContaining({
      sourceRef: proposal.id,
      targetRef: sale.id,
      kind: 'signs',
    }),
  );
});
