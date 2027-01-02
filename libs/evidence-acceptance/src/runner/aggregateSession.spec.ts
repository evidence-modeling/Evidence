import { expect, it } from 'vitest';
import {
  createCatalogModel,
  catalogIds,
  evidenceScene,
} from '@evidence/model-core/testing';
import { buildDelivery } from '@evidence/api';
import { createAcceptanceModel, EXAMPLE_AS_OF } from '@evidence/api/testing';
import {
  compileAcceptancePlan,
  projectAcceptanceTests,
  validateAcceptancePlan,
} from '@evidence/acceptance-compiler';
import { workspaceConfigSchema } from '@evidence/delivery-contracts';
import { startChainSession } from './chainSession.js';
import { parseSuite, suiteManifest } from '../suite/schema.js';
import { renderCompiledAcceptancePlan } from '../renderers/suiteRenderer.js';

it('runs the authored foreign catalog actor and its forbidden-field check with authentication off', async () => {
  const model = createCatalogModel();
  const story = model.stories[0]!;
  const scene = story.scenes[0]!;
  for (const step of scene.steps) {
    if (step.kind !== 'operation') throw Error('Missing catalog operation');
    step.actorSlot = 'foreign';
  }
  const { delivery: policy, acceptance } = workspaceConfigSchema.parse({
    delivery: { auth: { scheme: 'none' } },
  });
  const delivery = buildDelivery(model, policy);
  const projection = projectAcceptanceTests(
    model,
    delivery.routes,
    undefined,
    delivery.openapi,
    { delivery, execution: { auth: policy.auth, acceptance } },
  );
  const compiled = compileAcceptancePlan(model, projection, undefined, policy);
  const files = renderCompiledAcceptancePlan(compiled, delivery);
  const authored = parseSuite(files[suiteManifest]!).data.flows.find(
    ({ id }) => id === story.id,
  )!;
  expect(
    authored.steps.filter(({ stepKind }) => stepKind === 'domain_write'),
  ).toEqual(
    scene.steps.map(({ id }) =>
      expect.objectContaining({
        occurrenceId: `${story.id}#${id}`,
        actorSlot: 'foreign',
      }),
    ),
  );
  const altered = structuredClone(compiled.plan);
  const forbidden = altered.data.flows.find(
    ({ derivation }) => derivation?.rule === 'input.forbidden_field',
  )!;
  const request = forbidden.steps.at(-1)!;
  expect(request.actorSlot).toBe('foreign');
  request.actorSlot = 'primary';
  expect(() => validateAcceptancePlan(altered)).toThrow(
    `Invalid negative source in ${forbidden.id}`,
  );
  request.actorSlot = 'foreign';
  const mismatchedWrite = altered.data.flows
    .find(({ id }) => id === story.id)!
    .steps.find(({ occurrenceId }) => occurrenceId === 'publish#new')!;
  mismatchedWrite.actorSlot = 'primary';
  expect(() => validateAcceptancePlan(altered)).toThrow(
    'Invalid HTTP check specification in publish#new-discover',
  );

  const session = await startChainSession(
    projection,
    {
      ...delivery,
      model,
      document: delivery.openapi,
      contextIds: [catalogIds.context],
    },
    story.id,
    { mode: 'stub' },
    new AbortController().signal,
  );
  try {
    const steps = session.snapshot().steps;
    expect(steps.map(({ ref }) => ref)).toEqual(
      expect.arrayContaining(scene.steps.map(({ id }) => `${story.id}#${id}`)),
    );
    for (const { ref } of steps) {
      const { receipt } = await session.invoke({ stepRef: ref });
      expect(receipt.passed, JSON.stringify(receipt)).toBe(true);
    }
    const { receipt } = await session.invoke({
      stepRef: forbidden.derivation!.sourceStepRef,
      caseId: forbidden.id,
    });
    expect(receipt.passed, JSON.stringify(receipt)).toBe(true);
  } finally {
    await session.close();
  }
});

