import { expect, it } from 'vitest';
import {
  applyStoryCatalog,
  authoredStories,
  storyExecutionIndex,
  storySources,
  upsertStoryComposition,
} from '@evidence/model-core';
import {
  MAX_PLAN_OPERATIONS,
  type ChangePlan,
  type CommandOrigin,
  type PlannedCommand,
} from '@evidence/model-core/change-plan';
import {
  createCatalogModel,
  createProcurementModel,
  createRehearsablePaymentModel,
} from '@evidence/model-core/testing';
import {
  createEmptyDomainModel,
  isJsonValue,
  type Story,
} from '@evidence/schema';
import { MODEL_OPERATORS } from '../operators/registry.js';
import { OperatorPlan } from '../operators/plan.js';
import { createModelSession, type ModelSession } from './createModelSession.js';
import { applyModelPatches } from './jsonPatches.js';

const scope = { contexts: 'all', createContexts: true } as const;
const host = { ...scope, allowHostCommands: true };
const ui = { kind: 'ui', action: '修改付款故事' } as const;
const cli = { kind: 'cli', command: 'model apply' } as const;
const operator = {
  kind: 'operator',
  name: 'edit_payment',
  inputPath: 'steps.0',
} as const;
const session = () =>
  createModelSession({ document: createRehearsablePaymentModel() });
function plan(s: ModelSession, ...commands: PlannedCommand[]): ChangePlan {
  return {
    base: s.version(),
    reads: [],
    writes: [],
    commands,
    requiredDecisions: [],
    affectedFlows: [],
  };
}

it.each(['businessStories', 'domainStories', 'fulfillmentStories'] as const)(
  'rejects %s as authored sources and deletion targets, even for the host',
  (partition) => {
    const document =
      partition === 'domainStories'
        ? createCatalogModel()
        : createRehearsablePaymentModel();
    if (partition === 'businessStories')
      upsertStoryComposition(document, {
        type: 'journey',
        id: 'replay',
        title: '付款重演',
        rootStoryId: 'payment',
        roleBindings: [],
        prerequisiteBindings: [],
      });
    const s = createModelSession({ document });
    const [original] = storySources(document)[partition];
    const source = { ...original, title: '不应保存' };
    for (const storySources of [
      { upsert: [source] },
      { remove: [{ type: source.type, id: source.id }] },
    ]) {
      expect(() =>
        s.dispatch({
          operator: 'upsert_stories',
          // @ts-expect-error A serialized operator can still carry a legacy source.
          input: { storySources },
        }),
      ).toThrow(expect.objectContaining({ name: 'ZodError' }));
      const request = plan(s, {
        origin: ui,
        // @ts-expect-error Host authority must not bypass the source schema.
        command: { op: 'edit_story_sources', ...storySources },
      });
      expect(s.applyPlan(request, host)).toMatchObject({
        status: 'invalid',
        diagnostics: [{ code: 'plan.shape', origin: ui }],
      });
    }
    const request = plan(s, {
      origin: ui,
      stepOrigins: { [source.id]: cli },
      // @ts-expect-error Portable authoring must reject compiler partitions too.
      command: { op: 'author_sources', sources: [source] },
    });
    expect(s.applyPlan(request, scope)).toMatchObject({
      status: 'invalid',
      diagnostics: [{ code: 'input.required', origin: cli }],
    });
    expect(s.getDocument()).toBe(document);
    expect(s.canUndo()).toBe(false);
  },
);

it('rejects retired story commands even with host authority', () => {
  const before = createRehearsablePaymentModel();
  const [story] = storyExecutionIndex(before).issueStories;
  const journey = {
    type: 'journey' as const,
    id: 'replay',
    title: '付款重演',
    rootStoryId: story.id,
    roleBindings: [],
    prerequisiteBindings: [],
  };
  upsertStoryComposition(before, journey);
  const s = createModelSession({ document: before });
  for (const command of [
    { op: 'story', story },
    { op: 'journey', journey },
    {
      op: 'domain_story',
      story: storyExecutionIndex(createCatalogModel()).domainStories[0],
    },
    { op: 'remove', kind: 'journey', ref: journey.id },
    { op: 'describe_flow', type: 'story', id: story.id, description: '修订' },
    { op: 'edit_story', storyId: story.id, steps: { remove: ['confirm'] } },
  ]) {
    const request = plan(s, {
      origin: ui,
      command: { op: 'update_model_manifest', name: '未提交' },
    });
    request.commands.push(JSON.parse(JSON.stringify({ origin: cli, command })));
    expect(s.applyPlan(request, host)).toMatchObject({
      status: 'invalid',
      diagnostics: [{ origin: cli }],
    });
    expect(s.getDocument()).toBe(before);
  }
  expect(s.canUndo()).toBe(false);
});

