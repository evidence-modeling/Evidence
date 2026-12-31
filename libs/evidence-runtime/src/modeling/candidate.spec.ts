import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { evaluateScenario } from '@evidence/fulfillment';
import {
  authoredStories,
  replaceStoryCompositions,
  storyCompositions,
  upsertStoryComposition,
} from '@evidence/model-core';
import type { AuthoringPlan } from '@evidence/model-core/change-plan';
import {
  issueScene,
  createFinanceReplayFixture,
  createRehearsablePaymentModel,
} from '@evidence/model-core/testing';
import {
  ModelingExecuteResponseSchema,
  ModelingGetStateResponseSchema,
} from '@evidence/protocol/modeling';
import type {
  CompositionPlan,
  DomainModelDocument,
  Story,
} from '@evidence/schema';
import { expect, it, onTestFinished } from 'vitest';
import { createWorkspace, readWorkspaceSnapshot } from '../workspaces.js';
import { rehearseCandidate } from './candidate.js';
import { openModelingWorkspace, type ModelingGrant } from './index.js';

const base = { revision: 1, digest: 'a'.repeat(64) };
const origin = { kind: 'eml', line: 1, column: 1 } as const;

async function openPaymentWorkspace(document: DomainModelDocument) {
  const root = await mkdtemp(join(tmpdir(), 'modeling-candidate-'));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  await createWorkspace(root, document);
  const grant: ModelingGrant = {
    subject: 'editor',
    task: 'payment',
    client: 'test',
    approver: 'user',
    approveEach: true,
    mode: 'W',
    contexts: 'all',
    createContexts: false,
    expires: Date.now() + 60_000,
  };
  const host = await openModelingWorkspace(root, () => grant);
  onTestFinished(() => host.close());
  const state = ModelingGetStateResponseSchema.parse(
    await host.port.call('get_state', {}),
  );
  if (state.status !== 'ok') throw Error(JSON.stringify(state));
  return {
    root,
    execute: async (program: string, intent: 'preview' | 'apply') =>
      ModelingExecuteResponseSchema.parse(
        await host.port.call('execute', {
          operationId: randomUUID(),
          base: state.base,
          description: '复核付款演练',
          program,
          intent,
          requireRehearsal: true,
        }),
      ),
    approve: () => {
      const proposal = host.proposal();
      if (!proposal) throw Error('Expected payment change awaiting approval');
      return host.decide({ ...proposal, approver: 'user', approved: true });
    },
  };
}

function planFor(
  stories: Story[],
  composition?: CompositionPlan,
): AuthoringPlan {
  const model = { ...createRehearsablePaymentModel(), stories: [...stories] };
  if (composition) upsertStoryComposition(model, composition);
  const sources = authoredStories(model);
  const commands: AuthoringPlan['commands'] = [
    { command: { op: 'author_sources', sources }, origin },
  ];
  const affectedFlows = sources.map((s) => s.id);
  return {
    base,
    commands,
    reads: [],
    writes: affectedFlows,
    affectedFlows,
    requiredDecisions: [],
  };
}

it('keeps a new simulated rehearsal clock repairable but asks about an existing step', () => {
  const model = createRehearsablePaymentModel();
  const existing = model.stories.find(({ id }) => id === 'payment');
  const first = existing && issueScene(existing).steps[0];
  if (!existing || !first) throw Error('Missing payment story step');
  const step = { ...first, provenance: 'simulation' as const, asOf: undefined };
  const next = {
    ...existing,
    scenes: [{ ...issueScene(existing), steps: [step] }],
  };
  const edited = { ...model, stories: [next] };
  const plan = planFor([next]);
  plan.commands[0].stepOrigins = {
    [`${next.id}#${step.id}`]: { ...origin, line: 7 },
  };
  const created = rehearseCandidate(
    { ...model, stories: [] },
    edited,
    plan,
    base,
    'preview',
  );
  expect(created.questions).toEqual([]);
  expect(created.diagnostics).toContainEqual({
    code: 'rehearsal.missing_as_of',
    line: 7,
    column: 1,
    message: expect.stringMatching(/asOf.*带时区.*仅用于模拟演练/),
  });
  const changed = rehearseCandidate(model, edited, plan, base, 'preview');
  expect(changed.questions).toContainEqual({
    code: 'rehearsal.missing_as_of',
    line: 7,
    column: 1,
    message: `「${existing.title}」的「${first.activity}」步骤发生在什么时间？`,
  });
});

