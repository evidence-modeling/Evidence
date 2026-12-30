import { describe, expect, it } from 'vitest';

import type { DomainModelDocument } from '@evidence/schema';

import { buildKeyDataLedger, keyDataEntryOf } from './keyDataLedger.js';
import { createCapabilityModel } from '../testing/modelFixture.js';
import { analyzeTraceability } from '../validation/traceability.js';

const document = (): DomainModelDocument => ({
  manifest: {
    type: 'fm_model',
    id: 'key-data-ledger',
    name: '关键数据夹具（Key Data Fixture）',
    ruleLanguage: 'CEL',
    entryContextRefs: ['e0d0675e-06b3-5915-af89-0107287723fe'],
  },
  entities: [
    {
      type: 'entity',
      id: 'e0d0675e-06b3-5915-af89-0107287723fe',
      key: 'context.procurement',
      category: 'context',
      kind: 'contract',
      name: 'Procurement',
      label: '商品采购',
      rootRefs: ['35f8cb1d-50ea-5a11-a3d0-20b967bfd12a'],
    },
    {
      type: 'entity',
      id: '35f8cb1d-50ea-5a11-a3d0-20b967bfd12a',
      key: 'evidence.contract',
      category: 'evidence',
      kind: 'contract',
      name: 'Procurement Contract',
      label: '采购协议',
      contextRef: 'e0d0675e-06b3-5915-af89-0107287723fe',
      roleRefs: [
        '60db6e9d-fb72-5844-a565-ecfdfeabe61b',
        'd3b950a6-2c37-5e79-ab67-bf0d3bcf8f05',
      ],
      attributes: [
        {
          name: 'unit_price',
          label: '单价（Unit Price）',
          meaning: '双方议定单价。',
          valueType: 'money',
          required: false,
          keyData: true,
        },
      ],
    },
    {
      type: 'entity',
      id: '9f790b4d-f91f-59f1-afa0-5408679f49dd',
      key: 'evidence.request',
      category: 'evidence',
      kind: 'fulfillment_request',
      name: 'Shipment Request',
      label: '发货请求',
      contextRef: 'e0d0675e-06b3-5915-af89-0107287723fe',
      responsibleRoleRef: '60db6e9d-fb72-5844-a565-ecfdfeabe61b',
      attributes: [
        {
          name: 'delivery_address',
          source: { kind: 'fact' },
          label: '送货地址（Delivery Address）',
          meaning: '请求方填写。',
          valueType: 'string',
          required: false,
          keyData: true,
        },
        {
          name: 'penalty_amount',
          label: '违约金（Penalty）',
          meaning: '待补充提供方。',
          valueType: 'money',
          required: false,
          keyData: true,
        },
        {
          name: 'quantity',
          label: '数量（Quantity）',
          meaning: '发货申请首次记录的数量。',
          valueType: 'int',
          required: true,
          source: { kind: 'fact' },
          keyData: true,
        },
        {
          name: 'total',
          label: '货款',
          meaning: '按请求数量与合同单价派生。',
          valueType: 'money',
          required: true,
          keyData: true,
          derivedByRuleRef: 'rule.request-total',
        },
      ],
    },
    {
      type: 'entity',
      id: '60db6e9d-fb72-5844-a565-ecfdfeabe61b',
      key: 'role.buyer',
      category: 'role',
      kind: 'party',
      name: 'Buyer',
      label: '采购方',
      contextRef: 'e0d0675e-06b3-5915-af89-0107287723fe',
    },
    {
      type: 'entity',
      id: 'd3b950a6-2c37-5e79-ab67-bf0d3bcf8f05',
      key: 'role.supplier',
      category: 'role',
      kind: 'party',
      name: 'Supplier',
      label: '供应方',
      contextRef: 'e0d0675e-06b3-5915-af89-0107287723fe',
    },
  ],
  stories: [],
  readStories: [],
  journeys: [],
  relationships: [],
  rules: [
    {
      type: 'rule',
      id: 'rule.request-total',
      kind: 'derivation',
      label: '请求金额派生',
      description: '请求数量乘以合同单价。',
      contextRef: 'e0d0675e-06b3-5915-af89-0107287723fe',
      bindings: {
        request: { ref: '9f790b4d-f91f-59f1-afa0-5408679f49dd' },
        contract: { ref: '35f8cb1d-50ea-5a11-a3d0-20b967bfd12a' },
        unused: { ref: '35f8cb1d-50ea-5a11-a3d0-20b967bfd12a' },
      },
      expression: 'cnyMultiply(contract.unit_price, request.quantity)',
      resultType: 'money',
      target: {
        entityRef: '9f790b4d-f91f-59f1-afa0-5408679f49dd',
        attribute: 'total',
      },
    },
  ],
});

