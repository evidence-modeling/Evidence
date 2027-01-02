import {
  applyStoryCatalog,
  authoredStories,
  evidenceStories,
  queryPrograms,
  type StoryStepAST,
} from '@evidence/model-core';
import {
  createPaymentSource,
  createProcurementModel,
} from '@evidence/model-core/testing';
import type { Story } from '@evidence/schema';
import { previewFlowRename } from '../operators/renameFlow.js';
import type { OperatorCommand } from '../operators/registry.js';
import { applyModelPatches } from './jsonPatches.js';
import { runMutation } from '../testing/runMutation.js';
import { removeAttributeMutator } from '../mutations/attributeMutations.js';
import { deleteRuleMutator } from '../mutations/ruleMutations.js';
import { createModelSession } from './createModelSession.js';

function paymentFixture() {
  const document = createProcurementModel();
  const story = createPaymentSource();
  return { document, story };
}

function paymentSession(simulated = false) {
  const { document, story } = paymentFixture();
  if (simulated) story.provenance = 'simulation';
  const payment = document.entities.find((e) => e.key === 'request.payment')!;
  payment.attributes!.push({
    name: 'memo',
    label: '备注',
    meaning: '付款备注',
    valueType: 'string',
    required: false,
  });
  const step = story.scenes[0]!.steps[1]!;
  if (step.kind !== 'operation' || !('values' in step) || !step.values)
    throw new Error('Expected a payment request');
  step.values.memo = '首款';
  applyStoryCatalog(document, [story]);
  const session = createModelSession({ document });
  const request = () => evidenceStories(session.getDocument())[0]!.steps[1]!;
  const replaceSample = (values: StoryStepAST['values']) => {
    const [source] = authoredStories(session.getDocument());
    const current = source.scenes[0]!.steps[1]!;
    if (current.kind !== 'operation' || !('values' in current))
      throw new Error('Expected a payment request');
    current.values = values;
    return session.dispatch({
      operator: 'upsert_stories',
      input: { storySources: { upsert: [source] } },
    });
  };
  return { session, request, replaceSample };
}

it('retells work around a payment without changing the evidence or losing corrections on undo', () => {
  const { session } = paymentSession();
  const before = session.getDocument();
  const [story] = authoredStories(before);
  const request = story.scenes[0]!.steps[1]!;
  if (request.kind !== 'operation') throw new Error('Expected a request');
  const preview = {
    kind: 'narrative' as const,
    id: 'preview',
    text: '读者试读文章',
    activity: { actor: '读者', activity: '试读', workObject: '文章' },
    group: '选购',
  };
  const after = {
    kind: 'narrative' as const,
    id: 'read',
    text: '读者阅读账单',
    activity: {
      actor: '读者',
      activity: '阅读',
      objectRef: request.objectRef,
      workObject: '账单',
    },
    group: '交付',
  };
  story.scenes[0]!.steps.splice(2, 0, after);
  story.scenes[0]!.steps.unshift(preview);
  const { document: first } = session.dispatch({
    operator: 'upsert_stories',
    input: { storySources: { upsert: [story] } },
  });
  expect(first.stories[0]!.scenes[0]!.steps[3]).toEqual(after);
  const [revised] = authoredStories(first);
  const scene = revised.scenes[0]!;
  scene.steps[0] = { ...preview, text: '读者先看了文章节选。' };
  scene.steps[2]!.annotation = '按订单核对';
  const { document: corrected } = session.dispatch({
    operator: 'upsert_stories',
    input: { storySources: { upsert: [revised] } },
  });
  expect(corrected.stories[0]!.scenes).toEqual(revised.scenes);
  const operations = corrected.stories[0]!.scenes[0]!.steps.filter(
    (step) => step.kind === 'operation',
  );
  expect(operations).toEqual([
    before.stories[0]!.scenes[0]!.steps[0],
    { ...request, annotation: '按订单核对' },
    before.stories[0]!.scenes[0]!.steps[2],
  ]);
  for (const invalid of [
    { ...after, id: 'request' },
    { ...after, text: ' ' },
    {
      ...after,
      activity: {
        ...after.activity,
        objectRef: '177da39a-0b05-4a2f-a60d-7295733618bd',
      },
    },
  ]) {
    const steps = scene.steps.map((step) =>
      step.id === 'read' ? invalid : step,
    );
    expect(() =>
      session.dispatch({
        operator: 'upsert_stories',
        input: {
          storySources: {
            upsert: [{ ...revised, scenes: [{ ...scene, steps }] }],
          },
        },
      }),
    ).toThrow();
    expect(session.getDocument()).toBe(corrected);
  }
  session.undo();
  expect(session.getDocument()).toBe(first);
  session.undo();
  expect(session.getDocument()).toEqual(before);
});