it('locates a missing sample clock in the right story when a batch reuses a step ID', async () => {
  const { execute } = await openPaymentWorkspace(
    createRehearsablePaymentModel(),
  );
  const result = await execute(
    `const c = FindContext("采购合同上下文")
const buyer = FindRole(c,"买方")
const seller = FindRole(c,"卖方")
const contract = FindEvidence(c,"采购合同")
const first = Story("首单",{context:c,provenance:"simulation"})
  Create(first,contract,{id:"sign",actor:buyer,target:seller,activity:"签署",values:{id:"first",quantity:1}})
const second = Story("次单",{context:c,provenance:"simulation"})
Create(second,contract,{id:"sign",actor:buyer,target:seller,activity:"签署",asOf:"2026-01-01T00:00:00Z",values:{id:"second",quantity:1}})`,
    'apply',
  );
  expect(result).toMatchObject({
    status: 'invalid',
    committed: false,
    diagnostics: [
      {
        code: 'rehearsal.missing_as_of',
        line: 6,
        column: 3,
        message: expect.stringMatching(/首单.*asOf.*仅用于模拟演练/),
      },
    ],
  });
});

function accountingFixture() {
  const { model, payment } = createFinanceReplayFixture('shared');
  const caller = model.stories.find(({ id }) => id === 'caller')!;
  const slot = model.entities.find(
    ({ id }) => id === issueScene(caller).steps[0]!.objectRef,
  )!;
  if (slot.category !== 'role')
    throw new Error('Expected the finance evidence role');
  const context = 'e46db8a0-bbfc-402a-a68d-790d92d83153';
  model.entities.push({
    type: 'entity',
    category: 'context',
    kind: 'pre_contract',
    id: context,
    key: 'context.handoff-review',
    label: 'Handoff review',
    name: 'Handoff review',
  });
  model.manifest.entryContextRefs.push(context);
  slot.contextRef = caller.contextRef = context;
  model.relationships.push({
    type: 'relationship',
    id: 'relation.seller-plays-seller',
    kind: 'plays_role',
    sourceRef: model.entities.find(({ key }) => key === 'party.seller-sales')!
      .id,
    targetRef: payment.steps[1]!.actorRef,
    label: '扮演销售方',
  });
  const before = structuredClone({
    ...model,
    stories: model.stories.filter(
      (story) => story !== caller && !story.composition,
    ),
  });
  return { before, model, caller, composition: storyCompositions(model)[0]! };
}

it.each(['root', 'nested'])(
  'rehearses an all-slot %s caller only through its bound composition',
  (position) => {
    const {
      before,
      model,
      caller,
      composition: original,
    } = accountingFixture();
    const stories = [caller];
    let composition = original;
    if (position === 'nested') {
      // Finance itself returns concrete evidence, but its prerequisite makes
      // another call and contributes no authored step to the expanded composition.
      const nested = { ...caller, id: 'nested-caller', title: '复核原件' };
      const finance = model.stories.find(({ id }) => id === 'finance')!;
      finance.prerequisites = [{ storyId: nested.id }];
      issueScene(finance).steps[0]!.basedOn = [
        `${nested.id}#${issueScene(nested).steps[0]!.id}`,
      ];
      composition = {
        ...original,
        roleBindings: [
          ...original.roleBindings,
          {
            slotStepRef: `${nested.id}#${issueScene(nested).steps[0]!.id}`,
            providerStoryId: 'left',
            returnStepId: 'forward',
            inputBindings: {},
          },
        ],
      };
      model.stories.push(nested);
      upsertStoryComposition(model, composition);
      stories.push(finance, nested);
    }

    expect(
      rehearseCandidate(
        before,
        model,
        planFor(stories, composition),
        base,
        'preview',
      ),
    ).toEqual({
      rehearsals: [
        expect.objectContaining({
          kind: 'story',
          composition: true,
          title: composition.title,
          verificationStatus: 'passed',
          passed: true,
          gaps: [],
        }),
      ],
      diagnostics: [],
      questions: [],
    });

    if (position === 'nested')
      expect(
        rehearseCandidate(
          model,
          model,
          planFor(stories, composition),
          base,
          'preview',
          undefined,
          { flowIds: new Set([caller.id]), inversionBaselineId: caller.id },
        ).verifiedCoverage,
      ).toEqual({
        storyIds: stories.map(({ id }) => id),
        compositionIds: new Set([composition.id]),
      });
  },
);

