import { describe, expect, it } from 'vitest';
import { migrateStorySet } from '@evidence/model-core';
import {
  storySources,
  catalogIds,
  createCatalogModel,
  createFinanceReplayFixture,
  createRehearsablePaymentModel,
  issueScene,
} from '@evidence/model-core/testing';
import type {
  BusinessStory,
  DomainStory,
  FulfillmentStory,
  StorySet,
} from '@evidence/schema';
import { rehearseStory } from './rehearseStory.js';
import { evaluateScenario } from './scenarioStudio.js';

const { context, publisher, chapter, admin } = catalogIds;
const permit = '12345678-1234-4234-8234-123456789006';
const activity = '根据离线数据核对实例';
const createFixture = () => {
  const model = createCatalogModel({
    publisher: [{ operation: 'read', scope: 'public' }],
    chapter: [{ operation: 'list', scope: 'public' }],
  });
  model.entities.push({
    type: 'entity',
    category: 'evidence',
    kind: 'other_evidence',
    id: permit,
    contextRef: context,
    key: 'evidence.permit',
    name: 'Permit',
    label: '许可',
    roleRefs: [admin],
    attributes: [
      {
        name: 'reason',
        label: '依据',
        meaning: '依据',
        valueType: 'string',
        required: true,
      },
    ],
  });
  model.rules.push({
    type: 'rule',
    id: 'approved-before-review',
    kind: 'precondition',
    contextRef: context,
    label: '审批',
    description: '有正确的许可才开始审阅',
    trigger: { event: 'before_write', subjectRef: publisher },
    bindings: { approval: { ref: permit } },
    expression:
      "next.status != 'reviewed' || approval.reason == previous.status",
    resultType: 'bool',
  });
  const browse: DomainStory = {
    type: 'domain_story',
    id: 'browse',
    title: '查看出版社',
    contextRef: context,
    rootEntityRef: publisher,
    inputs: { item: publisher },
    steps: [
      {
        id: 'read',
        actorRef: admin,
        activity,
        operation: 'read',
        scope: 'public',
        entityRef: publisher,
        targetRef: 'input.item',
        expect: { status: 'draft' },
      },
      {
        id: 'chapters',
        actorRef: admin,
        activity,
        operation: 'list',
        scope: 'public',
        entityRef: chapter,
        parentRef: 'read',
        queryParams: { title: 'Intro' },
      },
    ],
  };
  const approve: FulfillmentStory = {
    type: 'fulfillment_story',
    id: 'approve',
    title: '发放许可',
    contextRef: context,
    inputs: { target: publisher },
    steps: [
      {
        id: 'issue',
        actorRef: admin,
        activity,
        operation: 'issue',
        evidenceRef: permit,
        uses: { publisher: 'input.target' },
        values: { reason: 'draft' },
      },
      {
        id: 'read',
        actorRef: admin,
        activity,
        operation: 'read',
        scope: 'own',
        evidenceRef: permit,
        targetRef: 'issue',
        expect: { reason: 'draft' },
      },
      {
        id: 'list',
        actorRef: admin,
        activity,
        operation: 'list',
        scope: 'own',
        evidenceRef: permit,
        parentRef: 'input.target',
      },
    ],
  };
  const review: DomainStory = {
    ...browse,
    id: 'review',
    title: '进入审阅',
    inputs: { item: publisher, permit },
    steps: [
      {
        id: 'review',
        actorRef: admin,
        activity,
        operation: 'update',
        entityRef: publisher,
        targetRef: 'input.item',
        uses: { approval: 'input.permit' },
        values: { status: 'reviewed' },
      },
      {
        id: 'read',
        actorRef: admin,
        activity,
        operation: 'read',
        scope: 'public',
        entityRef: publisher,
        targetRef: 'review',
        expect: { status: 'reviewed' },
      },
    ],
  };
  const set: StorySet = {
    domainStories: [browse, review],
    fulfillmentStories: [approve],
    businessStories: [
      {
        type: 'business_story',
        id: 'both',
        title: '分别批准',
        provenance: 'simulation',
        inputs: { first: publisher, second: publisher },
        scenes: ['first', 'second'].flatMap((key): BusinessStory['scenes'] => [
          {
            kind: 'domain' as const,
            id: `${key}-browse`,
            sectionId: key,
            title: key,
            storyRef: 'browse',
            bindings: { item: `input.${key}` },
          },
          {
            kind: 'fulfillment' as const,
            id: `${key}-approve`,
            sectionId: key,
            title: key,
            storyRef: 'approve',
            bindings: { target: `${key}-browse#read` },
          },
          {
            kind: 'domain' as const,
            id: `${key}-review`,
            sectionId: key,
            title: key,
            storyRef: 'review',
            bindings: { item: `input.${key}`, permit: `${key}-approve#read` },
          },
        ]),
      },
      {
        type: 'business_story',
        id: 'narrative',
        title: '仅叙述',
        provenance: 'record',
        inputs: {},
        scenes: [
          {
            kind: 'narrative',
            id: 'opening',
            sectionId: 'opening',
            title: '开篇',
            text: '这是普通叙述。',
          },
        ],
      },
    ],
  };
  const first = {
    id: 'publisher-first',
    type: publisher,
    owner: 'alice',
    data: { status: 'draft' },
  };
  const second = {
    id: 'publisher-second',
    type: publisher,
    owner: 'chen',
    data: { status: 'draft' },
  };
  const intro = {
    id: 'first-intro',
    type: chapter,
    parentId: first.id,
    data: { title: 'Intro' },
  };
  model.stories = migrateStorySet(set);
  return { model, first, second, intro };
};

