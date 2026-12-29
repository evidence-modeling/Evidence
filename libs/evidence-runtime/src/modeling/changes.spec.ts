import { expect, it } from 'vitest';
import {
  createEmptyDomainModel,
  type DomainStoryAST,
  type ReadStoryAST,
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

const readStory = (
  id: string,
  origin: ReadStoryAST['origin'],
): ReadStoryAST => ({
  type: 'read_story',
  id,
  title: id,
  origin,
  primaryContextRef: 'context',
  steps: [
    {
      id: 'consult',
      sequence: 1,
      actorRef: 'buyer',
      readKind: 'canonical_detail',
      targetEntityRef: 'contract',
    },
  ],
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
    expect(result.requiredApprovals.map((row) => row.summary).sort()).toEqual(
      provenance === 'record' ? ['修改 · purchase', '修改 · 订单'] : [],
    );
  },
);

it('separates business steps from explicit query edits regardless of origin', () => {
  const initial = createEmptyDomainModel({ name: '合同' });
  const amended = workStory('amended', 'sign', 'confirm', 'archive');
  const removed = workStory('removed', 'sign', 'archive');
  const unchanged = workStory('unchanged', 'sign');
  const before = {
    ...initial,
    stories: [amended, removed, unchanged],
    readStories: [readStory('historic', 'authored')],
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
    readStories: [readStory('projection', 'ai_derived')],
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
      businessStories: 2,
      readStories: 2,
      businessSteps: 4, // replaced step (one added, one removed), plus two deleted with the story
    },
  );
});
