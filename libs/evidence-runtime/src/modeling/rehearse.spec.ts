import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  applyStoryCatalog,
  storyExecutionPlan,
  strictValidateDomainModel,
  upsertStoryComposition,
} from '@evidence/model-core';
import {
  evidenceScene,
  catalogIds,
  createCatalogModel,
  createFinanceReplayFixture,
  createRehearsablePaymentModel,
} from '@evidence/model-core/testing';
import type { RuleAST, StoryContent } from '@evidence/schema';
import {
  ModelingExecuteResponseSchema,
  ModelingGetStateResponseSchema,
  ModelingReadGuideResponseSchema,
  ModelingRehearseResponseSchema,
  type ModelingBase,
  type ModelingRequest,
  type ModelingResponse,
} from '@evidence/protocol/modeling';
import {
  createWorkspace,
  readWorkspaceSnapshot,
  saveWorkspace,
} from '../workspaces.js';
import { openModelingWorkspace } from './index.js';
import { expect, it } from 'vitest';
import { inspect, References } from './inspect.js';
import {
  createSnapshotReplay,
  rehearse,
  replayFlowsFor,
  type RehearsalRefs,
} from './rehearse.js';

function commissionCases() {
  const model = createRehearsablePaymentModel();
  const original = model.stories[0]!;
  const [contract, request, receipt] = evidenceScene(original).steps;
  contract!.values.quantity = 70_000;
  request!.values.requested_minor_units = 60_000;
  receipt!.values.paid_minor_units = 60_000;
  receipt!.values.renewal = false;
  const entity = model.entities.find(({ id }) => id === receipt!.objectRef)!;
  entity.attributes!.push(
    {
      name: 'renewal',
      label: '续费',
      meaning: '续费到账',
      valueType: 'bool',
      required: true,
    },
    {
      name: 'commission',
      label: '提成',
      meaning: '按实收结算的人民币提成',
      valueType: 'int',
      required: true,
      derivedByRuleRef: 'rule.commission',
    },
  );
  const binding = { payment: { ref: entity.id } };
  const commission: RuleAST = {
    type: 'rule',
    id: 'rule.commission',
    label: '提成计算',
    description: '按实收计算',
    kind: 'derivation',
    contextRef: original.contextRef!,
    bindings: binding,
    expression: 'payment.paid_minor_units * 5 / 100',
    resultType: 'int',
    target: { entityRef: entity.id, attribute: 'commission' },
  };
  const scope: RuleAST = {
    type: 'rule',
    id: 'rule.new-signing',
    label: '仅支持新签',
    description: '现有口径不涵盖续费',
    kind: 'precondition',
    contextRef: original.contextRef!,
    bindings: binding,
    trigger: { event: 'before_write', subjectRef: entity.id },
    expression: '!payment.renewal',
    resultType: 'bool',
  };
  model.rules.push(commission, scope);
  const renewal = (id: string, received: number) => {
    const example = { ...structuredClone(original), id, title: id };
    evidenceScene(example).steps[2]!.values = {
      paid_minor_units: received,
      renewal: true,
    };
    return example;
  };
  const second = renewal('renewal-b', 60_000);
  const holdout = renewal('holdout-c', 40_000);
  model.stories.push(second);
  model.stories.push({
    type: 'story',
    id: 'refund-d',
    title: '跨月退款待协商',
    inputs: {},
    scenes: [
      {
        id: 'main',
        title: '未决',
        steps: [
          {
            kind: 'narrative',
            id: 'pending',
            text: '没有冲销制度，暂时找主管协商。',
          },
        ],
      },
    ],
  });
  return {
    model,
    original,
    second,
    holdout,
    contract,
    request,
    receipt,
    entity,
    commission,
    scope,
  };
}

const actualCommission = (run: ModelingResponse) =>
  'sources' in run &&
  run.sources.find(({ field }) => field === 'values.commission')?.value;