it('runs a filtered list with the created publisher and its bound chapter identity', async () => {
  const model = createCatalogModel();
  const { chapter, admin, context } = catalogIds;
  const story = model.stories[0]!;
  const scene = story.scenes[0]!;
  const add = scene.steps[1]!;
  if (!('values' in add)) throw Error('Missing chapter');
  model.entities
    .find(({ id }) => id === chapter)!
    .attributes!.push({
      name: 'publisher_id',
      label: '出版方编号',
      meaning: '章节所属的出版方',
      valueType: 'id',
      required: true,
    });
  add.uses = { publisher_id: 'new' };
  scene.steps.splice(
    2,
    0,
    { ...add, id: 'second', values: { title: 'Questions & answers' } },
    {
      id: 'search',
      kind: 'operation',
      operation: { action: 'read', cardinality: 'many' },
      activity: 'search',
      objectRef: chapter,
      actorRef: admin,
      scope: 'authorized',
      parentRef: 'new',
      queryParams: { title: 'Questions & answers' },
      expect: { count: 1 },
    },
  );
  const delivery = buildDelivery(model);
  const suite = projectAcceptanceTests(
    model,
    delivery.routes,
    story.id,
    delivery.openapi,
    { delivery, includeDerivedNegative: false },
  );
  const session = await startChainSession(
    suite,
    { ...delivery, model, document: delivery.openapi, contextIds: [context] },
    story.id,
    { mode: 'stub' },
    new AbortController().signal,
  );
  try {
    for (const { ref } of session.snapshot().steps) {
      const { receipt } = await session.invoke({ stepRef: ref });
      expect(receipt.passed, JSON.stringify(receipt)).toBe(true);
      if (ref === 'publish#search') {
        expect(receipt.url).toContain('?title=Questions+%26+answers');
        expect(receipt.body).toMatchObject({ total: 1 });
      }
    }
  } finally {
    await session.close();
  }
});

it.each([10, 9])(
  'checks the payment confirmation for %i units against its originating aggregate over HTTP',
  async (quantity) => {
    const model = createAcceptanceModel();
    const catalog = createCatalogModel();
    const { publisher, context, admin } = catalogIds;
    model.entities.push(...catalog.entities);
    model.rules.push(...catalog.rules);
    model.relationships.push(...catalog.relationships);
    model.stories = [
      model.stories.find(({ id }) => id === 'payment')!,
      ...catalog.stories,
    ];
    model.manifest.entryContextRefs.push(context);
    const payment = model.stories[0]!;
    const [sign, request, confirm] = evidenceScene(payment).steps;
    request!.values.quantity = quantity;
    const paid = quantity === 10;
    payment.inputs = { book: publisher };
    sign!.uses = { book: 'input.book' };
    model.rules.push({
      type: 'rule',
      id: 'paid-in-full',
      kind: 'precondition',
      contextRef: context,
      label: '核对到账金额',
      description: '核对回执后才可登记收款',
      trigger: { event: 'before_write', subjectRef: publisher },
      bindings: { receipt: { ref: confirm!.objectRef } },
      expression: "next.status != 'paid' || receipt.total_amount == 500",
      resultType: 'bool',
    });
    catalog.stories[0]!.scenes[0]!.steps.length = 1;
    model.stories.push({
      type: 'story',
      id: 'verify-payment',
      title: '核对到账',
      contextRef: context,
      rootEntityRef: publisher,
      inputs: { book: publisher, proof: confirm!.objectRef },
      scenes: [
        {
          id: 'main',
          title: '核对到账',
          steps: [
            {
              id: 'verify',
              kind: 'operation',
              operation: { action: 'update', mode: 'partial' },
              activity: '登记收款',
              objectRef: publisher,
              actorRef: admin,
              asOf: EXAMPLE_AS_OF,
              targetRef: 'input.book',
              uses: { receipt: 'input.proof' },
              values: { status: 'paid' },
              ...(!paid && {
                expect: { '$.status': 409, '$.failedRuleRef': 'paid-in-full' },
              }),
            },
            {
              id: 'check',
              kind: 'operation',
              operation: { action: 'read', cardinality: 'one' },
              activity: '复核收款状态',
              objectRef: publisher,
              actorRef: admin,
              asOf: EXAMPLE_AS_OF,
              targetRef: 'input.book',
              scope: 'authorized',
              expect: { status: paid ? 'paid' : 'draft' },
            },
          ],
        },
      ],
    });
    const id = 'book-payment';
    model.stories.push({
      type: 'story',
      id,
      title: '出版方收款',
      inputs: {},
      provenance: 'record',
      scenes: [
        {
          id: 'launch',
          title: '登记出版方',
          steps: [
            {
              kind: 'reference',
              id: 'catalog',
              storyRef: 'publish',
              bindings: {},
            },
          ],
        },
        {
          id: 'pay',
          title: '付款',
          steps: [
            {
              kind: 'reference',
              id: 'charge',
              storyRef: payment.id,
              bindings: { book: 'catalog#new' },
            },
          ],
        },
        {
          id: 'verify',
          title: '核对到账',
          steps: [
            {
              kind: 'reference',
              id: 'paid',
              storyRef: 'verify-payment',
              bindings: { book: 'catalog#new', proof: 'charge#confirmed' },
            },
          ],
        },
      ],
    });
    const delivery = buildDelivery(model);
    const suite = projectAcceptanceTests(
      model,
      delivery.routes,
      id,
      delivery.openapi,
      { delivery },
    );
    const session = await startChainSession(
      suite,
      {
        ...delivery,
        model,
        document: delivery.openapi,
        contextIds: [
          ...new Set(delivery.routes.map(({ contextRef }) => contextRef)),
        ],
      },
      id,
      { mode: 'stub' },
      new AbortController().signal,
    );
    try {
      const steps = session.snapshot().steps;
      for (const { ref } of steps) {
        const { receipt } = await session.invoke({ stepRef: ref });
        expect(receipt.passed, JSON.stringify(receipt)).toBe(true);
      }
      const observed = session.snapshot().steps;
      if (!paid)
        expect(
          observed.find((s) => s.ref.endsWith('#verify'))?.receipt?.body,
        ).toMatchObject({ status: 409, failedRuleRef: 'paid-in-full' });
      expect(observed.at(-1)?.receipt?.body).toMatchObject({
        status: paid ? 'paid' : 'draft',
      });
    } finally {
      await session.close();
    }
  },
);