function paymentWithQuery() {
  const { document, story } = paymentFixture();
  const sign = story.scenes[0]!.steps[0]!;
  if (sign.kind !== 'operation') throw new Error('Expected a signing step');
  const query: Story = {
    type: 'story',
    id: 'payment-read',
    title: '核对签署记录',
    origin: 'authored',
    contextRef: story.contextRef,
    prerequisites: [{ storyId: story.id }],
    inputs: {},
    scenes: [
      {
        id: 'main',
        title: '付款查阅',
        steps: [
          {
            kind: 'operation',
            id: 'read',
            activity: '核对签署记录',
            operation: { action: 'read', cardinality: 'one' },
            scope: 'authorized',
            actorRef: sign.actorRef,
            objectRef: sign.objectRef,
            targetRef: `${story.id}#${sign.id}`,
          },
        ],
      },
    ],
  };
  applyStoryCatalog(document, [{ ...story, description: '原说明' }, query]);
  return { document, story, query };
}

it('clears only the requested description and keeps explicit read records intact on undo', () => {
  const { document, story, query } = paymentWithQuery();
  const [payment] = authoredStories(document);
  delete payment.description;
  const { document: changed, transaction } = createModelSession({
    document,
  }).dispatch({
    operator: 'upsert_stories',
    input: { storySources: { upsert: [payment] } },
  });
  expect(authoredStories(changed)).toEqual([story, query]);
  expect(queryPrograms(changed)).toEqual(queryPrograms(document));
  if (!transaction) throw new Error('Expected a description edit');
  expect(applyModelPatches(changed, transaction.inversePatches)).toEqual(
    document,
  );
});

it('preserves explicit queries on rule edits and migrates dependencies on rename', () => {
  const { document, story, query } = paymentWithQuery();
  const session = createModelSession({ document });
  session.dispatch({
    operator: 'mutate_rules',
    input: {
      upsert: [
        { ruleId: 'rule.contract-total', patch: { label: '汇总采购协议总额' } },
      ],
    },
  });
  const edited = session.getDocument();
  expect(queryPrograms(edited)).toEqual(queryPrograms(document));
  expect(authoredStories(edited)).toContainEqual(query);
  const rename = {
    source: { kind: 'story', id: story.id },
    mode: 'id',
    newId: 'procurement-payment',
  } as const;
  const { previewRevision } = previewFlowRename(edited, rename);
  session.dispatch({
    operator: 'rename_flow',
    input: { rename, previewRevision },
  });
  const renamed = session.getDocument();
  expect(authoredStories(renamed).find((s) => s.id === query.id)).toMatchObject(
    {
      prerequisites: [{ storyId: rename.newId }],
      scenes: [{ steps: [{ targetRef: 'procurement-payment#sign' }] }],
    },
  );
  expect(queryPrograms(renamed)).toMatchObject([
    {
      id: 'payment-read',
      prerequisites: [{ storyId: rename.newId }],
      steps: [{ sourceStepRef: 'procurement-payment#sign' }],
    },
  ]);
  session.dispatch({
    operator: 'delete_stories',
    input: { storyIds: ['payment-read'] },
  });
  expect(queryPrograms(session.getDocument())).toEqual([]);
  expect(session.undo()).toBe(true);
  expect(session.getDocument()).toBe(renamed);
});