it('rejects retired fields instead of ignoring them beside a valid story edit', () => {
  const s = session();
  const before = s.getDocument();
  const [source] = authoredStories(before);
  const storySources = { upsert: [{ ...source, title: '不应保存' }] };
  for (const legacy of [
    {
      stories: [
        {
          kind: 'fulfillment',
          story: storyExecutionIndex(before).issueStories[0],
        },
      ],
    },
    { journeys: [] },
    { descriptions: [{ type: 'story', id: source.id, description: '修订' }] },
  ]) {
    expect(() =>
      s.dispatch({
        operator: 'upsert_stories',
        input: { storySources, ...legacy },
      }),
    ).toThrow(expect.objectContaining({ name: 'ZodError' }));
  }
  for (const legacy of [{ journeyIds: ['replay'] }, { deleteJourneys: true }]) {
    expect(() =>
      s.dispatch({
        operator: 'delete_stories',
        input: { storyIds: [source.id], cascade: true, ...legacy },
      }),
    ).toThrow(expect.objectContaining({ name: 'ZodError' }));
  }
  expect(s.getDocument()).toBe(before);
  expect(s.canUndo()).toBe(false);
});

it('does not allow portable authoring plans to claim that a narrative is a verified record', () => {
  const s = session();
  const request = plan(s, {
    origin: ui,
    command: {
      op: 'author_sources',
      sources: [
        {
          type: 'story',
          id: 'claimed',
          title: '已到账',
          provenance: 'record',
          inputs: {},
          scenes: [
            {
              id: 'paid',
              title: '到账',
              steps: [{ kind: 'narrative', id: 'paid', text: '已到账。' }],
            },
          ],
        },
      ],
    },
  });
  expect(s.preparePlan(request, scope)).toMatchObject({
    status: 'invalid',
    diagnostics: [{ code: 'transaction.invalidSource' }],
  });
});

it('keeps host records unmarked and refuses to create or relabel one in an authoring plan', () => {
  const s = session();
  const [source] = authoredStories(s.getDocument());
  for (const replacement of [
    { ...source, id: 'invented' },
    { ...source, provenance: 'simulation' as const },
  ]) {
    const request = plan(s, {
      origin: ui,
      command: { op: 'author_sources', sources: [replacement] },
    });
    expect(s.preparePlan(request, scope)).toMatchObject({
      status: 'invalid',
      diagnostics: [{ code: 'transaction.invalidSource' }],
    });
  }
  const request = plan(s, {
    origin: ui,
    command: {
      op: 'author_sources',
      sources: [{ ...source, title: '记录更正' }],
    },
  });
  expect(s.applyPlan(request, scope).status).toBe('applied');
  expect(s.getDocument().stories[0].provenance).toBeUndefined();
});

it.each(['invalid', 'missing'] as const)(
  'locates an %s payment input after a read by its source-qualified step, not the query or final edit',
  (problem) => {
    const s = session();
    const [source] = authoredStories(s.getDocument());
    const { steps } = source.scenes[0];
    const [sign, request] = steps;
    if (
      sign.kind !== 'operation' ||
      request.kind !== 'operation' ||
      !('values' in request) ||
      !request.values
    )
      throw Error('Expected payment request');
    if (problem === 'invalid') request.values.requested_minor_units = 'invalid';
    else delete request.values.expired_at;
    steps.splice(1, 0, {
      kind: 'operation',
      id: 'lookup',
      operation: { action: 'read', cardinality: 'one' },
      actorRef: sign.actorRef,
      activity: '核对合同',
      objectRef: sign.objectRef,
      targetRef: sign.id,
      scope: 'own',
    });
    const result = s.preparePlan(
      plan(s, {
        origin: ui,
        stepOrigins: { 'payment#request': cli, 'payment#lookup': operator },
        command: { op: 'author_sources', sources: [source] },
      }),
      scope,
    );
    expect(result).toMatchObject({
      status: 'invalid',
      diagnostics: [
        problem === 'invalid'
          ? { code: 'story.value', origin: cli }
          : {
              code: 'story.input.required',
              origin: cli,
              storyInput: {
                storyId: source.id,
                stepId: request.id,
                field: { name: 'expired_at' },
              },
            },
      ],
    });
  },
);

