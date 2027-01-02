import { expect, it } from 'vitest';
import { buildDelivery } from '@evidence/api';
import { strictValidateDomainModel } from '@evidence/model-core';
import { createModelSession } from '@evidence/model-session';
import {
  createEmptyDomainModel,
  type DomainModelDocument,
  type OperationStep,
  type Story,
} from '@evidence/schema';
import {
  buildAcceptancePlan,
  validateAcceptancePlan,
} from './acceptancePlan.js';
import { projectAcceptanceTests } from './projectSuite.js';

const start = '2026-06-01T09:00:00Z';
const due = '2026-06-08T09:00:00Z';
const late = '2026-06-08T09:00:01Z';
const settlement = '2026-06-09T09:00:00Z';
const field = (name: string, label: string, valueType: 'int' | 'string') => ({
  name,
  label,
  meaning: label,
  valueType,
  required: true,
});
const price = field('unit_price_minor', '商品单价（分）', 'int');
const quantity = field('quantity', '订购数量', 'int');

function tradeModel(trade: 'purchase' | 'rental') {
  const purchase = trade === 'purchase';
  const subject = purchase ? 'thing.product' : 'thing.equipment';
  const context = `context.${trade}`;
  const agreement = `contract.${trade}`;
  const obligation = purchase ? 'delivery' : 'return';
  const action = purchase ? '交货' : '归还设备';
  const session = createModelSession({
    document: createEmptyDomainModel({ id: trade }),
  });
  session.dispatch({
    operator: 'grow_domain',
    input: {
      context: {
        key: 'context.inventory',
        label: purchase ? '商品目录' : '设备台账',
      },
      participants: [
        {
          key: subject,
          label: purchase ? '商品' : '设备',
          kind: 'thing',
          attributes: [field('status', '可用状态', 'string')],
        },
        { key: 'party.customer', kind: 'party', label: '客户' },
        { key: 'party.supplier', kind: 'party', label: '供应商' },
      ],
      roles: [{ key: 'role.manager', label: '库存管理员' }],
      rules: purchase
        ? []
        : [
            {
              type: 'rule',
              kind: 'precondition',
              id: 'rule.available',
              label: '不得重复出租',
              description: '仅空闲设备可以出租。',
              trigger: { event: 'before_write', subjectRef: subject },
              bindings: {},
              expression:
                "next.status != 'rented' || previous.status == 'available'",
              resultType: 'bool',
            },
          ],
    },
  });
  session.dispatch({
    operator: 'upsert_entities',
    input: {
      entities: [
        {
          ref: subject,
          access: [
            ...(['create', 'update', 'replace', 'delete'] as const).map(
              (operation) => ({
                operation,
                scope: 'global' as const,
                roleRefs: ['role.manager'],
              }),
            ),
            {
              operation: 'read',
              scope: 'authorized',
              roleRefs: ['role.manager'],
            },
          ],
        },
      ],
    },
  });
  session.dispatch({
    operator: 'grow_contract',
    input: {
      manifest: {
        name: purchase ? '商品采购' : '设备租赁',
        entryContextRefs: [
          'context.inventory',
          context,
          ...(purchase ? ['context.sourcing'] : []),
        ],
      },
      ...(purchase && {
        preContract: {
          key: 'context.sourcing',
          label: '采购询报价',
          roles: [
            {
              key: 'role.inquirer',
              label: '询价方',
              playedBy: 'party.customer',
            },
            { key: 'role.quoter', label: '报价方', playedBy: 'party.supplier' },
          ],
          evidences: [
            {
              key: 'rfp.inquiry',
              label: '询价单',
              kind: 'rfp' as const,
              responsibleRoleRef: 'role.inquirer',
              attributes: [quantity],
            },
            {
              key: 'proposal.quote',
              label: '报价单',
              kind: 'proposal' as const,
              responsibleRoleRef: 'role.quoter',
              attributes: [price],
              tracesTo: [{ targetRef: 'rfp.inquiry' }],
            },
            {
              key: 'rfp.revised',
              label: '追加数量询价单',
              kind: 'rfp' as const,
              responsibleRoleRef: 'role.inquirer',
              attributes: [quantity],
              tracesTo: [{ targetRef: 'proposal.quote' }],
            },
            {
              key: 'proposal.revised',
              label: '批量报价单',
              kind: 'proposal' as const,
              responsibleRoleRef: 'role.quoter',
              attributes: [price],
              tracesTo: [{ targetRef: 'rfp.revised' }],
            },
          ],
        },
      }),
      contracts: [
        {
          key: context,
          label: purchase ? '商品采购' : '设备租赁',
          roles: [
            {
              key: 'role.customer',
              label: purchase ? '采购方' : '承租方',
              playedBy: 'party.customer',
            },
            {
              key: 'role.supplier',
              label: purchase ? '供货方' : '出租方',
              playedBy: 'party.supplier',
            },
          ],
          subjectMatter: { mode: 'reuse', ref: subject },
          contractEvidence: {
            key: agreement,
            label: purchase ? '采购合同' : '租约',
            attributes: purchase ? [quantity, price] : [],
          },
          ...(purchase && { signedFromProposalRef: 'proposal.revised' }),
        },
      ],
    },
  });
  const claimant = purchase ? 'role.customer' : 'role.supplier';
  const debtor = purchase ? 'role.supplier' : 'role.customer';
  const request = `request.${obligation}`;
  const confirmation = `confirmation.${obligation}`;
  const { document } = session.dispatch({
    operator: 'grow_fulfillment',
    input: {
      contractContextRef: context,
      fulfillmentPairs: [
        {
          request: {
            key: request,
            label: `${action}请求`,
            responsibleRoleRef: claimant,
            deadlineMeaning: `约定${action}截止时间`,
          },
          result: {
            kind: 'confirmation',
            key: confirmation,
            label: `${action}确认`,
            responsibleRoleRef: debtor,
          },
        },
      ],
      breachOutcomes: [
        {
          requestRef: request,
          breachRule: {
            id: `rule.late-${obligation}`,
            label: `逾期未${action}`,
            description: `截止时未${action}构成违约。`,
            trigger: { event: 'on_deadline', subjectRef: request },
            bindings: {
              asOf: { type: 'timestamp' },
              request: { ref: request },
              confirmations: { ref: confirmation, cardinality: 'many' },
            },
            expression:
              'asOf > request.expired_at && !confirmations.exists(c, c.confirmed_at <= request.expired_at)',
          },
          outcome: {
            kind: 'remedy_pair',
            remedyRequest: {
              key: 'request.penalty',
              label: '补偿请求',
              responsibleRoleRef: claimant,
              deadlineMeaning: '次日上午九时结清',
              attributes: [field('amount_minor', '逾期补偿（分）', 'int')],
            },
            remedyConfirmation: {
              key: 'confirmation.penalty',
              label: purchase ? '赔付确认' : '归还设备并结清补偿',
              responsibleRoleRef: debtor,
              attributes: [field('paid_minor', '实际支付（分）', 'int')],
            },
            completionRule: {
              id: 'rule.penalty-paid',
              label: '补偿已付清',
              description: '按时足额支付补偿。',
              expression:
                'confirmations.exists(c, c.confirmed_at >= request.started_at && c.confirmed_at <= request.expired_at && c.paid_minor == request.amount_minor)',
            },
          },
        },
      ],
    },
  });
  const model = structuredClone(document);
  const ids = new Map(model.entities.map(({ key, id }) => [key, id]));
  const ref = (key: string) => ids.get(key)!;
  const evidence = (
    id: string,
    activity: string,
    role: string,
    evidenceKey: string,
    asOf: string,
    details: Pick<
      Extract<OperationStep, { operation: { action: 'create' } }>,
      'values' | 'uses' | 'basedOn'
    >,
  ) => ({
    kind: 'operation' as const,
    operation: { action: 'create' } as const,
    id,
    activity,
    actorRef: ref(role),
    objectRef: ref(evidenceKey),
    asOf,
    ...details,
  });
  const inventory = {
    type: 'story' as const,
    contextRef: ref('context.inventory'),
    rootEntityRef: ref(subject),
  };
  const asset = { actorRef: ref('role.manager'), objectRef: ref(subject) };
  const register: Story = {
    ...inventory,
    id: 'register',
    title: purchase ? '商品上架' : '设备入库',
    inputs: {},
    scenes: [
      {
        id: 'main',
        title: purchase ? '商品上架' : '设备入库',
        steps: [
          {
            ...asset,
            kind: 'operation',
            operation: { action: 'create' },
            id: 'item',
            activity: '登记',
            values: { status: 'available' },
          },
        ],
      },
    ],
  };
  const contract = {
    type: 'story' as const,
    contextRef: ref(context),
  };
  const direct: Story = {
    ...contract,
    id: 'direct',
    title: '直接签约',
    inputs: { item: ref(subject) },
    scenes: [
      {
        id: 'main',
        title: '直接签约',
        steps: [
          evidence('sign', '签署合同', 'role.customer', agreement, start, {
            uses: { item: 'input.item' },
            values: purchase ? { quantity: 4, unit_price_minor: 1500 } : {},
          }),
        ],
      },
    ],
  };
  const demand: Story = {
    ...contract,
    id: 'demand',
    title: `要求${action}`,
    inputs: { agreement: ref(agreement) },
    scenes: [
      {
        id: 'main',
        title: `要求${action}`,
        steps: [
          evidence('request', `要求${action}`, claimant, request, start, {
            basedOn: ['input.agreement'],
            values: { expired_at: due },
          }),
        ],
      },
    ],
  };
  const inspect = {
    kind: 'operation' as const,
    operation: { action: 'read', cardinality: 'one' } as const,
    id: 'inspect',
    activity: '核实履约状态',
    actorRef: ref(claimant),
    scope: 'authorized' as const,
    objectRef: ref(request),
    targetRef: 'input.obligation',
  };
  const fulfill: Story = {
    ...contract,
    id: 'fulfill',
    title: `按期${action}`,
    inputs: { obligation: ref(request) },
    scenes: [
      {
        id: 'main',
        title: `按期${action}`,
        steps: [
          evidence('confirm', action, debtor, confirmation, due, {
            basedOn: ['input.obligation'],
          }),
          { ...inspect, asOf: due, expect: { requestState: 'completed' } },
        ],
      },
    ],
  };
  const remedy: Story = {
    ...contract,
    id: 'remedy',
    title: '追索逾期补偿',
    inputs: { obligation: ref(request) },
    scenes: [
      {
        id: 'main',
        title: '追索逾期补偿',
        steps: [
          { ...inspect, asOf: due, expect: { requestState: 'open' } },
          {
            ...inspect,
            id: 'overdue',
            asOf: late,
            expect: { requestState: 'breached' },
          },
          evidence('claim', '追索补偿', claimant, 'request.penalty', late, {
            basedOn: ['input.obligation'],
            values: { expired_at: settlement, amount_minor: 3000 },
          }),
          evidence(
            'settle',
            purchase ? '支付补偿' : '归还设备并支付补偿',
            debtor,
            'confirmation.penalty',
            settlement,
            { basedOn: ['claim'], values: { paid_minor: 3000 } },
          ),
          {
            ...inspect,
            id: 'receipt',
            activity: '核实补偿结清',
            objectRef: ref('request.penalty'),
            targetRef: 'claim',
            asOf: settlement,
            expect: { requestState: 'completed' },
          },
        ],
      },
    ],
  };
  model.stories.push(register);
  model.stories.push(direct, demand, fulfill, remedy);
  return {
    model,
    inventory,
    asset,
    ref,
    evidence,
    register,
    direct,
    demand,
    fulfill,
    remedy,
  };
}

