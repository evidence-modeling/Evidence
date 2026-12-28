import { describe, expect, it } from 'vitest';
import { applyHostPlan as apply } from '../testing/applyHostPlan.js';
import {
  createCapabilityModel,
  createPaymentStory,
  createProcurementModel,
} from '@evidence/model-core/testing';
import { createModelSession, type ModelSession } from './createModelSession.js';

const findEntity = (session: ModelSession, key: string) =>
  session.getDocument().entities.find((entity) => entity.key === key);

describe('host graph plans', () => {
  it('replaces roots explicitly after creating participants and deletes the whole owner group', () => {
    const session = createModelSession({ document: createProcurementModel() });
    const contextRef = 'context.warehouse';
    const key = 'thing.shelf';
    const created = apply(
      session,
      {
        op: 'create',
        entity: {
          type: 'entity',
          category: 'context',
          kind: 'domain',
          key: contextRef,
          name: 'Warehouse',
          label: '仓库',
        },
      },
      {
        op: 'create',
        entity: {
          type: 'entity',
          category: 'participant',
          kind: 'thing',
          contextRef,
          key,
          name: 'Shelf',
          label: '货架',
        },
      },
      { op: 'replace_context_roots', contextRef, rootRefs: [key] },
    );
    expect(created.status).toBe('applied');
    expect(findEntity(session, contextRef)).toMatchObject({
      rootRefs: [findEntity(session, key)?.id],
    });
    expect(
      apply(session, {
        op: 'delete_entities',
        refs: [contextRef],
        cascade: true,
      }),
    ).toMatchObject({
      status: 'invalid',
      diagnostics: [{ code: 'entity.referenced' }],
    });
    expect(
      apply(session, { op: 'delete_entities', refs: [contextRef, key] }).status,
    ).toBe('applied');
    expect(findEntity(session, contextRef)).toBeUndefined();
    expect(findEntity(session, key)).toBeUndefined();
  });

  it('checks paired entity updates together and never upserts unknown targets', () => {
    const document = createProcurementModel();
    const session = createModelSession({ document });
    const edits = [
      { ref: 'request.payment', patch: { responsibleRoleRef: 'role.buyer' } },
      {
        ref: 'confirmation.payment',
        patch: { responsibleRoleRef: 'role.seller' },
      },
    ];
    expect(
      apply(session, { op: 'update_entity', edits: edits.slice(0, 1) }),
    ).toMatchObject({
      status: 'invalid',
      diagnostics: [{ code: 'relationship.fulfillment.sameResponsibleRole' }],
    });
    expect(
      apply(session, {
        op: 'update_entity',
        edits: [
          ...edits,
          { ref: 'request.missing', patch: { notes: 'Missing' } },
        ],
      }),
    ).toMatchObject({
      status: 'invalid',
      diagnostics: [{ code: 'entity.notFound' }],
    });
    expect(session.getDocument()).toEqual(document);
    expect(
      apply(
        session,
        { op: 'update_entity', edits },
        {
          op: 'rename_entity_identity',
          ref: 'request.payment',
          key: 'request.settlement',
          name: 'Settlement Request',
        },
      ).status,
    ).toBe('applied');
    expect(findEntity(session, 'request.settlement')).toMatchObject({
      id: document.entities.find(({ key }) => key === 'request.payment')?.id,
      responsibleRoleRef: findEntity(session, 'role.buyer')?.id,
      name: 'Settlement Request',
    });
    expect(findEntity(session, 'confirmation.payment')).toMatchObject({
      responsibleRoleRef: findEntity(session, 'role.seller')?.id,
    });
  });

  it('persists label, cardinality and notes with the new flow, then clears terminal metadata', () => {
    const session = createModelSession({ document: createProcurementModel() });
    const ref = 'relation.slip-references-request';
    const patch = {
      flowKind: 'escalation',
      terminalRemedyKind: 'lawsuit',
      label: '转诉讼',
      sourceCardinality: { min: 0, max: 'many' },
      targetCardinality: { min: 1, max: 1 },
      notes: '附上回单',
    } as const;
    expect(
      apply(session, { op: 'update_relationship', ref, patch }).status,
    ).toBe('applied');
    expect(
      session.getDocument().relationships.find(({ id }) => id === ref),
    ).toMatchObject(patch);
    expect(
      apply(session, {
        op: 'update_relationship',
        ref,
        patch: {
          flowKind: 'primary',
          terminalRemedyKind: null,
          targetCardinality: null,
          notes: null,
        },
      }).status,
    ).toBe('applied');
    const edge = session
      .getDocument()
      .relationships.find(({ id }) => id === ref);
    expect(edge).toMatchObject({
      label: '转诉讼',
      sourceCardinality: patch.sourceCardinality,
    });
    for (const field of [
      'flowKind',
      'terminalRemedyKind',
      'targetCardinality',
      'notes',
    ])
      expect(edge).not.toHaveProperty(field);
  });

  it('checks the complete entity deletion group and removes only its cascading references', () => {
    const document = createProcurementModel();
    const session = createModelSession({ document });
    const refs = [
      'request.payment',
      'confirmation.payment',
      'evidence.bank-slip',
    ];
    expect(apply(session, { op: 'delete_entities', refs })).toMatchObject({
      status: 'invalid',
      diagnostics: [{ code: 'entity.referenced' }],
    });
    expect(
      apply(session, { op: 'delete_entities', refs, cascade: true }).status,
    ).toBe('applied');
    expect(session.getDocument().rules.map(({ id }) => id)).toEqual([
      'rule.contract-total',
    ]);
    expect(session.getDocument().relationships.map(({ id }) => id)).toEqual([
      'relation.contract-references-product',
      'relation.buyer-agent-plays-buyer',
    ]);
    expect(session.undo()).toBe(true);
    expect(session.getDocument()).toEqual(document);
  });

  it('retains key-data status when renaming a field and rolls back an invalid delete', () => {
    const document = createProcurementModel();
    const session = createModelSession({ document });
    const ref = 'thing.product';
    expect(
      apply(
        session,
        {
          op: 'add_attribute',
          ref,
          attribute: {
            name: 'stock',
            label: '库存',
            meaning: '当前库存',
            valueType: 'int',
            required: false,
            keyData: true,
          },
        },
        {
          op: 'update_attribute',
          ref,
          attribute: 'stock',
          patch: { name: 'stock_units' },
        },
      ).status,
    ).toBe('applied');
    const attributes = findEntity(session, ref)?.attributes;
    expect(
      attributes?.find(({ name }) => name === 'stock_units'),
    ).toMatchObject({ keyData: true });
    expect(attributes?.find(({ name }) => name === 'stock')).toBeUndefined();
    const saved = session.getDocument();
    expect(
      apply(
        session,
        { op: 'delete_attribute', ref, attribute: 'stock_units' },
        {
          op: 'delete_attribute',
          ref: 'contract.procurement',
          attribute: 'signed_at',
        },
      ).status,
    ).toBe('invalid');
    expect(session.getDocument()).toEqual(saved);
  });

  it('preserves a sample as a replay assertion when a field becomes a reference', () => {
    const document = createProcurementModel();
    document.stories.push(createPaymentStory());
    const session = createModelSession({ document });
    const attribute = 'requested_minor_units';
    expect(
      apply(session, {
        op: 'bind_field_source',
        ref: 'request.payment',
        attribute,
        decision: {
          kind: 'direct',
          source: {
            kind: 'reference',
            entityRef: 'contract.procurement',
            attribute: 'total_minor_units',
          },
        },
      }).status,
    ).toBe('applied');
    const request = session
      .getDocument()
      .stories[0].steps.find(({ id }) => id === 'request');
    expect(request?.values).not.toHaveProperty(attribute);
    expect(request?.expect?.['$.requested_minor_units']).toBe(200);
    expect(
      apply(session, {
        op: 'delete_attribute',
        ref: 'contract.procurement',
        attribute: 'total_minor_units',
        cascade: true,
      }),
    ).toMatchObject({
      status: 'invalid',
      diagnostics: [{ code: 'attribute.referenced' }],
    });
    expect(session.undo()).toBe(true);
    expect(session.getDocument()).toEqual(document);
  });

  it('rolls back an incompatible capability edit and only cascades when requested', () => {
    const document = createCapabilityModel();
    const session = createModelSession({ document });
    const roleRef = 'role.pricing';
    const role = findEntity(session, roleRef);
    if (role?.category !== 'role')
      throw new Error('Pricing role fixture is missing');
    const operation = role.capabilities?.[0];
    if (!operation) throw new Error('Pricing operation fixture is missing');
    expect(
      apply(session, {
        op: 'define_role_capability',
        roleRef,
        operation: {
          ...operation,
          outputs: operation.outputs.filter(({ name }) => name !== 'units'),
        },
      }).status,
    ).toBe('invalid');
    expect(
      apply(session, {
        op: 'delete_role_capability',
        roleRef,
        operation: operation.name,
      }),
    ).toMatchObject({
      status: 'invalid',
      diagnostics: [{ code: 'role.capability.referenced' }],
    });
    expect(session.getDocument()).toEqual(document);
    expect(
      apply(session, {
        op: 'delete_role_capability',
        roleRef,
        operation: operation.name,
        cascade: true,
      }).status,
    ).toBe('applied');
    expect(findEntity(session, roleRef)).not.toHaveProperty('capabilities');
    expect(
      findEntity(session, 'contract.procurement')?.attributes?.find(
        ({ name }) => name === 'quantity',
      ),
    ).not.toHaveProperty('source');
  });

  it('replaces rule metadata, applies a narrow patch and unbinds a derivation only on cascade', () => {
    const document = createProcurementModel();
    const ref = 'rule.contract-total';
    const original = document.rules.find(({ id }) => id === ref);
    if (!original) throw new Error('Contract total fixture is missing');
    const rule = { ...original };
    original.notes = 'Old pricing terms';
    const session = createModelSession({ document });
    expect(
      apply(session, {
        op: 'update_rule',
        rule: {
          ...rule,
          expression: 'contract.quantity * 120',
          bindings: { contract: { ref: 'contract.procurement' } },
        },
      }).status,
    ).toBe('applied');
    expect(
      session.getDocument().rules.find(({ id }) => id === ref),
    ).not.toHaveProperty('notes');
    expect(
      apply(session, {
        op: 'patch_rule',
        ref,
        patch: { description: 'Updated unit price' },
      }).status,
    ).toBe('applied');
    expect(
      session.getDocument().rules.find(({ id }) => id === ref),
    ).toMatchObject({
      expression: 'contract.quantity * 120',
      description: 'Updated unit price',
    });
    expect(apply(session, { op: 'delete_rule', ref })).toMatchObject({
      status: 'invalid',
      diagnostics: [{ code: 'rule.referenced' }],
    });
    expect(
      apply(session, { op: 'delete_rule', ref, cascade: true }).status,
    ).toBe('applied');
    expect(
      findEntity(session, 'contract.procurement')?.attributes?.find(
        ({ name }) => name === 'total_minor_units',
      ),
    ).not.toHaveProperty('derivedByRuleRef');
  });
});
