import { describe, expect, it, vi } from 'vitest';
import { applyStoryCatalog, authoredStories } from '@evidence/model-core';
import type { ChangeCommand } from '@evidence/model-core/change-plan';
import { applyHostPlan as apply } from '../testing/applyHostPlan.js';
import {
  createPlanBuilder,
  createProduct,
} from '@evidence/model-core/planning';
import { createEmptyDomainModel } from '@evidence/schema';
import {
  createCapabilityModel,
  createPaymentStory,
  createProcurementModel,
  timestamp,
} from '@evidence/model-core/testing';
import { createModelSession, type ModelSession } from './createModelSession.js';

const findEntity = (session: ModelSession, key: string) =>
  session.getDocument().entities.find((entity) => entity.key === key);

const warehouse = {
  category: 'context',
  kind: 'pre_contract',
  key: 'context.warehouse',
  name: 'Warehouse',
  label: '仓库',
} as const;
const warehouseId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const inventory = {
  ...warehouse,
  key: 'context.inventory',
  name: 'Inventory',
  label: '库存',
};
const inventoryId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

describe('host graph plans', () => {
  it.each([
    {
      op: 'create',
      entity: { ...inventory, type: 'entity', key: warehouseId },
    },
    { op: 'merge_entities', entities: [{ ...inventory, key: warehouseId }] },
    { op: 'rename_entity_identity', ref: inventory.key, key: warehouseId },
    {
      op: 'merge_entities',
      entities: [{ ref: inventory.key, key: warehouseId }],
    },
  ] satisfies ChangeCommand[])(
    'rejects an ID/key collision in $op atomically',
    (command) => {
      const document = {
        ...createEmptyDomainModel(),
        entities: [{ ...warehouse, type: 'entity' as const, id: warehouseId }],
      };
      const session = createModelSession({ document });
      const result = apply(
        session,
        { op: 'merge_entities', entities: [inventory] },
        JSON.parse(JSON.stringify(command)),
        { op: 'rename', ref: warehouseId, label: '新库存' },
      );
      expect(result).toMatchObject({
        status: 'invalid',
        diagnostics: [
          { code: 'key.duplicate', origin: { action: command.op } },
        ],
      });
      expect(session.getDocument()).toBe(document);
    },
  );

  it.each([false, true])(
    'does not confuse an existing UUID with a hidden business key (reverse: %s)',
    (reverse) => {
      const entities = [
        { ...warehouse, type: 'entity' as const, id: warehouseId },
        {
          ...inventory,
          type: 'entity' as const,
          key: warehouseId,
          id: inventoryId,
        },
      ];
      const document = {
        ...createEmptyDomainModel(),
        entities: reverse ? entities.reverse() : entities,
      };
      const session = createModelSession({ document });
      expect(
        apply(session, {
          op: 'rename_entity_identity',
          ref: warehouseId,
          label: '新仓库',
        }),
      ).toMatchObject({
        status: 'invalid',
        diagnostics: [{ code: 'entity.shape' }],
      });
      expect(session.getDocument()).toBe(document);
      expect(
        apply(session, { op: 'rename', ref: warehouseId, label: '新仓库' })
          .status,
      ).toBe('applied');
      expect(findEntity(session, warehouse.key)?.label).toBe('新仓库');
      expect(findEntity(session, warehouseId)?.label).toBe(inventory.label);
    },
  );

  it.each(['authoring', 'host'] as const)(
    'keeps a UUID-shaped plan-local key distinct from IDs during %s creation',
    (method) => {
      const otherId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
      const random = vi
        .spyOn(globalThis.crypto, 'randomUUID')
        .mockReturnValueOnce(warehouseId)
        .mockReturnValueOnce(otherId)
        .mockReturnValueOnce(inventoryId);
      try {
        const session = createModelSession({
          document: createEmptyDomainModel(),
        });
        const creations = [warehouse, { ...inventory, key: warehouseId }];
        const commands: ChangeCommand[] =
          method === 'host'
            ? [{ op: 'merge_entities', entities: creations }]
            : creations.map((entity) => ({
                op: 'create',
                entity: { ...entity, type: 'entity' },
              }));
        const result = apply(
          session,
          ...commands,
          { op: 'rename', ref: warehouseId, label: '新库存' },
          {
            op: 'rename_entity_identity',
            ref: warehouseId,
            key: inventory.key,
          },
          { op: 'rename', ref: otherId, label: '新仓库' },
        );
        expect(result.status).toBe('applied');
        expect(findEntity(session, warehouse.key)).toMatchObject({
          id: otherId,
          label: '新仓库',
        });
        expect(findEntity(session, inventory.key)).toMatchObject({
          id: inventoryId,
          label: '新库存',
        });
      } finally {
        random.mockRestore();
      }
    },
  );

  it('reuses a released key only after the original owner has moved', () => {
    const document = {
      ...createEmptyDomainModel(),
      entities: [{ ...warehouse, id: warehouseId, type: 'entity' as const }],
    };
    const session = createModelSession({ document });
    const move = {
      op: 'rename_entity_identity',
      ref: warehouseId,
      key: inventory.key,
    } as const;
    const create = {
      op: 'create',
      entity: { ...warehouse, type: 'entity' },
    } as const;
    expect(apply(session, create, move)).toMatchObject({
      status: 'invalid',
      diagnostics: [{ code: 'key.duplicate', origin: { action: 'create' } }],
    });
    expect(
      apply(session, move, create, {
        op: 'rename',
        ref: warehouse.key,
        label: '新仓库',
      }).status,
    ).toBe('applied');
    expect(findEntity(session, warehouse.key)).toMatchObject({
      label: '新仓库',
      id: expect.not.stringMatching(warehouseId),
    });
    expect(findEntity(session, inventory.key)).toMatchObject({
      id: warehouseId,
      label: warehouse.label,
    });
    expect(session.undo()).toBe(true);
    expect(session.getDocument()).toBe(document);
  });

  it.each([false, true])(
    'does not register a recycled participant as a root (recreate owner: %s)',
    (recreate) => {
      const session = createModelSession({
        document: createEmptyDomainModel(),
      });
      const domain = {
        op: 'create',
        entity: { ...warehouse, type: 'entity', kind: 'domain' },
      } as const;
      const participant = {
        op: 'create',
        entity: {
          type: 'entity',
          category: 'participant',
          kind: 'party',
          contextRef: warehouse.key,
          key: 'party.owner',
          name: 'Owner',
          label: '所有人',
        },
      } as const;
      const changes: ChangeCommand[] = [
        domain,
        participant,
        { op: 'remove', kind: 'entity', ref: participant.entity.key },
      ];
      if (recreate)
        changes.push(
          { op: 'remove', kind: 'entity', ref: warehouse.key },
          domain,
        );
      expect(apply(session, ...changes, participant).status).toBe('applied');
      const owner = findEntity(session, participant.entity.key)!;
      expect(findEntity(session, warehouse.key)).toMatchObject({
        rootRefs: [owner.id],
      });
      expect(session.undo()).toBe(true);
      expect(session.getDocument().entities).toEqual([]);
    },
  );

  it('binds a read policy to an entitlement created later in the same batch', () => {
    const session = createModelSession({ document: createEmptyDomainModel() });
    const contextRef = 'context.library';
    const role = 'role.reader';
    const entitlement = 'thing.membership';
    const grant = {
      operation: 'read',
      scope: 'authorized',
      roleRefs: [role],
      entitlementTypeRef: entitlement,
      condition: 'entitlement.id == actor',
    } as const;
    const result = apply(session, {
      op: 'merge_entities',
      entities: [
        {
          category: 'context',
          kind: 'domain',
          key: contextRef,
          label: '图书馆',
          rootRefs: ['thing.book', entitlement],
        },
        {
          category: 'role',
          kind: 'party',
          key: role,
          contextRef,
          label: '读者',
        },
        {
          category: 'participant',
          kind: 'thing',
          key: 'thing.book',
          contextRef,
          label: '图书',
          access: [{ ...grant, roleRefs: [role] }],
        },
        {
          category: 'participant',
          kind: 'thing',
          key: entitlement,
          contextRef,
          label: '会员资格',
        },
      ],
    });
    expect(result.status).toBe('applied');
    expect(findEntity(session, 'thing.book')).toMatchObject({
      access: [
        {
          ...grant,
          roleRefs: [findEntity(session, role)!.id],
          entitlementTypeRef: findEntity(session, entitlement)!.id,
        },
      ],
    });
  });

  it('resolves host-created entities at their current keys in later authoring commands', () => {
    const session = createModelSession({ document: createEmptyDomainModel() });
    const contextRef = 'context.inventory';
    const roleRef = 'role.stockkeeper';
    const key = 'thing.shelf';
    const result = apply(
      session,
      {
        op: 'merge_entities',
        entities: [
          {
            key: 'context.warehouse',
            category: 'context',
            kind: 'domain',
            label: '仓库',
          },
          {
            key: 'role.clerk',
            category: 'role',
            kind: 'party',
            label: '值班员',
            contextRef: 'context.warehouse',
          },
        ],
      },
      {
        op: 'rename_entity_identity',
        ref: 'context.warehouse',
        key: contextRef,
      },
      { op: 'merge_entities', entities: [{ ref: 'role.clerk', key: roleRef }] },
      {
        op: 'create',
        entity: {
          type: 'entity',
          category: 'participant',
          kind: 'thing',
          key,
          name: 'Shelf',
          label: '货架',
          contextRef,
          access: [
            { operation: 'create', scope: 'global', roleRefs: [roleRef] },
          ],
        },
      },
      { op: 'rename', ref: roleRef, label: '库管员' },
    );
    expect(result.status).toBe('applied');
    const context = findEntity(session, contextRef);
    const role = findEntity(session, roleRef);
    const shelf = findEntity(session, key);
    expect(role).toMatchObject({ label: '库管员', contextRef: context?.id });
    expect(shelf).toMatchObject({
      contextRef: context?.id,
      access: [{ operation: 'create', roleRefs: [role?.id] }],
    });
    expect(context).toMatchObject({ rootRefs: [shelf?.id] });
  });

  it('does not resolve a vacated key from an earlier creation', () => {
    const document = createEmptyDomainModel();
    const session = createModelSession({ document });
    const ref = 'context.warehouse';
    expect(
      apply(
        session,
        {
          op: 'create',
          entity: {
            type: 'entity',
            category: 'context',
            kind: 'domain',
            key: ref,
            name: 'Warehouse',
            label: '仓库',
          },
        },
        { op: 'rename_entity_identity', ref, key: 'context.inventory' },
        { op: 'rename', ref, label: '库存' },
      ),
    ).toMatchObject({
      status: 'invalid',
      diagnostics: [{ code: 'entity.notFound', origin: { action: 'rename' } }],
    });
    expect(session.getDocument()).toBe(document);
  });

  it('does not expose pre-existing entity keys to authoring, even after a host rename', () => {
    const document = createProcurementModel();
    const session = createModelSession({ document });
    const ref = 'role.buyer';
    const key = 'role.purchaser';
    const invalid = {
      status: 'invalid',
      diagnostics: [{ code: 'entity.notFound', origin: { action: 'rename' } }],
    };
    expect(
      apply(session, { op: 'rename', ref, label: '采购员' }),
    ).toMatchObject(invalid);
    expect(
      apply(
        session,
        { op: 'merge_entities', entities: [{ ref, key }] },
        { op: 'rename', ref: key, label: '采购员' },
      ),
    ).toMatchObject(invalid);
    expect(session.getDocument()).toBe(document);
  });

  it.each([
    ['participant', 'role.clerk'],
    ['participant', [{ toString: 'role.clerk' }]],
    ['evidence', [{ toString: 'role.clerk' }]],
  ])(
    'reports malformed serialized %s roles without applying earlier commands',
    (category, roleRefs) => {
      const session = createModelSession({
        document: createEmptyDomainModel(),
      });
      const before = session.getDocument();
      const result = apply(
        session,
        {
          op: 'merge_entities',
          entities: [
            { ...warehouse, kind: 'domain' },
            {
              key: 'role.clerk',
              category: 'role',
              kind: 'party',
              label: '值班员',
              contextRef: warehouse.key,
            },
          ],
        },
        JSON.parse(
          JSON.stringify({
            op: 'create',
            entity: {
              type: 'entity',
              category,
              contextRef: warehouse.key,
              roleRefs,
              ...(category === 'participant'
                ? {
                    kind: 'thing',
                    key: 'thing.shelf',
                    name: 'Shelf',
                    label: '货架',
                  }
                : {
                    kind: 'other_evidence',
                    key: 'evidence.stock-report',
                    name: 'Stock Report',
                    label: '库存报告',
                    responsibleRoleRef: 'role.clerk',
                    attributes: [
                      timestamp('occurrence', 'created_at', '登记时间'),
                    ],
                  }),
            },
          }),
        ),
      );
      expect(result).toMatchObject({
        status: 'invalid',
        diagnostics: [{ code: 'plan.shape', origin: { action: 'create' } }],
      });
      expect(session.getDocument()).toBe(before);
    },
  );

  it('executes a built participant creation with a plan-local write role', () => {
    const model = createEmptyDomainModel();
    const session = createModelSession({ document: model });
    const scope = { contexts: 'all', createContexts: true } as const;
    const origin = { kind: 'ui', action: 'create participant' } as const;
    const builder = createPlanBuilder({
      model,
      base: session.version(),
      scope,
    });
    const domain = builder.createContext(origin, {
      kind: 'domain',
      label: '仓库',
    });
    const role = builder.createRole(origin, {
      kind: 'party',
      label: '库管员',
      context: domain,
    });
    const participant = builder.create(origin, '货架', {
      category: 'participant',
      kind: 'thing',
      contextRef: domain.id,
      access: [{ operation: 'create', scope: 'global', roleRefs: [role.id] }],
    });

    expect(session.applyPlan(builder.build(), scope).status).toBe('applied');
    expect(findEntity(session, participant.key)).toMatchObject({
      access: [
        { operation: 'create', roleRefs: [findEntity(session, role.key)?.id] },
      ],
    });
  });

  it('rejects foreign and non-party participant write roles during planning', () => {
    const model = createEmptyDomainModel();
    const session = createModelSession({ document: model });
    const scope = { contexts: 'all', createContexts: true } as const;
    const origin = { kind: 'ui', action: 'create participant' } as const;
    const builder = createPlanBuilder({
      model,
      base: session.version(),
      scope,
    });
    const domain = builder.createContext(origin, {
      kind: 'domain',
      label: '仓库',
    });
    const other = builder.createContext(origin, {
      kind: 'contract',
      label: '运输',
    });
    const party = builder.createRole(origin, {
      kind: 'party',
      label: '承运方',
      context: other,
    });
    const evidence = builder.createRole(origin, {
      kind: 'evidence',
      label: '验收',
      context: other,
    });
    for (const [role, code] of [
      [party, 'role.foreign'],
      [evidence, 'type.entity'],
    ] as const)
      expect(() =>
        builder.create(origin, '货架', {
          category: 'participant',
          kind: 'thing',
          contextRef: domain.id,
          access: [
            { operation: 'create', scope: 'global', roleRefs: [role.id] },
          ],
        }),
      ).toThrowError(
        expect.objectContaining({
          diagnostic: { origin, code, message: expect.any(String) },
        }),
      );
  });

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

  it.each(['shared snapshot', 'serialized plan'])(
    'isolates migrated samples in a %s even after a later failure',
    (mode) => {
      const document = createProcurementModel();
      document.stories.push(createPaymentStory());
      applyStoryCatalog(document, authoredStories(document));
      const session = createModelSession({ document });
      const source = {
        ...document.storyCatalog!.sources[0],
        title: '修订付款',
      };
      const story =
        mode === 'shared snapshot' ? source : structuredClone(source);
      const request = story.scenes[0].steps[1];
      if (request.kind !== 'operation' || !('values' in request))
        throw Error('Expected payment request');
      const changes: ChangeCommand[] = [
        { op: 'edit_story_sources', upsert: [story] },
        {
          op: 'bind_field_source',
          ref: 'request.payment',
          attribute: 'requested_minor_units',
          decision: {
            kind: 'direct',
            source: {
              kind: 'reference',
              entityRef: 'contract.procurement',
              attribute: 'total_minor_units',
            },
          },
        },
      ];
      expect(
        apply(session, ...changes, {
          op: 'remove',
          kind: 'story',
          ref: 'missing',
        }),
      ).toMatchObject({
        status: 'invalid',
        diagnostics: [{ code: 'story.notFound' }],
      });
      expect(request.values?.requested_minor_units).toBe(200);
      expect(session.getDocument()).toBe(document);
      expect(apply(session, ...changes).status).toBe('applied');
      const [edited] = authoredStories(session.getDocument());
      expect(edited.title).toBe(story.title);
      expect(edited.scenes[0].steps[1]).toMatchObject({
        expect: { '$.requested_minor_units': 200 },
      });
      const saved = session.getDocument().stories[0].steps[1];
      expect(saved.values).not.toHaveProperty('requested_minor_units');
      expect(saved.expect?.['$.requested_minor_units']).toBe(200);
      expect(request.values?.requested_minor_units).toBe(200);
      expect(session.undo()).toBe(true);
      expect(session.getDocument()).toBe(document);
    },
  );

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

  it('updates a complete fixed-price rule with its saved marker but rejects adding it back after conversion', () => {
    const model = createEmptyDomainModel();
    const session = createModelSession({ document: model });
    const scope = { contexts: 'all', createContexts: true } as const;
    const origin = { kind: 'ui', action: 'create prices' } as const;
    const builder = createPlanBuilder({
      model,
      base: session.version(),
      scope,
    });
    const domain = builder.createContext(origin, {
      kind: 'domain',
      label: '仓库',
    });
    for (const label of ['目录价', '参考价'])
      createProduct(builder, origin, { domain, label, price: 3900 });
    expect(session.applyPlan(builder.build(), scope).status).toBe('applied');
    const [original, source] = session.getDocument().rules;
    if (original?.kind !== 'derivation' || source?.kind !== 'derivation')
      throw Error('Missing price rules');

    const description = '核定目录价';
    expect(
      apply(session, { op: 'update_rule', rule: { ...original, description } })
        .status,
    ).toBe('applied');
    const edited = session
      .getDocument()
      .rules.find(({ id }) => id === original.id);
    expect(edited).toMatchObject({ description, declaredValue: true });
    if (!edited) throw Error('Missing updated price rule');

    expect(
      apply(session, {
        op: 'update_rule',
        rule: {
          ...edited,
          expression: 'source.price',
          bindings: { source: { ref: source.target.entityRef } },
        },
      }).status,
    ).toBe('applied');
    const after = session.getDocument();
    const calculated = after.rules.find(({ id }) => id === original.id);
    if (calculated?.kind !== 'derivation')
      throw Error('Missing calculated price rule');
    expect(calculated).not.toHaveProperty('declaredValue');
    expect(
      after.entities.find(({ id }) => id === original.target.entityRef)
        ?.attributes,
    ).toContainEqual(expect.objectContaining({ name: 'price', keyData: true }));
    expect(
      apply(session, {
        op: 'update_rule',
        rule: { ...calculated, declaredValue: true },
      }),
    ).toMatchObject({
      status: 'invalid',
      diagnostics: [{ code: 'rule.context' }],
    });
    expect(session.getDocument()).toBe(after);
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
