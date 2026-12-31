import { timestamp } from '@evidence/model-core/testing';
import {
  createEmptyDomainModel,
  type AttributeAST,
  type EntityAST,
  type ParticipantAccess,
  type OperationStep,
  type Story,
} from '@evidence/schema';
import { xiqiao } from '../../../evidence-schema/tests/story-design/xiqiao.js';

const keys = [
  'content',
  'access',
  'checkout',
  'reader',
  'operator',
  'author',
  'buyer',
  'seller',
  'admin',
  'column',
  'article',
  'reading-right',
  'subscription',
  'bill',
  'transfer',
  'payment',
  'delivery-request',
  'delivery-receipt',
];

export function ref(key: string) {
  const index = keys.indexOf(key);
  if (index < 0) throw new Error(`Unknown Xiqiao resource: ${key}`);
  return `ad3a778b-10b2-47e3-8539-${String(index + 1).padStart(12, '0')}`;
}

const field = (
  name: string,
  valueType: AttributeAST['valueType'] = 'string',
): AttributeAST => ({
  name,
  label: name,
  meaning: name,
  valueType,
  required: true,
});
const id = field('id', 'id');
const amount = field('amount_minor', 'int');
const interval = [
  timestamp('start', 'started_at', '请求时间'),
  timestamp('deadline', 'expired_at', '请求截止'),
];
const confirmed = timestamp('occurrence', 'confirmed_at', '确认时间');

function isCreation(
  step: OperationStep,
): step is Extract<OperationStep, { operation: { action: 'create' } }> {
  return step.operation.action === 'create';
}

/** Bind the design's symbolic resource names, keeping story, scene and step identities. */
function linkedSources(): Story[] {
  const stories = structuredClone(xiqiao);
  // A request and its confirmation cannot have the same responsible party.
  // The buyer pays, the platform confirms receipt; the buyer requests access.
  const purchase = stories.find(({ id }) => id === 'purchase')!;
  const steps = purchase.scenes[0]!.steps;
  const paid = steps.find(({ id }) => id === 'paid');
  if (paid?.kind !== 'operation' || !isCreation(paid))
    throw new Error('Expected payment confirmation');
  steps.splice(steps.indexOf(paid), 0, {
    ...paid,
    id: 'pay',
    actorRef: 'reader',
    objectRef: 'transfer',
    activity: '小林按账单付款。',
  });
  paid.basedOn = ['pay'];
  const minutes: Record<string, number> = {
    subscribe: 0,
    bill: 1,
    pay: 2,
    paid: 3,
    request: 4,
    receipt: 6,
  };
  const domainRole = (role: string) => {
    if (role === 'platform') return ref('admin');
    if (role === 'reader') return ref('buyer');
    return ref(role);
  };
  for (const story of stories) {
    for (const [name, type] of Object.entries(story.inputs))
      story.inputs[name] = ref(type);
    const checkout = story.contextRef === 'subscription';
    if (story.contextRef)
      story.contextRef = ref(checkout ? 'checkout' : story.contextRef);
    if (story.rootEntityRef) story.rootEntityRef = ref(story.rootEntityRef);
    for (const scene of story.scenes) {
      for (const step of scene.steps) {
        if (step.kind !== 'operation') continue;
        step.objectRef = ref(step.objectRef);
        if (!checkout) {
          step.actorRef = domainRole(step.actorRef);
          if (step.deniedActorRefs)
            step.deniedActorRefs = step.deniedActorRefs.map(domainRole);
          if (isCreation(step) && step.id === 'grant') {
            step.values = { status: 'active' };
            step.asOf = '2026-08-10T09:05:00Z';
          }
          continue;
        }
        step.actorRef = ref(
          step.actorRef === 'reader' || step.id === 'request'
            ? 'buyer'
            : 'seller',
        );
        if (!isCreation(step)) continue;
        step.asOf = `2026-08-10T09:0${minutes[step.id]}:00Z`;
        if (step.id === 'request') {
          step.activity = '小林凭订阅和实收确认申请开通。';
          step.basedOn = ['subscribe', 'paid'];
        }
        if (step.id === 'bill' || step.id === 'request') {
          step.values = { ...step.values, expired_at: '2026-08-10T09:30:00Z' };
        }
      }
    }
  }
  return stories;
}