const scene = (
  story: Story,
  bindings: Record<string, string> = {},
): Story['scenes'][number] => ({
  id: story.id,
  title: story.title,
  steps: [{ kind: 'reference', id: story.id, storyRef: story.id, bindings }],
});

function compileTrade(model: DomainModelDocument) {
  const delivery = buildDelivery(model);
  return (id: string) => {
    const projection = projectAcceptanceTests(
      model,
      delivery.routes,
      id,
      delivery.openapi,
      { delivery },
    );
    validateAcceptancePlan(buildAcceptancePlan(model, projection));
    expect(projection.incompleteStories).toEqual([]);
    return projection.flows
      .find((flow) => flow.id === id)!
      .steps.filter((step) => !step.provenance?.purpose);
  };
}

function purchaseModel(signer = 'role.inquirer', basis = 'offer') {
  const { model, ref, evidence, register, direct, demand, fulfill, remedy } =
    tradeModel('purchase');
  const sourcing = {
    type: 'story',
    contextRef: ref('context.sourcing'),
    id: 'sourcing',
    title: '询价报价',
    inputs: { item: ref('thing.product') },
    scenes: [
      {
        id: 'main',
        title: '询价报价',
        steps: [
          evidence('ask', '询价', 'role.inquirer', 'rfp.inquiry', start, {
            uses: { item: 'input.item' },
            values: { expired_at: due, quantity: 1 },
          }),
          evidence(
            'initial',
            '单件报价',
            'role.quoter',
            'proposal.quote',
            start,
            {
              basedOn: ['ask'],
              values: { expired_at: due, unit_price_minor: 1500 },
            },
          ),
          evidence(
            'revise',
            '追加询价',
            'role.inquirer',
            'rfp.revised',
            start,
            {
              basedOn: ['initial'],
              values: { expired_at: due, quantity: 4 },
            },
          ),
          evidence(
            'offer',
            '批量报价',
            'role.quoter',
            'proposal.revised',
            start,
            {
              basedOn: ['revise'],
              values: { expired_at: due, unit_price_minor: 1200 },
            },
          ),
        ],
      },
    ],
  } satisfies Story;
  const accept: Story = {
    type: 'story',
    contextRef: ref('context.purchase'),
    id: 'accept',
    title: '接受报价',
    inputs: {
      quote: sourcing.scenes[0]!.steps.find(({ id }) => id === basis)!
        .objectRef,
    },
    scenes: [
      {
        id: 'main',
        title: '接受报价',
        steps: [
          evidence('sign', '按报价签署', signer, 'contract.purchase', start, {
            basedOn: ['input.quote'],
            values: { quantity: 4, unit_price_minor: 1200 },
          }),
        ],
      },
    ],
  };
  model.stories.push(sourcing, accept);
  const item = { item: 'register#item' };
  const obligation = { obligation: 'demand#request' };
  model.stories.push(
    {
      type: 'story',
      id: 'quoted-order',
      title: '询价后签约并按期交货',
      provenance: 'simulation',
      inputs: {},
      scenes: [
        scene(register),
        scene(sourcing, item),
        scene(accept, { quote: `sourcing#${basis}` }),
        scene(demand, { agreement: 'accept#sign' }),
        scene(fulfill, obligation),
      ],
    },
    {
      type: 'story',
      id: 'direct-order',
      title: '直接采购后供货方违约赔付',
      provenance: 'simulation',
      inputs: {},
      scenes: [
        scene(register),
        scene(direct, item),
        scene(demand, { agreement: 'direct#sign' }),
        scene(remedy, obligation),
      ],
    },
  );
  return { model, ref };
}