it('attributes broken scenes and their assembly to the removal, not a later edit', () => {
  const document = createRehearsablePaymentModel();
  upsertStoryComposition(document, {
    type: 'journey',
    id: 'replay',
    title: '付款重演',
    rootStoryId: 'payment',
    roleBindings: [],
    prerequisiteBindings: [],
  });
  const s = createModelSession({ document });
  const payment = authoredStories(document).find((s) => s.id === 'payment')!;
  const request = plan(
    s,
    { origin: cli, command: { op: 'remove', kind: 'story', ref: 'payment' } },
    {
      origin: ui,
      command: {
        op: 'edit_story_sources',
        upsert: [{ ...payment, id: 'other-payment', provenance: 'simulation' }],
      },
    },
  );
  expect(s.preparePlan(request, host)).toMatchObject({
    status: 'invalid',
    diagnostics: [
      {
        code: 'operator.rejected',
        origin: cli,
        message: expect.stringContaining('replay#root'),
      },
    ],
  });
});

it('edits and removes a query-only source without changing its provider or issues', () => {
  const s = session();
  const [source] = authoredStories(s.getDocument());
  const [sign] = source.scenes[0].steps;
  if (sign.kind !== 'operation') throw Error('Expected a signature');
  const query: Story = {
    type: 'story',
    id: 'lookup',
    title: '查阅合同',
    provenance: 'simulation',
    inputs: {},
    contextRef: source.contextRef,
    prerequisites: [{ storyId: source.id }],
    scenes: [
      {
        id: 'main',
        title: '查阅合同',
        steps: [
          {
            kind: 'operation',
            id: 'review',
            operation: { action: 'read', cardinality: 'one' },
            actorRef: sign.actorRef,
            activity: '查看合同',
            objectRef: sign.objectRef,
            targetRef: `${source.id}#${sign.id}`,
            scope: 'own',
          },
        ],
      },
    ],
  };
  const add = plan(s, {
    origin: ui,
    command: { op: 'author_sources', sources: [query] },
  });
  expect(s.applyPlan(add, scope).status).toBe('applied');
  const before = s.getDocument();
  const edited = { ...query, title: '查阅付款' };
  const update = plan(s, {
    origin: ui,
    command: { op: 'edit_story_sources', upsert: [edited] },
  });
  expect(s.applyPlan(update, host).status).toBe('applied');
  expect(authoredStories(s.getDocument())).toEqual([source, edited]);
  expect(storyExecutionIndex(s.getDocument()).readStories).toEqual([
    { ...storyExecutionIndex(before).readStories[0], title: edited.title },
  ]);
  expect(storyExecutionIndex(s.getDocument()).issueStories).toEqual(
    storyExecutionIndex(before).issueStories,
  );
  const remove = plan(s, {
    origin: cli,
    command: { op: 'remove', kind: 'story', ref: query.id },
  });
  expect(s.applyPlan(remove, scope).status).toBe('applied');
  expect(authoredStories(s.getDocument())).toEqual([source]);
});