export function xiqiaoModel() {
  const model = createEmptyDomainModel({
    id: 'xiqiao',
    name: '溪桥课堂',
    entryContextRefs: ['content', 'access', 'checkout'].map(ref),
  });
  const named = (key: string, label: string) => ({
    type: 'entity' as const,
    id: ref(key),
    key,
    name: key,
    label,
  });
  const content = ref('content');
  const access = ref('access');
  const checkout = ref('checkout');
  const role = (key: string, label: string, contextRef: string): EntityAST => ({
    ...named(key, label),
    category: 'role',
    kind: 'party',
    contextRef,
  });
  const resource = (
    key: string,
    label: string,
    contextRef: string,
    owner: string,
    ...fields: AttributeAST[]
  ): EntityAST => ({
    ...named(key, label),
    category: 'participant',
    kind: 'thing',
    contextRef,
    access: [
      { operation: 'create', scope: 'global', roleRefs: [ref(owner)] },
      ...(key === 'column'
        ? ([
            { operation: 'update', scope: 'global', roleRefs: [ref(owner)] },
            { operation: 'list', scope: 'public' },
            { operation: 'read', scope: 'public' },
          ] satisfies ParticipantAccess[])
        : key === 'article'
          ? ([
              { operation: 'list', scope: 'public' },
              {
                operation: 'read',
                scope: 'authorized',
                roleRefs: [ref('buyer')],
                condition: 'target.trial',
              },
              {
                operation: 'read',
                scope: 'authorized',
                roleRefs: [ref('buyer')],
                entitlementTypeRef: ref('reading-right'),
                condition:
                  "entitlement.status == 'active' && entitlement.reader == actor",
              },
            ] satisfies ParticipantAccess[])
          : []),
    ],
    attributes: [id, ...fields],
  });
  const evidence = (
    key: string,
    label: string,
    kind: 'fulfillment_request' | 'fulfillment_confirmation',
    issuer: string,
    ...fields: AttributeAST[]
  ): Extract<EntityAST, { category: 'evidence' }> => ({
    ...named(key, label),
    category: 'evidence',
    kind,
    contextRef: checkout,
    responsibleRoleRef: ref(issuer),
    attributes: [
      id,
      ...(kind === 'fulfillment_request' ? interval : [confirmed]),
      ...fields,
    ],
  });
  model.entities = [
    {
      ...named('content', '内容'),
      category: 'context',
      kind: 'domain',
      rootRefs: [ref('column')],
    },
    {
      ...named('access', '权益'),
      category: 'context',
      kind: 'domain',
      rootRefs: [ref('reading-right')],
    },
    {
      ...named('checkout', '订阅'),
      category: 'context',
      kind: 'contract',
      rootRefs: [ref('subscription')],
    },
    {
      ...named('reader', '小林'),
      category: 'participant',
      kind: 'party',
      contextRef: content,
    },
    {
      ...named('operator', '运营方'),
      category: 'participant',
      kind: 'party',
      contextRef: access,
    },
    role('author', '作者', content),
    role('admin', '权益管理员', access),
    role('buyer', '读者', checkout),
    role('seller', '平台', checkout),
    resource(
      'column',
      '专栏',
      content,
      'author',
      field('status'),
      field('price_minor', 'int'),
    ),
    resource('article', '文章', content, 'author', {
      ...field('trial'),
      valueType: 'bool',
      required: false,
    }),
    resource(
      'reading-right',
      '阅读权益',
      access,
      'admin',
      field('status'),
      field('reader'),
      field('column'),
      field('payment'),
      field('request'),
    ),
    {
      ...named('subscription', '订阅协议'),
      category: 'evidence',
      kind: 'contract',
      contextRef: checkout,
      roleRefs: [ref('buyer'), ref('seller')],
      attributes: [
        id,
        timestamp('occurrence', 'signed_at', '订阅时间'),
        field('unit_price_minor', 'int'),
        field('reader'),
        field('column'),
      ],
    },
    evidence('bill', '账单', 'fulfillment_request', 'seller', amount),
    evidence('transfer', '付款', 'fulfillment_confirmation', 'buyer', amount),
    evidence(
      'payment',
      '实收确认',
      'fulfillment_confirmation',
      'seller',
      amount,
    ),
    evidence('delivery-request', '开通请求', 'fulfillment_request', 'buyer'),
    {
      ...evidence(
        'delivery-receipt',
        '开通回执',
        'fulfillment_confirmation',
        'seller',
        field('right'),
      ),
      delivery: {
        requestRef: ref('delivery-request'),
        resourceRef: ref('reading-right'),
        requestUse: 'request',
        resultUse: 'right',
      },
    },
  ];
  for (const [source, target, kind = 'references'] of [
    ['reader', 'buyer', 'plays_role'],
    ['operator', 'seller', 'plays_role'],
    ['article', 'column'],
    ['subscription', 'column'],
    ['subscription', 'reader'],
    ['bill', 'subscription'],
    ['transfer', 'bill'],
    ['payment', 'transfer'],
    ['delivery-request', 'subscription'],
    ['delivery-request', 'payment'],
    ['delivery-receipt', 'delivery-request'],
    ['delivery-receipt', 'reading-right'],
  ] as const) {
    model.relationships.push({
      type: 'relationship',
      id: `${source}.${target}`,
      label: `${source} → ${target}`,
      kind,
      sourceRef: ref(source),
      targetRef: ref(target),
    });
  }
  model.stories = linkedSources();
  return model;
}
