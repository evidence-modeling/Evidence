import { describe, expect, it } from 'vitest';
import {
  ModelingDiagnosticSchema,
  ModelingExecuteResponseSchema,
  ModelingWorkbenchActionSchema,
  ModelingWorkbenchEventSchema,
  modelingProtocol as protocol,
  sameModelingBase,
  type ModelingMode,
  type ModelingToolName,
} from './modeling.js';

const operationId = '66c6b177-f817-4211-a8c2-116fa0cc5a91';
const base = { revision: 12, digest: 'a'.repeat(64) };
const entity = { kind: 'entity', id: 'entity-37' };
const example = { kind: 'example', id: 'example-1' };
const operation = { kind: 'operation', id: 'operation-37' };
const apply = {
  operationId,
  base,
  intent: 'apply',
  description: '登记平台的约稿身份',
};
const program = { ...apply, program: 'Assign(platform, author)' };
const repair = {
  ...apply,
  editId: 'draft-37',
  editVersion: 1,
  edits: [{ find: '"约稿人"', replace: '"约稿方"' }],
};
function accepted(
  name: ModelingToolName,
  args: unknown,
  mode: ModelingMode = 'W',
) {
  const parsed = protocol.parseRequest(mode, name, args);
  if (!parsed.ok)
    throw new Error(`Expected accepted ${name}: ${JSON.stringify(parsed)}`);
  return parsed.request;
}

it('accepts optional source counts only on confirmed saves', () => {
  const checkpoint = { kind: 'checkpoint', id: operationId };
  const storyChanges = {
    stories: 4,
    operations: 5,
  };
  const changes = ['first', 'second', 'detail', 'collection'].map((id) => ({
    kind: 'story',
    id,
  }));
  const result = {
    status: 'committed',
    committed: true,
    operationId,
    checkpoint,
    base: { revision: base.revision + 1, digest: 'b'.repeat(64) },
    changes,
    checks: [],
    storyChanges,
  };
  expect(
    protocol.serializeResponse(accepted('execute', program), result),
  ).toEqual({ ok: true, result });
  const earlierEvent = {
    version: 1,
    taskId: operationId,
    turnId: operationId,
    sequence: 1,
    kind: 'model.committed',
    operationId,
    checkpoint,
    base: result.base,
    changes,
    checks: [],
  };
  expect(ModelingWorkbenchEventSchema.parse(earlierEvent)).toEqual(
    earlierEvent,
  );
  expect(
    ModelingWorkbenchEventSchema.parse({ ...earlierEvent, storyChanges }),
  ).toMatchObject({ storyChanges });
  expect(
    ModelingExecuteResponseSchema.safeParse({
      status: 'unknown',
      operationId,
      operationRef: operation,
      verification: { tool: 'inspect', view: 'operation' },
      storyChanges,
    }).success,
  ).toBe(false);
  expect(
    ModelingWorkbenchEventSchema.safeParse({
      ...earlierEvent,
      storyChanges: { ...storyChanges, operations: -1 },
    }).success,
  ).toBe(false);
});

it('carries an optional Business prompt and a literal story suggestion in the existing protocol', () => {
  const prompt = {
    kind: 'prompt',
    text: '将付款确认改成到账确认',
    business: true,
  };
  const result = {
    version: 1,
    taskId: operationId,
    turnId: operationId,
    sequence: 2,
    base,
    kind: 'task.finished',
    status: 'completed',
    saved: false,
    verified: false,
    answer: '你想将付款确认改成到账确认。',
    intent: 'modify_story',
  };
  expect(ModelingWorkbenchActionSchema.parse(prompt)).toEqual(prompt);
  expect(
    ModelingWorkbenchActionSchema.safeParse({ ...prompt, business: false })
      .success,
  ).toBe(false);
  expect(ModelingWorkbenchEventSchema.parse(result)).toEqual(result);
  expect(
    ModelingWorkbenchEventSchema.safeParse({ ...result, intent: 'execute' })
      .success,
  ).toBe(false);
});

