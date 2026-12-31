import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isPartyProposal,
  isQuantityProposal,
  matchesVisibleAnswer,
  matchesVisibleCommands,
  projectEvent,
} from './modeling-conversation.mjs';

test('quantity approval fails closed for a second changed field, wrong step, or claimed authorization', () => {
  const original = [
    { id: 'signed', sequence: 1, values: { id: 'agreement' } },
    {
      id: 'requested',
      sequence: 2,
      values: { quantity: 10, unit_price: 50 },
    },
  ];
  const story = {
    title: '采购付款',
    scenes: [{ id: 'main', title: '采购付款', steps: original }],
  };
  const steps = structuredClone(original);
  steps[1].values.quantity = 12;
  const proposal = {
    diff: [
      {
        kind: 'updated',
        field: 'steps',
        ref: { kind: 'story' },
        before: original,
        after: steps,
      },
    ],
  };
  assert.equal(isQuantityProposal(proposal, story), true);
  for (const alter of [
    (p) => (p.diff[0].after[1].values.unit_price = 60),
    (p) => (p.diff[0].after[0].values.id = 'another-agreement'),
    (p) => (p.diff[0].before[1].id = 'other-step'),
    (p) => p.diff.push({ kind: 'removed', field: 'relationship' }),
    (p) => (p.facts = ['Confirm a business authorization']),
  ]) {
    const candidate = structuredClone(proposal);
    alter(candidate);
    assert.equal(isQuantityProposal(candidate, story), false);
  }
});

test('a party proposal cannot replace existing roots or substitute a second relationship', () => {
  const buyer = '49eed369-c00a-5d32-a50b-e138642ff58b';
  const newParty = 'aff208af-3f58-5cc1-8fa6-56c6ab47c338';
  const fixture = {
    files: new Map([
      [
        'entities/context-domain--organization.json',
        { value: { rootRefs: [buyer] } },
      ],
      ['entities/participant-party--buyer.json', { value: { id: buyer } }],
    ]),
  };
  const proposal = {
    diff: [
      {
        kind: 'added',
        field: 'entity',
        ref: { kind: 'entity' },
        after: { label: '青禾物流', category: 'participant', kind: 'party' },
      },
      {
        kind: 'updated',
        field: 'rootRefs',
        ref: { kind: 'context' },
        before: [buyer],
        after: [buyer, newParty],
      },
    ],
  };
  assert.equal(isPartyProposal(proposal, fixture), true);
  for (const alter of [
    (p) => (p.diff[1].after = [newParty]),
    (p) => (p.diff[1].after = [buyer, buyer]),
    (p) => p.diff.push({ kind: 'added', field: 'relationship' }),
  ]) {
    const candidate = structuredClone(proposal);
    alter(candidate);
    assert.equal(isPartyProposal(candidate, fixture), false);
  }
});

test('the event receipt preserves the failure stage but never serializes raw evidence or answer text', () => {
  const value = 'do-not-persist-this-value';
  const reason = projectEvent({
    kind: 'task.blocked',
    reason: 'failed',
    code: 'read_failed',
    diagnostics: [{ code: value, line: 3, column: 4, message: value }],
    questions: [value],
    candidates: [value],
    operationRef: { id: value },
  });
  const activity = projectEvent({
    kind: 'task.activity',
    phase: 'tool',
    status: 'failed',
    toolName: 'inspect',
    view: 'sources',
    outcome: 'denied',
    detail: value,
    category: 'read',
    items: [{ category: 'read', label: value, detail: value }],
  });
  const duplicate = projectEvent({
    kind: 'task.activity',
    phase: 'tool',
    status: 'completed',
    toolName: 'execute',
    view: 'preview',
    outcome: 'duplicate_write',
    detail: value,
    category: 'check',
  });
  const records = [
    reason,
    activity,
    duplicate,
    projectEvent({
      kind: 'model.committed',
      changes: [],
      storyChanges: { stories: 1, operations: 2, detail: value },
      checks: [],
    }),
    projectEvent({
      kind: 'source.resolved',
      sources: [
        {
          field: 'values.quantity',
          value,
          title: value,
          ref: { id: value },
          jump: true,
        },
      ],
    }),
    projectEvent({
      kind: 'task.finished',
      status: 'completed',
      saved: false,
      verified: false,
      answer: value,
      citationMarks: [{ end: value.length, sources: [1] }],
      unresolved: [value],
    }),
    projectEvent({ kind: 'assistant.draft', text: value }),
  ];
  assert.equal(reason.code, 'read_failed');
  assert.equal(reason.canVerify, true);
  assert.equal(activity.tool, 'inspect');
  assert.equal(activity.view, 'sources');
  assert.equal(activity.outcome, 'denied');
  assert.equal(activity.itemCount, 1);
  assert.equal(activity.category, 'read');
  assert.equal(duplicate.status, 'completed');
  assert.equal(duplicate.outcome, 'duplicate_write');
  assert.deepEqual(records[3].storyChanges, { stories: 1, operations: 2 });
  const report = JSON.stringify(records);
  assert.ok(!report.includes(value));
  assert.ok(!report.includes('citationMarks'));
});