it('replays changed shared outputs for both ordinary references under their caller', () => {
  const { model, original, commission } = commissionCases();
  const pair = 'commission-pair';
  applyStoryCatalog(model, [
    ...model.stories,
    {
      type: 'story',
      id: pair,
      title: '两次到账',
      inputs: {},
      provenance: 'simulation',
      scenes: [
        {
          id: 'check',
          title: '两次付款',
          steps: ['first', 'second'].map((id) => ({
            kind: 'reference',
            id,
            storyRef: original.id,
            bindings: {},
            overrides: {
              steps: {
                sign: { values: { id: id + '-contract' } },
                request: { values: { id: id + '-request' } },
              },
            },
          })),
        },
      ],
    },
  ]);
  const stories = structuredClone(model.stories);
  const observe = (revision: number) => {
    const run = rehearse(
      model,
      {
        mode: 'replay',
        ref: { kind: 'story', id: pair },
        base: { revision, digest: String(revision) },
      },
      {
        issue: (kind, id) => ({ kind, id }),
        resolve: ({ id }) => id,
      },
    );
    expect(run).toMatchObject({ status: 'ok', passed: true });
    if (run.status !== 'ok' || !('sources' in run))
      throw Error('Could not replay pair');
    return run.sources
      .filter(
        ({ ref, field }) => ref.id.endsWith('#confirm') && field === 'result',
      )
      .map(({ ref, value }) => [
        ref.id,
        value && typeof value === 'object' && 'commission' in value
          ? value.commission
          : undefined,
      ]);
  };
  expect(observe(1)).toEqual([
    ['commission-pair/first#confirm', 3000],
    ['commission-pair/second#confirm', 3000],
  ]);
  model.rules.find(({ id }) => id === commission.id)!.expression =
    'payment.paid_minor_units * 4 / 100';
  expect(observe(2)).toEqual([
    ['commission-pair/first#confirm', 2400],
    ['commission-pair/second#confirm', 2400],
  ]);
  expect(model.stories).toEqual(stories);
});

it('replays the commissioned cases without changing the saved model', () => {
  const { model, original, contract, request, receipt, scope } =
    commissionCases();
  const refs: RehearsalRefs = {
    issue: (kind, id) => ({ kind, id }),
    resolve: ({ id }) => id,
  };
  const base = { revision: 1, digest: 'abc' };
  const before = structuredClone(model);
  const replay = (id: string, revision = base.revision) =>
    rehearse(
      model,
      {
        mode: 'replay',
        ref: { kind: 'story', id },
        base: { ...base, revision },
      },
      refs,
    );
  const step = (id: string) =>
    ({ kind: 'step', id: `${original.id}/${original.id}#${id}` }) as const;
  type Change = Extract<
    Extract<ModelingRequest, { name: 'rehearse' }>['arguments'],
    { mode: 'what_if' }
  >['changes'][number];
  const whatIf = (change: Change) =>
    rehearse(
      model,
      {
        mode: 'what_if',
        ref: { kind: 'story', id: original.id },
        base,
        changes: [change],
      },
      refs,
    );
  expect(actualCommission(replay(original.id))).toBe(3000);
  expect(
    whatIf({
      kind: 'input',
      ref: step(receipt!.id),
      field: 'paid_minor_units',
      value: 50_000,
    }),
  ).toMatchObject({
    mode: 'what_if',
    data: {
      diff: expect.arrayContaining([
        expect.objectContaining({
          field: 'values.commission',
          before: 3000,
          after: 2500,
        }),
      ]),
    },
  });
  const contractOnly = whatIf({
    kind: 'input',
    ref: step(contract!.id),
    field: 'quantity',
    value: 80_000,
  });
  expect(contractOnly).toMatchObject({ mode: 'what_if', passed: true });
  expect(
    'mode' in contractOnly &&
      contractOnly.mode === 'what_if' &&
      contractOnly.data.diff.some(({ field }) => field === 'values.commission'),
  ).toBe(false);
  expect(actualCommission(replay(original.id))).toBe(3000);
  expect(
    whatIf({ kind: 'missing_evidence', ref: step(request!.id) }),
  ).toMatchObject({
    passed: false,
    gaps: expect.arrayContaining([
      expect.objectContaining({ code: 'missing_evidence' }),
    ]),
  });
  expect(
    whatIf({
      kind: 'time',
      ref: step(receipt!.id),
      asOf: '2025-12-01T00:00:00Z',
    }),
  ).toMatchObject({
    passed: false,
    gaps: expect.arrayContaining([
      expect.objectContaining({ code: 'causal_clock' }),
    ]),
  });
  expect(replay('renewal-b')).toMatchObject({
    passed: false,
    gaps: expect.arrayContaining([
      expect.objectContaining({ code: 'rule_rejected' }),
    ]),
  });
  expect(replay('refund-d')).toMatchObject({
    verificationStatus: 'narrative_only',
    sources: [],
  });
  expect(
    rehearse(
      model,
      {
        mode: 'what_if',
        base,
        ref: { kind: 'story', id: 'refund-d' },
        changes: [
          {
            kind: 'input',
            ref: { kind: 'step', id: 'refund-d/main#pending' },
            field: 'refund',
            value: 500,
          },
        ],
      },
      refs,
    ),
  ).toMatchObject({
    passed: false,
    gaps: [expect.objectContaining({ code: 'unsupported_what_if' })],
  });
  expect(model).toEqual(before);
  model.rules.splice(model.rules.indexOf(scope), 1);
  expect(actualCommission(replay('renewal-b', 2))).toBe(3000);
  expect(Number(actualCommission(replay('renewal-b', 2))) - 1200).toBe(1800);
});

