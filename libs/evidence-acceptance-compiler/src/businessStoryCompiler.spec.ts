import { expect, it } from 'vitest';
import type { StoryExecutionInputs } from './businessStoryCompiler.js';
import { createAcceptanceModel } from '@evidence/api/testing';
import { buildDelivery } from '@evidence/api';
import { applyStorySources, storySources } from '@evidence/model-core';
import { catalogIds, createCatalogModel } from '@evidence/model-core/testing';
import type {
  BusinessStory,
  DomainModelDocument,
  DomainStory,
} from '@evidence/schema';
import {
  buildAcceptancePlan,
  validateAcceptancePlan,
} from './acceptancePlan.js';
import { projectAcceptanceTests } from './projectSuite.js';
import { acceptanceReviewOf } from './negativeDefenses.js';

const { publisher, admin, ops, context } = catalogIds;
const story: BusinessStory = {
  type: 'business_story',
  id: 'release-order',
  title: '发行与订阅',
  inputs: {},
  provenance: 'record',
  scenes: [],
};
const publish = {
  id: 'catalog',
  kind: 'domain' as const,
  sectionId: 'launch',
  storyRef: 'publish',
  title: '发行',
  bindings: {},
};
const inspect: DomainStory = {
  type: 'domain_story',
  id: 'inspect',
  title: '查阅发行状态',
  contextRef: context,
  rootEntityRef: publisher,
  inputs: { book: publisher },
  steps: [
    {
      operation: 'read',
      id: 'lookup',
      activity: '查看',
      actorRef: admin,
      scope: 'authorized',
      entityRef: publisher,
      targetRef: 'input.book',
      expect: { status: 'published' },
    },
  ],
};
function compile(model: DomainModelDocument, id?: string) {
  const delivery = buildDelivery(model);
  const suite = projectAcceptanceTests(
    model,
    delivery.routes,
    id,
    delivery.openapi,
    { delivery },
  );
  const plan = buildAcceptancePlan(model, suite);
  validateAcceptancePlan(JSON.parse(JSON.stringify(plan)));
  return suite;
}

it('selects a narrative without emitting an empty HTTP flow', () => {
  const model = createCatalogModel();
  const set = storySources(model);
  set.businessStories.push({
    ...story,
    scenes: [
      {
        id: 'opening',
        sectionId: 'launch',
        kind: 'narrative',
        title: '背景',
        text: '开始发行。',
      },
    ],
  });
  applyStorySources(model, set);
  expect(projectAcceptanceTests(model, undefined, story.id).flows).toEqual([]);
});

it('binds the first of two live roots by scene and checks its observed state', () => {
  const model = createCatalogModel();
  const set = storySources(model);
  set.domainStories.push(structuredClone(inspect));
  set.businessStories.push({
    ...story,
    scenes: [
      publish,
      { ...publish, id: 'another' },
      {
        ...publish,
        id: 'check',
        storyRef: 'inspect',
        bindings: { book: 'catalog#new' },
      },
    ],
  });
  applyStorySources(model, set);
  const { flows } = compile(model, story.id);
  expect(flows.map((flow) => flow.id)).toEqual([story.id]);
  const actual = flows[0]!.steps.filter((step) => !step.provenance?.purpose);
  const [first, , released, second] = actual;
  expect(first!.generatedId).not.toEqual(second!.generatedId);
  const check = actual.at(-1)!;
  expect(check.dependencies).toContain(released!.ref);
  expect(Object.values(check.parameters)).toEqual(
    Object.keys(released!.captures),
  );
  expect(check.assertions).toMatchObject({ '$["status"]': 'published' });
  set.domainStories.at(-1)!.steps[0]!.expect = { status: 'revoked' };
  applyStorySources(model, set);
  expect(() => projectAcceptanceTests(model, undefined, story.id)).toThrow(
    /lookup.*不一致/,
  );
});

it('reports missing business fixtures and binds a supplied input to the HTTP path', () => {
  const model = createCatalogModel();
  const set = storySources(model);
  set.domainStories.push(structuredClone(inspect));
  set.businessStories.push({
    ...story,
    inputs: { current: publisher },
    scenes: [
      { ...publish, storyRef: 'inspect', bindings: { book: 'input.current' } },
    ],
  });
  applyStorySources(model, set);
  const absent = compile(model, story.id);
  expect(absent.incompleteStories[0]?.steps[0]?.ownGaps[0]).toMatchObject({
    kind: 'missing_required_input',
    message: expect.stringContaining('current'),
  });
  const suite = projectAcceptanceTests(model, undefined, story.id, undefined, {
    storyInputs: {
      [story.id]: {
        current: {
          id: 'current-book',
          type: publisher,
          data: { status: 'published' },
        },
      },
    },
  });
  const flow = suite.flows[0]!;
  expect(flow.domainSeeds[0]).toMatchObject({
    aggregate: true,
    values: { id: 'current-book' },
  });
  expect(Object.values(flow.steps[0]!.parameters)).toEqual(
    Object.keys(flow.domainSeeds[0]!.captures),
  );
  validateAcceptancePlan(buildAcceptancePlan(model, suite));
});

