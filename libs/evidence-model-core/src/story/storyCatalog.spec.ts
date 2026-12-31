import { expect, it } from 'vitest';
import { StoryCatalogSchema, type EntityAST } from '@evidence/schema';
import { xiqiao } from '../../../evidence-schema/tests/story-design/xiqiao.js';
import { createFinanceReplayFixture } from '../testing/modelFixture.js';
import { storyExecutionIndex, storySources } from './storySources.js';
import { storyExecutionPlans } from './executionPlan.js';
import { createStoryIndex } from './flowStoryProjector.js';
import { diffDomainModels } from '../diff/modelDiff.js';
import { compiledDocument } from '../model/compiledDocument.js';
import {
  parseModelSourceFiles,
  serializeDomainModel,
} from '../adapters/modelSourceFiles.js';
import {
  applyStoryCatalog,
  authoredStories,
  compileStoryCatalog,
  migrateStorySet,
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
  const index = storyExecutionIndex(model);
  expect(() => {
    index.issueStories[0]!.title = 'shadow';
  }).toThrow(TypeError);
  expect(storyExecutionIndex(model)).toBe(index);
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

it('invalidates cached execution on nested edits and ownership changes without replacing the document', () => {
  const model = createCatalogModel();
  const before = storyExecutionIndex(model);
  const step = model.stories[0]!.scenes[0]!.steps[0]!;
  if (step.kind !== 'operation' || !('values' in step))
    throw Error('Missing create');
  step.values!.status = 'pending';
  const next = storyExecutionIndex(model);
  expect(next.domainStories[0]!.steps[0]!.values.status).toBe('pending');
  expect(before.domainStories[0]!.steps[0]!.values.status).toBe('draft');
  expect(storyExecutionIndex(model)).toBe(next);
  model.relationships.splice(0, 1);
  expect(() => storyExecutionIndex(model)).toThrow(/aggregate/);
});
it('keeps payment instances local without serializing generated overrides as new definitions', () => {
  const { model } = createFinanceReplayFixture('shared');
  const payment = model.stories.find((s) => s.id === 'payment')!;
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
      storyExecutionIndex(model).issueStories.find(
        (s) => s.id === scene.storyRef,
      )?.steps[0]?.values.quantity,
  );
  expect(instances).toEqual([1, 2]);
  const snapshot = compiledDocument(model);
  expect(snapshot.stories).toStrictEqual([payment, sources[0]]);
  expect(Object.keys(snapshot).sort()).toEqual([
    'entities',
    'model',
    'relationships',
    'rules',
    'stories',
  ]);
  const plans = storyExecutionPlans(model);
  expect(plans.map((p) => p.storyId)).toEqual(['split', 'payment']);
  expect(plans[0]?.occurrences.map((c) => c.sceneId)).toEqual([
    'deposit',
    'balance',
  ]);
  expect(
    createStoryIndex(model)
      .flows.filter((f) => f.source === 'authored')
      .map((f) => f.flowId),
  ).toEqual(['payment']);
  const quantities = (document: typeof model) =>
    storyExecutionPlans(document)
      .find((p) => p.storyId === 'split')!
      .rows.filter((row) => row.stepId === pay.id)
      .map((row) => [
        row.storyId,
        row.ref,
        'values' in row.step && row.step.values?.quantity,
      ]);
  expect(quantities(model)).toEqual([
    ['payment', 'deposit#' + pay.id, 1],
    ['payment', 'balance#' + pay.id, 2],
  ]);
  const { document, issues } = parseModelSourceFiles(
    serializeDomainModel(model),
  );
  expect(issues).toEqual([]);
  expect(
    authoredStories(document).sort((a, b) => a.id.localeCompare(b.id)),
  ).toStrictEqual([...sources].sort((a, b) => a.id.localeCompare(b.id)));
  expect(document.stories.map((s) => s.id).sort()).toEqual([
    'payment',
    'split',
  ]);
  const second = sources[0]!.scenes[0]!.steps[1]!;
  if (second.kind !== 'reference') throw Error('Missing second call');
  second.overrides = { steps: { [pay.id]: { values: { quantity: 3 } } } };
  applyStoryCatalog(document, sources);
  expect(quantities(document)).toEqual([
    ['payment', 'deposit#' + pay.id, 1],
    ['payment', 'balance#' + pay.id, 3],
  ]);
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
  const index = storyExecutionIndex(model);
  expect(index.domainStories[0]?.steps[0]?.operation).toBe('create');
  expect(index.businessStories[0]?.scenes[0]).toMatchObject({
    kind: 'narrative',
    text: '先登记出版社。',
  });
});

it('retains cross-story links, scene order, receipt roles and isolated branch anchors', () => {
  for (const mode of ['shared', 'installments'] as const) {
    const { model } = createFinanceReplayFixture(mode);
    const source = storySources(model);
    expect(compileStoryCatalog(model.stories, model)).toStrictEqual(source);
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
          : { category: 'evidence', kind: 'other_evidence' }),
        label: id,
      });
    }
  }
  const stories = migrateStorySet(xiqiao);
  const model = { entities: [...nodes.values()], relationships: [] };
  expect(compileStoryCatalog(stories, model)).toEqual(xiqiao);
  const grant = stories.find((s) => s.id === 'grant')!;
  const step = grant.scenes[0]!.steps[0]!;
  if (step.kind !== 'operation') throw new Error('missing grant operation');
  step.objectRef = 'missing';
  expect(() => compileStoryCatalog(stories, model)).toThrow(/missing/);
});

it('rejects duplicate source identities even if old partitions differed', () => {
  const [first, second] = migrateStorySet(xiqiao);
  expect(() =>
    StoryCatalogSchema.parse([first, { ...second, id: first!.id }]),
  ).toThrow(/Duplicate story/);
});