it.each([
  { prior: 'new', introduced: true },
  { prior: 'bound', introduced: true },
  { prior: 'unbound', introduced: false },
])(
  'does not cover a $prior slot caller with a composition through only its first slot',
  ({ prior, introduced }) => {
    const {
      before,
      model,
      caller,
      composition: original,
    } = accountingFixture();
    const baseline = prior === 'bound' ? structuredClone(model) : before;
    const first = issueScene(caller).steps[0]!;
    const secondId = 'second-slot';
    issueScene(caller).steps.push({ ...first, id: secondId, sequence: 2 });
    if (prior === 'unbound') baseline.stories.push(structuredClone(caller));

    const payment = model.stories.find(({ id }) => id === 'payment')!;
    const sign = issueScene(payment).steps[0]!;
    const wrapper: Story = {
      ...payment,
      id: 'review',
      title: '复核委托',
      prerequisites: [{ storyId: caller.id }],
      scenes: [
        {
          ...issueScene(payment),
          steps: [
            {
              ...sign,
              id: secondId,
              asOf: first.asOf,
              values: { ...sign.values, id: 'order-review' },
            },
          ],
        },
      ],
    };
    model.stories.push(wrapper);
    const composition = {
      ...original,
      rootStoryId: wrapper.id,
      prerequisiteBindings: [
        ...original.prerequisiteBindings,
        { targetRef: caller.id, stepId: first.id },
      ],
      roleBindings: original.roleBindings.map((binding, index) =>
        index === 0
          ? { ...binding, slotStepRef: `${caller.id}#${first.id}` }
          : binding,
      ),
    };
    upsertStoryComposition(model, composition);

    const result = rehearseCandidate(
      baseline,
      model,
      planFor([caller, wrapper], composition),
      base,
      'preview',
    );
    expect(result.rehearsals).toMatchObject([
      {
        kind: 'story',
        title: caller.title,
        passed: false,
        gaps: [{ code: 'unbound_story', introduced }],
      },
      {
        kind: 'story',
        composition: true,
        title: composition.title,
        passed: true,
        gaps: [],
      },
    ]);
    expect(result.diagnostics.map(({ code }) => code)).toEqual(
      introduced ? ['rehearsal.unbound_story'] : [],
    );
    expect(result.questions).toEqual([]);
  },
);

it.each([true, false])(
  'reports loss of a fragment example only without an alternative (alternative: %s)',
  (alternative) => {
    const { model, caller, composition } = accountingFixture();
    const remaining = alternative
      ? [{ ...composition, id: 'other-accounting' }]
      : [];
    replaceStoryCompositions(model, [composition, ...remaining]);
    const after = { ...model };
    replaceStoryCompositions(after, remaining);
    const result = rehearseCandidate(
      model,
      after,
      {
        ...planFor([], composition),
        commands: [
          {
            command: { op: 'remove', kind: 'story', ref: composition.id },
            origin,
          },
        ],
      },
      base,
      'preview',
    );
    if (alternative) {
      expect(result).toEqual({
        rehearsals: [],
        diagnostics: [],
        questions: [],
      });
    } else {
      expect(result.rehearsals).toMatchObject([
        {
          kind: 'story',
          title: caller.title,
          passed: false,
          gaps: [{ code: 'unbound_story', introduced: true }],
        },
      ]);
      expect(result.diagnostics.map(({ code }) => code)).toEqual([
        'rehearsal.unbound_story',
      ]);
    }
  },
);