it('accepts review only on a prompt and requires the exact persisted revision shape', () => {
  const target = { kind: 'assumption', id: 'price-policy', choice: '周期收费' };
  const prompt = {
    kind: 'prompt',
    text: '应用这个口径',
    expectedBase: base,
    review: { revision: 3, target },
  };
  expect(ModelingWorkbenchActionSchema.parse(prompt)).toEqual(prompt);
  for (const action of [
    { ...prompt, review: { target } },
    { ...prompt, expectedBase: { revision: -1, digest: 'b'.repeat(64) } },
    { ...prompt, review: { ...prompt.review, revision: -1 } },
    { ...prompt, review: { ...prompt.review, revision: '3' } },
    {
      ...prompt,
      review: {
        ...prompt.review,
        target: {
          kind: 'field',
          entityId: 'id',
          fieldName: 'fee',
          choice: '周期收费',
        },
      },
    },
    { kind: 'eml', program: 'NoOp()', intent: 'apply', review: prompt.review },
  ])
    expect(ModelingWorkbenchActionSchema.safeParse(action).success).toBe(false);
  expect(
    ModelingWorkbenchActionSchema.parse({
      kind: 'prompt',
      text: '澄清缺口',
      review: {
        revision: 3,
        target: {
          kind: 'gap',
          id: 'payment:2:missing_required_value:确认值。',
          entityIds: ['object-id'],
        },
      },
    }),
  ).toMatchObject({ review: { target: { kind: 'gap' } } });
});
const fieldIssue = (path: (string | number)[]) => ({
  ok: false,
  error: {
    code: 'invalid_arguments',
    issues: expect.arrayContaining([expect.objectContaining({ path })]),
  },
});