it('replays a contract plan by business key only under host authority and rolls back a late conflict', () => {
  const before = createEmptyDomainModel();
  const s = createModelSession({ document: before });
  const grow = MODEL_OPERATORS.grow_contract;
  const fragment = new OperatorPlan(grow.name);
  grow.plan(
    fragment,
    grow.inputSchema.parse({
      contracts: [
        {
          key: 'sale',
          label: '销售合同',
          roles: [
            { key: 'buyer', label: '买方' },
            { key: 'seller', label: '卖方' },
          ],
          contractEvidence: { key: 'agreement', label: '合同凭证' },
        },
      ],
      manifest: { entryContextRefs: ['sale'] },
    }),
    before,
  );
  const request = fragment.build(s.version());
  expect(isJsonValue(request)).toBe(true);
  const replay: ChangePlan = JSON.parse(JSON.stringify(request));
  expect(s.preparePlan(replay, scope)).toMatchObject({
    status: 'invalid',
    diagnostics: [{ code: 'transaction.invalidSource' }],
  });
  const conflict = plan(s, ...replay.commands, {
    origin: cli,
    command: {
      op: 'update_model_manifest',
      entryContextRefs: ['sale', 'sale'],
    },
  });
  expect(s.preparePlan(conflict, host)).toMatchObject({
    status: 'invalid',
    diagnostics: [{ origin: cli, code: 'manifest.entryContextRefs.duplicate' }],
  });
  expect(s.getDocument()).toBe(before);
  expect(s.canUndo()).toBe(false);
  const candidate = s.preparePlan(replay, host);
  if (candidate.status !== 'prepared') throw Error(JSON.stringify(candidate));
  const { entities, manifest } = candidate.document;
  const id = (key: string) => entities.find((entity) => entity.key === key)?.id;
  expect(manifest.entryContextRefs).toEqual([id('sale')]);
  expect(entities.find((entity) => entity.key === 'agreement')).toMatchObject({
    contextRef: id('sale'),
    roleRefs: [id('buyer'), id('seller')],
  });
  candidate.publish('contract', '销售合同');
  expect(s.preparePlan(replay, host).status).toBe('stale');
  expect(s.undo()).toBe(true);
  expect(s.getDocument()).toBe(before);
});

it('round-trips a mixed-origin plan and commits the candidate as one undoable edit', () => {
  const s = session();
  const before = s.getDocument();
  const [source] = authoredStories(before);
  const renamed = { ...source, title: '新付款' };
  const paid = structuredClone(renamed);
  const confirm = paid.scenes[0].steps[2];
  if (confirm.kind !== 'operation' || !('values' in confirm))
    throw Error('Expected payment confirmation');
  confirm.values = { ...confirm.values, paid_minor_units: 315 };
  const request = plan(
    s,
    {
      origin: cli,
      command: { op: 'author_sources', sources: [renamed] },
    },
    {
      origin: operator,
      command: { op: 'edit_story_sources', upsert: [paid] },
    },
    {
      origin: ui,
      command: {
        op: 'edit_story_sources',
        upsert: [{ ...paid, description: '复核实收' }],
      },
    },
  );
  const result = s.preparePlan(JSON.parse(JSON.stringify(request)), host);
  if (result.status !== 'prepared') throw Error(JSON.stringify(result));
  expect(s.getDocument()).toBe(before);
  expect(result.base).toEqual(s.version());
  expect(result.changes.modifiedStoryIds).toEqual(['payment']);
  expect(applyModelPatches(before, result.patches)).toEqual(result.document);
  expect(applyModelPatches(result.document, result.inversePatches)).toEqual(
    before,
  );
  expect(s.canUndo()).toBe(false);
  result.publish('payment', '修改付款');
  expect(s.getCheckpoints()[0].changes).toEqual(result.changes);
  const saved = s.getDocument().stories[0];
  expect(saved).toMatchObject({ title: '新付款', description: '复核实收' });
  expect(saved.scenes[0].steps[2]).toMatchObject({
    values: { paid_minor_units: 315 },
  });
  expect(s.undo()).toBe(true);
  expect(s.getDocument()).toBe(before);
  expect(s.canUndo()).toBe(false);
});

it('does not silently discard a source removal targeting an earlier removal', () => {
  const s = session();
  const before = s.getDocument();
  const [source] = authoredStories(before);
  const request = plan(
    s,
    { origin: cli, command: { op: 'remove', kind: 'story', ref: source.id } },
    {
      origin: ui,
      command: {
        op: 'edit_story_sources',
        remove: [{ type: 'story', id: source.id }],
      },
    },
  );
  expect(s.applyPlan(request, host)).toMatchObject({
    status: 'invalid',
    diagnostics: [{ code: 'story.notFound', origin: ui }],
  });
  expect(s.getDocument()).toBe(before);
  expect(s.canUndo()).toBe(false);
});

