import type { StorySet } from '@evidence/schema';
import { describe, expect, it } from 'vitest';
import { applyStorySources, storySources } from '../story/storySources.js';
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
  const set = storySources(model);
  const payment = set.fulfillmentStories[0]!;
  const receipt = payment.steps.find(({ id }) => id === 'confirm')!;
  payment.steps.push({
    id: 'read-receipt',
    operation: 'read',
    activity: '查看自己的付款凭证',
    evidenceRef: receipt.evidenceRef,
    actorRef: receipt.actorRef,
    scope: 'own',
    targetRef: receipt.id,
  });
  const accounting: StorySet['domainStories'][number] = {
    type: 'domain_story',
    id: 'accounting',
    title: '登记已付款条目',
    contextRef: domain,
    rootEntityRef: account,
    inputs: { account, receipt: receipt.evidenceRef },
    steps: [
      {
        id: 'register',
        operation: 'create',
        activity: '登记条目',
        entityRef: item,
        actorRef: owner,
        parentRef: 'input.account',
        uses: { receipt: 'input.receipt' },
      },
      {
        id: 'items',
        operation: 'list',
        activity: '列出账户下的条目',
        entityRef: item,
        actorRef: owner,
        parentRef: 'input.account',
        scope: 'authorized',
      },
    ],
  };
  set.domainStories.push(accounting);
  set.businessStories.push({
    type: 'business_story',
    id: 'post-payment',
    provenance: 'simulation',
    title: '付款和登记',
    inputs: { account },
    scenes: [
      {
        id: 'payment',
        sectionId: 'payment',
        kind: 'fulfillment',
        title: '付款',
        storyRef: payment.id,
        bindings: {},
      },
      {
        id: 'register',
        sectionId: 'register',
        kind: 'domain',
        title: '登记',
        storyRef: accounting.id,
        bindings: { account: 'input.account', receipt: 'payment#read-receipt' },
      },
    ],
  });
  applyStorySources(model, set);
  return model;
}

