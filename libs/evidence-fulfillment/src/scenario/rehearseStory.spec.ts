import { describe, expect, it } from 'vitest';
import {
  catalogIds,
  createCatalogModel,
  createFinanceReplayFixture,
  createRehearsablePaymentModel,
  evidenceScene,
} from '@evidence/model-core/testing';
import type { Story } from '@evidence/schema';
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
  const browse: Story = {
    type: 'story',
    id: 'browse',
    title: '查看出版社',
    contextRef: context,
    rootEntityRef: publisher,
    inputs: { item: publisher },
    scenes: [
      {
        id: 'main',
        title: '查看出版社',
        steps: [
          {
            id: 'read',
            actorRef: admin,
            activity,
            kind: 'operation',
            operation: { action: 'read', cardinality: 'one' },
            scope: 'public',
            objectRef: publisher,
            targetRef: 'input.item',
            expect: { status: 'draft' },
          },
          {
            id: 'chapters',
            actorRef: admin,
            activity,
            kind: 'operation',
            operation: { action: 'read', cardinality: 'many' },
            scope: 'public',
            objectRef: chapter,
            parentRef: 'read',
            queryParams: { title: 'Intro' },
          },
        ],
      },
    ],
  };
  const approve: Story = {
    type: 'story',
    id: 'approve',
    title: '发放许可',
    contextRef: context,
    inputs: { target: publisher },
    scenes: [
      {
        id: 'main',
        title: '发放许可',
        steps: [
          {
            id: 'create-permit',
            actorRef: admin,
            activity,
            kind: 'operation',
            operation: { action: 'create' },
            objectRef: permit,
            uses: { publisher: 'input.target' },
            values: { reason: 'draft' },
          },
          {
            id: 'read',
            actorRef: admin,
            activity,
            kind: 'operation',
            operation: { action: 'read', cardinality: 'one' },
            scope: 'own',
            objectRef: permit,
            targetRef: 'create-permit',
            expect: { reason: 'draft' },
          },
          {
            id: 'list',
            actorRef: admin,
            activity,
            kind: 'operation',
            operation: { action: 'read', cardinality: 'many' },
            scope: 'own',
            objectRef: permit,
            parentRef: 'input.target',
          },
        ],
      },
    ],
  };
  const review: Story = {
    ...browse,
    id: 'review',
    title: '进入审阅',
    inputs: { item: publisher, permit },
    scenes: [
      {
        id: 'main',
        title: '进入审阅',
        steps: [
          {
            id: 'review',
            actorRef: admin,
            activity,
            kind: 'operation',
            operation: { action: 'update', mode: 'partial' },
            objectRef: publisher,
            targetRef: 'input.item',
            uses: { approval: 'input.permit' },
            values: { status: 'reviewed' },
          },
          {
            id: 'read',
            actorRef: admin,
            activity,
            kind: 'operation',
            operation: { action: 'read', cardinality: 'one' },
            scope: 'public',
            objectRef: publisher,
            targetRef: 'review',
            expect: { status: 'reviewed' },
          },
        ],
      },
    ],
  };
  model.stories = [
    browse,
    review,
    approve,
    {
      type: 'story',
      id: 'both',
      title: '分别批准',
      provenance: 'simulation',
      inputs: { first: publisher, second: publisher },
      scenes: ['first', 'second'].map((key): Story['scenes'][number] => ({
        id: key,
        title: key,
        steps: [
          {
            kind: 'reference',
            id: `${key}-browse`,
            storyRef: 'browse',
            bindings: { item: `input.${key}` },
          },
          {
            kind: 'reference',
            id: `${key}-approve`,
            storyRef: 'approve',
            bindings: { target: `${key}-browse#read` },
          },
          {
            kind: 'reference',
            id: `${key}-review`,
            storyRef: 'review',
            bindings: { item: `input.${key}`, permit: `${key}-approve#read` },
          },
        ],
      })),
    },
    {
      type: 'story',
      id: 'narrative',
      title: '仅叙述',
      provenance: 'record',
      inputs: {},
      scenes: [
        {
          id: 'opening',
          title: '开篇',
          steps: [{ kind: 'narrative', id: 'opening', text: '这是普通叙述。' }],
        },
      ],
    },
  ];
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
  return { model, first, second, intro };
};