it.each(['singleton', 'collection'])(
  'runs the %s lifecycle and derived rejections through the HTTP stub, including PUT and DELETE',
  async (shape) => {
    const model = createCatalogModel();
    if (shape === 'singleton')
      model.relationships[0]!.sourceCardinality = { min: 0, max: 1 };
    const story = model.stories[0]!;
    const scene = story.scenes[0]!;
    const entity = model.entities.find(({ id }) => id === catalogIds.chapter)!;
    entity.attributes!.push({
      name: 'heading',
      label: '章节标题',
      meaning: '目录中的展示名称',
      valueType: 'string',
      required: true,
      derivedByRuleRef: 'rule.heading',
    });
    model.rules.push({
      type: 'rule',
      id: 'rule.heading',
      kind: 'derivation',
      contextRef: catalogIds.context,
      label: '章节标题',
      description: '在章节名称前加上统一前缀。',
      bindings: { chapter: { ref: entity.id } },
      expression: '"Chapter: " + chapter.title',
      target: { entityRef: entity.id, attribute: 'heading' },
      resultType: 'string',
    });
    const chapter = {
      kind: 'operation' as const,
      objectRef: catalogIds.chapter,
      actorRef: catalogIds.admin,
      targetRef: 'add',
    };
    scene.steps.splice(
      2,
      0,
      {
        ...chapter,
        id: 'revise',
        operation: { action: 'update', mode: 'full' },
        activity: 'revise',
        values: { title: 'Revised' },
      },
      {
        ...chapter,
        id: 'read',
        operation: { action: 'read', cardinality: 'one' },
        activity: 'read',
        scope: 'authorized',
        expect: { '$.heading': 'Chapter: Revised' },
      },
      {
        ...chapter,
        id: 'remove',
        operation: { action: 'delete' },
        activity: 'remove',
      },
      { ...scene.steps[1]!, id: 'restore' },
    );
    const delivery = buildDelivery(model);
    const suite = projectAcceptanceTests(
      model,
      delivery.routes,
      undefined,
      delivery.openapi,
      { delivery },
    );
    const files = renderCompiledAcceptancePlan(
      compileAcceptancePlan(model, suite),
      delivery,
      true,
    );
    const requests = Object.entries(files)
      .filter(([path]) => path.endsWith('.bru'))
      .map(([, value]) => value)
      .join('\n');
    for (const text of [
      'patch {',
      'put {',
      'delete {',
      'If-Match: {{etag_',
      'script:post-response {',
      'bru.setVar("etag_',
      'auth_foreign_',
    ])
      expect(requests.includes(text), text).toBe(true);
    const session = await startChainSession(
      suite,
      {
        ...delivery,
        model,
        document: delivery.openapi,
        contextIds: [catalogIds.context],
      },
      story.id,
      { mode: 'stub' },
      new AbortController().signal,
    );
    try {
      for (const step of session.snapshot().steps) {
        const { receipt } = await session.invoke({ stepRef: step.ref });
        expect(receipt.passed, JSON.stringify(receipt)).toBe(true);
        for (const caseId of step.caseIds) {
          const result = await session.invoke({ stepRef: step.ref, caseId });
          expect(
            result.receipt.passed,
            caseId + JSON.stringify(result.receipt),
          ).toBe(true);
        }
      }
    } finally {
      await session.close();
    }
  },
  30000,
);