it('does not count an unavailable composition as coverage for a new slot caller', () => {
  const { model, caller, composition: original } = accountingFixture();
  const unavailable = { ...original, status: 'NEEDS_REBIND' as const };
  upsertStoryComposition(model, unavailable);
  const before = structuredClone(model);
  const newCaller = { ...caller, id: 'replacement', title: '新委托' };
  model.stories.push(newCaller);
  const composition = {
    ...unavailable,
    rootStoryId: newCaller.id,
    roleBindings: original.roleBindings.map((binding) => ({
      ...binding,
      slotStepRef: binding.slotStepRef.replace(
        `${caller.id}#`,
        `${newCaller.id}#`,
      ),
    })),
  };
  upsertStoryComposition(model, composition);
  const result = rehearseCandidate(
    before,
    model,
    planFor([newCaller], composition),
    base,
    'preview',
  );
  expect(result.rehearsals).toMatchObject([
    {
      kind: 'story',
      composition: true,
      gaps: [{ code: 'unavailable_composition', introduced: false }],
    },
    { kind: 'story', gaps: [{ code: 'unbound_story', introduced: true }] },
  ]);
  expect(result.diagnostics).toMatchObject([
    { code: 'rehearsal.unbound_story' },
  ]);
});

it('still reports an all-slot story without a bound composition', () => {
  const { before, model, caller } = accountingFixture();
  replaceStoryCompositions(model, []);
  expect(
    rehearseCandidate(before, model, planFor([caller]), base, 'preview'),
  ).toMatchObject({
    rehearsals: [
      {
        kind: 'story',
        title: caller.title,
        passed: false,
        gaps: [{ code: 'unbound_story', introduced: true }],
      },
    ],
  });
});

it('requires success for designated replay IDs without blocking on other pre-existing gaps', () => {
  const before = createRehearsablePaymentModel();
  const [basis] = before.stories;
  const draft = structuredClone(basis!);
  draft.id = 'old-unclocked';
  delete issueScene(draft).steps[2]!.asOf;
  before.stories.push(draft);
  const variant = { ...basis!, id: 'new-example', title: '第二例' };
  const after = { ...before, stories: [...before.stories, variant] };
  const plan = planFor([variant]);
  plan.affectedFlows.push(basis!.id, draft.id);
  const required = { flowIds: new Set([basis!.id, variant.id]) };
  const replay = rehearseCandidate(
    before,
    after,
    plan,
    base,
    'preview',
    undefined,
    required,
  );
  expect(replay).toMatchObject({
    rehearsals: [
      { title: basis!.title, passed: true },
      { title: draft.title, passed: false, gaps: [{ introduced: false }] },
      { title: variant.title, passed: true },
    ],
    diagnostics: [],
    questions: [],
    requiredReplaysPassed: true,
  });
  required.flowIds.add(draft.id);
  expect(
    rehearseCandidate(before, after, plan, base, 'preview', undefined, required)
      .requiredReplaysPassed,
  ).toBe(false);
});

// A legitimate actor with a rejected payment reaches dispatch. An unauthorized
// issuer without an explicit negative expectation is rejected before replay.
function requirePositivePayment(model: DomainModelDocument) {
  const payment = model.stories.find(({ id }) => id === 'payment')!;
  const subjectRef = issueScene(payment).steps[2]!.objectRef;
  model.rules.push({
    type: 'rule',
    id: 'rule.payment-positive',
    kind: 'eligibility',
    label: '付款金额必须为正',
    description: '付款金额必须为正。',
    contextRef: payment.contextRef!,
    trigger: { event: 'before_emit', subjectRef },
    bindings: { confirmation: { ref: subjectRef } },
    expression: 'confirmation.paid_minor_units > 0',
    resultType: 'bool',
  });
}

