import { expect, it } from 'vitest';
import { StoryCatalogSchema, type EntityAST } from '@evidence/schema';
import { xiqiao } from '../../../evidence-schema/tests/story-design/xiqiao.js';
import { createFinanceReplayFixture } from '../testing/modelFixture.js';
import { storySources } from './storySources.js';
import { storyExecutionPlans } from './executionPlan.js';
import { createStoryIndex } from './flowStoryProjector.js';
import { diffDomainModels } from '../diff/modelDiff.js';
import {
  parseModelSourceFiles,
  serializeDomainModel,
} from '../adapters/modelSourceFiles.js';
import {
  applyStoryCatalog,
  authoredStories,
  compileStoryCatalog,
  storyCatalog,
} from './storyCatalog.js';
import { createCatalogModel, catalogIds } from '../testing/aggregateFixture.js';

it('does not recover originals from execution indexes or alias caller-owned JSON', () => {
  const { model } = createFinanceReplayFixture('shared');
  const payment = authoredStories(model).find((s) => s.id === 'payment')!;
  const first = payment.scenes[0]!.steps[0]!;
  if (first.kind !== 'operation') throw Error('Missing payment');
  const sample = { invoice: { quantity: 1 } };
  first.expect = sample;
  applyStoryCatalog(model, [payment]);
  sample.invoice.quantity = 9;
  model.stories[0]!.title = 'shadow';
  const copy = authoredStories(model)[0]!.scenes[0]!.steps[0]!;
  if (copy.kind !== 'operation') throw Error('Missing operation');
  (copy.expect!.invoice as { quantity: number }).quantity = 3;
  expect(storySources(model).fulfillmentStories[0]?.title).toBe(payment.title);
  expect(authoredStories(model)[0]?.scenes[0]?.steps[0]).toMatchObject({
    expect: { invoice: { quantity: 1 } },
  });
  const file = serializeDomainModel(model).find((f) =>
    f.path.startsWith('stories/'),
  )!;
  expect(JSON.parse(file.content)).toMatchObject({
    title: payment.title,
    scenes: [
      {
        steps: expect.arrayContaining([
          expect.objectContaining({ expect: { invoice: { quantity: 1 } } }),
        ]),
      },
    ],
  });
});

it('keeps payment instances local without serializing generated overrides as new definitions', () => {
  const { model } = createFinanceReplayFixture('shared');
  const payment = storyCatalog(storySources(model)).find(
    (s) => s.id === 'payment',
  )!;
  const pay = payment.scenes[0]!.steps[0]!;
  const sources = StoryCatalogSchema.parse([
    {
      type: 'story',
      id: 'split',
      title: '分期',
      provenance: 'simulation',
      inputs: {},
      scenes: [
        {
          id: 'payments',
          title: '两次付款',
          steps: ['deposit', 'balance'].map((id, index) => ({
            id,
            kind: 'reference',
            storyRef: payment.id,
            bindings: {},
            overrides: {
              steps: { [pay.id]: { values: { quantity: index + 1 } } },
            },
          })),
        },
      ],
    },
    payment,
  ]);
  applyStoryCatalog(model, sources);
  expect(authoredStories(model)).toStrictEqual(sources);
  const calls = storySources(model).businessStories[0]!.scenes;
  const instances = calls.map(
    (scene) =>
      scene.kind === 'fulfillment' &&
      model.stories.find((s) => s.id === scene.storyRef)?.steps[0]?.values
        .quantity,
  );
  expect(instances).toEqual([1, 2]);
  const plans = storyExecutionPlans(model);
  expect(plans.filter((p) => p.authored).map((p) => p.storyId)).toEqual([
    'split',
    'payment',
  ]);
  expect(plans[0]?.occurrences.map((c) => c.sceneId)).toEqual([
    'deposit',
    'balance',
  ]);
  expect(
    createStoryIndex(model)
      .flows.filter((f) => f.source === 'authored')
      .map((f) => f.flowId),
  ).toEqual(['payment']);
  expect(
    plans[0]?.occurrences.map(
      (c) => plans.find((p) => p.storyId === c.storyRef)?.authored,
    ),
  ).toEqual([false, false]);
  const { document, issues } = parseModelSourceFiles(
    serializeDomainModel(model),
  );
  expect(issues).toEqual([]);
  expect(
    authoredStories(document).sort((a, b) => a.id.localeCompare(b.id)),
  ).toStrictEqual([...sources].sort((a, b) => a.id.localeCompare(b.id)));
  expect(document.storyCatalog?.sources.map((s) => s.id).sort()).toEqual([
    'payment',
    'split',
  ]);
  const second = sources[0]!.scenes[0]!.steps[1]!;
  if (second.kind !== 'reference') throw Error('Missing second call');
  second.overrides = { steps: { [pay.id]: { values: { quantity: 3 } } } };
  applyStoryCatalog(document, sources);
  expect(
    diffDomainModels(model, document).stories.filter(
      (s) => s.changeType !== 'unchanged',
    ),
  ).toEqual([
    expect.objectContaining({ id: 'split', changedStepIds: ['balance'] }),
  ]);
});

