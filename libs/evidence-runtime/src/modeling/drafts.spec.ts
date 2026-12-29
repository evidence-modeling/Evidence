import {
  ModelingExecuteResponseSchema,
  type ModelingDiagnostic,
  type ModelingRequest,
} from '@evidence/protocol/modeling';
import { expect, it } from 'vitest';
import { Drafts, type Draft } from './drafts.js';

type ExecuteArgs = Extract<ModelingRequest, { name: 'execute' }>['arguments'];
type Edits = Extract<ExecuteArgs, { editId: string }>['edits'];

const base = { revision: 1, digest: 'a'.repeat(64) };
const common = {
  operationId: 'c4c78fc2-9df9-44c2-8313-91d61f44ba12',
  base,
  intent: 'apply',
  description: '登记分工',
} as const;
const nextOperation = '2868bda0-1365-4a6c-afd1-7d447a724878';
const invalid: ModelingDiagnostic = {
  code: 'role.notFound',
  line: 2,
  column: 1,
  message: '未知角色。',
  path: ['role'],
};
const example = `const local = FindContext("课程")\nFindRole(local, "作者")`;

function begin(drafts: Drafts, args: ExecuteArgs, evidence = 'facts-1'): Draft {
  const result = drafts.begin(args, evidence);
  if (!result.ok) throw new Error(JSON.stringify(result.response));
  return result.draft;
}

function reject(drafts: Drafts, args: ExecuteArgs, evidence = 'facts-1') {
  const result = drafts.begin(args, evidence);
  if (result.ok) throw new Error('Expected the draft request to fail');
  return ModelingExecuteResponseSchema.parse(result.response);
}

function patch(draft: Draft, edits: Edits): ExecuteArgs {
  return {
    ...common,
    operationId: nextOperation,
    base: draft.base,
    editId: draft.editId,
    editVersion: draft.editVersion,
    edits,
  };
}

it('rolls back a whole patch when the second replacement overlaps at three exact positions', () => {
  const drafts = new Drafts(() => 0);
  const draft = begin(drafts, { ...common, program: '旧 aaaa' });
  expect(
    reject(
      drafts,
      patch(draft, [
        { find: '旧', replace: '新' },
        { find: 'aa', replace: 'b' },
      ]),
    ),
  ).toMatchObject({
    status: 'invalid',
    operationId: nextOperation,
    committed: false,
    editId: draft.editId,
    editVersion: 1,
    diagnostics: [
      { code: 'patch.matches', path: ['edits', 1, 'find'], matches: 3 },
    ],
  });
  expect(drafts.current(draft)).toBe(true);
  const fixed = begin(
    drafts,
    patch(draft, [
      { find: '旧 aaaa', replace: '临时 $&' },
      { find: '临时', replace: '最终' },
    ]),
  );
  expect(fixed).toMatchObject({
    editId: draft.editId,
    editVersion: 2,
    program: '最终 $&',
  });
  expect(drafts.current(draft)).toBe(false);
  expect(drafts.current(fixed)).toBe(true);
  expect(
    reject(drafts, patch(draft, [{ find: '旧', replace: '新' }])),
  ).toMatchObject({
    status: 'invalid',
    editVersion: 2,
    diagnostics: [{ code: 'patch.version' }],
  });
  expect(
    reject(drafts, patch(fixed, [{ find: '最终\u00a0', replace: '新' }])),
  ).toMatchObject({
    status: 'invalid',
    editVersion: 2,
    diagnostics: [{ code: 'patch.matches', matches: 0 }],
  });
});

it('bounds patch count and UTF-8 bytes, including intermediate replacement results', () => {
  const drafts = new Drafts(() => 0);
  const program = '汉'.repeat(21845) + 'a'; // Exactly 64 KiB.
  const draft = begin(drafts, { ...common, program });
  for (const edits of [
    [],
    Array.from({ length: 17 }, () => ({ find: 'x', replace: 'y' })),
  ]) {
    expect(reject(drafts, patch(draft, edits))).toMatchObject({
      status: 'invalid',
      editVersion: 1,
      diagnostics: [{ code: 'patch.count' }],
    });
  }
  expect(
    reject(drafts, patch(draft, [{ find: '', replace: 'y' }])),
  ).toMatchObject({
    status: 'invalid',
    editVersion: 1,
    diagnostics: [{ code: 'patch.find', matches: 0 }],
  });
  expect(
    reject(
      drafts,
      patch(draft, [
        { find: 'a', replace: '汉' },
        { find: '汉'.repeat(21846), replace: 'ok' },
      ]),
    ),
  ).toMatchObject({
    status: 'invalid',
    editVersion: 1,
    diagnostics: [{ code: 'limit.source', path: ['edits', 0, 'replace'] }],
  });
  expect(reject(drafts, { ...common, program: program + 'x' })).toMatchObject({
    status: 'denied',
  });
  const sixteen = Array.from({ length: 16 }, (_, index) => ({
    find: String.fromCharCode(97 + index),
    replace: String.fromCharCode(98 + index),
  }));
  expect(begin(drafts, patch(draft, sixteen)).program).toBe(
    program.slice(0, -1) + 'q',
  );
});

