import { expect, it } from 'vitest';
import {
  authoredStories,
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

it('locates an invalid issue after a read by its source-qualified step, not the query or final edit', () => {
  const s = session();
  const [source] = authoredStories(s.getDocument());
  const { steps } = source.scenes[0];
  const [sign, request] = steps;
  if (
    sign.kind !== 'operation' ||
    request.kind !== 'operation' ||
    !('values' in request)
  )
    throw Error('Expected payment request');
  request.values = { ...request.values, requested_minor_units: 'invalid' };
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
    diagnostics: expect.arrayContaining([
      expect.objectContaining({ code: 'story.value', origin: cli }),
    ]),
  });
});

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
  const request = plan(
    s,
    { origin: cli, command: { op: 'remove', kind: 'story', ref: 'payment' } },
    {
      origin: ui,
      command: {
        op: 'story',
        story: { ...document.stories[0]!, id: 'other-payment' },
      },
    },
  );
  expect(s.preparePlan(request, host)).toMatchObject({
    status: 'invalid',
    diagnostics: expect.arrayContaining([
      expect.objectContaining({ code: 'journey.binding', origin: cli }),
      expect.objectContaining({ code: 'businessStory.invalid', origin: cli }),
    ]),
  });
});

it('removes a query-only story without deleting the provider or its issues', () => {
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
  const request = plan(
    s,
    {
      origin: cli,
      command: {
        op: 'story',
        story: { ...before.stories[0], title: '新付款' },
      },
    },
    {
      origin: operator,
      command: {
        op: 'edit_story',
        storyId: 'payment',
        steps: {
          upsert: [{ id: 'confirm', values: { paid_minor_units: 315 } }],
        },
      },
    },
    {
      origin: ui,
      command: {
        op: 'describe_flow',
        type: 'story',
        id: 'payment',
        description: '复核实收',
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
  expect(saved.steps[2].values).toEqual({ paid_minor_units: 315 });
  expect(s.undo()).toBe(true);
  expect(s.getDocument()).toBe(before);
  expect(s.canUndo()).toBe(false);
});

it('does not silently discard an edit targeting an earlier removal', () => {
  const s = session();
  const before = s.getDocument();
  const storyId = before.stories[0].id;
  const request = plan(
    s,
    { origin: cli, command: { op: 'remove', kind: 'story', ref: storyId } },
    {
      origin: ui,
      command: {
        op: 'edit_story',
        storyId,
        steps: {
          upsert: [{ id: 'confirm', values: { paid_minor_units: 315 } }],
        },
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
  const s = session();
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
  const original = before.stories[0];
  const restore = plan(
    s,
    {
      origin: ui,
      command: { op: 'story', story: { ...original, title: '临时标题' } },
    },
    { origin: cli, command: { op: 'story', story: original } },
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
          op: 'describe_flow',
          type: 'story',
          id: 'payment',
          description: null,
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

it('rolls back a valid prefix when the next operator edits a missing step', () => {
  const s = session();
  const before = s.getDocument();
  const result = s.applyPlan(
    plan(
      s,
      {
        origin: cli,
        command: {
          op: 'describe_flow',
          type: 'story',
          id: 'payment',
          description: '未提交',
        },
      },
      {
        origin: operator,
        command: {
          op: 'edit_story',
          storyId: 'payment',
          steps: { remove: ['absent'] },
        },
      },
    ),
    host,
  );
  expect(result).toMatchObject({
    status: 'invalid',
    diagnostics: [{ origin: operator, code: 'operator.rejected' }],
  });
  expect(s.getDocument()).toBe(before);
  expect(s.canUndo()).toBe(false);
});

it.each([
  { op: 'remove', kind: 'unknown', ref: 'payment' },
  { op: 'link', kind: { toString: 'references' } },
  { op: 'create', entity: null },
  { op: 'declare_fields', ref: 'payment', fields: {} },
  { op: 'story', story: null },
  { op: 'journey' },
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
  const descriptions = Array.from(
    { length: MAX_PLAN_OPERATIONS + 1 },
    (_, i) => ({
      type: 'story' as const,
      id: before.stories[0].id,
      description: `第 ${i + 1} 次修订`,
    }),
  );
  const submit = () =>
    s.dispatch({ operator: 'upsert_stories', input: { descriptions } });
  expect(submit).toThrowError(
    expect.objectContaining({ code: 'operator.rejected' }),
  );
  expect(s.getDocument()).toBe(before);
  expect(s.canUndo()).toBe(false);
  descriptions.pop();
  expect(submit().document.stories[0].description).toBe(
    descriptions.at(-1)!.description,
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

it('stages domain stories using business keys without changing fulfillment stories', () => {
  const document = createCatalogModel();
  const [story] = document.domainStories ?? [];
  const s = createModelSession({ document });
  const result = s.applyPlan(
    plan(s, {
      origin: cli,
      command: {
        op: 'domain_story',
        story: { ...story, contextRef: 'context.catalog', title: '出版章节' },
      },
    }),
    host,
  );
  expect(result.status).toBe('applied');
  expect(s.getDocument().domainStories).toEqual([
    { ...story, title: '出版章节' },
  ]);
  expect(s.getDocument().stories).toBe(document.stories);
});

it('resolves an existing query from business keys without changing the issue steps', () => {
  const before = createRehearsablePaymentModel();
  const story = before.stories[0];
  const [step] = story.steps;
  before.readStories.push({
    type: 'read_story',
    id: 'payment-read',
    title: '核对合同',
    origin: 'authored',
    primaryContextRef: story.primaryContextRef,
    steps: [
      {
        id: 'read',
        sequence: 1,
        readKind: 'canonical_detail',
        actorRef: step.actorRef,
        targetEntityRef: step.workObjectRef,
      },
    ],
  });
  const s = createModelSession({ document: before });
  const key = (ref: string) => {
    const entity = before.entities.find((e) => e.id === ref);
    if (!entity) throw new Error(`Unknown fixture reference ${ref}`);
    return entity.key;
  };
  const result = s.applyPlan(
    plan(s, {
      origin: cli,
      command: {
        op: 'read_story',
        story: {
          type: 'read_story',
          id: 'payment-read',
          title: '查阅付款',
          origin: 'authored',
          primaryContextRef: key(story.primaryContextRef),
          steps: [
            {
              id: 'read',
              sequence: 1,
              readKind: 'canonical_detail',
              actorRef: key(step.actorRef),
              targetEntityRef: key(step.workObjectRef),
            },
          ],
        },
      },
    }),
    host,
  );
  expect(result.status).toBe('applied');
  expect(s.getDocument().readStories).toMatchObject([
    {
      primaryContextRef: story.primaryContextRef,
      steps: [{ actorRef: step.actorRef, targetEntityRef: step.workObjectRef }],
    },
  ]);
  expect(s.getDocument().stories).toEqual(before.stories);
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
        contextRef: before.stories[0].primaryContextRef,
        requestRef: before.stories[0].steps[0].workObjectRef,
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
