import type { Story, OperationStep } from '@evidence/schema';
import { describe, expect, it } from 'vitest';
import { queryPrograms } from '../story/operationFacts.js';
import {
  createRehearsablePaymentModel,
  fixtureEntity,
  fixtureRelationship,
  fixtureRule,
} from '../testing/modelFixture.js';
import { strictValidateDomainModel } from './strictValidate.js';

const domain = 'a386ab9a-a9f4-5c83-a2d0-a3f356f80001';
const owner = 'a386ab9a-a9f4-5c83-a2d0-a3f356f80002';
const visitor = 'a386ab9a-a9f4-5c83-a2d0-a3f356f80003';
const account = 'a386ab9a-a9f4-5c83-a2d0-a3f356f80004';
const item = 'a386ab9a-a9f4-5c83-a2d0-a3f356f80005';

function operations(story: Story) {
  const steps = story.scenes[0]!.steps;
  if (!steps.every((step): step is OperationStep => step.kind === 'operation'))
    throw new Error('Expected an operation scene');
  return steps;
}

function fixture() {
  const model = createRehearsablePaymentModel();
  model.entities.push(
    fixtureEntity({
      category: 'context',
      kind: 'domain',
      id: domain,
      key: 'context.accounts',
      name: 'Accounts',
      label: '账户域',
      rootRefs: [account],
    }),
    fixtureEntity({
      category: 'participant',
      kind: 'party',
      id: account,
      key: 'party.account',
      name: 'Account',
      label: '账户',
      contextRef: domain,
      access: [{ operation: 'create', scope: 'own', roleRefs: [owner] }],
    }),
    fixtureEntity({
      category: 'participant',
      kind: 'thing',
      id: item,
      key: 'thing.account-item',
      name: 'Account Item',
      label: '账户条目',
      contextRef: domain,
      access: [
        { operation: 'create', scope: 'own', roleRefs: [owner] },
        { operation: 'delete', scope: 'own', roleRefs: [owner] },
        { operation: 'list', scope: 'authorized', roleRefs: [owner] },
        { operation: 'list', scope: 'own', roleRefs: [visitor] },
        { operation: 'read', scope: 'authorized', roleRefs: [owner] },
        {
          operation: 'read',
          scope: 'authorized',
          roleRefs: [visitor],
          entitlementTypeRef: account,
          condition: 'entitlement.id == actor',
        },
      ],
      attributes: [
        {
          name: 'calculated',
          label: '计算值',
          meaning: '从规则计算此值',
          valueType: 'int',
          required: false,
          derivedByRuleRef: 'rule.calculate-item',
        },
      ],
    }),
    ...[
      [owner, 'owner', 'Owner', '账户所有者'],
      [visitor, 'visitor', 'Visitor', '访客'],
    ].map(([id, key, name, label]) =>
      fixtureEntity({
        category: 'role',
        kind: 'party',
        id: id!,
        key: `role.account-${key!}`,
        name: name!,
        label: label!,
        contextRef: domain,
      }),
    ),
  );
  model.relationships.push(
    fixtureRelationship({
      id: 'relation.account-owner',
      kind: 'plays_role',
      label: '扮演账户所有者',
      sourceRef: account,
      targetRef: owner,
    }),
    fixtureRelationship({
      id: 'relation.item-account',
      kind: 'references',
      label: '条目归属账户',
      sourceRef: item,
      targetRef: account,
      targetCardinality: { min: 1, max: 1 },
      sourceCardinality: { min: 0, max: 'many' },
    }),
  );
  model.rules.push(
    fixtureRule({
      id: 'rule.calculate-item',
      kind: 'derivation',
      contextRef: domain,
      label: '计算条目',
      description: '计算账户条目的示例值',
      resultType: 'int',
      bindings: {},
      expression: '1',
      target: { entityRef: item, attribute: 'calculated' },
    }),
  );
  const payment = model.stories[0]!;
  const steps = operations(payment);
  const receipt = steps.find(({ id }) => id === 'confirm')!;
  steps.push({
    kind: 'operation',
    id: 'read-receipt',
    operation: { action: 'read', cardinality: 'one' },
    activity: '查看自己的付款凭证',
    objectRef: receipt.objectRef,
    actorRef: receipt.actorRef,
    scope: 'own',
    targetRef: receipt.id,
  });
  const accounting: Story = {
    type: 'story',
    id: 'accounting',
    title: '登记已付款条目',
    contextRef: domain,
    rootEntityRef: account,
    inputs: { account, receipt: receipt.objectRef },
    scenes: [
      {
        id: 'main',
        title: '登记',
        steps: [
          {
            kind: 'operation',
            id: 'register',
            operation: { action: 'create' },
            activity: '登记条目',
            objectRef: item,
            actorRef: owner,
            parentRef: 'input.account',
            uses: { receipt: 'input.receipt' },
          },
          {
            kind: 'operation',
            id: 'items',
            operation: { action: 'read', cardinality: 'many' },
            activity: '列出账户下的条目',
            objectRef: item,
            actorRef: owner,
            parentRef: 'input.account',
            scope: 'authorized',
          },
        ],
      },
    ],
  };
  model.stories.push(accounting, {
    type: 'story',
    id: 'post-payment',
    provenance: 'simulation',
    title: '付款和登记',
    inputs: { account },
    scenes: [
      {
        id: 'payment',
        title: '付款',
        steps: [
          {
            kind: 'reference',
            id: 'payment',
            storyRef: payment.id,
            bindings: {},
          },
        ],
      },
      {
        id: 'register',
        title: '登记',
        steps: [
          {
            kind: 'reference',
            id: 'register',
            storyRef: accounting.id,
            bindings: {
              account: 'input.account',
              receipt: 'payment#read-receipt',
            },
          },
        ],
      },
    ],
  });
  return model;
}

