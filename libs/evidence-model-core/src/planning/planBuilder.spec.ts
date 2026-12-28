import { expect, it } from 'vitest';
import { createEmptyDomainModel, digestCanonicalJson } from '@evidence/schema';
import { createRehearsablePaymentModel } from '../testing/modelFixture.js';
import { createPlanBuilder, PlanBuildError } from './index.js';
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
it('reserves colliding story and journey IDs before the first save', () => {
  const request = input(createRehearsablePaymentModel());
  const builder = createPlanBuilder(request);
  const flows = builder.flows(ui);
  const titles = ['采购付款', '销售收款'];
  const stories = titles.map((title) => flows.newId(ui, 'story', title));
  const journeys = titles.map((title) => flows.newId(ui, 'journey', title));
  titles.forEach((title, i) => {
    flows.saveStory(ui, { ...request.model.stories[0], id: stories[i], title });
    flows.saveJourney(ui, {
      type: 'journey',
      id: journeys[i],
      title,
      rootStoryId: stories[i],
      prerequisiteBindings: [],
      roleBindings: [],
    });
  });
  expect(builder.build().commands.map(({ command }) => command)).toMatchObject([
    { story: { title: titles[0] } },
    { journey: { title: titles[0], rootStoryId: stories[0] } },
    { story: { title: titles[1] } },
    { journey: { title: titles[1], rootStoryId: stories[1] } },
  ]);
});

it('rejects stale story and journey objects saved after their removal', () => {
  const model = createRehearsablePaymentModel();
  const [story] = model.stories;
  const journey = {
    type: 'journey' as const,
    id: 'journey.payment',
    title: '支付过程',
    rootStoryId: story.id,
    prerequisiteBindings: [],
    roleBindings: [],
  };
  model.journeys.push(journey);
  const builder = createPlanBuilder(input(model));
  const flows = builder.flows(ui);
  builder.remove(ui, 'journey', journey.id);
  builder.remove(ui, 'story', story.id);
  const conflict = expect.objectContaining({
    diagnostic: expect.objectContaining({
      code: 'change.conflict',
      origin: cli,
    }),
  });
  expect(() => flows.saveStory(cli, story)).toThrowError(conflict);
  expect(() => flows.saveJourney(cli, journey)).toThrowError(conflict);
});

it('batches a flow by identity, preserves distinct step origins and tracks dependent journeys', () => {
  const request = input(createRehearsablePaymentModel());
  const builder = createPlanBuilder(request);
  const flows = builder.flows(ui);
  const [story] = request.model.stories;
  flows.saveStory(ui, { ...story, title: '首次修改' }, story.steps[0].id);
  flows.rename(cli, 'story', story.id, '付款完成');
  expect(flows.find(ui, 'story', '付款完成').id).toBe(story.id);
  const journeyId = flows.newId(ui, 'journey', '支付过程');
  flows.saveJourney(ui, {
    type: 'journey',
    id: journeyId,
    title: '支付过程',
    rootStoryId: story.id,
    prerequisiteBindings: [],
    roleBindings: [],
  });
  const plan = builder.build();
  expect(plan.commands).toMatchObject([
    {
      command: { op: 'story', story: { title: '付款完成' } },
      origin: cli,
      stepOrigins: { [story.steps[0].id]: ui },
    },
    { command: { op: 'journey', journey: { rootStoryId: story.id } } },
  ]);
  expect(plan.affectedFlows).toEqual(
    expect.arrayContaining([story.id, journeyId]),
  );
  expect(request.model.stories[0].title).toBe('正常付款');
});