it.each([
  ['不能把询价单当作报价签约', 'role.inquirer', 'ask'],
  ['追加询价后不能按首轮报价签约', 'role.inquirer', 'initial'],
  ['报价方不能接受自己的报价', 'role.quoter', 'offer'],
])('商品采购：%s', (_, signer, basis) => {
  const { model } = purchaseModel(signer, basis);
  expect(strictValidateDomainModel(model).issues).toContainEqual(
    expect.objectContaining({
      objectId: 'accept',
      code: 'story.reference',
      path: expect.stringMatching(/\.actorRef$/),
    }),
  );
});

it('商品采购：接受有效报价和直接签约走不同入口，履约与违约追索都绑定本单', () => {
  const { model, ref } = purchaseModel();
  const compile = compileTrade(model);
  const quoted = compile('quoted-order');
  const [product, inquiry, initial, revised, quote, signed, delivery] =
    quoted.filter(({ route }) => route.method === 'POST');
  expect(inquiry!.route.purpose).toBe('open');
  expect(inquiry!.factBindings).toEqual({ item: product!.ref });
  expect(quote!.route.purpose).toBe('propose');
  expect(initial!.dependencies).toContain(inquiry!.ref);
  expect(revised!.dependencies).toContain(initial!.ref);
  expect(quote!.dependencies).toContain(revised!.ref);
  expect(initial!.inputs.unit_price_minor).toBe(1500);
  expect(quote!.inputs.unit_price_minor).toBe(1200);
  expect(signed!.route.channelBasisRef).toBe(quote!.route.entityRef);
  expect(signed!.dependencies).toContain(quote!.ref);
  expect(
    Object.values(signed!.parameters).some(
      (key) => quote!.captures[key] === '$.id',
    ),
  ).toBe(true);
  expect(signed!.actingRoleRef).toBe(ref('role.inquirer'));
  expect(signed!.inputs).toMatchObject({
    quantity: revised!.inputs.quantity,
    unit_price_minor: quote!.inputs.unit_price_minor,
  });
  expect(delivery!.dependencies).toContain(signed!.ref);
  expect(quoted.at(-1)!.assertions['$["requestState"]']).toBe('completed');
  const fixed = compile('direct-order');
  const writes = fixed.filter(({ route }) => route.method === 'POST');
  expect(writes.map((step) => step.route.purpose)).toEqual([
    'create',
    'sign',
    'request',
    'compensate',
    'confirm',
  ]);
  expect(writes[1]!.route.channelBasisRef).toBeUndefined();
  expect(writes[1]!.route.path).not.toBe(signed!.route.path);
  expect(writes[1]!.actingRoleRef).toBe(ref('role.customer'));
  expect(writes[1]!.route.entityRef).toBe(signed!.route.entityRef);
  expect(writes[1]!.inputs).toMatchObject({
    quantity: 4,
    unit_price_minor: 1500,
  });
  const breached = fixed.find(
    (s) => s.assertions['$["requestState"]'] === 'breached',
  )!;
  expect(breached.route.entityKey).toBe('request.delivery');
  expect(breached.assertions['$["id"]']).toBe(writes[2]!.generatedId);
  expect(writes[3]!.dependencies).toContain(breached.ref);
  expect(fixed.at(-1)!.assertions['$["requestState"]']).toBe('completed');
});

