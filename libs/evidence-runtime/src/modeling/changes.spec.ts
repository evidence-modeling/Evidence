import { expect, it } from 'vitest';
import {
  catalogIds,
  createCatalogModel,
  createPaymentSource,
  createProcurementModel,
  createRehearsablePaymentModel,
  evidenceScene,
} from '@evidence/model-core/testing';
import {
  queryPrograms,
  applyStoryCatalog,
  storyExecutionPlan,
  authoredStories,
  upsertStoryComposition,
} from '@evidence/model-core';
import { createEmptyDomainModel, type Story } from '@evidence/schema';
import { differences } from './changes.js';
import { References } from './inspect.js';

function workStory(id: string, ...steps: string[]): Story {
  const source = createPaymentSource();
  const sample = evidenceScene(source).steps[0]!;
  return {
    ...source,
    id,
    title: id,
    scenes: [
      {
        id: 'main',
        title: id,
        steps: steps.map((id, index) => ({
          ...sample,
          id,
          sequence: index + 1,
        })),
      },
    ],
  };
}

it.each(['record', 'simulation'] as const)(
  'protects %s narratives and the underlying evidence from silent edits',
  (provenance) => {
    const before = createProcurementModel();
    const proof = workStory('purchase', 'signed');
    before.stories.push(proof);
    before.stories.push({
      id: 'order',
      type: 'story',
      title: '订单',
      inputs: {},
      provenance,
      scenes: [
        {
          id: 'intro',
          title: '决定',
          steps: [{ id: 'intro', kind: 'narrative', text: '考虑中。' }],
        },
        {
          id: 'buy',
          title: '订阅',
          steps: [
            { id: 'buy', kind: 'reference', storyRef: proof.id, bindings: {} },
          ],
        },
      ],
    });
    const after = structuredClone(before);
    evidenceScene(after.stories[0]!).steps[0]!.activity = '代签';
    after.stories[1]!.scenes[0]!.title = '同意';
    const result = differences(before, after, [], new References());
    expect(result.storyChanges).toEqual({
      stories: 2,
      operations: 1,
    });
    expect(result.requiredApprovals.map((row) => row.summary).sort()).toEqual(
      provenance === 'record' ? ['修改 · purchase', '修改 · 订单'] : [],
    );
  },
);

it('counts step notes as story edits without reporting replaced operations', () => {
  const before = createProcurementModel();
  before.stories.push(createPaymentSource());
  const after = structuredClone(before);
  const { steps } = after.stories[0]!.scenes[0]!;
  steps[0]!.group = '签约';
  steps[1]!.annotation = '按订单核对';
  const result = differences(before, after, [], new References());
  expect(result.storyChanges).toEqual({ stories: 1, operations: 0 });
  expect(result.requiredApprovals).toEqual([]);
  expect(result.diff.map(({ field }) => field)).toEqual(['steps']);
});

it('does not require reapproval of an unchanged confirmed step when renaming the story', () => {
  const before = createCatalogModel();
  const story = before.stories[0]!;
  before.assumptions = [
    {
      type: 'assumption',
      id: 'registration',
      impact: 'high',
      category: 'rights_direction',
      status: 'user_confirmed',
      summary: '登记权限',
      rationale: '已确认登记人。',
      currentChoice: '管理员登记',
      alternatives: [
        { id: 'ops', label: '运营登记', businessEffect: '运营负责登记。' },
      ],
      targetRefs: [
        { storyId: story.id, stepId: story.scenes[0]!.steps[0]!.id },
      ],
    },
  ];
  const after = structuredClone(before);
  const sources = authoredStories(before);
  sources[0]!.title = '出版社登记';
  applyStoryCatalog(after, sources);
  const result = differences(before, after, [], new References());
  expect(result.storyChanges).toEqual({ stories: 1, operations: 0 });
  expect(result.diff.map(({ field }) => field)).toEqual(['title']);
  expect(result.requiredApprovals).toEqual([]);
});

