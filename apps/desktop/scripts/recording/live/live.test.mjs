import assert from 'node:assert/strict';
import test from 'node:test';
import { authorize } from './index.mjs';
import { summarize } from './receipt.mjs';
import { checkReview } from './review.mjs';

test('live runs require a single approved local attended scene', () => {
  const scene = 'draft-review';
  const env = { EVIDENCE_LIVE_SCENE: scene, EVIDENCE_LIVE_ATTENDED: '1' };
  authorize(scene, env);
  for (const override of [
    { CI: 'true' },
    { GITHUB_ACTIONS: '1' },
    { EVIDENCE_LIVE_SCENE: 'late-confirmation' },
    { EVIDENCE_LIVE_ATTENDED: '' },
  ])
    assert.throws(() => authorize(scene, { ...env, ...override }));
  assert.throws(() =>
    authorize('unknown', { ...env, EVIDENCE_LIVE_SCENE: 'unknown' }),
  );
});

function events(toolName) {
  const call = {
    kind: 'task.activity',
    phase: 'tool',
    activityId: 'a',
    callId: '1',
    toolName,
  };
  return [
    { kind: 'task.started', mode: 'R', base: { revision: 1 } },
    { ...call, status: 'started' },
    { ...call, status: 'failed' },
    {
      ...call,
      activityId: 'b',
      callId: undefined,
      toolName: 'inspect',
      status: 'completed',
    },
    {
      kind: 'task.finished',
      status: 'completed',
      saved: false,
      answer: 'done',
    },
  ].map((event) => ({ taskId: 't', turnId: 'r', ...event }));
}

test('failed writes and unknown calls remain disqualifying even if the source hash matches', () => {
  for (const name of ['execute', 'review', 'unknown'])
    assert.equal(summarize(events(name)).readOnly, false);
});
test('only current turn tool outcomes count and no response text is retained', () => {
  const prior = events('execute').map((e) => ({ ...e, turnId: 'prior' }));
  for (const name of ['inspect', 'read_guide', 'rehearse']) {
    const receipt = summarize([...prior, ...events(name)]);
    assert.equal(receipt.readOnly, true);
    assert.equal(receipt.failedReads, 1);
    assert.equal(receipt.successfulReads, 1);
    assert.ok(!JSON.stringify(receipt).includes('done'));
  }
});
test('reject orphan results, duplicate starts, truncated turns, hidden events and edit mode', () => {
  for (const mutate of [
    (m) => (m[2].callId = 'other'),
    (m) => m.splice(1, 0, m[1]),
    (m) => m.splice(3, 0, m[3]),
    (m) => m.splice(3, 0, m[1], m[2]),
    (m) => m.pop(),
    (m) => m.shift(),
    (m) => (m[3].kind = 'task.redacted'),
    (m) => (m[0].mode = 'W'),
  ]) {
    const input = events('inspect');
    mutate(input);
    assert.equal(summarize(input).readOnly, false);
  }
});
test('a claimed save needs one committed revision and passing read-back checks', () => {
  const input = events('execute');
  input[0].mode = 'W';
  input[2].status = 'completed';
  input.at(-1).saved = true;
  assert.equal(summarize(input).saved, false);
  const commit = {
    taskId: 't',
    turnId: 'r',
    kind: 'model.committed',
    base: { revision: 2 },
    checks: ['persistence.reread', 'model.strict'].map((code) => ({
      code,
      passed: true,
    })),
  };
  input.splice(-1, 0, commit);
  assert.equal(summarize(input).saved, true);
  delete input.at(-1).answer;
  assert.equal(summarize(input).saved, true);
  assert.equal(summarize(input).complete, false);
  commit.checks[0].passed = false;
  assert.equal(summarize(input).saved, false);
});
test('rehearsal must affect only the chosen pending assumption', () => {
  const item = {
    type: 'assumption',
    id: 'a',
    status: 'ai_assumed',
    alternatives: [{ businessEffect: '需要签收' }],
  };
  const before = { item, story: { amount: 4500 } };
  const after = { ...before, item: { ...item, status: 'user_confirmed' } };
  assert.equal(checkReview(before, after, 'a').id, 'a');
  assert.throws(() => checkReview(before, before, 'a'));
  assert.throws(() =>
    checkReview(before, { ...after, story: { amount: 4400 } }, 'a'),
  );
  assert.throws(() => checkReview(before, after, 'other'));
});