it('keeps a rejected domain mutation out of the subsequently observed state', () => {
  const model = createCatalogModel();
  const set = storySources(model);
  const issue = set.domainStories[0]!;
  const [create, , update] = issue.steps;
  issue.steps = [
    create!,
    {
      ...update!,
      expect: { '$.status': 409, '$.failedRuleRef': 'has-content' },
    },
    {
      operation: 'read',
      id: 'verify',
      actorRef: ops,
      activity: '仍未发布',
      scope: 'authorized',
      targetRef: 'new',
      entityRef: publisher,
      expect: { status: 'draft' },
    },
  ];
  set.businessStories.push({ ...story, scenes: [publish] });
  applyStorySources(model, set);
  const { flows } = compile(model, story.id);
  const refusal = flows[0]!.steps.find((s) => s.status === 409)!;
  expect(refusal.assertions).toMatchObject({
    '$.failedRuleRef': 'has-content',
    '$.code': 'invariant.violated',
  });
  expect(refusal.exampleRef).toBeUndefined();
  expect(flows[0]!.steps.at(-1)!.assertions).toMatchObject({
    '$["status"]': 'draft',
  });
});

it('authorizes against the observed grant, not the expected state or an unrelated result', () => {
  const model = createCatalogModel({
    chapter: [
      {
        operation: 'read',
        scope: 'authorized',
        roleRefs: [admin],
        entitlementTypeRef: publisher,
        condition:
          "entitlement.status == 'published' && target.title == 'Intro'",
      },
    ],
  });
  const set = storySources(model);
  const { chapter } = catalogIds;
  set.domainStories.push({
    ...inspect,
    id: 'preview',
    inputs: { article: chapter, right: publisher },
    steps: [
      {
        operation: 'read',
        id: 'full',
        actorRef: admin,
        activity: '凭授权阅读',
        targetRef: 'input.article',
        entitlementRef: 'input.right',
        entityRef: chapter,
        scope: 'authorized',
        expect: { title: 'Intro' },
        deniedActorRefs: [ops],
      },
    ],
  });
  set.businessStories.push({
    ...story,
    scenes: [
      publish,
      {
        ...publish,
        storyRef: 'preview',
        id: 'read',
        bindings: {
          article: 'catalog#add',
          right: 'catalog#new',
        },
      },
    ],
  });
  applyStorySources(model, set);
  expect(
    projectAcceptanceTests(model, undefined, story.id).flows[0]?.steps.at(-1)
      ?.status,
  ).toBe(200);
  const delivery = buildDelivery(model);
  const inputs: StoryExecutionInputs = {
    authorizeEntitlement: ({ entitlement, target }) =>
      entitlement.data?.status === 'published' &&
      target.data?.title === 'Intro',
  };
  const review = acceptanceReviewOf(
    model,
    delivery.routes,
    delivery.openapi,
    delivery,
    undefined,
    inputs,
  );
  expect(review.state).toBe('compiled');
  expect(
    review.flows.find(({ id }) => id === story.id)?.steps.at(-1)?.status,
  ).toBe(200);
  const suite = projectAcceptanceTests(
    model,
    delivery.routes,
    story.id,
    delivery.openapi,
    { delivery, includeDerivedNegative: true, ...inputs },
  );
  validateAcceptancePlan(buildAcceptancePlan(model, suite));
  const steps = suite.flows[0]!.steps;
  expect(steps.at(-1)!.entitlementRef).toBe(`${story.id}/catalog#release`);
  expect(steps.at(-1)!.dependencies).toContain(
    steps.find(
      (s) => s.provenance?.stepRef === 'release' && !s.provenance.purpose,
    )!.ref,
  );
  expect(
    suite.flows
      .find((flow) => flow.derivation?.rule === 'auth.forbidden_role')
      ?.steps.at(-1),
  ).toMatchObject({
    actingRoleRef: ops,
    status: 403,
    assertions: { '$.code': 'role.forbidden' },
  });
  set.domainStories[0]!.steps.pop();
  applyStorySources(model, set);
  expect(() =>
    projectAcceptanceTests(model, undefined, story.id, undefined, {
      authorizeEntitlement: () => true,
    }),
  ).toThrow(/full.*无权/);
});