it.each([false, true])(
  'keeps submitted payment independent when an amount becomes a reference (simulated: %s)',
  (simulated) => {
    const { session, request } = paymentSession(simulated);
    const original = session.getDocument();
    session.dispatch({
      operator: 'upsert_entities',
      input: {
        entities: [
          {
            ref: 'request.payment',
            attributes: {
              upsert: [
                {
                  attributeName: 'requested_minor_units',
                  patch: {
                    source: {
                      kind: 'reference',
                      entityRef:
                        evidenceStories(original)[0]!.steps[0]!.objectRef,
                      attribute: 'total_minor_units',
                    },
                  },
                },
              ],
            },
          },
        ],
      },
    });
    expect(request().values).toEqual({
      memo: '首款',
      expired_at: '2026-01-01T01:00:00Z',
    });
    expect(request().expect).toEqual(
      simulated ? undefined : { '$.requested_minor_units': 200 },
    );
    const [source] = authoredStories(session.getDocument());
    const submitted = source.scenes[0]!.steps[1]!;
    if (submitted.kind !== 'operation' || !('values' in submitted))
      throw new Error('Expected a payment request');
    expect(submitted.values).toEqual(request().values);
    expect(submitted.expect).toEqual(request().expect);
    expect(evidenceStories(session.getDocument())[0]!.steps[2]!.values).toEqual(
      {
        paid_minor_units: 200,
      },
    );
    expect(session.undo()).toBe(true);
    expect(session.getDocument()).toEqual(original);
  },
);

it.each([
  '$.requested_minor_units',
  '$["requested_minor_units"]',
  "$['requested_minor_units']",
])(
  'does not replace a conflicting assertion at %s when a field becomes a reference',
  (path) => {
    const { document, story } = paymentFixture();
    const [sign, request] = story.scenes[0]!.steps;
    if (sign.kind !== 'operation' || request.kind !== 'operation')
      throw new Error('Expected signing and payment request steps');
    request.expect = { [path]: 300 };
    applyStoryCatalog(document, [story]);
    const session = createModelSession({ document });
    const before = session.getDocument();
    expect(() =>
      session.dispatch({
        operator: 'upsert_entities',
        input: {
          entities: [
            {
              ref: 'request.payment',
              keyDataSources: [
                {
                  attribute: 'requested_minor_units',
                  decision: {
                    kind: 'direct',
                    source: {
                      kind: 'reference',
                      entityRef: sign.objectRef,
                      attribute: 'total_minor_units',
                    },
                  },
                },
              ],
            },
          ],
        },
      }),
    ).toThrow(/样本与预期值冲突/);
    expect(session.getDocument()).toBe(before);
  },
);

it('restores changed and omitted sample fields across undo and redo', () => {
  const { session, request, replaceSample } = paymentSession();
  const original = request();
  const revised = { ...original.values, requested_minor_units: 350 };
  const { document: first } = replaceSample(revised);
  expect(request()).toEqual({ ...original, values: revised });
  const replacement = {
    requested_minor_units: 400,
    expired_at: original.values.expired_at,
  };
  const { document: second } = replaceSample(replacement);
  expect(request().values).toEqual(replacement);
  expect(authoredStories(second)[0]!.scenes[0]!.steps[1]).toHaveProperty(
    'values',
    replacement,
  );
  expect(session.undo()).toBe(true);
  expect(session.getDocument()).toBe(first);
  expect(request().values).toEqual(revised);
  expect(session.redo()).toBe(true);
  expect(session.getDocument()).toBe(second);
  expect(request().values).not.toHaveProperty('memo');
  expect(session.undo()).toBe(true);
  expect(session.undo()).toBe(true);
  expect(request()).toEqual(original);
});