it('keeps authored prose and inline operations together when editing a projected story', () => {
  const model = createCatalogModel();
  const stories = StoryCatalogSchema.parse([
    {
      type: 'story',
      id: 'catalog',
      title: '新建目录',
      provenance: 'record',
      inputs: {},
      scenes: [
        {
          id: 'setup',
          title: '创建',
          steps: [
            { kind: 'narrative', id: 'intro', text: '先登记出版社。' },
            {
              kind: 'operation',
              id: 'register',
              actorRef: catalogIds.admin,
              objectRef: catalogIds.publisher,
              activity: '登记',
              operation: { action: 'create' },
            },
          ],
        },
      ],
    },
  ]);
  applyStoryCatalog(model, stories);
  expect(authoredStories(model)).toStrictEqual(stories);
  expect(model.domainStories?.[0]?.steps[0]?.operation).toBe('create');
  expect(model.businessStories?.[0]?.scenes[0]).toMatchObject({
    kind: 'narrative',
    text: '先登记出版社。',
  });
});

it('retains cross-story links, scene order, receipt roles and isolated branch anchors', () => {
  for (const mode of ['shared', 'installments'] as const) {
    const { model } = createFinanceReplayFixture(mode);
    const source = storySources(model);
    const stories = storyCatalog(source);
    expect(compileStoryCatalog(stories, model)).toStrictEqual(source);
  }
});

it('preserves query cardinality, authorization, receipt dependencies and resource write modes', () => {
  const nodes = new Map<string, EntityAST>();
  for (const story of [...xiqiao.domainStories, ...xiqiao.fulfillmentStories]) {
    for (const step of story.steps) {
      const resource = 'entityRef' in step;
      const id = resource ? step.entityRef : step.evidenceRef;
      nodes.set(id, {
        type: 'entity',
        id,
        key: id,
        name: id,
        contextRef: story.contextRef,
        ...(resource
          ? { category: 'participant', kind: 'thing' }
          : { category: 'evidence', kind: 'confirmation' }),
      } as EntityAST);
    }
  }
  const stories = storyCatalog(xiqiao);
  const model = { entities: [...nodes.values()], relationships: [] };
  expect(compileStoryCatalog(stories, model)).toEqual(xiqiao);
  const grant = stories.find((s) => s.id === 'grant')!;
  const step = grant.scenes[0]!.steps[0]!;
  if (step.kind !== 'operation') throw new Error('missing grant operation');
  step.objectRef = 'missing';
  expect(() => compileStoryCatalog(stories, model)).toThrow(/missing/);
});

it('rejects duplicate source identities even if old partitions differed', () => {
  const [first, second] = storyCatalog(xiqiao);
  expect(() =>
    StoryCatalogSchema.parse([first, { ...second, id: first!.id }]),
  ).toThrow(/Duplicate story/);
});