test('keep known source diagnostics without releasing program text or user-derived codes', () => {
  const secret = 'Story("private", {})';
  const result = projectEvent({
    kind: 'task.blocked',
    reason: 'invalid',
    diagnostics: [
      'story.binding',
      'story.entitlement',
      'story.scene',
      'rehearsal.role.forbidden',
      'rehearsal.entitlement_policy_missing',
      'type.story',
      'story.private',
      secret,
    ].map((code) => ({
      code,
      line: 52,
      column: 1,
      message: secret,
      source: secret,
    })),
  });
  assert.deepEqual(
    result.diagnostics.map((d) => d.code),
    [
      'story.binding',
      'story.entitlement',
      'story.scene',
      'rehearsal.role.forbidden',
      'rehearsal.entitlement_policy_missing',
      'type.story',
      'unlisted',
      'unlisted',
    ],
  );
  assert.equal(result.diagnostics[0].line, 52);
  assert(!JSON.stringify(result).includes('private'));
});

test('capacity pauses remain distinguishable in sanitized task receipts', () => {
  for (const code of [
    'context_overflow',
    'output_truncated',
    'limit.statements',
    'limit.operations',
  ]) {
    const receipt = projectEvent({
      kind: 'task.blocked',
      reason: 'failed',
      code,
    });
    assert.equal(receipt.reason, 'failed');
    assert.equal(receipt.code, code);
  }
});

test('the recorded answer requires exact citation numbers at verified UTF-16 positions', () => {
  const finished = {
    answer: '🧾确认金额 500 元，单价 50 元，见单号 [7]。',
    citationMarks: [
      { end: '🧾确认金额 500 元'.length, sources: [2, 1] },
      { end: '🧾确认金额 500 元，单价 50 元'.length, sources: [1] },
    ],
  };
  const rendered = '🧾确认金额 500 元[2][1]，单价 50 元[1]，见单号 [7]。';
  assert.equal(matchesVisibleAnswer(rendered, finished), true);
  for (const incorrect of [
    finished.answer,
    rendered.replace('[2][1]', '[1][2]'),
    rendered.replace('500 元[2][1]', '500[2][1] 元'),
    rendered.replace('[7]', '[8]'),
  ]) {
    assert.equal(matchesVisibleAnswer(incorrect, finished), false);
  }
});

test('the recorded plan requires every individual command across grouped categories', () => {
  const items = [
    { label: '查阅依据' },
    { label: '登记授权', detail: '甲方' },
    { label: '新增业务对象', detail: '合同' },
    { label: '登记授权', detail: '甲方' },
  ];
  const rendered = [
    '新增业务对象 · 合同',
    '查阅依据',
    '登记授权 · 甲方',
    '登记授权 · 甲方',
  ];
  assert.equal(matchesVisibleCommands(rendered, items), true);
  assert.equal(matchesVisibleCommands(rendered.slice(0, -1), items), false);
  assert.equal(
    matchesVisibleCommands(
      [...rendered.slice(0, -1), '登记授权 · 乙方'],
      items,
    ),
    false,
  );
});