it('keeps approval on the original operation through nested calls from a recorded story', () => {
  function model(actorRef: string) {
    const document = createCatalogModel();
    applyStoryCatalog(document, [
      {
        id: 'registration',
        type: 'story',
        title: '登记出版社',
        inputs: {},
        scenes: [
          {
            id: 'setup',
            title: '登记',
            steps: [
              { kind: 'narrative', id: 'intro', text: '准备登记。' },
              {
                kind: 'operation',
                id: 'create',
                activity: '登记',
                actorRef,
                objectRef: catalogIds.publisher,
                operation: { action: 'create' },
              },
            ],
          },
        ],
      },
      {
        id: 'setup',
        type: 'story',
        title: '开通目录',
        inputs: {},
        scenes: [
          {
            id: 'open',
            title: '开通',
            steps: [
              {
                kind: 'reference',
                id: 'registration',
                storyRef: 'registration',
                bindings: {},
              },
            ],
          },
        ],
      },
      {
        id: 'record',
        type: 'story',
        title: '办理记录',
        provenance: 'record',
        inputs: {},
        scenes: [
          {
            id: 'record',
            title: '记录',
            steps: [
              {
                kind: 'reference',
                id: 'setup',
                storyRef: 'setup',
                bindings: {},
              },
            ],
          },
        ],
      },
    ]);
    return document;
  }
  const before = model(catalogIds.admin);
  const result = differences(
    before,
    model(catalogIds.ops),
    storyExecutionPlan(before, 'record')!.rows.map((row) => row.instanceId),
    new References(),
  );
  expect(result.impact.map((row) => row.summary)).toEqual([
    '修改 · 登记出版社',
  ]);
  expect(result.storyChanges).toEqual({ stories: 1, operations: 1 });
  expect(result.changes).toEqual([{ kind: 'story', key: 'registration' }]);
  expect(result.requiredApprovals.map((row) => row.summary)).toEqual([
    '修改 · 登记出版社',
  ]);
});

it('requires approval when an accepted field proof targets only the changed repeated instance', () => {
  const before = createRehearsablePaymentModel();
  const payment = before.stories.find(({ id }) => id === 'payment');
  if (!payment) throw Error('Missing payment story');
  const sign = evidenceScene(payment).steps[0];
  if (!sign) throw Error('Missing payment signing step');
  const provider = {
    ...payment,
    id: 'provider',
    title: '采购签署模板',
    scenes: [{ ...evidenceScene(payment), steps: [sign] }],
  };
  evidenceScene(payment).steps = evidenceScene(payment).steps.slice(1);
  evidenceScene(payment).steps[0]!.basedOn = ['left#sign'];
  payment.prerequisites = [
    { storyId: provider.id, alias: 'left' },
    { storyId: provider.id, alias: 'right' },
  ];
  before.stories.push(provider);
  upsertStoryComposition(before, {
    id: 'checkout',
    title: '结算复核',
    rootStoryId: payment.id,
    roleBindings: [],
    prerequisiteBindings: [
      {
        targetRef: 'right',
        instanceOverrides: { steps: { sign: { values: { quantity: 5 } } } },
      },
    ],
  });
  before.disputes = [
    {
      type: 'dispute_playback',
      id: 'accepted-right-sign',
      title: '核对第二次签署',
      challengerRole: '买方',
      claim: '第二次签署凭证已核对',
      fieldTarget: {
        targetStepRef: { storyId: 'checkout', stepId: 'right#sign' },
        fieldName: 'quantity',
      },
      evidenceChain: [
        {
          stepRef: { storyId: 'checkout', stepId: 'right#sign' },
          proofField: 'quantity',
          evidenceLabel: '采购合同',
          explanation: '核对第二次签署',
        },
      ],
      verdict: '已核对',
      status: 'accepted',
    },
  ];
  const after = structuredClone(before);
  const checkout = after.stories.find(({ id }) => id === 'checkout');
  if (!checkout?.composition) throw Error('Missing checkout composition');
  checkout.composition.prerequisiteBindings![0]!.instanceOverrides = {
    steps: { sign: { values: { quantity: 6 } } },
  };
  const result = differences(before, after, [], new References());
  expect(result.requiredApprovals).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ summary: expect.stringContaining('已审争议') }),
    ]),
  );
  const firstOnly = structuredClone(before);
  const firstCheckout = firstOnly.stories.find(({ id }) => id === 'checkout');
  if (!firstCheckout?.composition) throw Error('Missing checkout composition');
  firstCheckout.composition.prerequisiteBindings = [
    {
      targetRef: 'left',
      instanceOverrides: {
        steps: { sign: { values: { quantity: 4 } } },
      },
    },
    {
      targetRef: 'right',
      instanceOverrides: { steps: { sign: { values: { quantity: 5 } } } },
    },
  ];
  const firstResult = differences(before, firstOnly, [], new References());
  expect(firstResult.requiredApprovals).not.toEqual(
    expect.arrayContaining([
      expect.objectContaining({ summary: expect.stringContaining('已审争议') }),
    ]),
  );
});