it('executes a mixed issuance and query once, in source order, preserving asynchronous result bindings', () => {
  const model = createAcceptanceModel();
  model.readStories = [];
  const set = storySources(model);
  const payment = set.fulfillmentStories[0]!;
  const request = payment.steps[1]!;
  const entity = model.entities.find((e) => e.id === request.evidenceRef);
  if (entity?.category !== 'evidence') throw new Error('Expected request');
  entity.asyncAcceptance = true;
  payment.steps.splice(2, 0, {
    operation: 'read',
    id: 'check',
    actorRef: request.actorRef,
    activity: '查询支付',
    scope: 'authorized',
    targetRef: request.id,
    evidenceRef: request.evidenceRef,
    expect: { quantity: 10 },
  });
  applyStorySources(model, set);
  const suite = compile(model);
  expect(
    suite.flows
      .filter(({ origin }) => origin === 'authored')
      .map(({ id }) => id),
  ).toEqual([payment.id]);
  expect(suite.storyReadiness).toMatchObject([
    { storyId: payment.id, fullyReady: true, compiledPrefixLength: 3 },
  ]);
  const steps = suite.flows[0]!.steps.filter(
    (step) => !step.provenance?.purpose,
  );
  expect(steps.map((step) => step.provenance!.stepRef)).toEqual([
    'signed',
    'requested',
    'check',
    'confirmed',
  ]);
  expect(steps[2]!.dependencies).toContain(steps[1]!.ref);
  expect(steps[2]!.assertions).toMatchObject({ '$["quantity"]': 10 });
  expect(steps[1]!.asyncPoll?.results[0]?.afterStepRef).toBe(steps[3]!.ref);
  payment.steps[2]!.expect = { quantity: 20 };
  applyStorySources(model, set);
  expect(() => projectAcceptanceTests(model, undefined, payment.id)).toThrow(
    /check.*不一致/,
  );
});

it('shares the issued evidence and the exact aggregate across system boundaries', () => {
  const model = createAcceptanceModel();
  model.readStories = [];
  const catalog = createCatalogModel();
  model.entities.push(...catalog.entities);
  model.rules.push(...catalog.rules);
  model.relationships.push(...catalog.relationships);
  model.domainStories = catalog.domainStories;
  model.manifest.entryContextRefs.push(context);
  const set = storySources(model);
  const payment = set.fulfillmentStories[0]!;
  payment.inputs = { book: publisher };
  const signed = payment.steps[0]!;
  if (signed.operation !== 'issue') throw new Error('Expected issue');
  signed.uses = { book: 'input.book' };
  const confirmation = payment.steps[2]!;
  set.domainStories.push({
    ...inspect,
    id: 'verify-payment',
    inputs: { book: publisher, receipt: confirmation.evidenceRef },
    steps: [
      {
        operation: 'update',
        id: 'verify',
        entityRef: publisher,
        actorRef: admin,
        targetRef: 'input.book',
        uses: { payment: 'input.receipt' },
        activity: '收款后标记',
        values: { status: 'paid' },
      },
    ],
  });
  set.domainStories[0]!.steps.length = 1;
  set.businessStories.push({
    ...story,
    scenes: [
      publish,
      {
        ...publish,
        kind: 'fulfillment',
        storyRef: payment.id,
        id: 'charge',
        bindings: { book: 'catalog#new' },
      },
      {
        ...publish,
        storyRef: 'verify-payment',
        id: 'paid',
        bindings: { book: 'catalog#new', receipt: 'charge#confirmed' },
      },
    ],
  });
  applyStorySources(model, set);
  const { flows } = compile(model, story.id);
  const steps = flows[0]!.steps.filter((item) => !item.provenance?.purpose);
  expect(steps[1]!.factBindings).toEqual({ book: steps[0]!.ref });
  expect(steps[1]!.inputs).not.toHaveProperty('book');
  expect(steps.at(-1)!.factBindings).toEqual({ payment: steps[3]!.ref });
  expect(steps.at(-1)!.assertions).toMatchObject({ '$["status"]': 'paid' });
  const full = compile(model);
  expect(full.incompleteStories).toEqual([]);
  expect(
    full.flows
      .filter((flow) => flow.origin === 'authored')
      .map((flow) => flow.id),
  ).toContain(story.id);
});
