import { expect, it } from 'vitest';
import {
  createEmptyDomainModel,
  digestCanonicalJson,
  type Story,
} from '@evidence/schema';
import { applyStoryCatalog, authoredStories } from '../story/storyCatalog.js';
import { createRehearsablePaymentModel } from '../testing/modelFixture.js';
import { MAX_PLAN_OPERATIONS } from '../changePlan.js';
import { createPlanBuilder, declareFields, PlanBuildError } from './index.js';
const scope = { contexts: 'all', createContexts: true } as const;
const ui = { kind: 'ui', action: '设置角色' } as const;
const cli = { kind: 'cli', command: 'assign' } as const;
function input(model = createEmptyDomainModel()) {
  return {
    model,
    base: { revision: 1, digest: digestCanonicalJson(model) },
    scope,
  };
}

it('resolves local keys across origins without assigning IDs or changing an earlier plan', () => {
  const request = input();
  const builder = createPlanBuilder(request);
  const domain = builder.createContext(ui, { kind: 'domain', label: '业务' });
  const party = builder.createParty(ui, { label: '甲方', domain });
  const sales = builder.createContext(ui, { kind: 'contract', label: '销售' });
  const role = builder.createRole(ui, {
    kind: 'party',
    label: '甲方',
    context: sales,
  });
  const before = builder.build();
  builder.assign(cli, party, role);
  builder.assign(ui, party, role);
  const after = builder.build();
  expect(before.commands).toHaveLength(4);
  expect(after.commands.filter(({ command }) => command.op === 'link')).toEqual(
    [
      {
        origin: cli,
        command: {
          op: 'link',
          kind: 'plays_role',
          sourceRef: party.key,
          targetRef: role.key,
        },
      },
    ],
  );
  expect(after.reads).toEqual([]);
  expect(after.writes).toEqual([domain.key, party.key, sales.key, role.key]);
  expect(request.model.entities).toEqual([]);
  expect(() => builder.createParty(ui, { label: '甲方', domain })).toThrowError(
    expect.objectContaining({
      needsFacts: true,
      diagnostic: expect.objectContaining({
        code: 'identity.ambiguous',
        origin: ui,
      }),
    }),
  );
});
it('uses the generated identity when creating from a typed template with its own key', () => {
  const builder = createPlanBuilder(input());
  const template = {
    type: 'entity',
    category: 'context',
    kind: 'domain',
    key: 'old',
    name: 'Original',
    label: '原业务',
  } as const;
  const domain = builder.create(ui, '新业务', template);
  builder.createParty(cli, { label: '经办方', domain });
  expect(domain.key).not.toBe(template.key);
  expect(builder.build().commands).toMatchObject([
    { command: { op: 'create', entity: { key: domain.id, label: '新业务' } } },
    { command: { op: 'create', entity: { contextRef: domain.id } } },
  ]);
});

it('rejects a stale snapshot and cannot use a previously obtained entity outside its scope', () => {
  const request = input(createRehearsablePaymentModel());
  const { model } = request;
  expect(() =>
    createPlanBuilder({ ...request, base: { ...request.base, digest: 'old' } }),
  ).toThrowError(PlanBuildError);
  const hidden = model.entities.find((e) => e.category === 'role');
  if (!hidden) throw Error('Missing payment role');
  const restricted = createPlanBuilder({
    ...request,
    scope: { contexts: [], createContexts: false },
  });
  expect(() => restricted.rename(cli, hidden, '新角色')).toThrowError(
    expect.objectContaining({
      diagnostic: expect.objectContaining({
        code: 'scope.denied',
        origin: cli,
      }),
    }),
  );
  expect(() => restricted.flows(ui)).toThrowError(PlanBuildError);
  expect(restricted.build().commands).toEqual([]);
});

function paymentCatalog() {
  const model = createRehearsablePaymentModel();
  const [payment] = authoredStories(model);
  payment.provenance = 'simulation';
  const renewal: Story = {
    ...payment,
    id: 'renewal',
    title: '续订',
    prerequisites: [{ storyId: payment.id }],
  };
  const composition: Story = {
    type: 'story',
    id: 'story.payment',
    title: '续订付款',
    inputs: {},
    composition: { rootStoryRef: renewal.id },
    scenes: [
      {
        id: 'root',
        title: renewal.title,
        steps: [
          { kind: 'reference', id: 'root', storyRef: renewal.id, bindings: {} },
        ],
      },
    ],
  };
  applyStoryCatalog(model, [composition, renewal, payment]);
  return { model, payment, renewal, composition };
}