it('keeps the revision and redo stack when planned edits cancel out', () => {
  const document = createRehearsablePaymentModel();
  applyStoryCatalog(document, authoredStories(document));
  const s = createModelSession({ document });
  const rename = (name: string): PlannedCommand => ({
    origin: ui,
    command: { op: 'update_model_manifest', name },
  });
  const before = s.getDocument();
  expect(s.applyPlan(plan(s, rename('已撤销')), host).status).toBe('applied');
  expect(s.undo()).toBe(true);
  const request = plan(s, rename('临时名称'), rename(before.manifest.name));
  expect(s.preparePlan(request, host).status).toBe('unchanged');
  expect(s.applyPlan(request, host).status).toBe('unchanged');
  const [original] = authoredStories(before);
  const restore = plan(
    s,
    {
      origin: ui,
      command: {
        op: 'edit_story_sources',
        upsert: [{ ...original, title: '临时标题' }],
      },
    },
    { origin: cli, command: { op: 'author_sources', sources: [original] } },
  );
  expect(s.applyPlan(restore, host).status).toBe('unchanged');
  expect(s.version()).toEqual(request.base);
  expect(s.getDocument()).toBe(before);
  expect(s.canUndo()).toBe(false);
  expect(s.redo()).toBe(true);
  expect(s.getDocument().manifest.name).toBe('已撤销');
});

it('does not grant host authority through provenance or an all-context grant', () => {
  const s = session();
  const before = s.getDocument();
  for (const origin of [
    ui,
    operator,
    cli,
    { kind: 'eml', line: 5, column: 2 },
  ] satisfies CommandOrigin[]) {
    const request = plan(
      s,
      {
        origin: ui,
        command: { op: 'rename', ref: before.entities[0].id, label: '新名称' },
      },
      {
        origin,
        command: {
          op: 'edit_story_sources',
          upsert: authoredStories(before),
        },
      },
    );
    for (const authority of [
      scope,
      { ...host, contexts: before.entities.map((e) => e.id) },
    ]) {
      expect(s.applyPlan(request, authority)).toMatchObject({
        status: 'invalid',
        diagnostics: [{ code: 'transaction.invalidSource', origin }],
      });
    }
  }
  expect(s.getDocument()).toBe(before);
  expect(s.canUndo()).toBe(false);
});

it('rolls back a valid prefix when the next source refers to a missing step', () => {
  const s = session();
  const before = s.getDocument();
  const [source] = authoredStories(before);
  source.scenes[0].steps[1].id = 'renamed-request';
  const result = s.applyPlan(
    plan(
      s,
      {
        origin: cli,
        command: {
          op: 'update_model_manifest',
          name: '未提交',
        },
      },
      {
        origin: operator,
        command: {
          op: 'edit_story_sources',
          upsert: [source],
        },
      },
    ),
    host,
  );
  expect(result).toMatchObject({
    status: 'invalid',
    diagnostics: [
      {
        origin: operator,
        code: 'operator.rejected',
        message: expect.stringContaining('request'),
      },
    ],
  });
  expect(s.getDocument()).toBe(before);
  expect(s.canUndo()).toBe(false);
});

it.each([
  { op: 'remove', kind: 'unknown', ref: 'payment' },
  { op: 'link', kind: { toString: 'references' } },
  { op: 'create', entity: null },
  { op: 'declare_fields', ref: 'payment', fields: {} },
  { op: 'author_sources', sources: [] },
  { op: 'assumption', assumption: {} },
  { op: 'dispute', dispute: { title: 42 } },
  { op: 'rule', rule: { label: '计价', bindings: {} } },
  {
    op: 'change_rule',
    ref: 'rule.contract-total',
    expression: '1',
    bindings: { amount: null },
  },
])(
  'rejects a malformed serialized $op without committing a valid prefix',
  (command) => {
    const s = session();
    const before = s.getDocument();
    const request = plan(s, {
      origin: ui,
      command: { op: 'rename', ref: before.entities[0].id, label: '新标题' },
    });
    request.commands.push(JSON.parse(JSON.stringify({ origin: cli, command })));
    expect(s.applyPlan(request, scope)).toMatchObject({
      status: 'invalid',
      diagnostics: [{ code: 'plan.shape', origin: cli }],
    });
    expect(s.getDocument()).toBe(before);
    expect(s.canUndo()).toBe(false);
  },
);