describe('offline rehearsal', () => {
  it('previews nested writes at exact earlier versions without consuming live IDs or committing a trial', () => {
    const model = createCatalogModel();
    model.stories.push({
      type: 'story',
      id: 'editions',
      title: '分别出版',
      inputs: {},
      provenance: 'record',
      scenes: ['first', 'second'].map((id) => ({
        id,
        title: id,
        steps: [
          { kind: 'reference' as const, id, storyRef: 'publish', bindings: {} },
        ],
      })),
    });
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
    const sign = evidenceScene(model.stories[0]!).steps[0]!;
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
    const payment = model.stories[0]!;
    const signed = evidenceScene(payment).steps[0]!;
    payment.provenance = 'simulation';
    const lookup = {
      id: 'assembled-lookup',
      activity,
      kind: 'operation' as const,
      operation: { action: 'read', cardinality: 'one' } as const,
      actorRef: signed.actorRef,
      scope: 'public' as const,
      targetRef: signed.id,
      objectRef: signed.objectRef,
      expect: { id: 'not-the-contract' },
    };
    payment.scenes[0]!.steps.push(lookup);
    model.stories.push({
      type: 'story',
      id: 'assembled-payment',
      title: '装配付款',
      provenance: 'record',
      inputs: {},
      composition: { rootStoryRef: payment.id },
      scenes: [
        {
          id: 'root',
          title: payment.title,
          steps: [
            {
              kind: 'reference',
              id: 'root',
              storyRef: payment.id,
              bindings: {},
            },
          ],
        },
      ],
    });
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
    const payment = model.stories[0]!;
    const scene = evidenceScene(payment);
    const [sign, request] = scene.steps;
    if (!sign || !request) throw new Error('Expected payment evidence steps');
    const requested = model.entities.find(
      ({ id }) => id === request.objectRef,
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
        contextRef: payment.contextRef!,
        trigger: { event: 'on_deadline', subjectRef: requested.id },
        bindings: { request: { ref: requested.id } },
        expression: `request.id == '${requestId}'`,
        label,
        description: label,
        resultType: 'bool',
      });
    }
    scene.steps = [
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
    const branch: Story = {
      ...payment,
      id: 'remedy-branch',
      title: '分别补偿',
      kind: 'breach_branch',
      forkedFrom: {
        storyId: payment.id,
        stepId: 'request-again',
        triggerRuleRef: 'rule.first-timeout',
      },
      scenes: [
        {
          id: 'main',
          title: '分别补偿',
          steps: [
            {
              ...request,
              id: 'remedy-first',
              objectRef: firstRemedy,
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
              objectRef: secondRemedy,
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
              kind: 'operation',
              operation: { action: 'read', cardinality: 'one' },
              activity,
              actorRef: request.actorRef,
              scope: 'public',
              objectRef: secondRemedy,
              targetRef: 'remedy-second',
              expect: { id: 'remedy-18' },
            },
          ],
        },
      ],
    };
    model.stories.push(branch);
    const run = rehearseStory(model, { storyId: branch.id });
    expect(run.gaps).toEqual([]);
    expect(run.results.slice(-3)).toMatchObject([
      { stepId: 'remedy-first', result: { id: 'remedy-17' } },
      { stepId: 'remedy-second', result: { id: 'remedy-18' } },
      { stepId: 'check-remedy', result: { id: 'remedy-18' } },
    ]);
  });

  it('asks for an existing contract instead of resolving a query-only primary story as evidence creation', () => {
    const model = createRehearsablePaymentModel();
    const payment = model.stories[0]!;
    const contract = evidenceScene(payment).steps[0]!;
    model.stories.push({
      type: 'story',
      kind: 'primary',
      provenance: 'simulation',
      id: 'lookup',
      contextRef: payment.contextRef,
      title: '查看原订单',
      inputs: { order: contract.objectRef },
      scenes: [
        {
          id: 'main',
          title: '查看原订单',
          steps: [
            {
              id: 'read',
              kind: 'operation',
              operation: { action: 'read', cardinality: 'one' },
              actorRef: contract.actorRef,
              activity,
              scope: 'own',
              objectRef: contract.objectRef,
              targetRef: 'input.order',
            },
          ],
        },
      ],
    });
    expect(rehearseStory(model, { storyId: 'lookup' })).toMatchObject({
      passed: false,
      gaps: [{ code: 'input_missing' }],
    });
  });

  it('runs only the declared fulfillment prerequisite prefix before a query-only story', () => {
    const model = createRehearsablePaymentModel();
    const payment = model.stories[0]!;
    const contract = evidenceScene(payment).steps[0]!;
    contract.provenance = 'simulation';
    model.stories.push({
      type: 'story',
      id: 'contract-review',
      title: '合同核查',
      contextRef: payment.contextRef,
      inputs: {},
      prerequisites: [
        { storyId: payment.id, stepId: contract.id, alias: 'selected-payment' },
      ],
      scenes: [
        {
          id: 'main',
          title: '合同核查',
          steps: [
            {
              id: 'lookup',
              kind: 'operation',
              operation: { action: 'read', cardinality: 'one' },
              activity,
              actorRef: contract.actorRef,
              scope: 'public',
              objectRef: contract.objectRef,
              targetRef: `selected-payment#${contract.id}`,
              expect: { id: 'contract-17' },
            },
          ],
        },
      ],
    });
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
    const publish = model.stories[0]!;
    model.stories.push({
      type: 'story',
      id: 'publisher-review',
      title: '出版社核查',
      contextRef: context,
      rootEntityRef: publisher,
      inputs: {},
      prerequisites: [{ storyId: publish.id, stepId: 'new' }],
      scenes: [
        {
          id: 'main',
          title: '出版社核查',
          steps: [
            {
              id: 'lookup',
              kind: 'operation',
              operation: { action: 'read', cardinality: 'one' },
              activity,
              actorRef: admin,
              objectRef: publisher,
              scope: 'public',
              targetRef: `${publish.id}#new`,
              expect: { status: 'draft' },
            },
          ],
        },
      ],
    });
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
  it('reuses recorded IDs without submitting generated fields when a query follows evidence creation', () => {
    const model = createRehearsablePaymentModel();
    const payment = model.stories[0]!;
    const signed = evidenceScene(payment).steps[0]!;
    payment.scenes[0]!.steps.push({
      id: 'lookup',
      activity,
      kind: 'operation',
      operation: { action: 'read', cardinality: 'one' },
      actorRef: signed.actorRef,
      scope: 'public',
      targetRef: signed.id,
      objectRef: signed.objectRef,
      expect: { id: 'contract-17' },
    });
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
            createdAt: '2026-06-02T00:00:00Z',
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
    const browse = model.stories[0]!;
    const denied = {
      id: 'try-delete',
      activity,
      actorRef: admin,
      kind: 'operation' as const,
      operation: { action: 'delete' } as const,
      objectRef: publisher,
      targetRef: 'input.item',
      expect: { '$.status': 403, '$.code': 'role.forbidden' },
    };
    browse.scenes[0]!.steps.unshift(denied);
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
    const firstPermit = output('first-approve', 'create-permit');
    const secondPermit = output('second-approve', 'create-permit');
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

  it('stops at one occurrence and only omits the selected evidence creation in the repeated scene', () => {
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
      omit: ['second-approve#create-permit'],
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
          stepId: 'create-permit',
        },
      ],
    });
    expect(variant.results.at(-1)).toMatchObject({
      sceneId: 'second-browse',
      stepId: 'chapters',
    });
    expect(variant.results).toContainEqual(
      expect.objectContaining({
        sceneId: 'first-approve',
        stepId: 'create-permit',
      }),
    );
    for (const omit of [
      ['first-approve#read'],
      ['approve#create-permit'],
      ['second-approve#create-permit'],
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
    const approve = model.stories.find(({ id }) => id === 'approve')!;
    approve.scenes[0]!.steps.length = 1;
    const both = model.stories.find(({ id }) => id === 'both')!;
    const [firstScene, secondScene] = both.scenes;
    const approval = firstScene!.steps[1]!;
    const independent = secondScene!.steps[0]!;
    const review = firstScene!.steps.pop()!;
    if (review.kind !== 'reference') throw Error('Expected review');
    review.bindings.permit = `${approval.id}#create-permit`;
    secondScene!.steps.length = 1;
    both.scenes.push({ id: 'review', title: 'first', steps: [review] });
    const options = {
      storyId: both.id,
      inputs: { first, second },
      actors: { [admin]: 'alice' },
    };
    expect(rehearseStory(model, options).gaps).toEqual([]);
    const run = rehearseStory(model, {
      ...options,
      omit: [`${approval.id}#create-permit`],
    });
    expect(run.results.at(-1)).toMatchObject({
      sceneId: independent.id,
      stepId: 'chapters',
    });
    expect(run.gaps[0]).toMatchObject({ sceneId: review.id, stepId: 'review' });
  });

  it('rehearses a fork’s inherited request before its authored suffix and later read', () => {
    const { model, handoff } = createFinanceReplayFixture('installments');
    const remedy = model.stories.find(({ id }) => id === 'remainder')!;
    remedy.scenes[0]!.steps.push({
      id: 'inspect-handoff',
      actorRef: handoff.actorRef,
      activity,
      kind: 'operation',
      operation: { action: 'read', cardinality: 'one' },
      objectRef: handoff.objectRef,
      targetRef: handoff.id,
      scope: 'public',
      expect: { recognized_minor_units: 200 },
    });
    const run = rehearseStory(model, { storyId: remedy.id });
    expect(run.gaps).toEqual([]);
    expect(run.results.at(-1)).toMatchObject({
      stepId: 'inspect-handoff',
      result: {
        type: handoff.objectRef,
        data: { recognized_minor_units: 200 },
      },
    });
    expect(
      run.results.find(({ stepId }) => stepId === 'partial')?.result,
    ).toMatchObject({ data: { paid_minor_units: 40 } });
  });

  it('resolves and runs a role-bound assembly before additional explicit scenes', () => {
    const { model, handoff } = createFinanceReplayFixture('shared');
    const accounting = model.stories.find(({ id }) => id === 'accounting')!;
    const finance = model.stories.find(({ id }) => id === 'finance')!;
    const recognize = evidenceScene(finance).steps.find(
      ({ id }) => id === handoff.id,
    )!;
    recognize.basedOn = [];
    recognize.uses = { left: 'left#forward', right: 'right#forward' };
    const inspection: Story = {
      type: 'story',
      id: 'accounting-list',
      title: '检查核算结果',
      contextRef: finance.contextRef,
      inputs: {},
      scenes: [
        {
          id: 'main',
          title: '检查核算结果',
          steps: [
            {
              id: 'list',
              kind: 'operation',
              operation: { action: 'read', cardinality: 'many' },
              scope: 'public',
              actorRef: handoff.actorRef,
              activity,
              objectRef: handoff.objectRef,
              expect: { count: 1 },
            },
          ],
        },
      ],
    };
    model.stories.push(inspection);
    accounting.scenes.push({
      id: 'inspect',
      title: inspection.title,
      steps: [
        {
          kind: 'reference',
          id: 'inspect',
          storyRef: inspection.id,
          bindings: {},
        },
      ],
    });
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
          type: handoff.objectRef,
          data: { recognized_minor_units: 40 },
        },
      ],
    });
  });

  it('does not mistake a navigation carrier for the queried resource even when types match', () => {
    const { model, first } = createFixture();
    const browse = model.stories.find(({ id }) => id === 'browse')!;
    const read = browse.scenes[0]!.steps[0]!;
    if (!('scope' in read)) throw new Error('Expected a read step');
    read.readKind = 'canonical_detail';
    read.halRel = 'other-publisher';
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
    const publish = model.stories[0]!;
    const scene = publish.scenes[0]!;
    const create = scene.steps[0]!;
    if (!('values' in create) || create.operation.action !== 'create')
      throw Error('Expected a creation');
    scene.steps = [create];
    model.stories.push({
      type: 'story',
      id: 'draft',
      title: '出版草稿',
      provenance: 'simulation',
      inputs: {},
      scenes: [
        {
          id: 'publish',
          title: '出版',
          steps: [
            {
              kind: 'reference',
              id: 'publish',
              storyRef: publish.id,
              bindings: {},
            },
          ],
        },
      ],
    });
    const run = () => rehearseStory(model, { storyId: 'draft' });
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