describe('buildKeyDataLedger', () => {
  it('counts every key data item by the provider the checker accepts', () => {
    const ledger = buildKeyDataLedger(document());

    expect(ledger.entries).toHaveLength(5);
    expect(ledger.counts['contract-term']).toBe(1);
    expect(ledger.counts['request-input']).toBe(2);
    expect(ledger.counts['needs-decision']).toBe(1);
    expect(ledger.counts.derived).toBe(1);
  });

  it('lists the owed decision separately from the resolved items', () => {
    const ledger = buildKeyDataLedger(document());

    expect(ledger.decisionOwed.map((entry) => entry.attribute)).toEqual([
      'penalty_amount',
    ]);
    expect(ledger.derived.map((entry) => entry.attribute)).toEqual(['total']);
  });

  it('TR03 identifies both operands, not merely declared bindings', () => {
    const ledger = buildKeyDataLedger(document());
    const derived = ledger.derived[0]!;

    expect(derived.ruleRef).toBe('rule.request-total');
    expect(derived.providers).toEqual([
      {
        alias: 'request',
        ref: '9f790b4d-f91f-59f1-afa0-5408679f49dd',
        attribute: 'quantity',
      },
      {
        alias: 'contract',
        ref: '35f8cb1d-50ea-5a11-a3d0-20b967bfd12a',
        attribute: 'unit_price',
      },
    ]);
  });

  it('TR06 terminates at a linked external output and propagates a broken output', () => {
    const model = createCapabilityModel();
    const role = model.entities.find((entity) => entity.key === 'role.pricing');
    if (role?.category !== 'role') throw Error('Missing capability');
    role.kind = 'third_party';
    role.label = 'ERP';
    const contract = model.entities.find(
      (e) => e.key === 'contract.procurement',
    )!;
    const amount = contract.attributes!.find(
      (a) => a.name === 'total_minor_units',
    )!;
    const request = model.entities.find((e) => e.key === 'request.payment')!;
    const due = request.attributes!.find(
      (a) => a.name === 'requested_minor_units',
    )!;
    model.rules = model.rules.filter(
      (rule) => rule.id !== amount.derivedByRuleRef,
    );
    delete amount.derivedByRuleRef;
    const operation = role.capabilities![0]!;
    operation.outputs.push({
      name: 'approved',
      valueType: 'int',
      label: '核定金额',
      meaning: 'ERP 核定的应付金额，单位为分',
      required: true,
    });
    amount.source = {
      kind: 'capability-output',
      roleRef: role.id,
      operation: operation.name,
      output: 'approved',
    };
    due.source = {
      kind: 'reference',
      entityRef: contract.id,
      attribute: amount.name,
    };
    expect(keyDataEntryOf(model, contract.id, amount.name)).toMatchObject({
      source: 'capability-output',
      providers: [{ ref: role.id, attribute: 'approved' }],
    });
    expect(keyDataEntryOf(model, request.id, due.name)?.decisionOwed).toBe(
      false,
    );
    amount.source.output = 'missing';
    expect(keyDataEntryOf(model, request.id, due.name)?.decisionOwed).toBe(
      true,
    );
  });

  it('TR08 propagates an undecided branch through a derived total and a later reference', () => {
    const model = document();
    const request = model.entities[2]!;
    if (request.category !== 'evidence') throw Error('Expected request');
    const quantity = request.attributes!.find((a) => a.name === 'quantity')!;
    delete quantity.source;
    const receipt = {
      ...request,
      id: '462c8452-5d3d-53b2-a9a6-e4450c3c83f1',
      key: 'evidence.receipt',
      kind: 'fulfillment_confirmation' as const,
      attributes: [
        {
          ...request.attributes![1]!,
          name: 'due',
          source: {
            kind: 'reference' as const,
            entityRef: request.id,
            attribute: 'total',
          },
        },
      ],
    };
    model.entities.unshift(receipt);
    const ledger = buildKeyDataLedger(model);
    expect(ledger.sourceIssueOf(request.id, 'total')?.message).toContain(
      '#quantity',
    );
    expect(ledger.sourceIssueOf(receipt.id, 'due')?.message).toContain(
      '#total',
    );
    expect(ledger.decisionOwed.map((item) => item.attribute)).toEqual([
      'due',
      'penalty_amount',
      'quantity',
      'total',
    ]);
    quantity.source = { kind: 'fact' };
    expect(keyDataEntryOf(model, receipt.id, 'due')?.source).toBe(
      'preceding-evidence',
    );
  });

  it.each([
    'request.total',
    'contract.unit_price + missing.price',
    'request[request.delivery_address]',
    'contract.unit_price + contract.unknown',
    'request.',
  ])('TR10 does not certify cyclic or unresolved input: %s', (expression) => {
    const model = document();
    model.rules[0]!.expression = expression;
    expect(keyDataEntryOf(model, model.entities[2]!.id, 'total')).toMatchObject(
      {
        source: 'needs-decision',
        providers: [],
      },
    );
  });

  it('TR10 rejects duplicate rules and mismatched result declarations', () => {
    const model = document();
    const request = model.entities[2]!;
    const rule = model.rules[0]!;
    model.rules.push({ ...rule });
    expect(keyDataEntryOf(model, request.id, 'total')?.decisionOwed).toBe(true);
    model.rules.pop();
    rule.resultType = 'int';
    expect(keyDataEntryOf(model, request.id, 'total')?.decisionOwed).toBe(true);
  });

  it('TR10 retains the hard error for a cycle combining a derivation and a reference', () => {
    const model = document();
    const request = model.entities[2]!;
    model.entities[1]!.attributes![0]!.source = {
      kind: 'reference',
      entityRef: request.id,
      attribute: 'total',
    };
    expect(analyzeTraceability(model).errors).toContainEqual(
      expect.stringMatching(/attribute lineage cycle: .*#unit_price.*#total/),
    );
    expect(
      buildKeyDataLedger(model).decisionOwed.map((item) => item.attribute),
    ).toEqual(['unit_price', 'penalty_amount', 'total']);
  });

  it('ignores attributes that are not marked as key data', () => {
    const ledger = buildKeyDataLedger(document());

    expect(
      ledger.entries.every((entry) => entry.attribute !== 'signed_at'),
    ).toBe(true);
    expect(
      keyDataEntryOf(
        document(),
        '35f8cb1d-50ea-5a11-a3d0-20b967bfd12a',
        'unit_price',
      )?.source,
    ).toBe('contract-term');
    expect(
      keyDataEntryOf(
        document(),
        '35f8cb1d-50ea-5a11-a3d0-20b967bfd12a',
        'missing',
      ),
    ).toBeUndefined();
  });
});