it('设备租赁：占用后不可再出租，按时归还或逾期归还并补偿后重新可租', () => {
  const {
    model,
    ref,
    register,
    direct,
    demand,
    fulfill,
    remedy,
    inventory,
    asset,
  } = tradeModel('rental');
  const rent: Story = {
    ...inventory,
    id: 'rent',
    title: '交付设备',
    inputs: { item: asset.objectRef, lease: ref('contract.rental') },
    scenes: [
      {
        id: 'main',
        title: '交付设备',
        steps: [
          {
            ...asset,
            id: 'out',
            kind: 'operation',
            operation: { action: 'update', mode: 'partial' },
            activity: '出租',
            targetRef: 'input.item',
            uses: { lease: 'input.lease' },
            values: { status: 'rented' },
          },
          {
            ...asset,
            id: 'again',
            kind: 'operation',
            operation: { action: 'update', mode: 'partial' },
            activity: '拒绝重复出租',
            targetRef: 'input.item',
            values: { status: 'rented' },
            expect: { '$.status': 409, '$.failedRuleRef': 'rule.available' },
          },
          {
            ...asset,
            id: 'check',
            kind: 'operation',
            operation: { action: 'read', cardinality: 'one' },
            activity: '核实占用',
            targetRef: 'input.item',
            scope: 'authorized',
            expect: { status: 'rented' },
          },
        ],
      },
    ],
  };
  model.stories.push(rent);
  for (const close of [fulfill, remedy]) {
    const overdue = close === remedy;
    const release: Story = {
      ...inventory,
      id: `release-${close.id}`,
      title: '设备重新可租',
      inputs: {
        item: asset.objectRef,
        proof: ref(overdue ? 'confirmation.penalty' : 'confirmation.return'),
      },
      scenes: [
        {
          id: 'main',
          title: '设备重新可租',
          steps: [
            {
              ...asset,
              id: 'release',
              kind: 'operation',
              operation: { action: 'update', mode: 'partial' },
              activity: '凭归还确认入库',
              targetRef: 'input.item',
              uses: { proof: 'input.proof' },
              values: { status: 'available' },
            },
            {
              ...asset,
              id: 'check',
              kind: 'operation',
              operation: { action: 'read', cardinality: 'one' },
              activity: '核实可租',
              targetRef: 'input.item',
              scope: 'authorized',
              expect: { status: 'available' },
            },
          ],
        },
      ],
    };
    model.stories.push(release);
    model.stories.push({
      type: 'story',
      id: overdue ? 'late-return' : 'on-time',
      title: overdue ? '逾期补偿后归还' : '按期归还',
      provenance: 'simulation',
      inputs: {},
      scenes: [
        scene(register),
        scene(direct, { item: 'register#item' }),
        scene(rent, { item: 'register#item', lease: 'direct#sign' }),
        scene(demand, { agreement: 'direct#sign' }),
        scene(close, { obligation: 'demand#request' }),
        scene(release, {
          item: 'register#item',
          proof: overdue ? 'remedy#settle' : 'fulfill#confirm',
        }),
      ],
    });
  }
  const compile = compileTrade(model);
  for (const id of ['on-time', 'late-return']) {
    const steps = compile(id);
    const writes = steps.filter(({ route }) => route.method === 'POST');
    const queries = steps.filter(
      ({ route }) =>
        route.method === 'GET' && route.entityKey === 'thing.equipment',
    );
    expect(queries.map((s) => s.assertions['$["status"]'])).toEqual([
      'rented',
      'available',
    ]);
    for (const query of queries)
      expect(query.assertions['$["id"]']).toBe(writes[0]!.generatedId);
    expect(
      steps.find((s) => s.status === 409)?.assertions['$.failedRuleRef'],
    ).toBe('rule.available');
    expect(steps.find((s) => s.factBindings?.proof)?.factBindings).toEqual({
      proof: writes.at(-1)!.ref,
    });
    const states = steps
      .filter(
        (s) => s.route.method === 'GET' && s.assertions['$["requestState"]'],
      )
      .map((s) => [s.route.entityKey, s.assertions['$["requestState"]']]);
    if (id === 'on-time') {
      expect(states).toContainEqual(['request.return', 'completed']);
      expect(writes.at(-1)!.route.entityKey).toBe('confirmation.return');
    } else {
      expect(states).toEqual([
        ['request.return', 'open'],
        ['request.return', 'breached'],
        ['request.penalty', 'completed'],
      ]);
      expect(writes.at(-2)).toMatchObject({
        route: {
          purpose: 'compensate',
          breachBranch: { breachRuleRef: 'rule.late-return' },
        },
        inputs: { amount_minor: 3000 },
      });
    }
  }
});