it.each([
  'covered inversion',
  'ordinary variation',
  'replacement composition only',
  'original replay failed before',
  'original replay regressed',
  'new example failed',
  'new composition failed',
] as const)('checks a selected fragment baseline for %s', (scenario) => {
  const { model, caller, composition } = accountingFixture();
  requirePositivePayment(model);
  const before = structuredClone(model);
  const payment = (doc: DomainModelDocument) =>
    doc.stories.find(({ id }) => id === 'payment')!;
  const variant = {
    ...structuredClone(payment(model)),
    id: 'alternative',
    title: '备选付款',
  };
  const newComposition = {
    ...composition,
    id: 'alternative-journey',
    title: '备选核算',
  };
  if (scenario === 'original replay failed before')
    issueScene(payment(before)).steps[2]!.values.paid_minor_units = 0;
  if (scenario === 'original replay regressed')
    issueScene(payment(model)).steps[2]!.values.paid_minor_units = 0;
  if (scenario === 'new example failed')
    issueScene(variant).steps[2]!.values.paid_minor_units = 0;
  if (scenario === 'new composition failed')
    newComposition.status = 'NEEDS_REBIND';
  model.stories.push(variant);
  if (scenario === 'replacement composition only')
    replaceStoryCompositions(model, [newComposition]);
  else upsertStoryComposition(model, newComposition);

  const result = rehearseCandidate(
    before,
    model,
    planFor([caller, variant], newComposition),
    base,
    'preview',
    undefined,
    {
      flowIds: new Set([caller.id, variant.id, newComposition.id]),
      ...(scenario !== 'ordinary variation' && {
        inversionBaselineId: caller.id,
      }),
    },
  );
  expect(result.requiredReplaysPassed).toBe(scenario === 'covered inversion');
  if (scenario === 'covered inversion')
    expect(result.verifiedCoverage).toEqual({
      storyIds: [caller.id],
      compositionIds: new Set([composition.id]),
    });
  if (scenario === 'original replay failed before')
    expect(result.verifiedCoverage).toBeUndefined();
  if (
    scenario === 'covered inversion' ||
    scenario === 'original replay failed before'
  )
    expect(result.rehearsals).toMatchObject([
      {
        kind: 'story',
        composition: true,
        title: composition.title,
        passed: true,
      },
      { kind: 'story', title: variant.title, passed: true },
      {
        kind: 'story',
        composition: true,
        title: newComposition.title,
        passed: true,
      },
    ]);
  if (scenario === 'original replay regressed')
    expect(result.rehearsals).toContainEqual(
      expect.objectContaining({
        kind: 'story',
        composition: true,
        title: composition.title,
        passed: false,
        gaps: expect.arrayContaining([
          expect.objectContaining({
            code: 'execution_failed',
            introduced: true,
          }),
        ]),
      }),
    );
});

it('does not silently remove an existing authored rejection during inversion', () => {
  const after = createRehearsablePaymentModel();
  requirePositivePayment(after);
  const [basis] = after.stories;
  const additional = { ...structuredClone(basis!), id: 'alternate-payment' };
  after.stories.push(additional);
  const before = structuredClone(after);
  const rejected = before.stories[1]!;
  issueScene(rejected).steps[2]!.values.paid_minor_units = 0;
  const plan = planFor([basis!, additional]);
  const required = { flowIds: new Set([basis!.id]) };

  const inversion = rehearseCandidate(
    before,
    after,
    plan,
    base,
    'preview',
    undefined,
    { ...required, inversionBaselineId: basis!.id },
  );
  expect(inversion.requiredReplaysPassed).toBe(true);
  expect(inversion.diagnostics).toMatchObject([
    { code: 'rehearsal.rejection_changed' },
  ]);
  expect(
    rehearseCandidate(before, after, plan, base, 'preview', undefined, required)
      .diagnostics,
  ).toEqual([]);
});

