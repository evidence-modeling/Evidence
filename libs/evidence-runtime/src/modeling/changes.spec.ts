import { expect, it } from 'vitest';
import { catalogIds, createCatalogModel } from '@evidence/model-core/testing';
import {
  applyStoryCatalog,
  applyStorySources,
  authoredStories,
  storySources,
  upsertStoryComposition,
} from '@evidence/model-core';
import {
  createEmptyDomainModel,
  type DomainStoryAST,
  type StorySet,
} from '@evidence/schema';
import { differences } from './changes.js';
import { References } from './inspect.js';

const workStory = (id: string, ...steps: string[]): DomainStoryAST => ({
  type: 'story',
  id,
  title: id,
  kind: 'primary',
  primaryContextRef: 'context',
  steps: steps.map((id, index) => ({
    id,
    sequence: index + 1,
    actorRef: 'buyer',
    workObjectRef: 'contract',
    activity: '签约',
    basedOn: [],
    values: {},
  })),
});

it.each(['record', 'simulation'] as const)(
  'protects %s narratives and the underlying evidence from silent edits',
  (provenance) => {
    const before = createEmptyDomainModel();
    const proof = workStory('purchase', 'signed');
    before.stories.push(proof);
    before.businessStories = [
      {
        id: 'order',
        type: 'business_story',
        title: '订单',
        inputs: {},
        provenance,
        scenes: [
          {
            id: 'intro',
            sectionId: 'intro',
            title: '决定',
            kind: 'narrative',
            text: '考虑中。',
          },
          {
            id: 'buy',
            sectionId: 'buy',
            title: '订阅',
            kind: 'fulfillment',
            storyRef: proof.id,
            bindings: {},
          },
        ],
      },
    ];
    const after = structuredClone(before);
    after.stories[0]!.steps[0]!.activity = '代签';
    after.businessStories![0]!.scenes[0]!.title = '同意';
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

it('does not require reapproval of an unchanged confirmed step when adopting the catalog', () => {
  const before = createCatalogModel();
  const story = before.domainStories![0]!;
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
      targetRefs: [{ storyId: story.id, stepId: story.steps[0]!.id }],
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
    before.storyCatalog!.generated,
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

it('counts a composed story, replaced operations and removed stories', () => {
  const initial = createEmptyDomainModel({ name: '合同' });
  const amended = workStory('amended', 'sign', 'confirm', 'archive');
  const removed = workStory('removed', 'sign', 'archive');
  const unchanged = workStory('unchanged', 'sign');
  const before = {
    ...initial,
    stories: [amended, removed, unchanged],
  };
  const after = {
    ...initial,
    stories: [
      {
        ...amended,
        steps: [
          amended.steps[0]!,
          { ...amended.steps[1]!, id: 'resubmit' },
          amended.steps[2]!,
        ],
      },
      unchanged,
    ],
  };
  upsertStoryComposition(after, {
    type: 'journey',
    id: 'contract-life-cycle',
    title: '合同旅程',
    rootStoryId: amended.id,
    prerequisiteBindings: [],
    roleBindings: [],
  });
  expect(differences(before, after, [], new References()).storyChanges).toEqual(
    {
      stories: 3,
      operations: 4, // replacement (add and remove), plus two deleted with the story
    },
  );
});

function modelWith(sources: StorySet) {
  const model = createEmptyDomainModel();
  applyStorySources(model, sources);
  return model;
}

it('counts queries by source, not by their shared execution index', () => {
  const list = {
    id: 'list',
    operation: 'list',
    scope: 'own',
    actorRef: 'buyer',
    activity: '查看列表',
  } as const;
  const before = modelWith({
    businessStories: [],
    domainStories: [
      {
        type: 'domain_story',
        id: 'catalog',
        title: '浏览商品',
        contextRef: 'shop',
        origin: 'ai_derived',
        inputs: {},
        rootEntityRef: 'product',
        steps: [{ ...list, entityRef: 'product' }],
      },
    ],
    fulfillmentStories: [
      {
        type: 'fulfillment_story',
        id: 'contracts',
        title: '查看合同',
        contextRef: 'sales',
        inputs: {},
        steps: [{ ...list, evidenceRef: 'contract' }],
      },
    ],
  });
  const sources = storySources(before);
  sources.domainStories[0]!.steps[0]!.activity = '查看在售商品';
  sources.fulfillmentStories[0]!.steps.unshift({
    id: 'sign',
    operation: 'issue',
    evidenceRef: 'contract',
    actorRef: 'buyer',
    activity: '签约',
  });
  const mixed = modelWith(sources);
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
  const queryEdit = storySources(mixed);
  queryEdit.fulfillmentStories[0]!.steps[1]!.activity = '查看我的合同';
  expect(
    differences(mixed, modelWith(queryEdit), [], new References()).storyChanges,
  ).toEqual({ ...counts, stories: 1, operations: 1 });
  const reordered = storySources(mixed);
  reordered.fulfillmentStories[0]!.steps.reverse();
  const after = modelWith(reordered);
  expect(differences(mixed, after, [], new References()).storyChanges).toEqual({
    ...counts,
    stories: 1,
  });
  const renamed = storySources(after);
  renamed.fulfillmentStories[0]!.title = '签约与查询';
  expect(
    differences(after, modelWith(renamed), [], new References()).storyChanges,
  ).toEqual({ ...counts, stories: 1, operations: 0 });
  // A mixed story has only one source title, even if the query index changes.
  after.readStories.find((s) => s.fulfillmentStoryRef)!.title = '查询索引';
  expect(
    differences(modelWith(reordered), after, [], new References()).storyChanges,
  ).toBeUndefined();
});