it('counts a composed story, replaced operations and removed stories', () => {
  const initial = createProcurementModel();
  const amended = workStory('amended', 'sign', 'confirm', 'archive');
  const removed = workStory('removed', 'sign', 'archive');
  const unchanged = workStory('unchanged', 'sign');
  const before = {
    ...initial,
    stories: [amended, removed, unchanged],
  };
  const after = {
    ...initial,
    stories: [workStory('amended', 'sign', 'resubmit', 'archive'), unchanged],
  };
  upsertStoryComposition(after, {
    id: 'contract-life-cycle',
    title: '合同组合故事',
    rootStoryId: amended.id,
    prerequisiteBindings: [],
    roleBindings: [],
  });
  expect(differences(before, after, [], new References()).storyChanges).toEqual(
    {
      stories: 3,
      operations: 4,
    },
  );
});

function modelWith(stories: Story[]) {
  const model = createEmptyDomainModel();
  const catalog = createCatalogModel();
  const procurement = createProcurementModel();
  model.entities.push(...catalog.entities, ...procurement.entities);
  model.relationships.push(
    ...catalog.relationships,
    ...procurement.relationships,
  );
  model.stories = stories;
  return model;
}

it('counts queries by source, not by their shared execution index', () => {
  const contract = createPaymentSource();
  const sign = evidenceScene(contract).steps[0]!;
  const list = {
    id: 'list',
    kind: 'operation',
    operation: { action: 'read', cardinality: 'many' },
    scope: 'own',
    actorRef: sign.actorRef,
    activity: '查看列表',
  } as const;
  const before = modelWith([
    {
      type: 'story',
      id: 'catalog',
      title: '浏览商品',
      contextRef: catalogIds.context,
      origin: 'ai_derived',
      inputs: {},
      rootEntityRef: catalogIds.publisher,
      scenes: [
        {
          id: 'main',
          title: '浏览商品',
          steps: [{ ...list, objectRef: catalogIds.publisher }],
        },
      ],
    },
    {
      type: 'story',
      id: 'contracts',
      title: '查看合同',
      contextRef: contract.contextRef,
      inputs: {},
      scenes: [
        {
          id: 'main',
          title: '查看合同',
          steps: [{ ...list, objectRef: sign.objectRef }],
        },
      ],
    },
  ]);
  const mixed = structuredClone(before);
  const domainQuery = mixed.stories[0]!.scenes[0]!.steps[0]!;
  if (domainQuery.kind !== 'operation') throw Error('Missing query');
  domainQuery.activity = '查看在售商品';
  mixed.stories[1]!.scenes[0]!.steps.unshift({ ...sign, activity: '签约' });
  const counts = {
    stories: 2,
    operations: 2,
  };
  expect(differences(before, mixed, [], new References()).storyChanges).toEqual(
    counts,
  );
  expect(differences(mixed, before, [], new References()).storyChanges).toEqual(
    counts,
  );
  const queryEdit = structuredClone(mixed);
  const read = queryEdit.stories[1]!.scenes[0]!.steps[1]!;
  if (read.kind !== 'operation') throw Error('Missing query');
  read.activity = '查看我的合同';
  expect(
    differences(mixed, queryEdit, [], new References()).storyChanges,
  ).toEqual({ ...counts, stories: 1, operations: 1 });
  const after = structuredClone(mixed);
  after.stories[1]!.scenes[0]!.steps.reverse();
  expect(differences(mixed, after, [], new References()).storyChanges).toEqual({
    ...counts,
    stories: 1,
  });
  const renamed = structuredClone(after);
  renamed.stories[1]!.title = '签约与查询';
  expect(
    differences(after, renamed, [], new References()).storyChanges,
  ).toEqual({ ...counts, stories: 1, operations: 0 });
  const query = queryPrograms(after).find((s) => s.evidenceStoryRef)!;
  expect(query.title).toBe('查看合同');
  expect(Object.isFrozen(query)).toBe(true);
  expect(
    differences(structuredClone(after), after, [], new References())
      .storyChanges,
  ).toBeUndefined();
});
