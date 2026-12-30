import {
  AttributeASTSchema,
  RelationshipKindSchema,
  decisionRequestRef,
  isFulfillmentRequest,
  RELATIONSHIP_FLOW_LABELS,
} from '@evidence/schema';
import {
  hasGrant,
  type AuthoringCommand,
  type ReferenceOutcome,
} from '@evidence/model-core/change-plan';
import { addAttributeMutator } from '../mutations/attributeMutations.js';
import {
  renameEntityMutator,
  updateEntityMutator,
} from '../mutations/entityMutations.js';
import {
  createTypedRelationshipMutator,
  updateRelationshipMutator,
} from '../mutations/relationshipMutations.js';
import { fail } from '../mutations/guards.js';
import type { ExecutionContext } from './context.js';

function bindRemedy(
  ctx: ExecutionContext,
  cmd: Extract<AuthoringCommand, { op: 'link' }>,
  { flowKind, terminalRemedyKind, notes, breachRule }: ReferenceOutcome,
) {
  const {
    draft,
    locations: { positions, at },
  } = ctx;
  const source = ctx.resolve(cmd.sourceRef);
  const request = ctx.resolve(cmd.targetRef);
  if (cmd.kind !== 'references' || !isFulfillmentRequest(request))
    fail('relationship.endpoint', '异常处置必须指向原履约请求。');
  if (flowKind === 'breach_compensation') {
    if (!isFulfillmentRequest(source) || terminalRemedyKind)
      fail('relationship.endpoint', '请用另一项履约请求承担补偿。');
  } else {
    if (source.category !== 'evidence' || source.kind !== 'other_evidence')
      fail('relationship.endpoint', '请指定记录终局处置的其他凭证。');
    if (
      !terminalRemedyKind ||
      (flowKind === 'automatic_expiry') !==
        (terminalRemedyKind === 'auto_expire')
    )
      fail('relationship.flowKind', '终局处置与异常方式不匹配。');
  }
  const rules = draft.rules.filter(
    (rule) =>
      rule.kind === 'breach' &&
      rule.contextRef === request.contextRef &&
      rule.label === breachRule &&
      decisionRequestRef(rule) === request.id,
  );
  const [rule] = rules;
  if (
    rules.length !== 1 ||
    (flowKind === 'automatic_expiry' && rule.trigger?.event !== 'on_deadline')
  )
    fail(
      'relationship.shape',
      '请指定该请求唯一匹配的违约规则；自动失效须绑定到期规则。',
    );
  const matching = draft.relationships.filter(
    (edge) =>
      edge.kind === 'references' &&
      edge.sourceRef === source.id &&
      edge.targetRef === request.id &&
      edge.flowKind === flowKind,
  );
  const [edge] = matching;
  if (edge) {
    if (
      matching.length !== 1 ||
      edge.breachRuleRef ||
      edge.terminalRemedyKind !== terminalRemedyKind
    )
      fail('relationship.shape', '已有处置不能重复绑定或改作其他用途。');
    updateRelationshipMutator(draft, edge, { breachRuleRef: rule.id, notes });
    positions.set(edge.id, at);
    return;
  }
  const { createdIds } = createTypedRelationshipMutator(draft, {
    kind: 'references',
    sourceRef: source.id,
    targetRef: request.id,
    label: RELATIONSHIP_FLOW_LABELS[flowKind],
    flowKind,
    notes,
    ...(terminalRemedyKind && { terminalRemedyKind }),
    breachRuleRef: rule.id,
  });
  positions.set(createdIds[0], at);
}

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
      if (cmd.outcome) {
        bindRemedy(ctx, cmd, cmd.outcome);
        break;
      }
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