it('does not interpret a missing command array as a no-op or a missing baseline as a stale revision', () => {
  const s = session();
  for (const request of [{ base: s.version() }, { commands: [] }])
    expect(
      s.preparePlan(JSON.parse(JSON.stringify(request)), scope),
    ).toMatchObject({
      status: 'invalid',
      diagnostics: [{ code: 'plan.invalid' }],
    });
});

it('rejects missing or malformed origins without inventing an EML position', () => {
  const s = session();
  const before = s.getDocument();
  for (const origin of [
    undefined,
    { kind: 'eml', line: 0, column: 2 },
    { kind: 'ui', action: '' },
  ]) {
    const request = plan(s, {
      origin: ui,
      command: { op: 'rename', ref: before.entities[0].id, label: '新标题' },
    });
    const malformed = JSON.parse(
      JSON.stringify({
        ...request,
        commands: [{ ...request.commands[0], origin }],
      }),
    );
    expect(s.preparePlan(malformed, host)).toMatchObject({
      status: 'invalid',
      diagnostics: [{ code: 'plan.invalid' }],
    });
  }
  expect(s.getDocument()).toBe(before);
});

it('locates a deferred breach rule error at the relationship edit', () => {
  const s = createModelSession({ document: createProcurementModel() });
  const request = plan(
    s,
    {
      origin: operator,
      command: {
        op: 'update_relationship',
        ref: 'relation.slip-references-request',
        patch: {
          flowKind: 'escalation',
          terminalRemedyKind: 'lawsuit',
          breachRuleRef: 'rule.absent',
        },
      },
    },
    { origin: cli, command: { op: 'update_model_manifest', name: '临时名称' } },
  );
  expect(s.preparePlan(request, host)).toMatchObject({
    status: 'invalid',
    diagnostics: expect.arrayContaining([
      expect.objectContaining({
        origin: operator,
        code: 'relationship.breachRuleRef',
      }),
    ]),
  });
});

it('attributes an endpoint-selected merge to the actual relationship it edited', () => {
  const s = createModelSession({ document: createProcurementModel() });
  const edge = s
    .getDocument()
    .relationships.find(({ id }) => id === 'relation.slip-references-request');
  if (!edge) throw Error('Missing payment edge');
  const { sourceRef, targetRef, kind } = edge;
  const request = plan(
    s,
    {
      origin: ui,
      command: {
        op: 'update_relationship',
        ref: edge.id,
        patch: { label: '变更' },
      },
    },
    {
      origin: operator,
      command: {
        op: 'merge_relationships',
        relationships: [
          {
            sourceRef,
            targetRef,
            kind,
            flowKind: 'escalation',
            terminalRemedyKind: 'lawsuit',
            breachRuleRef: 'rule.absent',
          },
        ],
      },
    },
    { origin: cli, command: { op: 'update_model_manifest', name: '临时名称' } },
  );
  expect(s.preparePlan(request, host)).toMatchObject({
    status: 'invalid',
    diagnostics: expect.arrayContaining([
      expect.objectContaining({
        origin: operator,
        code: 'relationship.breachRuleRef',
      }),
    ]),
  });
});

it('applies a full batch atomically but never splits an oversized manual operation', () => {
  const s = session();
  const before = s.getDocument();
  const upsert = Array.from({ length: MAX_PLAN_OPERATIONS + 1 }, (_, i) => ({
    ruleId: before.rules[0].id,
    patch: { description: `第 ${i + 1} 次修订` },
  }));
  const submit = () =>
    s.dispatch({ operator: 'mutate_rules', input: { upsert } });
  expect(submit).toThrowError(
    expect.objectContaining({ code: 'operator.rejected' }),
  );
  expect(s.getDocument()).toBe(before);
  expect(s.canUndo()).toBe(false);
  upsert.pop();
  expect(submit().document.rules[0].description).toBe(
    upsert.at(-1)!.patch.description,
  );
  expect(s.undo()).toBe(true);
  expect(s.getDocument()).toBe(before);
});