describe('strict validation of story sources', () => {
  it('links all three story types, including a fulfillment read of its earlier issuance', () => {
    expect(strictValidateDomainModel(fixture()).issues).toEqual([]);
  });

  it('locates invalid samples on the overriding call rather than its template or a generated instance', () => {
    const model = createRehearsablePaymentModel();
    const template = model.stories[0]!;
    model.stories.push({
      type: 'story',
      id: 'split',
      title: '分次付款',
      inputs: {},
      scenes: [
        {
          id: 'payments',
          title: '付款',
          steps: ['deposit', 'balance'].map((id, i) => ({
            kind: 'reference',
            id,
            storyRef: template.id,
            bindings: {},
            overrides: {
              steps: { sign: { values: { quantity: i ? 'invalid' : 1 } } },
            },
          })),
        },
      ],
    });
    expect(strictValidateDomainModel(model).issues).toEqual([
      expect.objectContaining({
        code: 'story.value',
        objectId: 'split',
        path: 'stories[1].scenes[0].steps[1].overrides.steps.sign.values.quantity',
      }),
    ]);
  });

  it('checks nested override clocks and fields at the exact dotted call, including derived writes', () => {
    const model = fixture();
    const template = model.stories[0]!;
    const post = model.stories[2]!;
    model.stories.push({
      type: 'story',
      id: 'twice',
      title: '分次入账',
      inputs: { account },
      scenes: [
        {
          id: 'main',
          title: '入账',
          steps: ['pay', 'pay.final'].map((id, i) => ({
            kind: 'reference',
            id,
            storyRef: post.id,
            bindings: { account: 'input.account' },
            ...(i && {
              overrides: {
                steps: {
                  'payment.sign': { values: { quantity: 'invalid' } },
                  'payment.request': { asOf: '2001-01-01T00:00:00Z' },
                  'register.register': { values: { calculated: 2 } },
                },
              },
            }),
          })),
        },
      ],
    });
    const paths = strictValidateDomainModel(model).issues.map(
      ({ path }) => path,
    );
    expect(paths.sort()).toEqual([
      'stories[3].scenes[0].steps[1].overrides.steps.payment.request.asOf',
      'stories[3].scenes[0].steps[1].overrides.steps.payment.sign.values.quantity',
      'stories[3].scenes[0].steps[1].overrides.steps.register.register.values.calculated',
    ]);
    expect(operations(template)[0]).not.toMatchObject({
      values: { quantity: 'invalid' },
    });
  });

  it('resolves inline resource references across scenes without borrowing a sibling call', () => {
    const model = fixture();
    const payment = model.stories[0]!;
    const accounting = model.stories[1]!;
    const [write] = operations(accounting);
    model.stories.push({
      type: 'story',
      id: 'branch',
      title: '两个账户',
      inputs: {},
      scenes: [
        {
          id: 'start',
          title: '开户',
          steps: [
            ...['one', 'two'].map(
              (id): OperationStep => ({
                kind: 'operation',
                id,
                operation: { action: 'create' },
                activity: '开户',
                objectRef: account,
                actorRef: owner,
              }),
            ),
            {
              kind: 'reference',
              id: 'payment',
              storyRef: payment.id,
              bindings: {},
            },
          ],
        },
        {
          id: 'registration',
          title: '登记',
          steps: [
            {
              ...write!,
              parentRef: 'two#two',
              uses: { receipt: 'payment#read-receipt' },
            } as OperationStep,
            {
              kind: 'operation',
              id: 'remove',
              operation: { action: 'delete' },
              activity: '删除',
              objectRef: item,
              actorRef: owner,
              targetRef: 'register#register',
            },
          ],
        },
      ],
    });
    expect(strictValidateDomainModel(model).issues).toEqual([]);
    const register = model.stories[3]!.scenes[1]!.steps[0]!;
    Object.assign(register, { parentRef: 'one#two' });
    expect(strictValidateDomainModel(model).valid).toBe(false);
  });

  it('requires the remaining inputs once an override starts filling an empty draft', () => {
    const model = createRehearsablePaymentModel();
    const template = model.stories[0]!;
    const sign = operations(template)[0]!;
    if (!('values' in sign)) throw Error('Expected a contract sample');
    delete sign.asOf;
    sign.values = {};
    template.scenes[0]!.steps = [sign];
    expect(strictValidateDomainModel(model).valid).toBe(true);
    model.stories.push({
      type: 'story',
      id: 'partial',
      title: '补填签署时刻',
      inputs: {},
      scenes: [
        {
          id: 'main',
          title: '签署',
          steps: [
            {
              kind: 'reference',
              id: 'contract',
              storyRef: template.id,
              bindings: {},
              overrides: { steps: { sign: { asOf: '2026-01-01T00:00:00Z' } } },
            },
          ],
        },
      ],
    });
    expect(strictValidateDomainModel(model).issues).toContainEqual(
      expect.objectContaining({
        code: 'story.input.required',
        path: 'stories[1].scenes[0].steps[0].overrides.steps.sign.values.quantity',
      }),
    );
  });

  it('pins inline denial errors to the original scene and step after prose', () => {
    const model = createRehearsablePaymentModel();
    const payment = model.stories[0]!;
    const sign = operations(payment)[0]!;
    sign.deniedActorRefs = [sign.objectRef];
    payment.scenes = [
      {
        id: 'intro',
        title: '开场',
        steps: [{ kind: 'narrative', id: 'note', text: '约定付款。' }],
      },
      {
        id: 'signing',
        title: '签约',
        steps: [{ kind: 'narrative', id: 'terms', text: '确认约定。' }, sign],
      },
    ];
    expect(strictValidateDomainModel(model).issues).toContainEqual(
      expect.objectContaining({
        code: 'story.reference',
        objectId: payment.id,
        path: 'stories[0].scenes[1].steps[1].deniedActorRefs[0]',
      }),
    );
  });

  it('rejects scene bindings to outputs of later scenes', () => {
    const model = fixture();
    model.stories[2]!.scenes.reverse();
    expect(strictValidateDomainModel(model).issues).toContainEqual(
      expect.objectContaining({
        code: 'businessStory.invalid',
        objectId: 'post-payment',
        path: 'stories[2].scenes[0].steps[0].bindings.receipt',
      }),
    );
  });

  it('checks domain collection parents, writers and derived fields against the graph', () => {
    const model = fixture();
    const [write, list] = operations(model.stories[1]!);
    Object.assign(write!, { actorRef: visitor, values: { calculated: 2 } });
    Object.assign(list!, { parentRef: 'input.receipt' });
    expect(strictValidateDomainModel(model).issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: 'stories[1].scenes[0].steps[0].actorRef',
        }),
        expect.objectContaining({
          path: 'stories[1].scenes[0].steps[0].values.calculated',
        }),
        expect.objectContaining({
          path: 'stories[1].scenes[0].steps[1].parentRef',
        }),
      ]),
    );
  });

  it('rejects conflicting permissions only for the same operation and scope', () => {
    const model = fixture();
    const steps = operations(model.stories[1]!);
    const list = steps[1]!;
    if (!('scope' in list)) throw new Error('Expected a list');
    const denied = {
      ...list,
      id: 'visitor-items',
      actorRef: visitor,
      deniedActorRefs: [owner],
    };
    steps.push(denied);
    expect(strictValidateDomainModel(model).issues).toContainEqual(
      expect.objectContaining({ code: 'story.permissionConflict' }),
    );
    denied.scope = 'own';
    expect(strictValidateDomainModel(model).issues).toEqual([]);
  });

  it('reports each non-caller at its denial index across writes, queries and issuance', () => {
    const model = fixture();
    const calculator = model.entities.find(
      ({ key }) => key === 'role.catalogue-item',
    )!;
    const denied = [visitor, calculator.id];
    for (const step of operations(model.stories[1]!))
      step.deniedActorRefs = denied;
    const steps = operations(model.stories[0]!);
    steps[3]!.deniedActorRefs = denied;
    steps[2]!.deniedActorRefs = denied;
    expect(
      strictValidateDomainModel(model)
        .issues.map(({ path }) => path)
        .sort(),
    ).toEqual([
      'stories[0].scenes[0].steps[2].deniedActorRefs[1]',
      'stories[0].scenes[0].steps[3].deniedActorRefs[1]',
      'stories[1].scenes[0].steps[0].deniedActorRefs[1]',
      'stories[1].scenes[0].steps[1].deniedActorRefs[1]',
    ]);
  });

  it('allows a delegated callback only on its own confirmation, not on reads or requests', () => {
    const model = fixture();
    const payment = model.stories[0]!;
    const steps = operations(payment);
    const confirmation = steps[2]!;
    const receipt = model.entities.find(
      ({ id }) => id === confirmation.objectRef,
    );
    if (receipt?.category !== 'evidence') throw Error('Missing receipt');
    const gateway = 'a386ab9a-a9f4-5c83-a2d0-a3f356f80006';
    model.entities.push(
      fixtureEntity({
        category: 'role',
        kind: 'third_party',
        id: gateway,
        key: 'role.gateway',
        name: 'Payment gateway',
        label: '支付网关',
        contextRef: payment.contextRef!,
      }),
    );
    receipt.callbackRoleRefs = [gateway];
    confirmation.deniedActorRefs = [gateway];
    expect(strictValidateDomainModel(model).issues).toEqual([]);
    delete confirmation.deniedActorRefs;
    confirmation.actorRef = gateway;
    expect(strictValidateDomainModel(model).issues).toEqual([]);
    steps[1]!.deniedActorRefs = [gateway];
    steps[3]!.deniedActorRefs = [gateway];
    expect(
      strictValidateDomainModel(model)
        .issues.map(({ path }) => path)
        .sort(),
    ).toEqual([
      'stories[0].scenes[0].steps[1].deniedActorRefs[0]',
      'stories[0].scenes[0].steps[3].deniedActorRefs[0]',
    ]);
  });

  it('requires a real caller even for an expected forbidden issuance', () => {
    const model = createRehearsablePaymentModel();
    const payment = model.stories[0]!;
    const steps = operations(payment);
    const confirmation = steps[2]!;
    confirmation.expect = { '$.status': 403 };
    confirmation.actorRef = steps[1]!.actorRef;
    expect(strictValidateDomainModel(model).issues).toEqual([]);
    confirmation.actorRef = model.entities.find(
      ({ key }) => key === 'role.catalogue-item',
    )!.id;
    expect(strictValidateDomainModel(model).issues).toContainEqual(
      expect.objectContaining({
        code: 'story.reference',
        path: 'stories[0].scenes[0].steps[2].actorRef',
      }),
    );
  });

  it('rejects resource-only fields on issuance rather than ignoring its foreign actor slot or parent', () => {
    const model = createRehearsablePaymentModel();
    Object.assign(operations(model.stories[0]!)[1]!, {
      actorSlot: 'foreign',
      parentRef: 'sign',
    });
    expect(strictValidateDomainModel(model).issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: 'stories[0].scenes[0].steps[1].actorSlot',
        }),
        expect.objectContaining({
          path: 'stories[0].scenes[0].steps[1].parentRef',
        }),
      ]),
    );
  });

  it('rejects issuance by a different party in the same fulfillment context', () => {
    const model = createRehearsablePaymentModel();
    const payment = model.stories[0]!;
    const steps = operations(payment);
    const request = steps.find(({ id }) => id === 'request')!;
    request.actorRef = steps.find(({ id }) => id === 'confirm')!.actorRef;
    expect(strictValidateDomainModel(model).issues).toContainEqual(
      expect.objectContaining({
        code: 'story.reference',
        path: 'stories[0].scenes[0].steps[1].actorRef',
      }),
    );
  });

  it('requires an entitlement resource rather than the receipt used to grant it', () => {
    const model = fixture();
    const steps = operations(model.stories[1]!);
    const details: OperationStep = {
      kind: 'operation',
      id: 'details',
      operation: { action: 'read', cardinality: 'one' },
      activity: '凭账户权益查看条目',
      objectRef: item,
      targetRef: steps[0]!.id,
      actorRef: visitor,
      scope: 'authorized',
      entitlementRef: 'input.account',
    };
    steps.push(details);
    expect(strictValidateDomainModel(model).issues).toEqual([]);
    details.entitlementRef = 'input.receipt';
    expect(strictValidateDomainModel(model).issues).toContainEqual(
      expect.objectContaining({
        code: 'domainStory.invalid',
        path: 'stories[1].scenes[0].steps[2].entitlementRef',
      }),
    );
  });

  it('rejects a fulfillment read that addresses a different type of evidence', () => {
    const model = fixture();
    const read = operations(model.stories[0]!)[3]!;
    if (!('targetRef' in read)) throw Error('Expected receipt target');
    read.targetRef = 'request';
    expect(strictValidateDomainModel(model).issues).toContainEqual(
      expect.objectContaining({
        path: 'stories[0].scenes[0].steps[3].targetRef',
      }),
    );
  });

  it('accepts a domain query by an existing party role from a different context', () => {
    const model = fixture();
    const actor = operations(model.stories[0]!)[0]!.actorRef;
    operations(model.stories[1]!)[1]!.actorRef = actor;
    expect(strictValidateDomainModel(model).valid).toBe(false);
    const resource = model.entities.find((entity) => entity.id === item);
    if (resource?.category !== 'participant') throw Error('Missing resource');
    resource.access!.push({
      operation: 'list',
      scope: 'authorized',
      roleRefs: [actor],
    });
    expect(strictValidateDomainModel(model).issues).toEqual([]);
  });

  it('rejects an injected orphan mixed query index without throwing during validation', () => {
    const model = fixture();
    const read = {
      ...queryPrograms(model)[0]!,
      fulfillmentStoryRef: 'missing-owner',
    };
    expect(
      strictValidateDomainModel({ ...model, readStories: [read] }).issues,
    ).toContainEqual(
      expect.objectContaining({
        code: 'document.shape',
        path: '$.readStories',
      }),
    );
  });

  it('reviews business scenes and system queries without treating either as evidence', () => {
    const model = fixture();
    const payment = model.stories[0]!;
    model.assumptions = [
      {
        type: 'assumption',
        id: 'review.accounting',
        category: 'variation_point',
        status: 'ai_assumed',
        impact: 'medium',
        summary: '核对登记策略',
        rationale: '验证登记责任',
        currentChoice: '登记已付款条目',
        alternatives: [{ id: 'skip', label: '跳过', businessEffect: '不登记' }],
        targetRefs: [
          { storyId: 'post-payment', stepId: 'register' },
          { storyId: 'accounting', stepId: 'register' },
          { storyId: payment.id, stepId: 'read-receipt' },
        ],
      },
    ];
    model.disputes = [
      {
        type: 'dispute_playback',
        id: 'review.receipt',
        title: '凭证复核',
        challengerRole: '付款人',
        claim: '核对所读回执',
        status: 'pending_review',
        verdict: '待核对',
        fieldTarget: {
          targetStepRef: { storyId: payment.id, stepId: 'read-receipt' },
          fieldName: 'paid_minor_units',
        },
        evidenceChain: [
          {
            stepRef: { storyId: payment.id, stepId: 'confirm' },
            evidenceLabel: '已签发回执',
            proofField: 'paid_minor_units',
            explanation: '以签发凭证为准',
          },
        ],
      },
    ];
    expect(strictValidateDomainModel(model).issues).toEqual([]);
    const proof = model.disputes[0]!.evidenceChain[0]!;
    proof.stepRef.stepId = 'read-receipt';
    expect(strictValidateDomainModel(model).issues).toContainEqual(
      expect.objectContaining({
        code: 'story.reviewReference',
        path: 'disputes[0].evidenceChain[0].stepRef.stepId',
      }),
    );
    proof.stepRef = { storyId: 'post-payment', stepId: 'payment#confirm' };
    expect(strictValidateDomainModel(model).issues).toEqual([]);
    proof.stepRef = { storyId: 'post-payment', stepId: 'register' };
    expect(strictValidateDomainModel(model).issues).toContainEqual(
      expect.objectContaining({
        code: 'story.reviewReference',
        path: 'disputes[0].evidenceChain[0].stepRef.stepId',
      }),
    );
  });

  it('checks the rule and anchor of a query-only breach branch', () => {
    const model = fixture();
    const payment = model.stories[0]!;
    const sign = operations(payment)[0]!;
    const inputs = { contract: sign.objectRef };
    model.stories.push({
      type: 'story',
      id: 'invalid-branch',
      title: '查询分叉',
      origin: 'authored',
      contextRef: payment.contextRef,
      kind: 'breach_branch',
      forkedFrom: {
        storyId: payment.id,
        stepId: sign.id,
        triggerRuleRef: 'rule.missing',
      },
      inputs,
      scenes: [
        {
          id: 'main',
          title: '查询分叉',
          steps: [
            {
              kind: 'operation',
              operation: { action: 'read', cardinality: 'one' },
              id: 'inspect',
              sequence: 1,
              activity: '查阅合同',
              actorRef: sign.actorRef,
              readKind: 'canonical_detail',
              scope: 'authorized',
              objectRef: sign.objectRef,
              targetRef: 'input.contract',
            },
          ],
        },
      ],
    });
    const { issues } = strictValidateDomainModel(model);
    expect(issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'story.fork',
          path: 'stories[3].forkedFrom.triggerRuleRef',
        }),
        expect.objectContaining({
          code: 'story.fork',
          path: 'stories[3].forkedFrom.stepId',
        }),
      ]),
    );
  });

  it('accepts an aggregate navigation output and keeps it alive after a rejected deletion', () => {
    const model = fixture();
    const steps = operations(model.stories[1]!);
    const read = {
      kind: 'operation',
      operation: { action: 'read', cardinality: 'one' },
      actorRef: owner,
      objectRef: item,
      scope: 'authorized',
    } as const;
    steps.push(
      {
        ...read,
        id: 'navigate',
        activity: '浏览账户条目',
        targetRef: 'input.account',
        readKind: 'canonical_detail',
        halRel: 'ev:account-item',
      },
      {
        kind: 'operation',
        id: 'failed-delete',
        activity: '删除条目',
        operation: { action: 'delete' },
        actorRef: owner,
        objectRef: item,
        targetRef: 'navigate',
        expect: { '$.status': 500 },
      },
      {
        ...read,
        id: 'inspect',
        activity: '查阅条目',
        targetRef: 'navigate',
      },
    );
    expect(strictValidateDomainModel(model).issues).toEqual([]);
    delete steps[3]!.expect;
    expect(strictValidateDomainModel(model).issues).toContainEqual(
      expect.objectContaining({
        path: 'stories[1].scenes[0].steps[4].targetRef',
      }),
    );
  });

  it('accepts cast members who only read and checks query clocks used for issuance', () => {
    const model = createRehearsablePaymentModel();
    const story = model.stories[0]!;
    const steps = operations(story);
    const sign = steps[0]!;
    const request = steps[1]!;
    if (!('basedOn' in request)) throw new Error('Expected a request basis');
    for (const step of steps)
      if ('targetActorRef' in step) delete step.targetActorRef;
    // The confirmation actor also signs; use the request actor only for the query
    // by moving the cast check to a mixed story that issues just the contract.
    const reader = request.actorRef;
    story.cast = [{ roleRef: reader, name: '查阅人' }];
    const query = {
      kind: 'operation',
      operation: { action: 'read', cardinality: 'one' },
      id: 'inspect',
      activity: '读取合同',
      objectRef: sign.objectRef,
      actorRef: reader,
      scope: 'authorized',
      targetRef: sign.id,
      asOf: sign.asOf,
    } as const;
    story.scenes[0]!.steps = [sign, query];
    expect(strictValidateDomainModel(model).issues).toEqual([]);
    story.scenes[0]!.steps = [
      sign,
      { ...query, asOf: '2026-01-01T03:00:00Z' },
      ...steps.slice(1),
    ];
    request.basedOn = ['inspect'];
    expect(strictValidateDomainModel(model).issues).toContainEqual(
      expect.objectContaining({
        code: 'story.dependency',
        path: 'stories[0].scenes[0].steps[2].basedOn[0]',
      }),
    );
  });

  it('reserves business story IDs across model sources', () => {
    const model = fixture();
    model.stories[2]!.id = 'accounting';
    expect(strictValidateDomainModel(model).issues).toContainEqual(
      expect.objectContaining({
        code: 'id.duplicate',
        path: 'stories[2].id',
      }),
    );
  });
});