describe('strict validation of story sources', () => {
  it('links all three story types, including a fulfillment read of its earlier issuance', () => {
    expect(strictValidateDomainModel(fixture()).issues).toEqual([]);
  });

  it('rejects scene bindings to outputs of later scenes', () => {
    const model = fixture();
    model.businessStories![0]!.scenes.reverse();
    expect(strictValidateDomainModel(model).issues).toContainEqual(
      expect.objectContaining({
        code: 'businessStory.invalid',
        objectId: 'post-payment',
        path: 'businessStories[0].scenes[0].bindings.receipt',
      }),
    );
  });

  it('checks domain collection parents, writers and derived fields against the graph', () => {
    const model = fixture();
    const [write, list] = model.domainStories![0]!.steps;
    write!.actingRoleRef = visitor;
    write!.values.calculated = 2;
    list!.parentStepRef = 'input.receipt';
    expect(strictValidateDomainModel(model).issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: 'domainStories[0].steps[0].actingRoleRef',
        }),
        expect.objectContaining({
          path: 'domainStories[0].steps[0].values.calculated',
        }),
        expect.objectContaining({
          path: 'domainStories[0].steps[1].parentStepRef',
        }),
      ]),
    );
  });

  it('rejects conflicting permissions only for the same operation and scope', () => {
    const model = fixture();
    const story = model.domainStories![0]!;
    const list = story.steps[1]!;
    const denied = {
      ...list,
      id: 'visitor-items',
      actingRoleRef: visitor,
      deniedActorRefs: [owner],
    };
    story.steps.push(denied);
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
    for (const step of model.domainStories![0]!.steps)
      step.deniedActorRefs = denied;
    model.readStories[0]!.steps[0]!.deniedActorRefs = denied;
    model.stories[0]!.steps[2]!.deniedActorRefs = denied;
    expect(
      strictValidateDomainModel(model)
        .issues.map(({ path }) => path)
        .sort(),
    ).toEqual([
      'domainStories[0].steps[0].deniedActorRefs[1]',
      'domainStories[0].steps[1].deniedActorRefs[1]',
      'readStories[0].steps[0].deniedActorRefs[1]',
      'stories[0].steps[2].deniedActorRefs[1]',
    ]);
  });

  it('allows a delegated callback only on its own confirmation, not on reads or requests', () => {
    const model = fixture();
    const payment = model.stories[0]!;
    const confirmation = payment.steps[2]!;
    const receipt = model.entities.find(
      ({ id }) => id === confirmation.workObjectRef,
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
        contextRef: payment.primaryContextRef,
      }),
    );
    receipt.callbackRoleRefs = [gateway];
    confirmation.deniedActorRefs = [gateway];
    expect(strictValidateDomainModel(model).issues).toEqual([]);
    delete confirmation.deniedActorRefs;
    confirmation.actorRef = gateway;
    expect(strictValidateDomainModel(model).issues).toEqual([]);
    payment.steps[1]!.deniedActorRefs = [gateway];
    model.readStories[0]!.steps[0]!.deniedActorRefs = [gateway];
    expect(
      strictValidateDomainModel(model)
        .issues.map(({ path }) => path)
        .sort(),
    ).toEqual([
      'readStories[0].steps[0].deniedActorRefs[0]',
      'stories[0].steps[1].deniedActorRefs[0]',
    ]);
  });

  it('requires a real caller even for an expected forbidden issuance', () => {
    const model = createRehearsablePaymentModel();
    const payment = model.stories[0]!;
    const confirmation = payment.steps[2]!;
    confirmation.expect = { '$.status': 403 };
    confirmation.actorRef = payment.steps[1]!.actorRef;
    expect(strictValidateDomainModel(model).issues).toEqual([]);
    confirmation.actorRef = model.entities.find(
      ({ key }) => key === 'role.catalogue-item',
    )!.id;
    expect(strictValidateDomainModel(model).issues).toContainEqual(
      expect.objectContaining({
        code: 'story.reference',
        path: 'stories[0].steps[2].actorRef',
      }),
    );
  });

  it('rejects issuance by a different party in the same fulfillment context', () => {
    const model = createRehearsablePaymentModel();
    const payment = model.stories[0]!;
    const request = payment.steps.find(({ id }) => id === 'request')!;
    request.actorRef = payment.steps.find(
      ({ id }) => id === 'confirm',
    )!.actorRef;
    expect(strictValidateDomainModel(model).issues).toContainEqual(
      expect.objectContaining({
        code: 'story.reference',
        path: 'stories[0].steps[1].actorRef',
      }),
    );
  });

  it('requires an entitlement resource rather than the receipt used to grant it', () => {
    const model = fixture();
    const story = model.domainStories![0]!;
    const [written] = story.steps;
    story.steps.push({
      id: 'details',
      operation: 'read',
      activity: '凭账户权益查看条目',
      entityRef: item,
      targetStepRef: written!.id,
      actingRoleRef: visitor,
      scope: 'authorized',
      entitlementRef: 'input.account',
      values: {},
    });
    expect(strictValidateDomainModel(model).issues).toEqual([]);
    story.steps[2]!.entitlementRef = 'input.receipt';
    expect(strictValidateDomainModel(model).issues).toContainEqual(
      expect.objectContaining({
        code: 'domainStory.invalid',
        path: 'domainStories[0].steps[2].entitlementRef',
      }),
    );
  });

  it('rejects a fulfillment read that addresses a different type of evidence', () => {
    const model = fixture();
    const read = model.readStories[0]!;
    read.steps[0]!.sourceStepRef = 'request';
    expect(strictValidateDomainModel(model).issues).toContainEqual(
      expect.objectContaining({
        path: 'fulfillmentStories[0].steps[3].targetRef',
      }),
    );
  });

  it('accepts a domain query by an existing party role from a different context', () => {
    const model = fixture();
    const actor = model.stories[0]!.steps[0]!.actorRef;
    model.domainStories![0]!.steps[1]!.actingRoleRef = actor;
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

  it('reports an orphan mixed query index without throwing during validation', () => {
    const model = fixture();
    const read = model.readStories[0]!;
    read.fulfillmentStoryRef = 'missing-owner';
    expect(strictValidateDomainModel(model).issues).toContainEqual(
      expect.objectContaining({ code: 'readStory.invalid', objectId: read.id }),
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
    const sign = payment.steps[0]!;
    const inputs = [{ id: 'contract', entityRef: sign.workObjectRef }];
    model.readStories.push({
      type: 'read_story',
      id: 'invalid-branch',
      title: '查询分叉',
      origin: 'authored',
      primaryContextRef: payment.primaryContextRef,
      kind: 'breach_branch',
      forkedFrom: {
        storyId: payment.id,
        stepId: sign.id,
        triggerRuleRef: 'rule.missing',
      },
      inputs,
      steps: [
        {
          id: 'inspect',
          sequence: 1,
          actorRef: sign.actorRef,
          readKind: 'canonical_detail',
          targetEntityRef: sign.workObjectRef,
          sourceStepRef: 'input.contract',
        },
      ],
    });
    const { issues } = strictValidateDomainModel(model);
    expect(issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'story.fork',
          path: 'readStories[1].forkedFrom.triggerRuleRef',
        }),
        expect.objectContaining({
          code: 'story.fork',
          path: 'readStories[1].forkedFrom.stepId',
        }),
      ]),
    );
  });

  it('accepts an aggregate navigation output and keeps it alive after a rejected deletion', () => {
    const model = fixture();
    const story = model.domainStories![0]!;
    story.steps.push(
      {
        id: 'navigate',
        operation: 'read',
        actingRoleRef: owner,
        entityRef: item,
        targetStepRef: 'input.account',
        readKind: 'canonical_detail',
        halRel: 'ev:account-item',
        values: {},
      },
      {
        id: 'failed-delete',
        operation: 'delete',
        actingRoleRef: owner,
        entityRef: item,
        targetStepRef: 'navigate',
        values: {},
        expect: { '$.status': 500 },
      },
      {
        id: 'inspect',
        operation: 'read',
        actingRoleRef: owner,
        entityRef: item,
        targetStepRef: 'navigate',
        values: {},
      },
    );
    expect(strictValidateDomainModel(model).issues).toEqual([]);
    story.steps[3]!.expect = undefined;
    expect(strictValidateDomainModel(model).issues).toContainEqual(
      expect.objectContaining({
        path: 'domainStories[0].steps[4].targetStepRef',
      }),
    );
  });

  it('accepts cast members who only read and checks query clocks used for issuance', () => {
    const model = createRehearsablePaymentModel();
    const set = storySources(model);
    const story = set.fulfillmentStories[0]!;
    const sign = story.steps[0]!;
    const request = story.steps[1]!;
    if (request.operation !== 'issue')
      throw new Error('Expected an issue step');
    for (const step of story.steps)
      if (step.operation === 'issue') delete step.targetActorRef;
    // The confirmation actor also signs; use the request actor only for the query
    // by moving the cast check to a mixed story that issues just the contract.
    const reader = request.actorRef;
    story.cast = [{ roleRef: reader, name: '查阅人' }];
    const query = {
      operation: 'read',
      id: 'inspect',
      activity: '读取合同',
      evidenceRef: sign.evidenceRef,
      actorRef: reader,
      scope: 'authorized',
      targetRef: sign.id,
      asOf: sign.asOf,
    } as const;
    const all = [...story.steps];
    story.steps = [sign, query];
    applyStorySources(model, set);
    expect(strictValidateDomainModel(model).issues).toEqual([]);
    story.steps = [
      sign,
      { ...query, asOf: '2026-01-01T03:00:00Z' },
      ...all.slice(1),
    ];
    request.basedOn = ['inspect'];
    applyStorySources(model, set);
    expect(strictValidateDomainModel(model).issues).toContainEqual(
      expect.objectContaining({
        code: 'story.dependency',
        path: 'stories[0].steps[1].basedOn[0]',
      }),
    );
  });

  it('reserves business story IDs across model sources', () => {
    const model = fixture();
    model.businessStories![0]!.id = 'accounting';
    expect(strictValidateDomainModel(model).issues).toContainEqual(
      expect.objectContaining({
        code: 'id.duplicate',
        path: 'businessStories[0].id',
      }),
    );
  });
});