it('allows explicitly clearing a sample when its inputs are optional', () => {
  const { document, story } = paymentFixture();
  applyStoryCatalog(document, [story]);
  const confirmation = document.entities.find(
    (e) => e.key === 'confirmation.payment',
  )!;
  confirmation.attributes!.find(
    (a) => a.name === 'paid_minor_units',
  )!.required = false;
  const [edited] = authoredStories(document);
  const confirm = edited.scenes[0]!.steps[2]!;
  if (confirm.kind !== 'operation' || !('values' in confirm))
    throw new Error('Expected payment confirmation');
  confirm.values = {};
  const next = createModelSession({ document }).dispatch({
    operator: 'upsert_stories',
    input: { storySources: { upsert: [edited] } },
  });
  expect(evidenceStories(next.document)[0]!.steps[2]!.values).toEqual({});
});

it('rejects missing required or unknown sample fields without changing history', () => {
  const { session, request, replaceSample } = paymentSession();
  const before = session.getDocument();
  for (const values of [
    { ...request().values, unknown: 'unexpected' },
    { expired_at: request().values.expired_at },
    {},
  ]) {
    expect(() => replaceSample(values)).toThrow();
    expect(session.getDocument()).toBe(before);
  }
  expect(session.undo()).toBe(false);
});

it('rolls back broken dependencies and fork anchors and records edits in session history', () => {
  const { document, story } = paymentFixture();
  applyStoryCatalog(document, [story]);
  const scene = story.scenes[0]!;
  const [sign, request, confirm] = scene.steps;
  if (confirm.kind !== 'operation' || !('basedOn' in confirm))
    throw new Error('Expected payment confirmation');
  const child: Story = {
    type: 'story',
    kind: 'breach_branch',
    id: 'child',
    title: '子故事',
    contextRef: story.contextRef,
    inputs: {},
    forkedFrom: {
      storyId: story.id,
      stepId: request.id,
      triggerRuleRef: 'rule.payment-completed',
    },
    scenes: [
      {
        id: 'main',
        title: '逾期付款',
        steps: [{ ...confirm, basedOn: [`${story.id}#${request.id}`] }],
      },
    ],
  };
  const { document: before } = createModelSession({ document }).dispatch({
    operator: 'upsert_stories',
    input: { storySources: { upsert: [child] } },
  });
  const session = createModelSession({ document: before });
  const rejected: OperatorCommand[] = [
    { operator: 'delete_stories', input: { storyIds: [story.id] } },
    {
      operator: 'upsert_stories',
      input: {
        storySources: {
          upsert: [
            { ...story, scenes: [{ ...scene, steps: [sign, confirm] }] },
          ],
        },
      },
    },
    {
      operator: 'delete_entities',
      input: {
        entityRefs: ['462c8452-5d3d-53b2-a9a6-e4450c3c83f1'],
        cascade: true,
      },
    },
    {
      operator: 'upsert_stories',
      input: {
        storySources: {
          upsert: [
            {
              ...story,
              scenes: [{ ...scene, steps: [confirm, request, sign] }],
            },
          ],
        },
      },
    },
  ];
  for (const command of rejected) {
    expect(() => session.dispatch(command)).toThrow();
    expect(session.getDocument()).toBe(before);
  }
  expect(() =>
    runMutation(before, (draft) =>
      removeAttributeMutator(
        draft,
        '462c8452-5d3d-53b2-a9a6-e4450c3c83f1',
        'paid_minor_units',
        { cascade: true },
      ),
    ),
  ).toThrow();
  expect(() =>
    runMutation(before, (draft) =>
      deleteRuleMutator(draft, 'rule.payment-completed', { cascade: true }),
    ),
  ).toThrow();
  session.dispatch({
    operator: 'upsert_stories',
    input: {
      storySources: { upsert: [{ ...child, title: '逾期' }] },
    },
  });
  expect(session.undo()).toBe(true);
  expect(session.getDocument().stories[1].title).toBe('子故事');
  expect(session.redo()).toBe(true);
  expect(session.getDocument().stories[1].title).toBe('逾期');
  session.dispatch({
    operator: 'delete_stories',
    input: { storyIds: ['child'] },
  });
  session.dispatch({
    operator: 'upsert_stories',
    input: {
      storySources: {
        upsert: [{ ...story, scenes: [{ ...scene, steps: [sign, request] }] }],
      },
    },
  });
  expect(session.getDocument().stories[0].scenes[0].steps).toHaveLength(2);
});