it('binds handles to their own task and exact base; edits renew a 30-minute idle deadline', () => {
  const ttl = 30 * 60 * 1000;
  let now = 0;
  const drafts = new Drafts(() => now);
  const draft = begin(drafts, { ...common, program: 'a' });
  const edits = [{ find: 'a', replace: 'b' }];
  expect(reject(new Drafts(() => now), patch(draft, edits))).toMatchObject({
    status: 'stale',
  });
  for (const changed of [
    { ...base, revision: 2 },
    { ...base, digest: 'b'.repeat(64) },
  ]) {
    expect(
      reject(drafts, { ...patch(draft, edits), base: changed }),
    ).toMatchObject({
      status: 'stale',
      base: changed,
    });
  }
  now = ttl - 1;
  const renewed = begin(drafts, patch(draft, edits));
  now += ttl - 1;
  expect(drafts.current(renewed)).toBe(true);
  now++;
  expect(drafts.current(renewed)).toBe(false);
  expect(
    reject(drafts, patch(renewed, [{ find: 'b', replace: 'c' }])),
  ).toMatchObject({ status: 'stale' });
  const replacement = begin(drafts, { ...common, program: 'c' });
  drafts.discard(replacement.editId);
  expect(drafts.current(replacement)).toBe(false);
});

it('rejects renamed and relocated repeats across request IDs and full-text submissions', () => {
  const drafts = new Drafts(() => 0);
  const first = begin(drafts, { ...common, program: example });
  drafts.failure(first, [invalid], 'invalid');
  const renamed = {
    ...common,
    operationId: nextOperation,
    program: `\nconst chosen = FindContext("课程")\n  FindRole(chosen,"作者")`,
  };
  const second = begin(drafts, renamed);
  drafts.failure(
    second,
    [{ ...invalid, line: 3, column: 3, message: '找不到目标。' }],
    'invalid',
  );
  drafts.discard(second.editId);
  expect(reject(drafts, renamed)).toMatchObject({
    status: 'denied',
    reason: expect.stringContaining('相同诊断'),
  });
  const refreshed = begin(drafts, renamed, 'facts-2');
  expect(
    drafts.failure(refreshed, [{ ...invalid, line: 3, column: 3 }], 'invalid'),
  ).toBe(false);
});

it('continues successive repairs that each resolve part of the diagnostic batch', () => {
  const drafts = new Drafts(() => 0);
  const names = ['作者', '编者', '审校', '校对'];
  const first = begin(drafts, {
    ...common,
    program: `const local = FindContext("课程")\n${names.map((name) => `FindRole(local, "${name}")`).join('\n')}`,
  });
  const issues = names.map((_, index) => ({ ...invalid, line: index + 2 }));
  let draft = first;
  for (const [index, name] of names.entries()) {
    expect(drafts.failure(draft, issues.slice(index), 'invalid')).toBe(false);
    draft = begin(
      drafts,
      patch(draft, [
        {
          find: `FindRole(local, "${name}")`,
          replace: `Role(local, "${name}", {kind:"party"})`,
        },
      ]),
    );
  }
  expect(draft.program).not.toContain('FindRole');
  expect(draft.editId).toBe(first.editId);
});

it('allows partial progress with unresolved diagnostics but stops a return to the same failures', () => {
  const drafts = new Drafts(() => 0);
  const alternate = { ...invalid, path: ['alternateRole'] };
  const first = begin(drafts, { ...common, program: example });
  expect(drafts.failure(first, [invalid, alternate], 'invalid')).toBe(false);
  const second = begin(drafts, { ...common, program: example });
  expect(drafts.failure(second, [invalid], 'invalid')).toBe(false);
  const third = begin(
    drafts,
    patch(second, [{ find: '课程', replace: '工作坊' }]),
  );
  expect(drafts.failure(third, [invalid], 'invalid')).toBe(false);
  const fourth = begin(drafts, { ...common, program: example });
  expect(drafts.failure(fourth, [alternate], 'invalid')).toBe(false);
  const repeated = begin(drafts, { ...common, program: example });
  expect(drafts.failure(repeated, [alternate, invalid], 'invalid')).toBe(true);
  expect(reject(drafts, { ...common, program: example })).toMatchObject({
    status: 'denied',
    reason: expect.stringContaining('相同诊断'),
  });
});

