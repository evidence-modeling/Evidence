import { createEmptyDomainModel } from '@evidence/schema';
import { describe, expect, it } from 'vitest';
import { catalogIds, createCatalogModel } from '../testing/aggregateFixture.js';
import {
  createFinanceReplayFixture,
  createPaymentSource,
  createProcurementModel,
  evidenceScene,
} from '../testing/modelFixture.js';
import {
  storyCompositions,
  upsertStoryComposition,
} from './storyComposition.js';
import { applyStoryCatalog, authoredStories } from './storyCatalog.js';
import { evidenceStories, queryPrograms } from './operationFacts.js';
import { storyExecutionPlan } from './executionPlan.js';

describe('story source compilation', () => {
  it('keeps creation and query order without treating queries as evidence', () => {
    const model = createProcurementModel();
    const payment = createPaymentSource();
    const sign = evidenceScene(payment).steps[0]!;
    payment.scenes[0]!.steps.splice(1, 0, {
      kind: 'operation',
      id: 'inspect',
      actorRef: sign.actorRef,
      objectRef: sign.objectRef,
      targetRef: sign.id,
      activity: '查阅',
      scope: 'authorized',
      operation: { action: 'read', cardinality: 'one' },
    });
    applyStoryCatalog(model, [payment]);
    expect(evidenceStories(model)[0]?.steps.map((s) => s.id)).toEqual([
      'sign',
      'request',
      'confirm',
    ]);
    expect(queryPrograms(model)).toMatchObject([
      {
        evidenceStoryRef: payment.id,
        steps: [{ id: 'inspect', sourcePosition: 2 }],
      },
    ]);
    expect(authoredStories(model)).toEqual([payment]);
  });

  it('keeps role substitution and fact-only programmatic stories intact', () => {
    const { model } = createFinanceReplayFixture('shared');
    const source = authoredStories(model);
    const assembly = source.find(({ id }) => id === 'accounting')!.composition;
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
    applyStoryCatalog(replacement, source);
    expect(evidenceStories(replacement)).toStrictEqual(evidenceStories(model));
    expect(authoredStories(replacement)).toStrictEqual(source);
  });

  it('keeps a colliding input and local fact distinct when saving and editing', () => {
    const model = createProcurementModel();
    model.stories.push(createPaymentSource());
    const authored = authoredStories(model);
    const payment = authored[0]!;
    const [sign, request] = evidenceScene(payment).steps;
    if (!sign || !request) throw Error('Expected payment facts');
    payment.inputs.sign = sign.objectRef;
    request.basedOn = ['sign', 'input.sign'];
    request.pathParameters = {
      contract: { stepRef: 'input.sign', jsonpath: '$.id' },
    };
    model.stories = structuredClone(authored);
    const compiled = evidenceStories(model)[0]!;
    const slot = compiled.inputs?.[0];
    expect(slot).toMatchObject({
      sourceId: 'sign',
      entityRef: sign.objectRef,
    });
    expect(slot?.id).not.toBe('sign');
    expect(compiled.steps[1]?.basedOn).toEqual(['sign', slot?.id]);
    expect(compiled.steps[1]?.pathParameters?.contract?.stepRef).toBe(slot?.id);
    expect(authoredStories(model)).toEqual(authored);

    sign.id = 'signed-contract';
    request.basedOn = ['signed-contract', 'input.sign'];
    model.stories = structuredClone(authored);
    expect(evidenceStories(model)[0]?.inputs).toEqual([
      { id: 'sign', entityRef: sign.objectRef },
    ]);
    expect(authoredStories(model)).toEqual(authored);
  });

  it('round-trips source binding keys when the provider slot must have a distinct execution ID', () => {
    const { model } = createFinanceReplayFixture('shared');
    const authored = authoredStories(model);
    const assembly = authored.find((s) => s.composition)!.composition!;
    const binding = assembly.roleBindings![0]!;
    const provider = authored.find(({ id }) => id === binding.providerStoryId)!;
    const created = evidenceScene(provider).steps[0]!;
    provider.inputs[created.id] = created.objectRef;
    binding.inputBindings = { [created.id]: 'earlier' };

    model.stories = structuredClone(authored);
    const slot = evidenceStories(model).find(({ id }) => id === provider.id)
      ?.inputs?.[0];
    expect(slot?.sourceId).toBe(created.id);
    const [plan] = storyCompositions(model);
    expect(plan?.roleBindings[0]?.inputBindings).toEqual({
      [slot!.id]: 'earlier',
    });
    expect(authoredStories(model)).toEqual(authored);
  });

  it('keeps breach anchors and compensation facts through projection', () => {
    const { model } = createFinanceReplayFixture('installments');
    const branch = evidenceStories(model).find(
      ({ kind }) => kind === 'breach_branch',
    )!;
    const source = authoredStories(model);
    const authored = source.find(({ id }) => id === branch.id)!;
    expect(authored.forkedFrom).toEqual(branch.forkedFrom);
    expect(evidenceScene(authored).steps.map((step) => step.id)).toEqual(
      branch.steps.map((step) => step.id),
    );
    const replacement = { ...model, stories: [] };
    applyStoryCatalog(replacement, source);
    expect(replacement.stories).toEqual(model.stories);
  });

  it('retains explicit read permissions without producing synthetic evidence', () => {
    const model = createProcurementModel();
    const payment = createPaymentSource();
    const [sign, request] = evidenceScene(payment).steps;
    model.stories = [
      payment,
      {
        type: 'story',
        id: 'read.contract',
        title: 'Read the contract',
        origin: 'ai_derived',
        contextRef: payment.contextRef,
        inputs: {},
        prerequisites: [{ storyId: payment.id }],
        scenes: [
          {
            id: 'main',
            title: 'Read',
            steps: [
              {
                kind: 'operation',
                operation: { action: 'read', cardinality: 'one' },
                id: 'get-contract',
                activity: '查阅',
                scope: 'authorized',
                actorRef: sign!.actorRef,
                deniedActorRefs: [request!.actorRef],
                objectRef: sign!.objectRef,
                targetRef: 'payment#sign',
                expect: { '$.quantity': 2 },
              },
            ],
          },
        ],
      },
    ];
    expect(evidenceStories(model).map((s) => s.id)).toEqual([payment.id]);
    expect(queryPrograms(model)).toMatchObject([
      {
        origin: 'ai_derived',
        steps: [
          {
            operation: 'read',
            targetRef: 'payment#sign',
            deniedActorRefs: [request!.actorRef],
            expect: { '$.quantity': 2 },
          },
        ],
      },
    ]);
  });

  it('indexes resource queries under their aggregate without dropping permission assertions', () => {
    const model = createCatalogModel();
    const { context, publisher, chapter, ops, admin } = catalogIds;
    model.stories.push({
      type: 'story',
      id: 'read.chapters',
      title: 'Read chapters',
      origin: 'authored',
      contextRef: context,
      inputs: {},
      scenes: [
        {
          id: 'main',
          title: 'Read',
          steps: [
            {
              kind: 'operation',
              operation: { action: 'read', cardinality: 'many' },
              id: 'chapters',
              activity: '查阅',
              scope: 'authorized',
              actorRef: ops,
              deniedActorRefs: [admin],
              readKind: 'contextual_collection',
              objectRef: chapter,
              queryParams: { limit: 5 },
            },
          ],
        },
      ],
    });
    expect(queryPrograms(model)).toMatchObject([
      {
        rootEntityRef: publisher,
        origin: 'authored',
        steps: [
          {
            operation: 'list',
            objectRef: chapter,
            deniedActorRefs: [admin],
            queryParams: { limit: 5 },
          },
        ],
      },
    ]);
  });

  it('preserves authored scenes independently of the execution assembly header', () => {
    const { model } = createFinanceReplayFixture('shared');
    const source = authoredStories(model);
    const business = source.find((s) => s.composition)!;
    business.provenance = 'record';
    business.scenes.unshift({
      id: 'opening',
      title: 'Opening',
      steps: [
        {
          kind: 'narrative',
          id: 'opening',
          text: 'The parties review the account.',
        },
      ],
    });
    model.stories = structuredClone(source);
    upsertStoryComposition(model, {
      ...storyCompositions(model)[0]!,
      title: 'Updated execution title',
    });
    expect(authoredStories(model).find((s) => s.composition)).toEqual({
      ...business,
      title: 'Updated execution title',
    });
  });

  it('projects a lost assembly provider as a diagnostic instead of inventing a narrative', () => {
    const model = createEmptyDomainModel();
    upsertStoryComposition(model, {
      id: 'assembly',
      title: 'Unresolved composition',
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
    expect(
      storyExecutionPlan(model, 'assembly')?.diagnostics[0]?.message,
    ).toContain('unknown');
  });

  it('does not replace authored sources on an invalid reference', () => {
    const model = createProcurementModel();
    model.stories.push(createPaymentSource());
    const before = model.stories;
    const invalid = authoredStories(model);
    invalid[0]!.scenes[0]!.steps.push({
      kind: 'reference',
      id: 'missing',
      storyRef: 'absent',
      bindings: {},
    });
    expect(() => applyStoryCatalog(model, invalid)).toThrow(/absent/);
    expect(model.stories).toBe(before);
  });
});
