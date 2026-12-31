import {
  createEmptyDomainModel,
  type EntityAST,
  type ReadStoryAST,
  type StorySet,
} from '@evidence/schema';
import { describe, expect, it } from 'vitest';
import { xiqiao } from '../../../evidence-schema/tests/story-design/xiqiao.js';
import { catalogIds, createCatalogModel } from '../testing/aggregateFixture.js';
import {
  createFinanceReplayFixture,
  createPaymentStory,
  createPaymentSource,
  createProcurementModel,
} from '../testing/modelFixture.js';
import {
  storyCompositions,
  upsertStoryComposition,
} from './storySourceBusiness.js';
import {
  applyStorySources,
  migrateExecutionStories,
} from './migrateStories.js';
import {
  storyExecutionIndex,
  storySources,
} from '../testing/legacyStoryFixture.js';
import { migrateStorySet } from './storyCatalog.js';

describe('story source compilation', () => {
  it('keeps mixed issue/query order without making queries into issued facts', () => {
    const model = createEmptyDomainModel();
    const relationships = model.relationships;
    const authored = structuredClone(xiqiao);
    const nodes = new Map<string, EntityAST>();
    for (const story of [
      ...authored.domainStories,
      ...authored.fulfillmentStories,
    ]) {
      for (const step of story.steps) {
        const id = 'entityRef' in step ? step.entityRef : step.evidenceRef;
        nodes.set(id, {
          id,
          key: id,
          name: id,
          label: id,
          type: 'entity',
          contextRef: story.contextRef,
          ...('entityRef' in step
            ? ({ category: 'participant', kind: 'thing' } as const)
            : ({ category: 'evidence', kind: 'other_evidence' } as const)),
        });
      }
    }
    model.entities = [...nodes.values()];
    const subscribe = authored.fulfillmentStories.find((story) =>
      story.steps.some(({ operation }) => operation === 'read'),
    )!;
    const readIndex = subscribe.steps.findIndex(
      ({ operation }) => operation === 'read',
    );
    subscribe.steps.splice(1, 0, subscribe.steps.splice(readIndex, 1)[0]!);
    applyStorySources(model, authored);
    const { issueStories, readStories } = storyExecutionIndex(model);
    const facts = issueStories.find(({ id }) => id === subscribe.id)!;
    const reads = readStories.find(
      ({ fulfillmentStoryRef }) => fulfillmentStoryRef === subscribe.id,
    )!;
    expect(facts.steps.map(({ id }) => id)).toEqual(
      subscribe.steps
        .filter(({ operation }) => operation === 'issue')
        .map(({ id }) => id),
    );
    expect(
      reads.steps.map(({ id, sourcePosition }) => [id, sourcePosition]),
    ).toEqual(
      subscribe.steps.flatMap(({ id, operation }, index) =>
        operation === 'issue' ? [] : [[id, index + 1]],
      ),
    );
    expect(storySources(model)).toEqual(authored);
    expect(model.relationships).toBe(relationships);

    const editable = storySources(model);
    editable.fulfillmentStories[0]!.title = '修改草稿，不改已编译模型';
    expect(storySources(model)).toEqual(authored);
  });

  it('keeps role substitution and fact-only programmatic stories intact', () => {
    const { model } = createFinanceReplayFixture('shared');
    const source = storySources(model);
    const assembly = source.businessStories.find(
      ({ id }) => id === 'accounting',
    )!.assembly;
    expect(assembly).toMatchObject({
      rootStoryRef: 'caller',
      roleBindings: [
        {
          slotStepRef: 'finance-slot',
          providerStoryId: 'finance',
          returnStepId: 'return',
        },
      ],
    });
    const replacement = { ...model, stories: [] };
    applyStorySources(replacement, source);
    expect(storyExecutionIndex(replacement).issueStories).toStrictEqual(
      storyExecutionIndex(model).issueStories,
    );
    expect(storySources(replacement)).toStrictEqual(source);
  });

  it('keeps a colliding input and local fact distinct when saving and editing', () => {
    const model = createProcurementModel();
    model.stories.push(createPaymentSource());
    const authored = storySources(model);
    const payment = authored.fulfillmentStories[0]!;
    const [sign, request] = payment.steps;
    if (sign?.operation !== 'issue' || request?.operation !== 'issue')
      throw new Error('Expected payment facts');
    payment.inputs.sign = sign.evidenceRef;
    request.basedOn = ['sign', 'input.sign'];
    request.pathParameters = {
      contract: { stepRef: 'input.sign', jsonpath: '$.id' },
    };
    model.stories = migrateStorySet(authored);
    const compiled = storyExecutionIndex(model).issueStories[0]!;
    const slot = compiled.inputs?.[0];
    expect(slot).toMatchObject({
      sourceId: 'sign',
      entityRef: sign.evidenceRef,
    });
    expect(slot?.id).not.toBe('sign');
    expect(compiled.steps[1]?.basedOn).toEqual(['sign', slot?.id]);
    expect(compiled.steps[1]?.pathParameters?.contract?.stepRef).toBe(slot?.id);
    expect(storySources(model)).toEqual(authored);

    sign.id = 'signed-contract';
    request.basedOn = ['signed-contract', 'input.sign'];
    model.stories = migrateStorySet(authored);
    expect(storyExecutionIndex(model).issueStories[0]?.inputs).toEqual([
      { id: 'sign', entityRef: sign.evidenceRef },
    ]);
    expect(storySources(model)).toEqual(authored);
  });

  it('round-trips source binding keys when the provider slot must have a distinct execution ID', () => {
    const { model } = createFinanceReplayFixture('shared');
    const authored = storySources(model);
    const assembly = authored.businessStories[0]!.assembly!;
    const binding = assembly.roleBindings![0]!;
    const provider = authored.fulfillmentStories.find(
      ({ id }) => id === binding.providerStoryId,
    )!;
    const issued = provider.steps.find((step) => step.operation === 'issue')!;
    provider.inputs[issued.id] = issued.evidenceRef;
    binding.inputBindings = { [issued.id]: 'earlier' };

    model.stories = migrateStorySet(authored);
    const slot = storyExecutionIndex(model).issueStories.find(
      ({ id }) => id === provider.id,
    )?.inputs?.[0];
    expect(slot?.sourceId).toBe(issued.id);
    const [plan] = storyCompositions(model);
    expect(plan?.roleBindings[0]?.inputBindings).toEqual({
      [slot!.id]: 'earlier',
    });
    expect(storySources(model)).toEqual(authored);
  });

  it('keeps breach anchors and compensation facts through projection', () => {
    const { model } = createFinanceReplayFixture('installments');
    const branch = storyExecutionIndex(model).issueStories.find(
      ({ kind }) => kind === 'breach_branch',
    )!;
    const source = storySources(model);
    const authored = source.fulfillmentStories.find(
      ({ id }) => id === branch.id,
    )!;
    expect(authored.forkedFrom).toEqual(branch.forkedFrom);
    expect(authored.steps.map((step) => [step.id, step.operation])).toEqual(
      branch.steps.map(({ id }) => [id, 'issue']),
    );
    const replacement = createEmptyDomainModel();
    applyStorySources(replacement, source);
    expect(replacement.stories).toStrictEqual(model.stories);
  });

  it('does not add synthetic facts or mutate authorization for a standalone read', () => {
    const model = createProcurementModel();
    const payment = createPaymentStory();
    const [sign, request] = payment.steps;
    const read: ReadStoryAST = {
      type: 'read_story',
      id: 'read.contract',
      title: 'Read the contract',
      origin: 'ai_derived',
      primaryContextRef: payment.primaryContextRef,
      prerequisites: [{ storyId: payment.id }],
      steps: [
        {
          id: 'get-contract',
          sequence: 1,
          actorRef: sign!.actorRef,
          deniedActorRefs: [request!.actorRef],
          readKind: 'canonical_detail',
          targetEntityRef: sign!.workObjectRef,
          sourceStepRef: `${payment.id}#${sign!.id}`,
          expect: { '$.quantity': 2 },
        },
      ],
    };
    model.stories = migrateExecutionStories(model, {
      stories: [payment],
      readStories: [read],
    });
    const source = storySources(model);
    expect(
      source.fulfillmentStories.find(({ id }) => id === read.id),
    ).toMatchObject({
      origin: 'ai_derived',
      steps: [
        {
          operation: 'read',
          scope: 'authorized',
          deniedActorRefs: [request!.actorRef],
        },
      ],
    });
    model.stories = migrateStorySet(source);
    expect(storyExecutionIndex(model).issueStories).toStrictEqual([payment]);
    expect(storyExecutionIndex(model).readStories).toStrictEqual([read]);
  });

  it('indexes legacy domain queries under their aggregate without dropping permission assertions', () => {
    const model = createCatalogModel();
    const { context, publisher, chapter, ops, admin } = catalogIds;
    const read: ReadStoryAST = {
      type: 'read_story',
      id: 'read.chapters',
      title: 'Read chapters',
      origin: 'authored',
      primaryContextRef: context,
      steps: [
        {
          id: 'chapters',
          sequence: 1,
          actorRef: ops,
          deniedActorRefs: [admin],
          readKind: 'contextual_collection',
          targetEntityRef: chapter,
          queryParams: { limit: 5 },
        },
      ],
    };
    model.stories.push(
      ...migrateExecutionStories(model, { readStories: [read] }),
    );
    const source = storySources(model);
    const chapters = source.domainStories.find(
      ({ id }) => id === 'read.chapters',
    );
    expect(chapters).toMatchObject({
      rootEntityRef: publisher,
      origin: 'authored',
      steps: [
        {
          operation: 'list',
          entityRef: chapter,
          deniedActorRefs: [admin],
          queryParams: { limit: 5 },
        },
      ],
    });
    const aggregate = storyExecutionIndex(model).domainStories;
    model.stories = migrateStorySet(source);
    expect(storyExecutionIndex(model).domainStories).toStrictEqual(aggregate);
    expect(storyExecutionIndex(model).readStories).toStrictEqual([
      { ...read, rootEntityRef: publisher },
    ]);
  });

  it('preserves authored scenes independently of the execution assembly header', () => {
    const { model } = createFinanceReplayFixture('shared');
    const source = storySources(model);
    const business = source.businessStories[0]!;
    business.provenance = 'record';
    business.scenes.unshift({
      kind: 'narrative',
      id: 'opening',
      sectionId: 'opening',
      title: 'Opening',
      text: 'The parties review the account.',
    });
    model.stories = migrateStorySet(source);
    upsertStoryComposition(model, {
      ...storyCompositions(model)[0]!,
      title: 'Updated execution title',
    });
    expect(storySources(model).businessStories[0]).toEqual({
      ...business,
      title: 'Updated execution title',
    });
  });

  it('projects a lost assembly provider as a diagnostic instead of inventing a narrative', () => {
    const model = createEmptyDomainModel();
    upsertStoryComposition(model, {
      type: 'journey',
      id: 'assembly',
      title: 'Unresolved journey',
      rootStoryId: 'unknown',
      prerequisiteBindings: [],
      roleBindings: [],
    });
    expect(model.stories[0]?.scenes).toEqual([
      {
        id: 'root',
        title: 'unknown',
        steps: [
          { kind: 'reference', id: 'root', storyRef: 'unknown', bindings: {} },
        ],
      },
    ]);
    expect(() => storySources(model)).toThrow(/Unknown story: unknown/);
  });

  it('does not replace any execution data on invalid cross-scene binding', () => {
    const model = createEmptyDomainModel();
    model.stories.push(createPaymentSource());
    const before = model.stories;
    const invalid: StorySet = { ...xiqiao, domainStories: [] };
    expect(() => applyStorySources(model, invalid)).toThrow(
      /unknown domain story/i,
    );
    expect(model.stories).toBe(before);
    expect(() => applyStorySources(model, xiqiao)).toThrow(
      /Cannot replace authored/,
    );
    expect(model).not.toHaveProperty('businessStories');
  });
});