it('stops added copies of an unresolved diagnostic but accepts removing copies', () => {
  const drafts = new Drafts(() => 0);
  const program = 'FindParty("未登记")';
  const duplicate = `${program}\n${program}`;
  const missing: ModelingDiagnostic = {
    code: 'name.unknown',
    line: 1,
    column: 1,
  };
  const copies = [missing, { ...missing, line: 2 }];
  const first = begin(drafts, { ...common, program: duplicate });
  expect(drafts.failure(first, copies, 'invalid')).toBe(false);
  const reduced = begin(drafts, { ...common, program });
  expect(drafts.failure(reduced, [missing], 'invalid')).toBe(false);
  const changed = begin(drafts, {
    ...common,
    program: 'FindParty("另一方")',
  });
  expect(drafts.failure(changed, [missing], 'invalid')).toBe(false);
  const worsened = begin(drafts, {
    ...common,
    program: `${duplicate}\n${program}`,
  });
  expect(
    drafts.failure(worsened, [...copies, { ...missing, line: 3 }], 'invalid'),
  ).toBe(true);
});

it('detects an older fingerprint after a different failure in between, but accepts a new baseline', () => {
  const drafts = new Drafts(() => 0);
  const first = begin(drafts, { ...common, program: example });
  drafts.failure(first, [invalid], 'invalid');
  const second = begin(
    drafts,
    patch(first, [{ find: '作者', replace: '讲师' }]),
  );
  expect(drafts.failure(second, [invalid], 'invalid')).toBe(false);
  const third = begin(
    drafts,
    patch(second, [{ find: '讲师', replace: '作者' }]),
  );
  expect(drafts.failure(third, [invalid], 'invalid')).toBe(true);
  expect(reject(drafts, { ...common, program: example })).toMatchObject({
    status: 'denied',
    reason: expect.stringContaining('相同诊断'),
  });
  expect(
    begin(drafts, {
      ...common,
      base: { ...base, revision: 2 },
      program: example,
    }).base.revision,
  ).toBe(2);
});

it('keeps facts blocked even for full-text rewrites until trusted evidence changes', () => {
  const drafts = new Drafts(() => 0);
  const draft = begin(drafts, { ...common, program: example });
  drafts.failure(draft, [invalid], 'needs_facts');
  const edit = patch(draft, [{ find: '作者', replace: '讲师' }]);
  expect(reject(drafts, edit)).toMatchObject({
    status: 'needs_facts',
    editId: draft.editId,
    editVersion: draft.editVersion,
  });
  expect(
    reject(drafts, {
      ...common,
      operationId: nextOperation,
      program: 'Party("另一方")',
    }),
  ).toMatchObject({ status: 'needs_facts' });
  expect(
    reject(drafts, {
      ...common,
      base: { ...base, revision: 2 },
      program: example,
    }),
  ).toMatchObject({ status: 'denied' });
  const informed = begin(drafts, edit, 'facts-2');
  expect(informed.program).toContain('讲师');
  expect(drafts.current(draft)).toBe(false);
});

it('only consumes a manual supplement on an accepted replacement at the same baseline', () => {
  const drafts = new Drafts(() => 0);
  const draft = begin(drafts, { ...common, program: example });
  drafts.failure(draft, [invalid], 'needs_facts');
  drafts.supplement(base, 'facts-1', 'answer', '讲师');
  expect(
    reject(drafts, {
      ...common,
      base: { ...base, revision: 2 },
      program: example,
    }).status,
  ).toBe('denied');
  expect(reject(drafts, { ...common, program: 'x'.repeat(65537) }).status).toBe(
    'denied',
  );
  expect(drafts.repairTarget(base)?.userSupplement).toBe('讲师');
  const replacement = begin(drafts, {
    ...common,
    program: example.replace('作者', '讲师'),
  });
  expect(replacement.editId).not.toBe(draft.editId);
  drafts.failure(replacement, [invalid], 'needs_facts');
  expect(drafts.repairTarget(base)?.userSupplement).toBeUndefined();
  expect(reject(drafts, { ...common, program: example }).status).toBe(
    'needs_facts',
  );
});

it('does not let a late result for a replaced version poison the current draft', () => {
  const drafts = new Drafts(() => 0);
  const draft = begin(drafts, { ...common, program: example });
  const second = begin(
    drafts,
    patch(draft, [{ find: '作者', replace: '讲师' }]),
  );
  drafts.failure(draft, [invalid], 'needs_facts');
  expect(
    begin(drafts, patch(second, [{ find: '讲师', replace: '讲员' }])).program,
  ).toContain('讲员');
});
