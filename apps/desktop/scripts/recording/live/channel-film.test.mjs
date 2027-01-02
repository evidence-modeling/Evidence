import assert from 'node:assert/strict';
import test from 'node:test';
import { channel, cues } from './channel-film.mjs';

const subscription = {
  type: 'story',
  inputs: {},
  scenes: [
    {
      id: 'root',
      title: '订阅',
      steps: [
        {
          kind: 'reference',
          id: 'root',
          storyRef: 'subscribe-core',
          bindings: {},
        },
      ],
    },
  ],
};
const before = {
  third: {
    ...subscription,
    id: 'journey-subscribe-third-party',
    title: '第三方代付订阅',
    composition: { rootStoryRef: 'subscribe-core' },
  },
  prepaid: {
    ...subscription,
    id: 'journey-subscribe-prepaid',
    title: '预付账户订阅',
    composition: { rootStoryRef: 'subscribe-core' },
  },
  core: {
    id: 'subscribe-core',
    type: 'story',
    title: '订阅',
    inputs: {},
    contextRef: 'origin',
    scenes: [
      {
        id: 'main',
        title: '出账',
        steps: [
          {
            id: 'bill-1',
            actorRef: 'publisher',
            activity: '出账',
            kind: 'operation',
            operation: { action: 'create' },
            objectRef: 'bill',
            values: { id: 'bill' },
          },
        ],
      },
    ],
  },
  bill: { id: 'bill', category: 'evidence', kind: 'fulfillment_request' },
  proof: { id: 'proof', key: 'role.payment-proof' },
  rule: { id: 'rule', type: 'rule', condition: 'same bill' },
};
const after = {
  ...before,
  new: {
    ...subscription,
    id: 'another-id',
    title: '云桥',
    composition: {
      rootStoryRef: 'subscribe-core',
      roleBindings: [
        {
          slotStepRef: 'subscribe-core#payment-proof-slot',
          providerStoryId: 'provider',
          returnStepId: 'receipt',
          inputBindings: {},
        },
      ],
    },
  },
  provider: {
    id: 'provider',
    type: 'story',
    title: '渠道代付',
    inputs: {},
    contextRef: 'other',
    scenes: [
      {
        id: 'main',
        title: '代付',
        steps: ['mandate', 'order', 'receipt'].map((id, i) => ({
          id,
          sequence: i + 1,
          kind: 'operation',
          operation: { action: 'create' },
          objectRef: id,
          actorRef: 'actor',
          activity: '登记',
          basedOn: i ? [i === 1 ? 'mandate' : 'order'] : [],
          values: { bill_id: 'bill', paid_minor: 3900 },
        })),
      },
    ],
  },
  actor: { id: 'actor', label: '渠道' },
  mandate: {
    id: 'mandate',
    category: 'evidence',
    kind: 'contract',
    label: '委托',
  },
  order: {
    id: 'order',
    category: 'evidence',
    kind: 'fulfillment_request',
    label: '指令',
  },
  receipt: {
    id: 'receipt',
    category: 'evidence',
    kind: 'fulfillment_confirmation',
    label: '回执',
  },
  binding: { kind: 'plays_role', sourceRef: 'receipt', targetRef: 'proof' },
};
test('read generated identifiers from the saved provider and require the original payment role and bill', () => {
  assert.equal(
    channel(before, after).proofRef,
    'subscribe-core/@payment-proof-slot/provider#receipt',
  );
  const aliased = structuredClone(after);
  aliased.new.composition.roleBindings[0].alias = 'yunqiao';
  assert.equal(
    channel(before, aliased).proofRef,
    'subscribe-core/@yunqiao/provider#receipt',
  );
  for (const mutate of [
    (x) => delete x.third,
    (x) =>
      (x.new.composition.roleBindings[0].slotStepRef = 'subscribe-core#bill-1'),
    (x) => (x.rule.condition = 'same amount'),
    (x) => (x.provider.contextRef = 'origin'),
    (x) =>
      (x.provider.scenes[0].steps[2].operation = {
        action: 'read',
        cardinality: 'one',
      }),
    (x) => (x.receipt.category = 'participant'),
    (x) => (x.provider.scenes[0].steps[2].values.bill_id = 'other'),
    (x) => (x.provider.scenes[0].steps[2].values.paid_minor = 3800),
    (x) => (x.binding.targetRef = 'another-role'),
  ]) {
    const invalid = structuredClone(after);
    mutate(invalid);
    assert.throws(() => channel(before, invalid));
  }
});
test('record a ninety-second bilingual film with unique shot names', () => {
  assert.equal(
    cues.reduce((sum, c) => sum + c.seconds, 0),
    90,
  );
  assert.equal(new Set(cues.map((c) => c.id)).size, cues.length);
  for (const cue of cues) assert.equal(cue.zh.length, cue.en.length);
});