it('rejects the first over-budget instruction before executing any command', () => {
  const s = session();
  const first: PlannedCommand = {
    origin: ui,
    command: { op: 'rename', ref: 'absent', label: '不应执行' },
  };
  const result = s.applyPlan(
    plan(s, ...Array(MAX_PLAN_OPERATIONS).fill(first), {
      ...first,
      origin: cli,
    }),
    scope,
  );
  expect(result).toMatchObject({
    status: 'invalid',
    diagnostics: [{ origin: cli, code: 'plan.invalid' }],
  });
  expect(s.canUndo()).toBe(false);
});

it('stages a domain source without changing fulfillment stories', () => {
  const document = createCatalogModel();
  applyStoryCatalog(document, authoredStories(document));
  const [story] = authoredStories(document);
  const s = createModelSession({ document });
  const result = s.applyPlan(
    plan(s, {
      origin: cli,
      command: {
        op: 'edit_story_sources',
        upsert: [{ ...story, title: '出版章节' }],
      },
    }),
    host,
  );
  expect(result.status).toBe('applied');
  expect(authoredStories(s.getDocument())).toEqual([
    { ...story, title: '出版章节' },
  ]);
  expect(storyExecutionIndex(s.getDocument()).domainStories).toEqual([
    { ...storyExecutionIndex(document).domainStories[0], title: '出版章节' },
  ]);
  expect(storyExecutionIndex(s.getDocument()).issueStories).toEqual(
    storyExecutionIndex(document).issueStories,
  );
});

it('keeps explicit flow recycling distinct from EML removal', () => {
  const document = createRehearsablePaymentModel();
  const s = createModelSession({ document });
  const command = { op: 'delete_flows' as const, storyIds: ['payment'] };
  expect(s.applyPlan(plan(s, { origin: ui, command }), host)).toMatchObject({
    status: 'invalid',
    diagnostics: [{ origin: ui, code: 'operator.rejected' }],
  });
  expect(s.getDocument()).toBe(document);
  const result = s.applyPlan(
    plan(s, { origin: ui, command: { ...command, cascade: true } }),
    host,
  );
  expect(result.status).toBe('applied');
  expect(s.getDocument().stories).toEqual([]);
  expect(s.undo()).toBe(true);
  expect(s.getDocument().stories[0].title).toBe('正常付款');
});

it('checks creation authority inside a host batch and discards the valid prefix', () => {
  const s = session();
  const before = s.getDocument();
  const request = plan(
    s,
    { origin: ui, command: { op: 'update_model_manifest', name: '修改' } },
    {
      origin: operator,
      command: {
        op: 'merge_entities',
        entities: [
          {
            category: 'context',
            kind: 'domain',
            key: 'ctx.new',
            label: '新建',
          },
        ],
      },
    },
  );
  expect(
    s.preparePlan(request, { ...host, createContexts: false }),
  ).toMatchObject({
    status: 'invalid',
    diagnostics: [{ origin: operator, code: 'transaction.invalidSource' }],
  });
  expect(s.getDocument()).toBe(before);
  expect(s.canUndo()).toBe(false);
});

it('rejects invalid fulfillment assignments as located diagnostics, not partially applied edits', () => {
  const s = session();
  const before = s.getDocument();
  const request = plan(
    s,
    { origin: ui, command: { op: 'update_model_manifest', name: '修订' } },
    {
      origin: operator,
      command: {
        op: 'assign_fulfillment_context',
        contextRef: before.stories[0].contextRef!,
        requestRef:
          storyExecutionIndex(before).issueStories[0].steps[0].workObjectRef,
      },
    },
  );
  expect(s.preparePlan(request, host)).toMatchObject({
    status: 'invalid',
    diagnostics: [{ origin: operator, code: 'operator.rejected' }],
  });
  expect(s.getDocument()).toBe(before);
  expect(s.canUndo()).toBe(false);
});