it('authorizes and saves a conditional derivation and guard, then replays old and independent cases from disk', async () => {
  const {
    model,
    original,
    second,
    holdout,
    request,
    receipt,
    entity,
    commission,
    scope,
  } = commissionCases();
  const root = await mkdtemp(join(tmpdir(), 'evidence-conditional-rehearse-'));
  type Host = Awaited<ReturnType<typeof openModelingWorkspace>>;
  async function withHost<T>(
    action: (host: Host, base: ModelingBase) => Promise<T>,
  ) {
    const task = randomUUID();
    const host = await openModelingWorkspace(root, () => ({
      subject: 'modeler',
      task,
      client: 'test',
      mode: 'W',
      approver: 'owner',
      approveEach: true,
      contexts: 'all',
      createContexts: false,
      expires: Number.MAX_SAFE_INTEGER,
    }));
    try {
      const state = ModelingGetStateResponseSchema.parse(
        await host.port.call('get_state', {}),
      );
      if (state.status !== 'ok') throw Error(JSON.stringify(state));
      return await action(host, state.base);
    } finally {
      host.close();
    }
  }
  const context = model.entities.find(
    ({ id }) => id === commission.contextRef,
  )!;
  const requestEntity = model.entities.find(
    ({ id }) => id === request!.objectRef,
  )!;
  const lookup = `const c = FindContext(${JSON.stringify(context.label)})
const payment = FindEvidence(c, ${JSON.stringify(entity.label)})`;
  const additionalDerivation = `const request = FindEvidence(c, ${JSON.stringify(requestEntity.label)})
DeclareFields(payment, {settlementBase:MoneyType("CNY")})
const signingBase = Multiply(CNY(1), request.requestedMinorUnits)
const renewalBase = If(GreaterThan(payment.paidMinorUnits, 0), Divide(Multiply(CNY(1), payment.paidMinorUnits), 2), Divide(CNY(1), 0))
Derive(payment.settlementBase, If(payment.renewal, renewalBase, signingBase))`;
  const derivation = (
    newSigningRate: number,
  ) => `const rate = If(payment.renewal, 2, ${newSigningRate})
ChangeRule(FindRule(c, ${JSON.stringify(commission.label)}), Divide(Multiply(payment.paidMinorUnits, rate), 100))`;
  const guard = `const renewal = FindStory(${JSON.stringify(second.title)})
const unpaid = Counterexample(Step(renewal, ${JSON.stringify(receipt!.id)}), {id:"unpaid-renewal", title:"续费未到账不结算", inputs:{paidMinorUnits:0}, basedOn:[Step(renewal, ${JSON.stringify(request!.id)})]})
ChangeRule(FindRule(c, ${JSON.stringify(scope.label)}), {predicate:If(payment.renewal, GreaterThan(payment.paidMinorUnits, 0), Not(payment.renewal)), counterexamples:[unpaid]})`;
  const save = (edit: string) =>
    withHost(async (host, base) => {
      const before = (await readWorkspaceSnapshot(root)).sourceDigest;
      const result = ModelingExecuteResponseSchema.parse(
        await host.port.call('execute', {
          base,
          operationId: randomUUID(),
          intent: 'apply',
          requireRehearsal: true,
          description: 'Apply the confirmed commission policy',
          program: `${lookup}\n${edit}`,
        }),
      );
      expect(result, JSON.stringify(result)).toMatchObject({
        status: 'needs_approval',
        committed: false,
      });
      expect((await readWorkspaceSnapshot(root)).sourceDigest).toBe(before);
      const proposal = host.proposal();
      if (!proposal) throw Error('Missing approval proposal');
      const receipt = await host.decide({
        ...proposal,
        approver: 'owner',
        approved: true,
      });
      if (receipt.status !== 'committed') throw Error(JSON.stringify(receipt));
      expect(receipt.checkpoint).toBeTruthy();
      return receipt.base;
    });
  const replay = (
    expectedBase: ModelingBase | undefined,
    cases: readonly (readonly [
      id: string,
      commission: number,
      settlementBase: number,
    ])[],
  ) =>
    withHost(async (host, base) => {
      if (expectedBase) expect(base).toEqual(expectedBase);
      for (const [id, expected, settlementBase] of cases) {
        const selected = await host.focus({ flowId: id });
        if (!selected) throw Error(`Missing replay target ${id}`);
        const result = ModelingRehearseResponseSchema.parse(
          await host.port.call('rehearse', {
            mode: 'replay',
            ref: selected.ref,
            base,
          }),
        );
        expect(result).toMatchObject({ passed: true, gaps: [] });
        expect(actualCommission(result)).toBe(expected);
        expect(result).toMatchObject({
          sources: expect.arrayContaining([
            expect.objectContaining({
              field: 'values.settlement_base',
              value: { currency: 'CNY', minorUnits: settlementBase },
            }),
          ]),
        });
      }
    });
  try {
    await createWorkspace(root, model, { githubWorkflows: false });
    const before = await readWorkspaceSnapshot(root);
    await withHost(async (host, base) => {
      const unsupported = ModelingExecuteResponseSchema.parse(
        await host.port.call('execute', {
          base,
          operationId: randomUUID(),
          intent: 'apply',
          description: 'Reject a quoted formula',
          program: `${lookup}\nChangeRule(FindRule(c, ${JSON.stringify(commission.label)}), "payment.renewal ? 2 : 5")`,
        }),
      );
      expect(unsupported).toMatchObject({
        status: 'invalid',
        committed: false,
        diagnostics: [{ code: 'rule.type', guide: 'diagnostics/semantics' }],
      });
      const guide = ModelingReadGuideResponseSchema.parse(
        await host.port.call('read_guide', { path: 'eml/rules' }),
      );
      expect(guide).toMatchObject({
        status: 'ok',
        data: {
          text: expect.stringContaining('If(condition, whenTrue, whenFalse)'),
          examples: expect.arrayContaining([
            expect.stringContaining('Derive('),
          ]),
        },
      });
    });
    const saved = await save(
      `${derivation(5)}\n${guard}\n${additionalDerivation}`,
    );
    await replay(saved, [
      [original.id, 3000, 60_000],
      [second.id, 1200, 30_000],
    ]);
    const after = await readWorkspaceSnapshot(root);
    expect(after.document.stories).toEqual(before.document.stories);
    expect(
      after.document.rules.find(({ id }) => id === scope.id),
    ).toMatchObject({
      trigger: scope.trigger,
      counterexamples: [{ id: 'unpaid-renewal' }],
    });
    // Import the holdout only after the authorized modeling task has closed.
    after.document.stories.push(holdout);
    await saveWorkspace(root, after.document, after.sourceDigest);
    await replay(undefined, [[holdout.id, 800, 20_000]]);
    const regression = await save(derivation(4));
    await replay(regression, [
      [original.id, 2400, 60_000],
      [second.id, 1200, 30_000],
      [holdout.id, 800, 20_000],
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('checks repeated instances only through the owner and binds each repeated read to its own request', async () => {
  const model = createRehearsablePaymentModel();
  const payment = model.stories[0]!;
  const request = evidenceScene(payment).steps[1]!;
  applyStoryCatalog(model, [
    payment,
    {
      type: 'story',
      id: 'review',
      title: '核对付款',
      contextRef: payment.contextRef,
      inputs: { bill: request.objectRef },
      scenes: [
        {
          id: 'main',
          title: '核对付款',
          steps: [
            {
              kind: 'operation',
              id: 'lookup',
              actorRef: request.actorRef,
              objectRef: request.objectRef,
              operation: { action: 'read', cardinality: 'one' },
              activity: '查阅付款申请',
              scope: 'public',
              targetRef: 'input.bill',
            },
          ],
        },
      ],
    },
    {
      type: 'story',
      id: 'pair',
      title: '两次付款',
      inputs: {},
      provenance: 'simulation',
      scenes: [
        {
          id: 'payments',
          title: '核对两次付款',
          steps: ['first', 'second'].flatMap((id): StoryContent[] => [
            {
              kind: 'reference',
              id,
              storyRef: payment.id,
              bindings: {},
              overrides: {
                steps: {
                  sign: { values: { id: `${id}-contract` } },
                  request: { values: { id: `${id}-request` } },
                },
              },
            },
            {
              kind: 'reference',
              id: `${id}-review`,
              storyRef: 'review',
              bindings: { bill: `${id}#request` },
            },
          ]),
        },
      ],
    },
  ]);
  const instances = storyExecutionPlan(model, 'pair')!.rows.map(
    (row) => row.instanceId,
  );
  expect(instances).toContain('pair/second-review#lookup');
  const affected = new Set([...instances, 'review']);
  expect(replayFlowsFor(model, affected)).toEqual([
    { id: 'pair', kind: 'story', title: '两次付款' },
  ]);
  expect(replayFlowsFor(model, affected, new Set(['review']))).toContainEqual({
    id: 'review',
    kind: 'story',
    title: '核对付款',
  });
  const base = { revision: 0, digest: 'abc' };
  const snapshot = createSnapshotReplay(model, base);
  for (const instance of instances)
    expect(snapshot.replay(instance)).toBeUndefined();
  const refs = new References();
  const ref = { ...refs.issue('story', 'pair'), kind: 'story' } as const;
  const replay = rehearse(model, { base, mode: 'replay', ref }, refs);
  if (!('mode' in replay) || replay.mode !== 'replay')
    throw Error('Expected pair replay');
  expect(replay.gaps).toEqual([]);
  expect(replay.data.steps.flatMap(({ read }) => read?.target ?? [])).toEqual([
    'first-request',
    'second-request',
  ]);
  const review = replay.data.steps.at(-1)!.ref;
  const secondRequest = replay.data.steps.at(-3)!.ref;
  expect(
    await inspect(
      '',
      model,
      base,
      { contexts: 'all', createContexts: false },
      refs,
      { view: 'sources', ref: review, fields: ['bindings'], limit: 10 },
      new Map(),
    ),
  ).toMatchObject({
    data: {
      focus: { previous: [{ ref: secondRequest }] },
      items: expect.arrayContaining([
        expect.objectContaining({ value: { bill: 'second#request' } }),
      ]),
    },
  });
});

function paymentWithCatalog() {
  const model = createRehearsablePaymentModel();
  const catalog = createCatalogModel();
  model.entities.push(...catalog.entities);
  model.rules.push(...catalog.rules);
  model.relationships.push(...catalog.relationships);
  model.manifest.entryContextRefs.push(catalogIds.context);
  model.stories.push(...catalog.stories);
  return model;
}

it('follows only the selected nested resource binding when replaying and inspecting repeated receipts', async () => {
  const model = paymentWithCatalog();
  const [contract, publish] = model.stories;
  publish!.scenes[0]!.steps.length = 1;
  const sign = evidenceScene(contract!).steps[0]!;
  contract!.inputs = { subject: catalogIds.publisher };
  contract!.scenes[0]!.steps = [
    { ...sign, uses: { publisher: 'input.subject' } },
    {
      kind: 'operation',
      id: 'lookup',
      actorRef: sign.actorRef,
      activity: '核对合同',
      operation: { action: 'read', cardinality: 'one' },
      objectRef: sign.objectRef,
      targetRef: sign.id,
      scope: 'public',
    },
  ];
  applyStoryCatalog(model, [
    ...model.stories,
    {
      type: 'story',
      id: 'cycle',
      title: '签订出版合同',
      inputs: {},
      scenes: [
        {
          id: 'submit',
          title: '申请',
          steps: [
            {
              kind: 'reference',
              id: 'book',
              storyRef: publish.id,
              bindings: {},
            },
            {
              kind: 'reference',
              id: 'review',
              storyRef: contract.id,
              bindings: { subject: 'book#new' },
            },
          ],
        },
      ],
    },
    {
      type: 'story',
      id: 'batch',
      title: '两次申请',
      inputs: {},
      provenance: 'simulation',
      scenes: [
        {
          id: 'requests',
          title: '两次申请',
          steps: ['first', 'second'].map((id) => ({
            kind: 'reference' as const,
            id,
            storyRef: 'cycle',
            bindings: {},
            overrides: {
              steps: { sign: { values: { id: `${id}-contract` } } },
            },
          })),
        },
      ],
    },
  ]);
  expect(strictValidateDomainModel(model).issues).toEqual([]);
  const base = { revision: 0, digest: 'batch' };
  const refs = new References();
  expect(
    replayFlowsFor(model, new Set([contract.id])).map(({ id }) => id),
  ).toEqual(['cycle', 'batch']);
  expect(
    replayFlowsFor(model, new Set(['batch/second.review#lookup'])),
  ).toEqual([{ kind: 'story', id: 'batch', title: '两次申请' }]);
  expect(replayFlowsFor(model, new Set(['batch/review#lookup']))).toEqual([]);
  const ref = { ...refs.issue('story', 'batch'), kind: 'story' } as const;
  const replay = rehearse(model, { base, mode: 'replay', ref }, refs);
  expect(replay).toMatchObject({ passed: true, compiledCount: 6 });
  if (!('mode' in replay) || replay.mode !== 'replay')
    throw Error('Expected replay');
  const steps = replay.data.steps;
  const first = steps[2]!;
  const second = steps[5]!;
  expect(first.read?.target).toBe('first-contract');
  expect(second.read?.target).toBe('second-contract');
  const ambiguous = refs.issue('step', 'batch/review#sign');
  expect(
    rehearse(
      model,
      { base, mode: 'replay', ref: { ...ambiguous, kind: 'step' } },
      refs,
    ),
  ).toMatchObject({ status: 'denied' });
  expect(
    await inspect(
      '',
      model,
      base,
      { contexts: 'all', createContexts: false },
      refs,
      { view: 'sources', ref: second.ref, fields: ['activity'], limit: 10 },
      new Map(),
    ),
  ).toMatchObject({
    data: {
      focus: {
        instancePath: ['second', 'review'],
        previous: [{ ref: steps[4]!.ref }],
      },
      items: steps.slice(3).map(({ ref: step }) => ({ origin: { step } })),
    },
  });
  const change = {
    kind: 'missing_evidence',
    ref: { ...steps[4]!.ref, kind: 'step' },
  } as const;
  const omitSecond = (through: typeof first) =>
    rehearse(
      model,
      {
        mode: 'what_if',
        base,
        ref: { ...through.ref, kind: 'step' },
        changes: [change],
      },
      refs,
    );
  expect(omitSecond(first)).toMatchObject({ status: 'denied' });
  expect(omitSecond(second)).toMatchObject({
    passed: false,
    compiledCount: 4,
    gaps: expect.arrayContaining([
      expect.objectContaining({ code: 'missing_evidence', ref: steps[4]!.ref }),
    ]),
  });
});

it('replays an inherited evidence step from a mixed fork and keeps its original template identity', async () => {
  const { model, handoff } = createFinanceReplayFixture('installments');
  const slot = model.entities.find(
    ({ key }) => key === 'role.finance-handoff',
  )!;
  model.entities = model.entities.filter(({ id }) => id !== slot.id);
  model.relationships = model.relationships.filter(
    ({ targetRef }) => targetRef !== slot.id,
  );
  const fork = model.stories.find(({ id }) => id === 'remainder')!;
  fork.scenes[0]!.steps.push({
    kind: 'operation',
    id: 'review',
    operation: { action: 'read', cardinality: 'one' },
    activity: '检查交接',
    actorRef: handoff.actorRef,
    objectRef: handoff.objectRef,
    targetRef: handoff.id,
    scope: 'public',
  });
  expect(strictValidateDomainModel(model).issues).toEqual([]);
  const base = { revision: 0, digest: 'mixed-fork' };
  const refs = new References();
  const ref = { ...refs.issue('story', fork.id), kind: 'story' } as const;
  const replay = rehearse(model, { base, mode: 'replay', ref }, refs);
  expect(replay).toMatchObject({ passed: true, compiledCount: 6 });
  if (!('mode' in replay) || replay.mode !== 'replay')
    throw Error('Expected replay');
  const request = replay.data.steps[1]!.ref;
  expect(
    rehearse(
      model,
      { base, mode: 'replay', ref: { ...request, kind: 'step' } },
      refs,
    ),
  ).toMatchObject({
    passed: true,
    totalCount: 2,
    sources: [
      { value: { id: 'order-one' } },
      { ref: request, value: { id: 'payment-one' } },
    ],
  });
  expect(
    await inspect(
      '',
      model,
      base,
      { contexts: 'all', createContexts: false },
      refs,
      { view: 'sources', ref: request, fields: ['activity'], limit: 10 },
      new Map(),
    ),
  ).toMatchObject({
    data: {
      focus: {
        story: refs.issue('story', 'payment'),
        stepId: 'request',
        previous: [{ ref: replay.data.steps[0]!.ref }],
      },
    },
  });
});

it('keeps graph prerequisites in the composition and permits an exact prefix ending in a resource step', () => {
  const model = paymentWithCatalog();
  upsertStoryComposition(model, {
    id: 'purchase',
    title: '出版后付款',
    prerequisites: ['publish'],
    rootStoryId: 'payment',
    roleBindings: [],
    prerequisiteBindings: [],
  });
  const base = { revision: 0, digest: 'purchase' };
  const refs = new References();
  const ref = {
    ...refs.issue('story', 'purchase'),
    kind: 'story',
  } as const;
  const replay = rehearse(model, { base, mode: 'replay', ref }, refs);
  expect(replay).toMatchObject({
    verificationStatus: 'passed',
    passed: true,
    compiledCount: 6,
    totalCount: 6,
  });
  if (!('mode' in replay) || replay.mode !== 'replay')
    throw Error('Expected composed story');
  const first = replay.data.steps[0]!.ref;
  expect(replay.sources).toContainEqual(
    expect.objectContaining({
      ref: first,
      value: expect.objectContaining({ status: 'draft' }),
    }),
  );
  expect(
    rehearse(
      model,
      { base, mode: 'replay', ref: { ...first, kind: 'step' } },
      refs,
    ),
  ).toMatchObject({
    passed: true,
    totalCount: 1,
    sources: [{ ref: first, value: { status: 'draft' } }],
  });
});

it('surfaces missing instance data and does not count ordinary narrative as validation', () => {
  const model = createRehearsablePaymentModel();
  const payment = model.stories[0]!;
  const sign = evidenceScene(payment).steps[0]!;
  model.stories = [
    {
      type: 'story',
      id: 'inspect-contract',
      title: '核查合同',
      contextRef: payment.contextRef,
      inputs: { contract: sign.objectRef },
      scenes: [
        {
          id: 'main',
          title: '核查合同',
          steps: [
            {
              kind: 'operation',
              id: 'review',
              actorRef: sign.actorRef,
              objectRef: sign.objectRef,
              activity: '核查已有合同',
              operation: { action: 'read', cardinality: 'one' },
              scope: 'public',
              targetRef: 'input.contract',
            },
          ],
        },
      ],
    },
    {
      type: 'story',
      id: 'contract-review',
      title: '核查合同',
      provenance: 'simulation',
      inputs: { contract: sign.objectRef },
      scenes: [
        {
          id: 'review',
          title: '核查合同',
          steps: [
            {
              kind: 'reference',
              id: 'review',
              storyRef: 'inspect-contract',
              bindings: { contract: 'input.contract' },
            },
          ],
        },
      ],
    },
    {
      type: 'story',
      id: 'opening',
      title: '开场',
      provenance: 'record',
      inputs: {},
      scenes: [
        {
          id: 'intro',
          title: '介绍',
          steps: [{ kind: 'narrative', id: 'intro', text: '参加者寒暄。' }],
        },
      ],
    },
  ];
  const refs = new References();
  const base = { revision: 0, digest: 'abc' };
  const contract = {
    ...refs.issue('story', 'contract-review'),
    kind: 'story',
  } as const;
  expect(
    rehearse(model, { base, mode: 'replay', ref: contract }, refs),
  ).toMatchObject({
    status: 'ok',
    verificationStatus: 'incomplete',
    passed: false,
    compiledCount: 0,
    totalCount: 1,
    gaps: [
      {
        code: 'input_missing',
        ref: contract,
        message: expect.stringContaining('contract'),
      },
    ],
  });
  const narrative = {
    ...refs.issue('story', 'opening'),
    kind: 'story',
  } as const;
  expect(
    rehearse(model, { base, mode: 'replay', ref: narrative }, refs),
  ).toMatchObject({
    status: 'ok',
    verificationStatus: 'narrative_only',
    passed: false,
    compiledCount: 0,
    totalCount: 0,
    gaps: [{ code: 'no_steps', ref: narrative }],
  });
});

it('marks results derived from a simulated step even in a recorded story', () => {
  const model = createRehearsablePaymentModel();
  const payment = model.stories[0]!;
  evidenceScene(payment).steps[0]!.provenance = 'simulation';
  model.stories.push({
    type: 'story',
    id: 'recorded-payment',
    title: '付款记录',
    provenance: 'record',
    inputs: {},
    scenes: [
      {
        id: 'payment',
        title: payment.title,
        steps: [
          {
            kind: 'reference',
            id: 'payment',
            storyRef: payment.id,
            bindings: {},
          },
        ],
      },
    ],
  });
  const refs = new References();
  const ref = {
    ...refs.issue('story', 'recorded-payment'),
    kind: 'story',
  } as const;
  const base = { revision: 0, digest: 'abc' };
  expect(rehearse(model, { base, mode: 'replay', ref }, refs)).toMatchObject({
    mode: 'replay',
    passed: true,
    provenance: 'simulation',
    sources: [
      { provenance: 'simulation', value: { id: 'contract-17' } },
      { provenance: 'simulation', value: { id: 'request-17' } },
      { provenance: 'simulation', value: { paid_minor_units: 200 } },
    ],
  });
});

it.each(['record', 'simulation'] as const)(
  'only supplies transport identity for an explicitly simulated story (%s)',
  (provenance) => {
    const model = createRehearsablePaymentModel();
    const payment = model.stories[0]!;
    const signed = evidenceScene(payment).steps[0]!;
    if (!signed.targetActorRef) throw Error('Missing recipient');
    payment.scenes[0]!.steps.push({
      kind: 'operation',
      id: 'lookup',
      operation: { action: 'read', cardinality: 'one' },
      scope: 'own',
      actorRef: signed.targetActorRef,
      objectRef: signed.objectRef,
      targetRef: signed.id,
      activity: '查阅本人合同',
    });
    model.stories.push({
      type: 'story',
      id: 'purchase',
      title: '采购',
      provenance,
      inputs: {},
      scenes: [
        {
          id: 'order',
          title: payment.title,
          steps: [
            {
              kind: 'reference',
              id: 'order',
              storyRef: payment.id,
              bindings: {},
            },
          ],
        },
      ],
    });
    const refs = new References();
    const ref = { ...refs.issue('story', 'purchase'), kind: 'story' } as const;
    const result = rehearse(
      model,
      { mode: 'replay', base: { revision: 0, digest: 'abc' }, ref },
      refs,
    );
    if (provenance === 'record')
      expect(result).toMatchObject({
        passed: false,
        gaps: [{ code: 'actor_missing' }],
      });
    else
      expect(result).toMatchObject({
        passed: true,
        data: {
          steps: expect.arrayContaining([
            expect.objectContaining({
              read: expect.objectContaining({
                scope: 'own',
                actor: 'primary',
                target: 'contract-17',
                result: { kind: 'allowed' },
              }),
            }),
          ]),
        },
      });
  },
);

it('marks a request read after a simulated confirmation changes its state', () => {
  const model = createRehearsablePaymentModel();
  const payment = model.stories[0]!;
  const [, request, confirmation] = evidenceScene(payment).steps;
  confirmation!.provenance = 'simulation';
  payment.scenes[0]!.steps.push({
    kind: 'operation',
    id: 'inspect-request',
    operation: { action: 'read', cardinality: 'one' },
    scope: 'public',
    actorRef: request!.actorRef,
    activity: '查阅付款请求状态',
    objectRef: request!.objectRef,
    targetRef: request!.id,
    expect: { requestState: 'completed' },
  });
  const refs = new References();
  const ref = { ...refs.issue('story', payment.id), kind: 'story' } as const;
  const base = { revision: 0, digest: 'abc' };
  const replay = rehearse(model, { base, mode: 'replay', ref }, refs);
  expect(replay).toMatchObject({
    mode: 'replay',
    passed: true,
    provenance: 'simulation',
  });
  if (!('mode' in replay) || replay.mode !== 'replay')
    throw new Error('Expected replay');
  expect(replay.sources.map(({ provenance }) => provenance)).toEqual([
    undefined,
    undefined,
    'simulation',
    'simulation',
  ]);
  expect(replay.data.steps.at(-1)?.read).toMatchObject({
    target: 'request-17',
    scope: 'public',
    result: { kind: 'allowed' },
  });
  expect(replay.sources.at(-1)?.value).toMatchObject({
    id: 'request-17',
    requestState: 'completed',
  });
  const through = replay.data.steps.at(-1)!.ref;
  const receiptRef = replay.data.steps[2]!.ref;
  if (through.kind !== 'step' || receiptRef.kind !== 'step')
    throw Error('Expected story steps');
  const variant = rehearse(
    model,
    {
      base,
      mode: 'what_if',
      ref: { ...through, kind: 'step' },
      changes: [
        { kind: 'missing_evidence', ref: { ...receiptRef, kind: 'step' } },
      ],
    },
    refs,
  );
  expect(variant).toMatchObject({
    mode: 'what_if',
    passed: false,
    provenance: 'simulation',
    compiledCount: 2,
    totalCount: 4,
    data: { blockingRef: through },
    gaps: [
      { code: 'assertion_failed', ref: through },
      { code: 'missing_evidence', ref: receiptRef },
    ],
  });
  expect(rehearse(model, { base, mode: 'replay', ref }, refs)).toEqual(replay);
});
