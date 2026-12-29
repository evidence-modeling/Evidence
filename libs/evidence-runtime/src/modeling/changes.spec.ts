import { expect, it } from 'vitest';
import { applyStorySources, storySources } from '@evidence/model-core';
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
      businessStories: 1,
      domainStories: 0,
      fulfillmentStories: 1,
      operations: 1,
    });
    expect(result.requiredApprovals.map((row) => row.summary).sort()).toEqual(
      provenance === 'record' ? ['修改 · purchase', '修改 · 订单'] : [],
    );
  },
);

it('counts an assembled business story and both sides of fulfillment removals', () => {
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
    journeys: [
      {
        type: 'journey' as const,
        id: 'contract-life-cycle',
        title: '合同旅程',
        rootStoryId: amended.id,
        prerequisiteBindings: [],
        roleBindings: [],
      },
    ],
  };
  expect(differences(before, after, [], new References()).storyChanges).toEqual(
    {
      businessStories: 1,
      domainStories: 0,
      fulfillmentStories: 2,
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
    businessStories: 0,
    domainStories: 1,
    fulfillmentStories: 1,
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
  ).toEqual({ ...counts, domainStories: 0, operations: 1 });
  const reordered = storySources(mixed);
  reordered.fulfillmentStories[0]!.steps.reverse();
  const after = modelWith(reordered);
  expect(differences(mixed, after, [], new References()).storyChanges).toEqual({
    ...counts,
    domainStories: 0,
  });
  const renamed = storySources(after);
  renamed.fulfillmentStories[0]!.title = '签约与查询';
  expect(
    differences(after, modelWith(renamed), [], new References()).storyChanges,
  ).toEqual({ ...counts, domainStories: 0, operations: 0 });
  // A mixed story has only one source title, even if the query index changes.
  after.readStories.find((s) => s.fulfillmentStoryRef)!.title = '查询索引';
  expect(
    differences(modelWith(reordered), after, [], new References()).storyChanges,
  ).toBeUndefined();
});
