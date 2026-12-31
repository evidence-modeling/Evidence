import { describe, expect, it } from 'vitest';
import {
  createEmptyDomainModel,
  isJsonValue,
  type Assumption,
} from '@evidence/schema';
import type { ChangePlan } from '@evidence/model-core/change-plan';
import {
  parseModelSourceFiles,
  serializeDomainModel,
  storyCompositions,
} from '@evidence/model-core';
import {
  createCatalogModel,
  createPaymentStory,
  createProcurementModel,
} from '@evidence/model-core/testing';
import { createModelSession } from '../session/createModelSession.js';
import { resolveEntityInDraft } from '../mutations/resolveRef.js';
import { applyModelPatches } from '../session/jsonPatches.js';
import { planOperator } from './planOperator.js';

describe('batch model commands', () => {
  it('normalizes role keys and replaces only the cast in a cast-only upsert', () => {
    const document = createProcurementModel();
    const story = createPaymentStory();
    const roleRef = story.steps[0]!.actorRef;
    const { document: saved, result } = createModelSession({
      document,
    }).dispatch({
      operator: 'upsert_stories',
      input: {
        stories: [
          {
            kind: 'fulfillment',
            story: {
              ...story,
              cast: [{ roleRef: 'role.buyer', name: ' 小林 ' }],
            },
          },
          {
            kind: 'fulfillment',
            story: {
              ...story,
              id: 'consumer',
              prerequisites: [{ storyId: story.id, alias: 'first' }],
            },
          },
        ],
        journeys: [
          {
            type: 'journey',
            id: 'replay',
            title: '重演',
            rootStoryId: 'consumer',
            roleBindings: [],
            prerequisiteBindings: [
              {
                targetRef: 'first',
                instanceOverrides: {
                  cast: [{ roleRef: 'role.buyer', name: '小周' }],
                },
              },
            ],
          },
        ],
      },
    });
    expect(result.createdIds).toEqual([story.id, 'consumer', 'replay']);
    const reloaded = parseModelSourceFiles(serializeDomainModel(saved), {
      validate: true,
    });
    expect(reloaded.issues).toEqual([]);
    const persistedStory = reloaded.document.stories.find(
      ({ id }) => id === story.id,
    );
    expect(persistedStory?.cast).toEqual([{ roleRef, name: '小林' }]);
    const [persistedJourney] = storyCompositions(reloaded.document);
    expect(
      persistedJourney?.prerequisiteBindings[0]?.instanceOverrides?.cast,
    ).toEqual([{ roleRef, name: '小周' }]);
    const edited = createModelSession({ document: saved }).dispatch({
      operator: 'upsert_stories',
      input: {
        stories: [{ kind: 'fulfillment', storyId: story.id, cast: [] }],
      },
    }).document;
    expect(edited.stories[0]).toEqual({ ...saved.stories[0], cast: [] });
  });

  it('rejects unknown, duplicate, non-role, and unused cast refs', () => {
    const document = createProcurementModel();
    const story = createPaymentStory();
    const roleRef = story.steps[0]!.actorRef;
    const save = (cast: NonNullable<typeof story.cast>) =>
      createModelSession({ document }).dispatch({
        operator: 'upsert_stories',
        input: {
          stories: [{ kind: 'fulfillment', story: { ...story, cast } }],
        },
      });
    expect(() => save([{ roleRef: 'role.missing', name: '小林' }])).toThrow(
      'role.missing',
    );
    expect(() =>
      save([
        { roleRef, name: '小林' },
        { roleRef: 'role.buyer', name: '小周' },
      ]),
    ).toThrow('duplicate cast binding');
    expect(() =>
      save([{ roleRef: story.primaryContextRef, name: '小林' }]),
    ).toThrow('expected a role');
    expect(() =>
      save([{ roleRef: 'role.catalogue-item', name: '小林' }]),
    ).toThrow('must act or receive');
    expect(document.stories).toEqual([]);
  });

  it('validates mutual story and assumption references against the complete batch', () => {
    const document = createProcurementModel();
    const original = structuredClone(document);
    const story = createPaymentStory();
    const alternate = { ...story, id: 'alternate' };
    const assumption: Assumption = {
      type: 'assumption',
      id: 'contract-version',
      category: 'variation_point',
      status: 'ai_assumed',
      impact: 'high',
      summary: '合同版本',
      rationale: '付款期限取决于签署的版本',
      currentChoice: '基础版',
      alternatives: [
        { id: 'extended', label: '扩展版', businessEffect: '延长付款期限' },
      ],
      targetRefs: [
        { storyId: story.id, stepId: 'sign' },
        { storyId: alternate.id, stepId: 'sign' },
      ],
    };
    const save = (assumptionRefs: string[]) =>
      createModelSession({ document }).dispatch({
        operator: 'upsert_stories',
        input: {
          stories: [
            { kind: 'fulfillment', story: { ...story, assumptionRefs } },
            {
              kind: 'fulfillment',
              story: { ...alternate, assumptionRefs: [assumption.id] },
            },
          ],
          assumptions: [assumption],
        },
      });

    expect(() => save(['missing'])).toThrow(
      "Invalid review reference 'missing'",
    );
    expect(() => save([assumption.id, assumption.id])).toThrow(
      'stories[0].assumptionRefs[1]',
    );
    expect(document).toEqual(original);

    const editResult = save([assumption.id]);
    if (!editResult.transaction) throw new Error('Expected a story edit');
    expect(editResult.document.stories.map((s) => s.assumptionRefs)).toEqual([
      [assumption.id],
      [assumption.id],
    ]);
    expect(editResult.document.assumptions).toEqual([assumption]);
    expect(
      applyModelPatches(
        editResult.document,
        editResult.transaction.inversePatches,
      ),
    ).toEqual(document);
  });

  it('preserves HTTP assertions across narration edits, replacements and undo', () => {
    const document = createProcurementModel();
    const story = createPaymentStory();
    const sign = story.steps[0]!;
    sign.expect = { '$.total_minor_units': 200 };
    const saved = createModelSession({ document }).dispatch({
      operator: 'upsert_stories',
      input: { stories: [{ kind: 'fulfillment', story }] },
    }).document;
    const edit = (
      model: typeof document,
      patch: { expect?: Record<string, unknown>; narration?: string },
    ) =>
      createModelSession({ document: model }).dispatch({
        operator: 'upsert_stories',
        input: {
          stories: [
            {
              kind: 'fulfillment',
              storyId: story.id,
              steps: { upsert: [{ id: sign.id, ...patch }] },
            },
          ],
        },
      });
    const updated = edit(saved, { narration: '买方签署采购协议。' }).document;
    expect(updated.stories[0]!.steps[0]!.expect).toEqual(sign.expect);
    const replacement = { '$.quantity': 2 };
    const changed = edit(updated, { expect: replacement });
    if (!changed.transaction) throw new Error('Expected a story edit');
    expect(changed.document.stories[0]!.steps[0]!.expect).toEqual(replacement);
    expect(
      applyModelPatches(changed.document, changed.transaction.inversePatches),
    ).toEqual(updated);
  });

  it('protects target actors and sample fields used by story steps', () => {
    const document = createProcurementModel();
    const story = createPaymentStory();
    const sign = story.steps[0]!;
    const buyer = document.entities.find(({ id }) => id === sign.actorRef)!;
    const auditor = {
      ...buyer,
      id: '177da39a-0b05-4a2f-a60d-7295733618bd',
      key: 'role.auditor',
      name: 'Auditor',
      label: '审计员',
    };
    document.entities.push(auditor);
    sign.targetActorRef = auditor.id;
    document.stories.push(story);
    const original = structuredClone(document);
    expect(() =>
      createModelSession({ document }).dispatch({
        operator: 'delete_entities',
        input: { entityRefs: [auditor.key], cascade: true },
      }),
    ).toThrow(expect.objectContaining({ code: 'entity.referenced' }));
    for (const attributes of [
      { remove: ['quantity'], cascade: true },
      {
        upsert: [
          { attributeName: 'quantity', patch: { name: 'contract_quantity' } },
        ],
      },
    ])
      expect(() =>
        createModelSession({ document }).dispatch({
          operator: 'upsert_entities',
          input: { entities: [{ ref: sign.workObjectRef, attributes }] },
        }),
      ).toThrow(expect.objectContaining({ code: 'attribute.referenced' }));
    expect(document).toEqual(original);
  });

  it.each([
    ['notes', 'patch'],
    ['counterexamples', 'patch'],
    ['notes', 'definition'],
    ['counterexamples', 'definition'],
  ] as const)(
    'clears explicit undefined %s in a rule %s without clearing the omitted field',
    (field, mode) => {
      const session = createModelSession({ document: createCatalogModel() });
      const ruleId = 'has-content';
      const metadata = {
        notes: '出版前复核章节。',
        counterexamples: [
          {
            id: 'early',
            title: '缺少章节',
            storyId: 'publish',
            atStepId: 'new',
            inputs: { status: 'published' },
          },
        ],
      };
      const { document: before } = session.dispatch({
        operator: 'mutate_rules',
        input: { upsert: [{ ruleId, patch: metadata }] },
      });
      const patch =
        field === 'notes'
          ? { notes: undefined }
          : { counterexamples: undefined };
      const original = before.rules.find(({ id }) => id === ruleId);
      if (
        original?.kind !== 'precondition' &&
        original?.kind !== 'eligibility' &&
        original?.kind !== 'invariant'
      )
        throw Error('Missing guard');
      const {
        notes: _notes,
        counterexamples: _examples,
        ...definition
      } = original;
      const command = {
        operator: 'mutate_rules' as const,
        input: {
          upsert: [
            mode === 'patch'
              ? { ruleId, patch }
              : { rule: { ...definition, ...patch } },
          ],
        },
      };
      const { plan } = planOperator(before, command);
      const built = plan.build(session.version());
      expect(isJsonValue(built)).toBe(true);
      const replay: ChangePlan = JSON.parse(JSON.stringify(built));
      const candidate = session.preparePlan(replay, {
        contexts: 'all',
        createContexts: true,
        allowHostCommands: true,
      });
      if (candidate.status !== 'prepared')
        throw new Error(JSON.stringify(candidate));
      const { document: dispatched } = session.dispatch(command);
      const kept = field === 'notes' ? 'counterexamples' : 'notes';
      for (const document of [candidate.document, dispatched]) {
        const rule = document.rules.find(({ id }) => id === ruleId);
        expect(rule).not.toHaveProperty(field);
        expect(rule).toHaveProperty(kept, metadata[kept]);
      }
    },
  );

  it.each(['patch', 'definition'] as const)(
    'replays an explicit attribute notes clear in a %s without losing other metadata',
    (mode) => {
      const model = createProcurementModel();
      const ref = createPaymentStory().steps[0]!.workObjectRef;
      const quantity = model.entities
        .find(({ id }) => id === ref)!
        .attributes!.find(({ name }) => name === 'quantity')!;
      quantity.notes = '旧的说明';
      const session = createModelSession({ document: model });
      const field =
        mode === 'patch'
          ? { attributeName: quantity.name, patch: { notes: undefined } }
          : { ...quantity, notes: undefined };
      const command = {
        operator: 'upsert_entities' as const,
        input: { entities: [{ ref, attributes: { upsert: [field] } }] },
      };
      const built = planOperator(model, command).plan.build(session.version());
      expect(isJsonValue(built)).toBe(true);
      const candidate = session.preparePlan(JSON.parse(JSON.stringify(built)), {
        contexts: 'all',
        createContexts: true,
        allowHostCommands: true,
      });
      if (candidate.status !== 'prepared')
        throw Error(JSON.stringify(candidate));
      const { document } = session.dispatch(command);
      expect(document).toEqual(candidate.document);
      const saved = document.entities
        .find(({ id }) => id === ref)!
        .attributes!.find(({ name }) => name === 'quantity');
      expect(saved).toMatchObject({
        required: true,
        keyData: true,
        meaning: quantity.meaning,
      });
      expect(saved).not.toHaveProperty('notes');
      expect(session.undo()).toBe(true);
      expect(session.getDocument()).toBe(model);
    },
  );

  it('resolves keys and UUIDs and rolls back a rejected batch', () => {
    const document = createProcurementModel();
    const [entity] = document.entities;
    expect(resolveEntityInDraft(document, entity!.key)).toBe(
      resolveEntityInDraft(document, entity!.id),
    );
    expect(() =>
      resolveEntityInDraft(document, entity!.key, 'proposal'),
    ).toThrow(expect.objectContaining({ code: 'entity.shape' }));
    const original = structuredClone(document);
    expect(() =>
      createModelSession({ document }).dispatch({
        operator: 'upsert_entities',
        input: {
          entities: [
            { ref: entity!.key, label: '新名称' },
            { ref: 'missing', label: '找不到对象' },
          ],
        },
      }),
    ).toThrow();
    expect(document).toEqual(original);
    const editResult = createModelSession({ document }).dispatch({
      operator: 'upsert_entities',
      input: { entities: [{ ref: entity!.key, label: '新名称' }] },
    });
    if (!editResult.transaction) throw new Error('Expected a rename');
    expect(editResult.transaction.rationale).toBe('重命名「新名称」');
    expect(
      applyModelPatches(
        editResult.document,
        editResult.transaction.inversePatches,
      ),
    ).toEqual(document);
  });

  it('creates a domain aggregate and saves only UUID references', () => {
    const { document } = createModelSession({
      document: createEmptyDomainModel(),
    }).dispatch({
      operator: 'upsert_entities',
      input: {
        entities: [
          {
            key: 'thing.room',
            label: '房间',
            category: 'participant',
            kind: 'thing',
            contextRef: 'context.rooms',
          },
          {
            key: 'context.rooms',
            label: '房屋档案',
            category: 'context',
            kind: 'domain',
            rootRefs: ['thing.room'],
          },
        ],
      },
    });
    const domain = resolveEntityInDraft(document, 'context.rooms');
    const room = resolveEntityInDraft(document, 'thing.room');
    expect(domain).toHaveProperty('rootRefs', [room.id]);
    expect(room).toHaveProperty('contextRef', domain.id);
  });
});