it('reserves colliding IDs across new stories and existing compositions before saving', () => {
  const { model, payment, composition } = paymentCatalog();
  const builder = createPlanBuilder(input(model));
  const flows = builder.flows(ui);
  const titles = ['Payment', 'Payment!'];
  const drafts = titles.map((title) => ({
    ...payment,
    id: flows.newSourceId(ui, title),
    title,
  }));
  for (const draft of drafts) flows.saveSource(ui, draft);
  expect(new Set([composition.id, ...drafts.map((s) => s.id)]).size).toBe(3);
  expect(() => flows.newSourceId(cli, composition.title)).toThrowError(
    expect.objectContaining({ needsFacts: true }),
  );
  expect(() =>
    flows.saveSource(cli, { ...composition, title: drafts[0].title }),
  ).toThrowError(PlanBuildError);
  flows.saveSource(cli, { ...composition, title: '确认续订' });
  expect(builder.build().commands).toMatchObject([
    {
      command: {
        op: 'author_sources',
        sources: [...drafts, { id: composition.id, title: '确认续订' }],
      },
    },
  ]);
});

it('copies rule content without redirecting a change to the source rule', () => {
  const model = createRehearsablePaymentModel();
  const builder = createPlanBuilder(input(model));
  const [source, target] = model.rules;
  const change = {
    op: 'change_rule' as const,
    ref: source.id,
    expression: 'contract.quantity * 200',
    bindings: target.bindings,
  };
  builder.changeRule(cli, target.id, change);
  const plan = builder.build();
  expect(plan.writes).toContain(target.id);
  expect(plan.commands).toEqual([
    { origin: cli, command: { ...change, ref: target.id } },
  ]);
});

it('cannot export a money declaration without its currency invariant after hitting the limit', () => {
  const model = createRehearsablePaymentModel();
  const builder = createPlanBuilder(input(model));
  const contract = model.entities.find(
    (e) => e.kind === 'contract' && e.category === 'evidence',
  );
  if (contract?.category !== 'evidence') throw Error('Missing contract');
  for (let i = 1; i < MAX_PLAN_OPERATIONS; i++)
    builder.rename(ui, contract, `采购合同 ${i}`);
  const earlier = builder.build();
  const limit = expect.objectContaining({
    diagnostic: expect.objectContaining({
      code: 'limit.operations',
      origin: cli,
    }),
  });
  expect(() =>
    declareFields(builder, cli, contract, [{ name: 'bonus', type: 'money' }]),
  ).toThrowError(limit);
  expect(() => builder.build()).toThrowError(limit);
  expect(earlier.commands).toHaveLength(MAX_PLAN_OPERATIONS - 1);
  expect(contract.attributes?.some(({ name }) => name === 'bonus')).toBe(false);
});

it('rejects stale sources after removal and keeps dependent callers in the impact report', () => {
  const { model, payment, renewal, composition } = paymentCatalog();
  const builder = createPlanBuilder(input(model));
  const flows = builder.flows(ui);
  builder.remove(ui, 'story', payment.id);
  expect(flows.source(payment.id)).toBeUndefined();
  expect(builder.build().affectedFlows).toEqual(
    expect.arrayContaining([payment.id, renewal.id, composition.id]),
  );
  builder.remove(ui, 'story', composition.id);
  for (const story of [payment, composition])
    expect(() => flows.saveSource(cli, story)).toThrowError(
      expect.objectContaining({
        diagnostic: expect.objectContaining({
          code: 'change.conflict',
          origin: cli,
        }),
      }),
    );
});

it('keeps canonical step origins and reports transitive callers of edited originals', () => {
  const { model, payment, renewal, composition } = paymentCatalog();
  const builder = createPlanBuilder(input(model));
  const flows = builder.flows(ui);
  flows.saveSource(ui, { ...payment, title: '首次修改' }, 'sign');
  flows.saveSource(cli, { ...payment, title: '付款完成' }, 'confirm');
  expect(flows.findSource(ui, '付款完成').id).toBe(payment.id);
  expect(() => builder.remove(ui, 'story', payment.id)).toThrowError(
    PlanBuildError,
  );
  const plan = builder.build();
  expect(plan.commands).toMatchObject([
    {
      command: { op: 'author_sources', sources: [{ title: '付款完成' }] },
      origin: cli,
      stepOrigins: {
        [payment.id]: cli,
        [`${payment.id}#sign`]: ui,
        [`${payment.id}#confirm`]: cli,
      },
    },
  ]);
  expect(new Set(plan.affectedFlows)).toEqual(
    new Set([payment.id, renewal.id, composition.id]),
  );
  expect(authoredStories(model).find((s) => s.id === payment.id)?.title).toBe(
    payment.title,
  );
});