it('allows approval of an evidence rename while displaying the same actor rejection', async () => {
  const document = createRehearsablePaymentModel();
  const steps = issueScene(document.stories[0]!).steps;
  const confirm = steps[2]!;
  confirm.actorRef = steps[1]!.actorRef;
  confirm.expect = { '$.status': 403, '$.code': 'role.forbidden' };
  const { execute, approve, root } = await openPaymentWorkspace(document);
  const program =
    'Change(FindEvidence(FindContext("采购合同上下文"), "付款确认"), {label:"付款回执"})';

  expect(await execute(program, 'preview')).toMatchObject({
    status: 'previewed',
    rehearsals: [
      {
        passed: false,
        compiledCount: 2,
        gaps: [
          {
            code: 'execution_failed',
            message: 'HTTP 403。Role cannot emit 付款回执.',
            stepId: 'confirm',
            introduced: false,
          },
        ],
      },
    ],
  });
  expect(await execute(program, 'apply')).toMatchObject({
    status: 'needs_approval',
    committed: false,
  });
  expect(await approve()).toMatchObject({
    status: 'committed',
    rehearsals: expect.arrayContaining([
      expect.objectContaining({ verificationStatus: 'failed', passed: false }),
    ]),
    checks: expect.arrayContaining([
      { code: 'persistence.reread', passed: true },
      { code: 'rehearsal.replay', passed: false, message: 'execution_failed' },
    ]),
  });
  const saved = (await readWorkspaceSnapshot(root)).document;
  expect(issueScene(saved.stories[0]!).steps[2]).toEqual(confirm);
  expect(evaluateScenario(saved, saved.stories[0]!.id)[2]).toMatchObject({
    status: 403,
    gaps: ['HTTP 403。Role cannot emit 付款回执.'],
  });
  expect(saved.entities.find(({ id }) => id === confirm.objectRef)?.label).toBe(
    '付款回执',
  );
});

it('reports a different unauthorized actor even when the rejection text is unchanged', () => {
  const before = createRehearsablePaymentModel();
  const payment = before.stories[0]!;
  const auditor = '2f5b64ab-0720-5aa1-a8fc-815be6c9c649';
  before.entities.push({
    type: 'entity',
    category: 'role',
    kind: 'party',
    id: auditor,
    key: 'role.auditor',
    name: 'Auditor',
    label: '审计员',
    contextRef: payment.contextRef!,
  });
  issueScene(payment).steps[2]!.actorRef =
    issueScene(payment).steps[1]!.actorRef;
  issueScene(payment).steps[2]!.expect = {
    '$.status': 403,
    '$.code': 'role.forbidden',
  };
  const candidate = structuredClone(before);
  const story = candidate.stories[0]!;
  issueScene(story).steps[2]!.actorRef = auditor;

  expect(
    rehearseCandidate(before, candidate, planFor([story]), base, 'preview'),
  ).toMatchObject({
    rehearsals: [
      {
        gaps: [
          {
            code: 'execution_failed',
            message: 'HTTP 403。Role cannot emit 付款确认.',
            stepId: 'confirm',
            introduced: true,
          },
        ],
      },
    ],
    diagnostics: [{ code: 'rehearsal.execution_failed' }],
  });
});

it.each(['role.catalogue-item', 'seller'])(
  'blocks an unauthorized %s confirmation before approval or persistence',
  async (actor) => {
    const document = createRehearsablePaymentModel();
    const payment = document.stories[0]!;
    issueScene(payment).steps[2]!.actorRef =
      actor === 'seller'
        ? issueScene(payment).steps[1]!.actorRef
        : document.entities.find(({ key }) => key === actor)!.id;
    const { execute, root } = await openPaymentWorkspace(document);
    const before = await readWorkspaceSnapshot(root);
    for (const intent of ['preview', 'apply'] as const)
      expect(
        await execute(
          'Change(FindEvidence(FindContext("采购合同上下文"), "付款确认"), {label:"付款回执"})',
          intent,
        ),
      ).toMatchObject({
        status: 'invalid',
        committed: false,
        diagnostics: [{ code: 'story.reference' }],
      });
    expect((await readWorkspaceSnapshot(root)).sourceDigest).toBe(
      before.sourceDigest,
    );
  },
);

