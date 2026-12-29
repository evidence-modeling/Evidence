import { AttributeASTSchema, RelationshipKindSchema } from '@evidence/schema';
import {
  hasGrant,
  type AuthoringCommand,
} from '@evidence/model-core/change-plan';
import { addAttributeMutator } from '../mutations/attributeMutations.js';
import {
  renameEntityMutator,
  updateEntityMutator,
} from '../mutations/entityMutations.js';
import { createTypedRelationshipMutator } from '../mutations/relationshipMutations.js';
import { fail } from '../mutations/guards.js';
import type { ExecutionContext } from './context.js';

export function applyGraphEdit(
  ctx: ExecutionContext,
  cmd: Extract<
    AuthoringCommand,
    {
      op:
        | 'link'
        | 'represent'
        | 'revoke_representation'
        | 'declare_fields'
        | 'change_access'
        | 'change_delivery'
        | 'rename';
    }
  >,
) {
  const { draft, scope, id, locations } = ctx;
  const { positions, at } = locations;
  switch (cmd.op) {
    case 'link': {
      const { createdIds } = createTypedRelationshipMutator(draft, {
        kind: RelationshipKindSchema.parse(cmd.kind),
        sourceRef: id(cmd.sourceRef),
        targetRef: id(cmd.targetRef),
        label: {
          plays_role: '扮演角色',
          signs: '签约创建',
          references: '引用',
        }[cmd.kind],
      });
      positions.set(createdIds[0], at);
      break;
    }
    case 'represent': {
      const principal = ctx.resolve(cmd.principalRef),
        role = ctx.resolve(cmd.roleRef),
        representative = ctx.resolve(cmd.representativeRef);
      if (
        !hasGrant(scope, {
          principal: ctx.identity(principal),
          role: ctx.identity(role),
          representative: ctx.identity(representative),
        })
      )
        fail('transaction.invalidSource', '经办授权未经宿主确认。');
      const edge = draft.relationships.find(
        (e) =>
          e.kind === 'plays_role' &&
          (e.flowKind ?? 'primary') === 'primary' &&
          e.sourceRef === principal.id &&
          e.targetRef === role.id,
      );
      if (!edge) fail('relationship.notFound', '被代表方未承担该角色。');
      (edge.representativeRefs ??= []).push(representative.id);
      positions.set(edge.id, at);
      break;
    }
    case 'revoke_representation': {
      const principal = id(cmd.principalRef);
      const role = id(cmd.roleRef);
      const representative = id(cmd.representativeRef);
      const edge = draft.relationships.find(
        (e) =>
          e.kind === 'plays_role' &&
          (e.flowKind ?? 'primary') === 'primary' &&
          e.sourceRef === principal &&
          e.targetRef === role,
      );
      if (!edge?.representativeRefs?.includes(representative))
        fail('relationship.notFound', '找不到这份经办授权。');
      const remaining = edge.representativeRefs.filter(
        (ref) => ref !== representative,
      );
      if (remaining.length) edge.representativeRefs = remaining;
      else delete edge.representativeRefs;
      positions.set(edge.id, at);
      break;
    }
    case 'declare_fields': {
      const evidence = ctx.resolve(cmd.ref);
      if (evidence.category !== 'evidence')
        fail('entity.shape', '只能补充凭证定义的字段。');
      for (const field of cmd.fields)
        addAttributeMutator(
          draft,
          evidence.id,
          AttributeASTSchema.parse(ctx.bindFieldSource(field)),
        );
      positions.set(evidence.id, at);
      break;
    }
    case 'change_access':
    case 'change_delivery': {
      const entity = ctx.resolve(cmd.ref);
      if (cmd.op === 'change_access') {
        if (entity.category !== 'participant')
          fail('entity.shape', '只有领域资源可声明操作授权。');
        updateEntityMutator(draft, entity.id, {
          access: cmd.access === null ? undefined : ctx.bindAccess(cmd.access),
        });
      } else {
        if (
          entity.category !== 'evidence' ||
          entity.kind !== 'fulfillment_confirmation'
        )
          fail('entity.shape', '只有履约确认可声明交付关联。');
        updateEntityMutator(draft, entity.id, {
          delivery:
            cmd.delivery === null ? undefined : ctx.bindDelivery(cmd.delivery),
        });
      }
      positions.set(entity.id, at);
      break;
    }
    case 'rename': {
      const entityId = id(cmd.ref);
      renameEntityMutator(draft, { entityId, label: cmd.label });
      positions.set(entityId, at);
      break;
    }
  }
}