describe('offline rehearsal', () => {
  it('previews nested writes at exact earlier versions without consuming live IDs or committing a trial', () => {
    const model = createCatalogModel();
    const set = storySources(model);
    set.businessStories.push({
      type: 'business_story',
      id: 'editions',
      title: '分别出版',
      inputs: {},
      provenance: 'record',
      scenes: ['first', 'second'].map((id) => ({
        id,
        kind: 'domain' as const,
        sectionId: id,
        title: id,
        storyRef: 'publish',
        bindings: {},
      })),
    });
    model.stories = migrateStorySet(set);
    const options = { storyId: 'editions', useActorSlots: true };
    const observed: unknown[] = [];
    const trial = rehearseStory(model, {
      ...options,
      beforeDomainWrite({ scene, step }, preview) {
        if (scene.id !== 'second') return;
        if (step.id === 'new') observed.push(preview({ status: 'published' }));
        if (step.id === 'release') {
          observed.push(preview({}, 'second#new'));
          observed.push(preview());
        }
      },
    });
    expect(trial.passed).toBe(true);
    expect(trial).toEqual(rehearseStory(model, options));
    expect(observed).toMatchObject([
      { ok: false, failedRuleRef: 'has-content' },
      { ok: false, failedRuleRef: 'has-content' },
      { ok: true, values: { status: 'published' }, version: 3 },
    ]);
  });
  it('limits graph replay to the exact inherited ref, including omission and unknown selections', () => {
    const { model } = createFinanceReplayFixture('installments');
    const options = { storyId: 'remainder', through: 'payment#request' };
    expect(rehearseStory(model, options)).toMatchObject({
      status: 'passed',
      observation: 'simulation',
      passed: true,
      results: [
        { stepId: 'payment#sign', result: { id: 'order-one' } },
        { stepId: 'payment#request', result: { id: 'payment-one' } },
      ],
    });
    // A host-provided clock uses the materialized session, not the graph fast path.
    expect(
      rehearseStory(model, { ...options, asOf: '2026-01-01T00:00:00Z' }),
    ).toMatchObject({
      status: 'passed',
      results: [
        { stepId: 'payment#sign', result: { id: 'order-one' } },
        { stepId: 'payment#request', result: { id: 'payment-one' } },
      ],
    });
    expect(
      rehearseStory(model, { ...options, omit: [options.through] }),
    ).toMatchObject({
      status: 'incomplete',
      passed: false,
      results: [{ stepId: 'payment#sign' }],
      gaps: [{ code: 'missing_evidence', stepId: 'payment#request' }],
    });
    expect(
      rehearseStory(model, { ...options, through: 'remainder#request' }),
    ).toMatchObject({
      status: 'incomplete',
      gaps: [{ code: 'step_unavailable' }],
    });
    expect(rehearseStory(model, { storyId: 'unknown' })).toMatchObject({
      status: 'incomplete',
      observation: 'simulation',
      gaps: [{ code: 'story_unavailable' }],
    });
  });

  it('refuses duplicate root IDs even when the operations differ', () => {
    const model = createRehearsablePaymentModel();
    model.stories.push({ ...createCatalogModel().stories[0]!, id: 'payment' });
    expect(rehearseStory(model, { storyId: 'payment' })).toMatchObject({
      passed: false,
      results: [],
      gaps: [{ code: 'story_unavailable' }],
    });
  });

  it('separates unresolved graph samples and clocks from wrong observed values', () => {
    const model = createRehearsablePaymentModel();
    const sign = issueScene(model.stories[0]!).steps[0]!;
    const run = () => rehearseStory(model, { storyId: 'payment' });
    sign.values.total_minor_units = 999;
    expect(run()).toMatchObject({ status: 'failed', passed: false });
    delete sign.values.quantity;
    expect(run()).toMatchObject({ status: 'incomplete', passed: false });
    sign.values.quantity = 'wrong';
    expect(run()).toMatchObject({ status: 'failed', passed: false });
    delete sign.asOf;
    expect(run()).toMatchObject({
      status: 'incomplete',
      gaps: [{ code: 'missing_as_of', stepId: 'payment#sign' }],
    });
  });

  it('checks queries in the assembled root and propagates template simulation provenance', () => {
    const model = createRehearsablePaymentModel();
    const set = storySources(model);
    const payment = set.fulfillmentStories[0]!;
    const signed = payment.steps[0]!;
    payment.provenance = 'simulation';
    const lookup = {
      id: 'assembled-lookup',
      activity,
      operation: 'read' as const,
      actorRef: signed.actorRef,
      scope: 'public' as const,
      targetRef: signed.id,
      evidenceRef: signed.evidenceRef,
      expect: { id: 'not-the-contract' },
    };
    payment.steps.push(lookup);
    set.businessStories.push({
      type: 'business_story',
      id: 'assembled-payment',
      title: '装配付款',
      provenance: 'record',
      inputs: {},
      assembly: { rootStoryRef: payment.id },
      scenes: [
        {
          kind: 'fulfillment',
          id: 'root',
          sectionId: 'root',
          title: payment.title,
          storyRef: payment.id,
          bindings: {},
        },
      ],
    });
    model.stories = migrateStorySet(set);
    const run = rehearseStory(model, { storyId: 'assembled-payment' });
    expect(run).toMatchObject({
      passed: false,
      status: 'failed',
      observation: 'simulation',
      provenance: 'simulation',
      gaps: [
        {
          code: 'assertion_failed',
          sceneId: 'root',
          stepId: 'assembled-lookup',
        },
      ],
    });
    expect(run.results[0]).toMatchObject({
      stepId: 'sign',
      provenance: 'simulation',
    });
    expect(evaluateScenario(model, 'assembled-payment').at(-1)).toMatchObject({
      ref: 'root#assembled-lookup',
      status: 200,
      values: { id: 'contract-17' },
      gaps: [expect.stringContaining('预期不一致')],
    });
    lookup.expect.id = 'contract-17';
    model.stories = migrateStorySet(set);
    expect(
      rehearseStory(model, { storyId: 'assembled-payment' }).results.at(-1),
    ).toMatchObject({
      stepId: 'assembled-lookup',
      provenance: 'simulation',
      result: { id: 'contract-17' },
    });
  });

  it('applies a fork trigger only to its first remedy, then uses the later request’s own breach rule', () => {
    const model = createRehearsablePaymentModel();
    const set = storySources(model);
    const payment = set.fulfillmentStories[0]!;
    const [sign, request] = payment.steps;
    if (
      !sign ||
      sign.operation !== 'issue' ||
      !request ||
      request.operation !== 'issue'
    )
      throw new Error('Expected payment issue steps');
    const requested = model.entities.find(
      ({ id }) => id === request.evidenceRef,
    )!;
    if (requested.category !== 'evidence')
      throw new Error('Expected a modeled payment request');
    const firstRemedy = '12345678-1234-4234-8234-123456789019';
    const secondRemedy = '12345678-1234-4234-8234-123456789020';
    for (const [label, requestId, id] of [
      ['first', 'request-17', firstRemedy],
      ['second', 'request-18', secondRemedy],
    ] as const) {
      model.entities.push({
        ...requested,
        id,
        key: `request.${label}-remedy`,
        name: `${label} remedy`,
        label,
      });
      model.relationships.push({
        type: 'relationship',
        id: `relation.${label}-remedy`,
        kind: 'references',
        sourceRef: id,
        targetRef: requested.id,
        label,
        flowKind: 'breach_compensation',
        breachRuleRef: `rule.${label}-timeout`,
      });
      model.rules.push({
        type: 'rule',
        id: `rule.${label}-timeout`,
        kind: 'breach',
        contextRef: payment.contextRef,
        trigger: { event: 'on_deadline', subjectRef: requested.id },
        bindings: { request: { ref: requested.id } },
        expression: `request.id == '${requestId}'`,
        label,
        description: label,
        resultType: 'bool',
      });
    }
    payment.steps = [
      sign,
      request,
      {
        ...sign,
        id: 'sign-again',
        sequence: 3,
        values: { ...sign.values, id: 'contract-18' },
      },
      {
        ...request,
        id: 'request-again',
        sequence: 4,
        values: { ...request.values, id: 'request-18' },
        basedOn: ['sign-again'],
      },
    ];
    const when = '2026-01-01T02:00:00Z';
    const branch: FulfillmentStory = {
      ...payment,
      id: 'remedy-branch',
      title: '分别补偿',
      kind: 'breach_branch',
      forkedFrom: {
        storyId: payment.id,
        stepId: 'request-again',
        triggerRuleRef: 'rule.first-timeout',
      },
      steps: [
        {
          ...request,
          id: 'remedy-first',
          evidenceRef: firstRemedy,
          asOf: when,
          sequence: 1,
          values: {
            ...request.values,
            id: 'remedy-17',
            expired_at: '2026-01-01T03:00:00Z',
          },
          basedOn: [`${payment.id}#request`],
        },
        {
          ...request,
          id: 'remedy-second',
          evidenceRef: secondRemedy,
          asOf: when,
          sequence: 2,
          values: {
            ...request.values,
            id: 'remedy-18',
            expired_at: '2026-01-01T03:00:00Z',
          },
          basedOn: [`${payment.id}#request-again`],
        },
        {
          id: 'check-remedy',
          operation: 'read',
          activity,
          actorRef: request.actorRef,
          scope: 'public',
          evidenceRef: secondRemedy,
          targetRef: 'remedy-second',
          expect: { id: 'remedy-18' },
        },
      ],
    };
    set.fulfillmentStories.push(branch);
    model.stories = migrateStorySet(set);
    const run = rehearseStory(model, { storyId: branch.id });
    expect(run.gaps).toEqual([]);
    expect(run.results.slice(-3)).toMatchObject([
      { stepId: 'remedy-first', result: { id: 'remedy-17' } },
      { stepId: 'remedy-second', result: { id: 'remedy-18' } },
      { stepId: 'check-remedy', result: { id: 'remedy-18' } },
    ]);
  });

  it('asks for an existing contract instead of resolving a query-only primary story as an issuance', () => {
    const model = createRehearsablePaymentModel();
    const set = storySources(model);
    const payment = set.fulfillmentStories[0]!;
    const contract = payment.steps[0]!;
    set.fulfillmentStories.push({
      type: 'fulfillment_story',
      kind: 'primary',
      provenance: 'simulation',
      id: 'lookup',
      contextRef: payment.contextRef,
      title: '查看原订单',
      inputs: { order: contract.evidenceRef },
      steps: [
        {
          id: 'read',
          operation: 'read',
          actorRef: contract.actorRef,
          activity,
          scope: 'own',
          evidenceRef: contract.evidenceRef,
          targetRef: 'input.order',
        },
      ],
    });
    model.stories = migrateStorySet(set);
    expect(rehearseStory(model, { storyId: 'lookup' })).toMatchObject({
      passed: false,
      gaps: [{ code: 'input_missing' }],
    });
  });

  it('runs only the declared fulfillment prerequisite prefix before a query-only story', () => {
    const model = createRehearsablePaymentModel();
    const set = storySources(model);
    const payment = set.fulfillmentStories[0]!;
    const contract = payment.steps[0]!;
    if (contract.operation !== 'issue') throw new Error('Expected signing');
    contract.provenance = 'simulation';
    set.fulfillmentStories.push({
      type: 'fulfillment_story',
      id: 'contract-review',
      title: '合同核查',
      contextRef: payment.contextRef,
      inputs: {},
      prerequisites: [
        { storyId: payment.id, stepId: contract.id, alias: 'selected-payment' },
      ],
      steps: [
        {
          id: 'lookup',
          operation: 'read',
          activity,
          actorRef: contract.actorRef,
          scope: 'public',
          evidenceRef: contract.evidenceRef,
          targetRef: `selected-payment#${contract.id}`,
          expect: { id: 'contract-17' },
        },
      ],
    });
    model.stories = migrateStorySet(set);
    const run = rehearseStory(model, { storyId: 'contract-review' });
    expect(run.gaps).toEqual([]);
    expect(run.results).toMatchObject([
      {
        stepId: 'sign',
        provenance: 'simulation',
        result: { id: 'contract-17' },
      },
      {
        stepId: 'lookup',
        provenance: 'simulation',
        result: { id: 'contract-17' },
      },
    ]);
  });

  it('reads the aggregate written by a standalone domain query prerequisite', () => {
    const model = createCatalogModel({
      publisher: [{ operation: 'read', scope: 'public' }],
    });
    const set = storySources(model);
    const publish = set.domainStories[0]!;
    set.domainStories.push({
      type: 'domain_story',
      id: 'publisher-review',
      title: '出版社核查',
      contextRef: context,
      rootEntityRef: publisher,
      inputs: {},
      prerequisites: [{ storyId: publish.id, stepId: 'new' }],
      steps: [
        {
          id: 'lookup',
          operation: 'read',
          activity,
          actorRef: admin,
          entityRef: publisher,
          scope: 'public',
          targetRef: `${publish.id}#new`,
          expect: { status: 'draft' },
        },
      ],
    });
    model.stories = migrateStorySet(set);
    const run = rehearseStory(model, { storyId: 'publisher-review' });
    expect(run.gaps).toEqual([]);
    expect(run.results).toMatchObject([
      { stepId: 'new', result: { type: publisher, data: { status: 'draft' } } },
      {
        stepId: 'lookup',
        result: { type: publisher, data: { status: 'draft' } },
      },
    ]);
  });
  it('reuses recorded IDs without submitting generated fields when a query follows ordinary issuance', () => {
    const model = createRehearsablePaymentModel();
    const set = storySources(model);
    const payment = set.fulfillmentStories[0]!;
    const signed = payment.steps[0]!;
    payment.steps.push({
      id: 'lookup',
      activity,
      operation: 'read',
      actorRef: signed.actorRef,
      scope: 'public',
      targetRef: signed.id,
      evidenceRef: signed.evidenceRef,
      expect: { id: 'contract-17' },
    });
    model.stories = migrateStorySet(set);
    const run = rehearseStory(model, { storyId: payment.id });
    expect(run.gaps).toEqual([]);
    expect(run.results.at(-1)).toMatchObject({
      stepId: 'lookup',
      result: { id: 'contract-17' },
    });
  });

  it('cannot use tomorrow’s evidence to pass today’s domain guard', () => {
    const { model, first } = createFixture();
    const options = {
      storyId: 'review',
      actors: { [admin]: 'alice' },
      inputs: {
        item: first,
        permit: {
          type: permit,
          id: 'permit-tomorrow',
          data: { reason: 'draft' },
          evidence: {
            emittedAt: '2026-06-02T00:00:00Z',
            parentRefs: [],
            actingRoleRef: admin,
          },
        },
      },
    };
    expect(
      rehearseStory(model, { ...options, asOf: '2026-06-01T00:00:00Z' }),
    ).toMatchObject({
      passed: false,
      results: [],
      gaps: [{ code: 'causal_clock' }],
    });
    expect(
      rehearseStory(model, { ...options, asOf: '2026-06-02T00:00:00Z' }).passed,
    ).toBe(true);
  });

  it('checks the actual rejection before continuing and leaves the rejected resource alive', () => {
    const { model, first } = createFixture();
    const set = storySources(model);
    const browse = set.domainStories[0]!;
    const denied = {
      id: 'try-delete',
      activity,
      actorRef: admin,
      operation: 'delete' as const,
      entityRef: publisher,
      targetRef: 'input.item',
      expect: { '$.status': 403, '$.code': 'role.forbidden' },
    };
    browse.steps.unshift(denied);
    model.stories = migrateStorySet(set);
    const options = {
      storyId: browse.id,
      actors: { [admin]: 'bob' },
      inputs: { item: first },
    };
    const run = rehearseStory(model, options);
    expect(run.gaps).toEqual([]);
    expect(run.results[0]?.result).toMatchObject({
      kind: 'rejection',
      status: 403,
    });
    expect(run.results[1]?.result).toMatchObject({ id: first.id });
    denied.expect['$.code'] = 'resource.missing';
    model.stories = migrateStorySet(set);
    expect(rehearseStory(model, options)).toMatchObject({
      passed: false,
      results: [],
      gaps: [{ code: 'assertion_failed' }],
    });
  });
  it('alternates real domain and evidence work without reusing the outputs of repeated scenes', () => {
    const { model, first, second, intro } = createFixture();
    const options = {
      storyId: 'both',
      inputs: { first, second },
      seeds: [intro],
      actors: { [admin]: 'alice' },
      sceneActors: {
        'second-approve': { [admin]: 'chen' },
        'second-review': { [admin]: 'chen' },
      },
    };
    const run = rehearseStory(model, options);
    const output = (sceneId: string, stepId: string) =>
      run.results.find(
        (item) => item.sceneId === sceneId && item.stepId === stepId,
      )?.result;
    expect(run.gaps).toEqual([]);
    expect(run.passed).toBe(true);
    expect(output('first-browse', 'chapters')).toEqual([
      { type: chapter, id: intro.id, data: { id: intro.id, title: 'Intro' } },
    ]);
    expect(output('second-browse', 'chapters')).toEqual([]);
    const firstPermit = output('first-approve', 'issue');
    const secondPermit = output('second-approve', 'issue');
    expect(firstPermit).not.toEqual(secondPermit);
    expect(output('first-approve', 'list')).toEqual([firstPermit]);
    expect(output('second-approve', 'list')).toEqual([secondPermit]);
    expect(output('first-review', 'read')).toMatchObject({
      id: first.id,
      data: { status: 'reviewed' },
    });
    expect(output('second-review', 'read')).toMatchObject({
      id: second.id,
      data: { status: 'reviewed' },
    });
    expect(rehearseStory(model, options)).toEqual(run);
  });

  it('stops at one occurrence and only omits the selected issuance in the repeated scene', () => {
    const { model, first, second, intro } = createFixture();
    const options = {
      storyId: 'both',
      inputs: { first, second },
      seeds: [intro],
      actors: { [admin]: 'alice' },
      through: 'second-approve#read',
    };
    const firstOnly = rehearseStory(model, {
      ...options,
      inputs: { first },
      through: 'first-review#read',
    });
    expect(firstOnly.gaps).toEqual([]);
    expect(firstOnly.results.at(-1)).toMatchObject({
      sceneId: 'first-review',
      stepId: 'read',
    });
    const prefix = rehearseStory(model, options);
    expect(prefix.gaps).toEqual([]);
    expect(prefix.results.at(-1)).toMatchObject({
      sceneId: 'second-approve',
      stepId: 'read',
    });
    const variant = rehearseStory(model, {
      ...options,
      omit: ['second-approve#issue'],
    });
    expect(variant).toMatchObject({
      passed: false,
      status: 'incomplete',
      provenance: 'simulation',
      gaps: [
        { sceneId: 'second-approve', stepId: 'read' },
        {
          code: 'missing_evidence',
          sceneId: 'second-approve',
          stepId: 'issue',
        },
      ],
    });
    expect(variant.results.at(-1)).toMatchObject({
      sceneId: 'second-browse',
      stepId: 'chapters',
    });
    expect(variant.results).toContainEqual(
      expect.objectContaining({ sceneId: 'first-approve', stepId: 'issue' }),
    );
    for (const omit of [
      ['first-approve#read'],
      ['approve#issue'],
      ['second-approve#issue'],
    ]) {
      expect(
        rehearseStory(model, {
          ...options,
          through: 'first-review#read',
          omit,
        }),
      ).toMatchObject({
        passed: false,
        gaps: [{ code: 'unsupported_what_if' }],
      });
    }
    expect(rehearseStory(model, options)).toEqual(prefix);
  });

  it('executes an independent scene after omission, then blocks the exact consumer binding', () => {
    const { model, first, second } = createFixture();
    const set = storySources(model);
    const approve = set.fulfillmentStories[0]!;
    approve.steps = approve.steps.slice(0, 1);
    const both = set.businessStories[0]!;
    const approval = both.scenes[1]!;
    const independent = both.scenes[3]!;
    const review = both.scenes[2]!;
    if (review.kind !== 'domain') throw Error('Expected review');
    review.bindings.permit = `${approval.id}#issue`;
    both.scenes = [
      both.scenes[0]!,
      approval,
      independent,
      {
        ...review,
        sectionId: 'review',
      },
    ];
    model.stories = migrateStorySet(set);
    const options = {
      storyId: both.id,
      inputs: { first, second },
      actors: { [admin]: 'alice' },
    };
    expect(rehearseStory(model, options).gaps).toEqual([]);
    const run = rehearseStory(model, {
      ...options,
      omit: [`${approval.id}#issue`],
    });
    expect(run.results.at(-1)).toMatchObject({
      sceneId: independent.id,
      stepId: 'chapters',
    });
    expect(run.gaps[0]).toMatchObject({ sceneId: review.id, stepId: 'review' });
  });

  it('rehearses a fork’s inherited request before its authored suffix and later read', () => {
    const { model, handoff } = createFinanceReplayFixture('installments');
    const set = storySources(model);
    const remedy = set.fulfillmentStories.find(({ id }) => id === 'remainder')!;
    remedy.steps.push({
      id: 'inspect-handoff',
      actorRef: handoff.actorRef,
      activity,
      operation: 'read',
      evidenceRef: handoff.workObjectRef,
      targetRef: handoff.id,
      scope: 'public',
      expect: { recognized_minor_units: 200 },
    });
    model.stories = migrateStorySet(set);
    const run = rehearseStory(model, { storyId: remedy.id });
    expect(run.gaps).toEqual([]);
    expect(run.results.at(-1)).toMatchObject({
      stepId: 'inspect-handoff',
      result: {
        type: handoff.workObjectRef,
        data: { recognized_minor_units: 200 },
      },
    });
    expect(
      run.results.find(({ stepId }) => stepId === 'partial')?.result,
    ).toMatchObject({ data: { paid_minor_units: 40 } });
  });

  it('resolves and runs a role-bound assembly before additional explicit scenes', () => {
    const { model, handoff } = createFinanceReplayFixture('shared');
    const set = storySources(model);
    const accounting = set.businessStories.find(
      ({ id }) => id === 'accounting',
    )!;
    const finance = set.fulfillmentStories.find(({ id }) => id === 'finance')!;
    const recognize = finance.steps.find(({ id }) => id === handoff.id)!;
    if (recognize.operation !== 'issue')
      throw new Error('Expected handoff issuance');
    recognize.basedOn = [];
    recognize.uses = { left: 'left#forward', right: 'right#forward' };
    const inspection: FulfillmentStory = {
      type: 'fulfillment_story',
      id: 'accounting-list',
      title: '检查核算结果',
      contextRef: finance.contextRef,
      inputs: {},
      steps: [
        {
          id: 'list',
          operation: 'list',
          scope: 'public',
          actorRef: handoff.actorRef,
          activity,
          evidenceRef: handoff.workObjectRef,
          expect: { count: 1 },
        },
      ],
    };
    set.fulfillmentStories.push(inspection);
    accounting.scenes.push({
      kind: 'fulfillment',
      id: 'inspect',
      sectionId: 'inspect',
      title: '检查核算结果',
      storyRef: inspection.id,
      bindings: {},
    });
    model.stories = migrateStorySet(set);
    const run = rehearseStory(model, { storyId: accounting.id });
    expect(run.gaps).toEqual([]);
    const selected = rehearseStory(model, {
      storyId: accounting.id,
      through: 'root#finance-slot',
    });
    expect(selected.gaps).toEqual([]);
    expect(selected.results.at(-1)).toMatchObject({
      sceneId: 'root',
      stepId: 'finance-slot',
    });
    expect(run.results.at(-1)).toMatchObject({
      sceneId: 'inspect',
      result: [
        {
          type: handoff.workObjectRef,
          data: { recognized_minor_units: 40 },
        },
      ],
    });
  });

  it('does not mistake a navigation carrier for the queried resource even when types match', () => {
    const { model, first } = createFixture();
    const set = storySources(model);
    const browse = set.domainStories.find(({ id }) => id === 'browse')!;
    const read = browse.steps[0]!;
    if (read.operation !== 'read') throw new Error('Expected a read step');
    read.readKind = 'canonical_detail';
    read.halRel = 'other-publisher';
    model.stories = migrateStorySet(set);
    expect(
      rehearseStory(model, { storyId: browse.id, inputs: { item: first } }),
    ).toMatchObject({
      passed: false,
      results: [],
      gaps: [{ code: 'query_navigation_unavailable', stepId: 'read' }],
    });
  });

  it('uses the same live bindings at the last step and on a full replay of an old draft', () => {
    const { model, first } = createFixture();
    const story = model.stories.find(({ id }) => id === 'both')!;
    story.scenes = story.scenes.slice(0, 1);
    const options = {
      storyId: story.id,
      actors: { [admin]: 'alice' },
      inputs: { first },
    };
    const full = rehearseStory(model, options);
    expect(full.passed).toBe(true);
    expect(
      rehearseStory(model, { ...options, through: 'first-review#read' }),
    ).toEqual(full);
    expect(rehearseStory(model, { storyId: story.id }).gaps).toMatchObject([
      { code: 'input_missing', message: expect.stringContaining('first') },
    ]);
    expect(story.inputs.second).toBe(publisher);
    story.provenance = 'record';
    expect(rehearseStory(model, options)).toMatchObject({
      status: 'incomplete',
      gaps: [
        { code: 'input_missing', message: expect.stringContaining('second') },
      ],
    });
  });

  it('does not turn a supplied invalid field or an expected rejection into a missing sample', () => {
    const model = createCatalogModel();
    const set = storySources(model);
    const publish = set.domainStories[0]!;
    const create = publish.steps[0]!;
    if (create.operation !== 'create') throw Error('Expected a creation');
    publish.steps = [create];
    set.businessStories.push({
      type: 'business_story',
      id: 'draft',
      title: '出版草稿',
      provenance: 'simulation',
      inputs: {},
      scenes: [
        {
          kind: 'domain',
          id: 'publish',
          sectionId: 'publish',
          title: '出版',
          storyRef: publish.id,
          bindings: {},
        },
      ],
    });
    const run = () => {
      model.stories = migrateStorySet(set);
      return rehearseStory(model, { storyId: 'draft' });
    };
    create.values = { status: 42 };
    expect(run()).toMatchObject({
      status: 'failed',
      gaps: [{ code: 'input.invalid' }],
    });
    create.values = {};
    expect(run()).toMatchObject({
      status: 'incomplete',
      gaps: [{ code: 'domain_input_missing' }],
    });
    create.expect = { '$.status': 422 };
    expect(run()).toMatchObject({
      status: 'passed',
      passed: true,
      results: [{ result: { kind: 'rejection', status: 422 } }],
    });
  });

  it('reports undeclared data and narrative-only runs without claiming successful checks', () => {
    const { model, first } = createFixture();
    expect(
      rehearseStory(model, { storyId: 'both', inputs: { first } }),
    ).toMatchObject({
      passed: false,
      status: 'incomplete',
      results: [],
      gaps: [
        { code: 'input_missing', message: expect.stringContaining('second') },
      ],
    });
    expect(rehearseStory(model, { storyId: 'narrative' })).toMatchObject({
      passed: false,
      status: 'narrative_only',
      observation: 'simulation',
      results: [],
      gaps: [{ code: 'no_steps' }],
    });
  });

  it('does not treat another person’s owned resource as a successful read', () => {
    const { model, first, second } = createFixture();
    const run = rehearseStory(model, {
      storyId: 'both',
      actors: { [admin]: 'bob' },
      inputs: { first, second },
    });
    expect(run.passed).toBe(false);
    expect(run.gaps).toMatchObject([
      { code: 'role.forbidden', sceneId: 'first-review', stepId: 'review' },
    ]);
    expect(run.results.some(({ sceneId }) => sceneId === 'second-browse')).toBe(
      false,
    );
  });
});