it('allows approval of a reorder without attributing an unchanged fixture gap to either signing step', async () => {
  const document = createRehearsablePaymentModel();
  const payment = document.stories[0]!;
  const sign = issueScene(payment).steps[0]!;
  issueScene(payment).steps = [
    sign,
    {
      ...sign,
      id: 'alternate',
      sequence: 2,
      values: { ...sign.values, id: 'contract-18' },
    },
  ];
  payment.fixtures = [
    {
      id: 'catalogue-item',
      workObjectRef: document.entities.find(
        ({ key }) => key === 'thing.product',
      )!.id,
      values: {},
    },
  ];
  const { execute, approve, root } = await openPaymentWorkspace(document);
  const program = `const s = FindStory("正常付款")
Reorder(s, [s.alternate, s.sign])`;
  const preview = await execute(program, 'preview');
  if (preview.status !== 'previewed') throw Error(JSON.stringify(preview));
  expect(preview.rehearsals).toEqual([
    {
      kind: 'story',
      title: payment.title,
      verificationStatus: 'incomplete',
      passed: false,
      compiledCount: 0,
      totalCount: 2,
      gaps: [
        {
          code: 'execution_failed',
          message:
            '领域前提 payment#catalogue-item：尚未输入【商品.商品编码】。',
          introduced: false,
        },
      ],
    },
  ]);
  expect(await execute(program, 'apply')).toMatchObject({
    status: 'needs_approval',
    committed: false,
  });
  expect(await approve()).toMatchObject({ status: 'committed' });
  const saved = (await readWorkspaceSnapshot(root)).document;
  expect(issueScene(saved.stories[0]!).steps.map(({ id }) => id)).toEqual([
    'alternate',
    'sign',
  ]);
});

it.each([
  { quantity: 2, introduced: false },
  { quantity: 3, introduced: true },
])(
  'compares identical rejection text by rule when quantity is $quantity',
  async ({ quantity, introduced }) => {
    const before = createRehearsablePaymentModel();
    const payment = before.stories[0]!;
    const sign = issueScene(payment).steps[0]!;
    const description = '数量不符合签约条件。';
    sign.expect = { '$.code': 'some-other-code' };
    issueScene(payment).steps = [sign];
    for (const excluded of [2, 3]) {
      before.rules.push({
        type: 'rule',
        id: `rule.excludes-quantity-${excluded}`,
        kind: 'eligibility',
        label: `排除数量 ${excluded}`,
        description,
        contextRef: payment.contextRef!,
        trigger: { event: 'before_emit', subjectRef: sign.objectRef },
        bindings: { contract: { ref: sign.objectRef } },
        expression: `contract.quantity != ${excluded}`,
        resultType: 'bool',
      });
    }
    const { execute } = await openPaymentWorkspace(before);
    const program = `const s = FindStory("正常付款")
ChangeStep(s.sign,{values:{quantity:${quantity}}})
Change(s,{label:"复核签约"})`;
    const preview = await execute(program, 'preview');
    if (preview.status !== 'previewed') throw Error(JSON.stringify(preview));
    expect(preview.rehearsals).toEqual([
      {
        kind: 'story',
        title: '复核签约',
        verificationStatus: 'failed',
        passed: false,
        compiledCount: 0,
        totalCount: 1,
        gaps: [
          {
            code: 'execution_failed',
            message: `HTTP 422。${description}`,
            stepId: sign.id,
            instanceId: `${payment.id}/${payment.id}#${sign.id}`,
            introduced,
          },
          {
            code: 'execution_failed',
            message: '$.code 与填写的预期值不一致。',
            stepId: sign.id,
            instanceId: `${payment.id}/${payment.id}#${sign.id}`,
            introduced: false,
          },
        ],
      },
    ]);
    expect(await execute(program, 'apply')).toMatchObject(
      introduced
        ? {
            status: 'invalid',
            committed: false,
            diagnostics: [
              {
                code: 'rehearsal.execution_failed',
                message: `「复核签约」步骤 ${sign.id}：HTTP 422。${description}`,
              },
            ],
          }
        : { status: 'needs_approval', committed: false },
    );
  },
);