describe('modeling protocol', () => {
  it('lists only mode-permitted tools and rejects attempts after downgrade', () => {
    const reads = protocol.listTools('R');
    expect(reads.map(({ name }) => name)).toEqual([
      'get_state',
      'read_guide',
      'inspect',
      'rehearse',
    ]);
    expect(reads.every(({ annotations }) => annotations.readOnlyHint)).toBe(
      true,
    );
    for (const mode of ['W', 'A'] as const) {
      const tools = protocol.listTools(mode);
      expect(tools.map(({ name }) => name)).toEqual([
        'get_state',
        'read_guide',
        'inspect',
        'execute',
        'rehearse',
        'review',
      ]);
      expect(
        tools
          .filter(({ annotations }) => !annotations.readOnlyHint)
          .map(({ name }) => name),
      ).toEqual(['execute']);
      expect(
        tools.find(({ name }) => name === 'execute')?.inputSchema.anyOf,
      ).toHaveLength(2);
      expect(protocol.parseRequest(mode, 'execute', program)).toMatchObject({
        ok: true,
      });
    }
    expect(
      protocol.parseRequest('R', 'execute', { ...program, intent: 'preview' }),
    ).toMatchObject({
      ok: false,
      denied: { status: 'denied', operationId, committed: false },
    });
    expect(
      protocol.parseRequest('R', 'review', { view: 'pending' }),
    ).toMatchObject({ ok: false, denied: { status: 'denied' } });
  });

  it.each([
    'upsert_relationships',
    'inspect_context_map',
    'toString',
    'approve',
    'Execute',
  ])('rejects tool name %s without aliases', (name) => {
    expect(protocol.parseRequest('W', name, {})).toMatchObject({
      ok: false,
      error: { code: 'unknown_tool' },
    });
  });

  it('rejects attempts to self-declare authority or a model, including nested fields', () => {
    expect(
      protocol.parseRequest('R', 'get_state', { path: '/other/model' }),
    ).toMatchObject(fieldIssue(['path']));
    expect(protocol.parseRequest('R', 'get_state', undefined)).toMatchObject(
      fieldIssue([]),
    );
    expect(
      protocol.parseRequest('A', 'execute', { ...program, approved: true }),
    ).toMatchObject(fieldIssue(['approved']));
    expect(
      protocol.parseRequest('A', 'execute', {
        ...program,
        base: { ...base, model: {} },
      }),
    ).toMatchObject(fieldIssue(['base', 'model']));
    expect(
      protocol.parseRequest('W', 'review', {
        view: 'decision',
        ref: entity,
        approved: true,
      }),
    ).toMatchObject(fieldIssue(['approved']));
  });

  it('compares both baseline coordinates and rejects malformed operation metadata', () => {
    expect(sameModelingBase(base, { ...base, revision: 13 })).toBe(false);
    expect(sameModelingBase(base, { ...base, digest: 'b'.repeat(64) })).toBe(
      false,
    );
    expect(sameModelingBase(base, { ...base })).toBe(true);
    expect(
      protocol.parseRequest('W', 'execute', {
        ...program,
        operationId: 'domain-id',
      }),
    ).toMatchObject(fieldIssue(['operationId']));
    expect(
      protocol.parseRequest('W', 'execute', {
        ...program,
        base: { ...base, revision: -1 },
      }),
    ).toMatchObject(fieldIssue(['base', 'revision']));
    expect(
      protocol.parseRequest('W', 'execute', {
        ...program,
        base: { ...base, digest: 'wrong-digest' },
      }),
    ).toMatchObject(fieldIssue(['base', 'digest']));
  });

  it('enforces exactly one execute form and bounds exact-text repairs without normalizing them', () => {
    expect(
      accepted('execute', { ...program, program: '\nAssign(\n)' }).arguments,
    ).toMatchObject({ program: '\nAssign(\n)' });
    expect(
      accepted('execute', { ...program, program: '' }).arguments,
    ).toMatchObject({ program: '' });
    expect(
      accepted('execute', { ...repair, edits: [{ find: '  ', replace: '' }] })
        .arguments,
    ).toMatchObject({ edits: [{ find: '  ', replace: '' }] });
    expect(
      protocol.parseRequest('W', 'execute', { ...program, ...repair }),
    ).toMatchObject(fieldIssue(['program']));
    expect(
      protocol.parseRequest('W', 'execute', {
        ...apply,
        editId: 'draft-37',
        edits: repair.edits,
      }),
    ).toMatchObject(fieldIssue(['editVersion']));
    expect(
      protocol.parseRequest('W', 'execute', { ...repair, editVersion: 0 }),
    ).toMatchObject(fieldIssue(['editVersion']));
    expect(
      protocol.parseRequest('W', 'execute', { ...repair, edits: [] }),
    ).toMatchObject(fieldIssue(['edits']));
    expect(
      protocol.parseRequest('W', 'execute', {
        ...repair,
        edits: Array.from({ length: 17 }, () => repair.edits[0]),
      }),
    ).toMatchObject(fieldIssue(['edits']));
    expect(
      protocol.parseRequest('W', 'execute', {
        ...repair,
        edits: [{ find: '', replace: '' }],
      }),
    ).toMatchObject(fieldIssue(['edits', 0, 'find']));
  });

  it('requires the appropriate inspection locator, bounds pagination, and restricts recovery to an operation ref', () => {
    expect(accepted('inspect', { view: 'outline' }, 'R').arguments).toEqual({
      view: 'outline',
      depth: 1,
      limit: 10,
    });
    expect(
      accepted('inspect', { view: 'detail', ref: entity, depth: 0, limit: 30 })
        .arguments,
    ).toEqual({ view: 'detail', ref: entity, depth: 0, limit: 30 });
    expect(
      protocol.parseRequest('R', 'inspect', {
        view: 'outline',
        depth: 3,
        limit: 31,
      }),
    ).toMatchObject(fieldIssue(['depth']));
    expect(
      protocol.parseRequest('R', 'inspect', { view: 'search' }),
    ).toMatchObject(fieldIssue(['query']));
    for (const view of [
      'detail',
      'sources',
      'bindings',
      'rule_scope',
      'impact',
      'report',
      'openapi',
      'implementation',
      'operation',
    ]) {
      expect(protocol.parseRequest('R', 'inspect', { view })).toMatchObject(
        fieldIssue(['ref']),
      );
    }
    expect(
      protocol.parseRequest('R', 'inspect', { view: 'operation', ref: entity }),
    ).toMatchObject(fieldIssue(['ref', 'kind']));
    expect(
      protocol.parseRequest('R', 'inspect', {
        view: 'detail',
        ref: { ...entity, id: '/other/model' },
      }),
    ).toMatchObject(fieldIssue(['ref', 'id']));
    expect(
      accepted('inspect', { view: 'operation', ref: operation }, 'R').arguments,
    ).toEqual({ view: 'operation', ref: operation });
  });

  it('accepts one bundled guide path and rejects non-identifiers and legacy arguments', () => {
    expect(accepted('read_guide', {}, 'R').arguments).toEqual({});
    const path = 'eml/new-guide';
    expect(accepted('read_guide', { path }, 'R').arguments).toEqual({ path });
    for (const path of [
      '',
      '/eml',
      'eml/',
      'eml//assembly',
      'eml/../assembly',
      'eml/./assembly',
      'eml/%2E%2E',
      'eml\\assembly',
      'eml/assembly\n',
      'a'.repeat(257),
      null,
    ]) {
      expect(protocol.parseRequest('R', 'read_guide', { path })).toMatchObject(
        fieldIssue(['path']),
      );
    }
    for (const [field, value] of [
      ['topics', ['assembly']],
      ['cursor', 'old-guide-page'],
    ] as const) {
      expect(
        protocol.parseRequest('R', 'read_guide', { [field]: value }),
      ).toMatchObject(fieldIssue([field]));
    }
  });

  it('serializes one requested guide or a recoverable unknown-guide result', () => {
    const index = {
      status: 'ok',
      base,
      data: {
        version: 'guide-v1',
        path: 'index',
        kind: 'index',
        title: 'Modeling guide',
        text: 'Start here.',
        related: [
          {
            path: 'eml/assembly',
            title: 'Story composition',
            when: 'Model a flow',
          },
        ],
      },
    };
    const indexRequest = accepted('read_guide', {}, 'R');
    expect(protocol.serializeResponse(indexRequest, index)).toEqual({
      ok: true,
      result: index,
    });
    const leafRequest = accepted('read_guide', { path: 'eml/assembly' }, 'R');
    const leaf = {
      ...index,
      data: { ...index.data, path: 'eml/assembly', kind: 'guide', related: [] },
    };
    expect(protocol.serializeResponse(leafRequest, leaf)).toEqual({
      ok: true,
      result: leaf,
    });
    expect(protocol.serializeResponse(leafRequest, index)).toMatchObject({
      ok: false,
      error: {
        code: 'invalid_response',
        issues: [expect.objectContaining({ path: ['data', 'path'] })],
      },
    });
    const unknownRequest = accepted('read_guide', { path: 'eml/missing' }, 'R');
    const missing = {
      status: 'invalid_arguments',
      reason: 'guide.not_found',
      next: { path: 'index' },
    };
    expect(protocol.serializeResponse(unknownRequest, missing)).toEqual({
      ok: true,
      result: missing,
    });
    for (const [request, result] of [
      [
        indexRequest,
        { ...index, data: { ...index.data, nextCursor: 'legacy' } },
      ],
      [
        indexRequest,
        {
          ...index,
          data: {
            ...index.data,
            related: [{ path: '../file', title: 'Wrong', when: 'Never' }],
          },
        },
      ],
      [unknownRequest, { ...missing, next: { path: '../file' } }],
    ] as const) {
      expect(protocol.serializeResponse(request, result)).toMatchObject({
        ok: false,
        error: { code: 'invalid_response' },
      });
    }
  });

  it('keeps review requests narrow', () => {
    expect(accepted('review', { view: 'pending' }, 'W').arguments).toEqual({
      view: 'pending',
    });
    expect(
      protocol.parseRequest('W', 'review', { view: 'impact' }),
    ).toMatchObject(fieldIssue(['ref']));
    expect(
      protocol.parseRequest('W', 'review', { view: 'decision' }),
    ).toMatchObject(fieldIssue(['ref']));
  });

  it('validates what-if clocks as instants, including lowercase UTC timestamps', () => {
    const trial = (asOf: string) => ({
      ref: example,
      base,
      mode: 'what_if',
      changes: [{ kind: 'time', ref: example, asOf }],
    });
    const valid = trial('2024-02-29t12:30:00z');
    expect(accepted('rehearse', valid, 'R').arguments).toEqual(valid);
    expect(
      protocol.parseRequest('R', 'rehearse', trial('2024-02-29T12:30:00')),
    ).toMatchObject(fieldIssue(['changes', 0, 'asOf']));
  });

  it('permits isolated what-if changes but never allows them in replay or against rules', () => {
    const replay = { ref: example, base, mode: 'replay' };
    const change = { kind: 'input', ref: example, field: 'paid', value: 0 };
    expect(accepted('rehearse', replay, 'R').arguments).toEqual(replay);
    expect(
      protocol.parseRequest('R', 'rehearse', {
        ...replay,
        ref: { kind: 'composition', id: 'checkout' },
      }),
    ).toMatchObject(fieldIssue(['ref', 'kind']));
    expect(
      protocol.parseRequest('R', 'rehearse', { ...replay, changes: [] }),
    ).toMatchObject(fieldIssue(['changes']));
    expect(
      protocol.parseRequest('R', 'rehearse', {
        ...replay,
        mode: 'what_if',
        changes: [],
      }),
    ).toMatchObject(fieldIssue(['changes']));
    expect(
      protocol.parseRequest('R', 'rehearse', {
        ...replay,
        mode: 'what_if',
        changes: [{ ...change, rule: 'overwrite' }],
      }),
    ).toMatchObject(fieldIssue(['changes', 0, 'rule']));
    expect(
      protocol.parseRequest('R', 'rehearse', {
        ...replay,
        mode: 'what_if',
        changes: [{ ...change, ref: { kind: 'rule', id: 'r-1' } }],
      }),
    ).toMatchObject(fieldIssue(['changes', 0, 'ref', 'kind']));
    expect(
      accepted(
        'rehearse',
        { ...replay, mode: 'what_if', changes: [change] },
        'R',
      ).arguments,
    ).toMatchObject({ changes: [change] });
  });

  it('preserves precise diagnostics and refuses invalid or contradictory write results', () => {
    const request = accepted('execute', program);
    const diagnostic = {
      code: 'role.notFound',
      line: 2,
      column: 39,
      candidates: ['约稿方'],
      guide: 'eml/roles',
    };
    const invalid = {
      status: 'invalid',
      operationId,
      committed: false,
      editId: 'draft-37',
      editVersion: 1,
      diagnostics: [diagnostic],
    };
    expect(protocol.serializeResponse(request, invalid)).toEqual({
      ok: true,
      result: invalid,
    });
    expect(
      ModelingDiagnosticSchema.safeParse({ ...diagnostic, line: 0 }).success,
    ).toBe(false);
    expect(
      ModelingDiagnosticSchema.safeParse({ ...diagnostic, guide: '../roles' })
        .success,
    ).toBe(false);
    expect(
      ModelingDiagnosticSchema.safeParse({ ...diagnostic, endLine: 2 }).success,
    ).toBe(false);
    expect(
      ModelingDiagnosticSchema.safeParse({
        ...diagnostic,
        endLine: 2,
        endColumn: 38,
      }).success,
    ).toBe(false);
    for (const result of [
      { ...invalid, editVersion: undefined },
      { ...invalid, committed: true },
      { ...invalid, diagnostics: [] },
      { ...invalid, operationId: 'ce6ca553-1435-4a6f-a8bc-f7d807dd48d5' },
      { ...invalid, diagnostics: [{ ...diagnostic, rawOperatorSchema: {} }] },
    ]) {
      expect(protocol.serializeResponse(request, result)).toMatchObject({
        ok: false,
        error: { code: 'invalid_response' },
      });
    }
  });

  it('keeps preview, approval, and committed outcomes distinct', () => {
    const request = accepted('execute', program);
    const preview = accepted('execute', { ...program, intent: 'preview' });
    const notCommitted = { operationId, committed: false };
    const previewed = {
      ...notCommitted,
      status: 'previewed',
      diff: [],
      impact: [],
      gaps: [],
      requiredApprovals: [],
    };
    const needsApproval = {
      ...notCommitted,
      status: 'needs_approval',
      proposalRef: { kind: 'proposal', id: 'p-1' },
      summary: 'Change the assignment',
      impact: [],
    };
    const committed = {
      status: 'committed',
      operationId,
      committed: true,
      base: { revision: base.revision + 1, digest: 'b'.repeat(64) },
      changes: [entity],
      checkpoint: { kind: 'checkpoint', id: 'checkpoint-13' },
      checks: [{ code: 'rehearsal.failed', passed: false }],
    };
    expect(protocol.serializeResponse(preview, previewed)).toEqual({
      ok: true,
      result: previewed,
    });
    for (const result of [needsApproval, committed]) {
      expect(protocol.serializeResponse(request, result)).toEqual({
        ok: true,
        result,
      });
      expect(protocol.serializeResponse(preview, result)).toMatchObject({
        ok: false,
        error: { code: 'invalid_response' },
      });
    }
    for (const result of [
      previewed,
      { ...committed, base },
      { ...committed, committed: false },
    ]) {
      expect(protocol.serializeResponse(request, result)).toMatchObject({
        ok: false,
        error: { code: 'invalid_response' },
      });
    }
  });

  it('keeps provisional replay handles and contradictory verdicts out of previews', () => {
    const request = accepted('execute', { ...program, intent: 'preview' });
    const report = {
      kind: 'story',
      title: '签约',
      passed: false,
      compiledCount: 0,
      totalCount: 1,
      gaps: [
        {
          code: 'missing_as_of',
          message: '缺少签约时点',
          stepId: 'sign',
          introduced: true,
        },
      ],
    };
    const preview = (replay: unknown) =>
      protocol.serializeResponse(request, {
        operationId,
        status: 'previewed',
        committed: false,
        diff: [],
        impact: [],
        gaps: [],
        requiredApprovals: [],
        rehearsals: [replay],
      });
    expect(preview(report).ok).toBe(true);
    for (const invalid of [
      { ...report, passed: true },
      { ...report, verificationStatus: 'passed' },
      { ...report, verificationStatus: 'narrative_only' },
      { ...report, passed: true, totalCount: 0, gaps: [] },
      { ...report, compiledCount: 2 },
      { ...report, sources: [] },
      { ...report, gaps: [{ ...report.gaps[0], ref: entity }] },
    ])
      expect(preview(invalid).ok).toBe(false);
  });

  it('retains the work draft when facts are missing and compares unchanged or stale baselines', () => {
    const request = accepted('execute', program);
    const notCommitted = { operationId, committed: false };
    const current = { revision: base.revision, digest: 'b'.repeat(64) };
    const needsFacts = {
      ...notCommitted,
      status: 'needs_facts',
      questions: ['Who commissions the course?'],
      sources: [],
      editId: 'draft-37',
      editVersion: 1,
    };
    const unchanged = {
      ...notCommitted,
      status: 'unchanged',
      base,
      refs: [entity],
    };
    const stale = {
      ...notCommitted,
      status: 'stale',
      base: current,
      reason: 'Baseline changed',
    };
    for (const result of [needsFacts, unchanged, stale]) {
      expect(protocol.serializeResponse(request, result)).toEqual({
        ok: true,
        result,
      });
    }
    expect(
      protocol.serializeResponse(request, { ...unchanged, base: current }),
    ).toMatchObject({
      ok: false,
      error: { code: 'invalid_response' },
    });
  });

  it('keeps repair diagnostics on the same draft without skipping versions', () => {
    const request = accepted('execute', repair);
    const result = {
      status: 'invalid',
      operationId,
      committed: false,
      editId: repair.editId,
      editVersion: repair.editVersion,
      diagnostics: [
        { code: 'repair.notUnique', line: 2, column: 1, matches: 2 },
      ],
    };
    expect(protocol.serializeResponse(request, result)).toEqual({
      ok: true,
      result,
    });
    expect(
      protocol.serializeResponse(request, { ...result, editVersion: 2 }),
    ).toMatchObject({ ok: true });
    for (const patch of [{ editId: 'another-draft' }, { editVersion: 3 }]) {
      expect(
        protocol.serializeResponse(request, { ...result, ...patch }),
      ).toMatchObject({
        ok: false,
        error: { code: 'invalid_response' },
      });
    }
  });

  it('represents unknown writes without a committed flag and links to read-only recovery', () => {
    const unknown = {
      status: 'unknown',
      operationId,
      operationRef: operation,
      verification: { tool: 'inspect', view: 'operation' },
    };
    expect(
      protocol.serializeResponse(accepted('execute', program), unknown),
    ).toEqual({ ok: true, result: unknown });
    expect(
      ModelingExecuteResponseSchema.safeParse({ ...unknown, committed: false })
        .success,
    ).toBe(false);
    expect(
      ModelingExecuteResponseSchema.safeParse({
        ...unknown,
        verification: { tool: 'execute', view: 'operation' },
      }).success,
    ).toBe(false);
    expect(
      protocol.serializeResponse(
        accepted('execute', { ...program, intent: 'preview' }),
        unknown,
      ),
    ).toMatchObject({ ok: false, error: { code: 'invalid_response' } });
    const receipt = {
      status: 'ok',
      base,
      data: { view: 'operation', receipt: unknown },
    };
    expect(
      protocol.serializeResponse(
        accepted('inspect', { view: 'operation', ref: operation }, 'R'),
        receipt,
      ),
    ).toEqual({ ok: true, result: receipt });
  });

  it('requires an explicit null selection in state and rejects a legacy budget', () => {
    const request = accepted('get_state', {}, 'R');
    const data = {
      model: { kind: 'model', id: 'model-1' },
      mode: 'R',
      selection: null,
      target: null,
      goal: null,
      pending: [],
      guideVersion: 'guide-v1',
    };
    const result = { status: 'ok', base, data };
    expect(protocol.serializeResponse(request, result)).toEqual({
      ok: true,
      result,
    });
    expect(
      protocol.serializeResponse(request, {
        ...result,
        data: { ...data, selection: undefined },
      }),
    ).toMatchObject({
      ok: false,
      error: {
        code: 'invalid_response',
        issues: expect.arrayContaining([
          expect.objectContaining({ path: ['data', 'selection'] }),
        ]),
      },
    });
    expect(
      protocol.serializeResponse(request, {
        ...result,
        data: { ...data, budget: { outputTokens: 2_000 } },
      }),
    ).toMatchObject({
      ok: false,
      error: {
        code: 'invalid_response',
        issues: expect.arrayContaining([
          expect.objectContaining({ path: ['data', 'budget'] }),
        ]),
      },
    });
  });

  it('uses failed workbench status codes for provider capacity, not a budget reason', () => {
    const blocked = {
      kind: 'task.blocked',
      version: 1,
      taskId: operationId,
      turnId: operationId,
      sequence: 1,
      base,
      reason: 'failed',
    };
    for (const code of ['context_overflow', 'output_truncated']) {
      const event = { ...blocked, code };
      expect(ModelingWorkbenchEventSchema.parse(event)).toEqual(event);
    }
    expect(
      ModelingWorkbenchEventSchema.safeParse({ ...blocked, reason: 'budget' })
        .success,
    ).toBe(false);
  });

  it('distinguishes visible sources, an empty page, truncation and access denial', () => {
    const request = accepted(
      'inspect',
      { view: 'sources', ref: entity, limit: 1 },
      'R',
    );
    const empty = { status: 'ok', base, data: { view: 'sources', items: [] } };
    const visible = { ref: entity, field: 'paid', value: 840 };
    const truncated = {
      ...empty,
      data: { ...empty.data, items: [visible], nextCursor: 'next-page' },
    };
    const denied = { status: 'denied', reason: 'Reference is not visible' };
    for (const response of [empty, truncated, denied]) {
      expect(protocol.serializeResponse(request, response)).toEqual({
        ok: true,
        result: response,
      });
    }
    for (const items of [
      [visible, visible],
      [{ ...visible, privateFields: { author: 'hidden' } }],
    ]) {
      expect(
        protocol.serializeResponse(request, {
          ...truncated,
          data: { ...truncated.data, items },
        }),
      ).toMatchObject({ ok: false, error: { code: 'invalid_response' } });
    }
    expect(
      protocol.serializeResponse(request, {
        ...empty,
        data: { ...empty.data, view: 'outline' },
      }),
    ).toMatchObject({ ok: false, error: { code: 'invalid_response' } });
  });

  it('does not conflate a successful rehearsal read with a passed rehearsal', () => {
    const request = accepted(
      'rehearse',
      { base, ref: example, mode: 'replay' },
      'R',
    );
    const result = {
      status: 'ok',
      base,
      mode: 'replay',
      passed: false,
      compiledCount: 1,
      totalCount: 2,
      gaps: [],
      sources: [],
      data: { steps: [{ ref: example, passed: false }], blockingRef: example },
    };
    expect(protocol.serializeResponse(request, result)).toEqual({
      ok: true,
      result,
    });
    expect(
      protocol.serializeResponse(request, { ...result, passed: true }),
    ).toMatchObject({ ok: false, error: { code: 'invalid_response' } });
    const passed = {
      ...result,
      verificationStatus: 'passed',
      passed: true,
      totalCount: 1,
      data: { steps: [{ ref: example, passed: true }] },
    };
    expect(protocol.serializeResponse(request, passed).ok).toBe(true);
    for (const invalid of [
      { ...passed, verificationStatus: 'incomplete' },
      { ...passed, gaps: [{ code: 'missing', message: '缺少样本' }] },
      { ...passed, data: { steps: [] } },
      { ...passed, compiledCount: 0, totalCount: 0, data: { steps: [] } },
    ])
      expect(protocol.serializeResponse(request, invalid).ok).toBe(false);
    expect(
      protocol.serializeResponse(request, {
        ...result,
        base: { ...base, digest: 'b'.repeat(64) },
      }),
    ).toMatchObject({ ok: false, error: { code: 'invalid_response' } });
  });
});
