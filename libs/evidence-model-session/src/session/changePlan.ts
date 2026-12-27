import { current, produce } from 'immer';
import { ZodError } from 'zod';
import {
  EntityCreationSchema,
  type DomainModelDocument,
  type EntityAST,
  type RuleAST,
} from '@evidence/schema';
import {
  assertValidDomainModel,
  DomainModelValidationError,
} from '@evidence/model-core';
import {
  hasGrant,
  MAX_PLAN_OPERATIONS,
  type ChangePlan,
  type ConfirmedIdentity,
  type ModelVersion,
  type PlanDiagnostic,
  type PlanScope,
  type SourcePosition,
} from '@evidence/model-core/change-plan';
import {
  allocateEntityIdentities,
  createContractMutator,
  createEntityMutator,
  renameEntityMutator,
  replaceContextRootsMutator,
} from '../mutations/entityMutations.js';
import {
  fail,
  modelIds,
  requireContext,
  requireEntity,
} from '../mutations/guards.js';
import { createTypedRelationshipMutator } from '../mutations/relationshipMutations.js';
import { createRuleMutator } from '../mutations/ruleMutations.js';
import { uniqueId } from '../mutations/uniqueId.js';
import { ModelMutationError } from '../mutations/errors.js';
import { reopenChangedEvidence } from '../mutations/storyReviewMutations.js';
import type { MaintainReads } from '../operators/execute.js';

export type PlanResult =
  | { status: 'applied' | 'unchanged'; document: DomainModelDocument }
  | { status: 'stale'; base: ModelVersion }
  | { status: 'invalid'; diagnostics: PlanDiagnostic[] };

/** Execute one internal plan. Neither version comparison nor approval relies on
 * caller-supplied write sets. Only the final draft may enter session history. */
export function executeChangePlan(
  before: DomainModelDocument,
  base: ModelVersion,
  plan: ChangePlan,
  scope: PlanScope,
  maintainReads?: MaintainReads,
): PlanResult {
  if (plan.base.revision !== base.revision || plan.base.digest !== base.digest)
    return { status: 'stale', base };
  if (!plan.commands.length) return { status: 'unchanged', document: before };
  const positions = new Map<string, SourcePosition>();
  let at: SourcePosition = { line: 1, column: 1 };
  const invalid = (code: string, message: string, pos = at): PlanResult => ({
    status: 'invalid',
    diagnostics: [{ ...pos, code, message }],
  });
  if (
    plan.commands.length > MAX_PLAN_OPERATIONS ||
    plan.sourceMap.length !== plan.commands.length
  )
    return invalid('plan.invalid', '变更数量超限或缺少源码位置。');
  const allowed =
    scope.contexts === 'all' ? undefined : new Set(scope.contexts);
  const symbols = new Map<string, string>();
  const newIds = new Set<string>();
  try {
    const identities = allocateEntityIdentities(
      before,
      plan.commands.flatMap((c) => (c.op === 'create' ? [c.entity.key] : [])),
    );
    let nextIdentity = 0;
    const document = produce(before, (draft) => {
      const resolve = (ref: string) => {
        const e = requireEntity(draft, symbols.get(ref) ?? ref);
        if (
          allowed &&
          !allowed.has(e.category === 'context' ? e.id : e.contextRef)
        )
          fail('transaction.invalidSource', '对象不在授权上下文内。');
        return e;
      };
      const id = (ref: string) => resolve(ref).id;
      const newRoots = new Map<string, string[]>();
      const identity = (e: EntityAST): ConfirmedIdentity => {
        if (!newIds.has(e.id) || e.category === 'context') return e.id;
        const owner = resolve(e.contextRef);
        return {
          label: e.label,
          context: newIds.has(owner.id) ? owner.label : owner.id,
        };
      };
      for (const [index, cmd] of plan.commands.entries()) {
        at = plan.sourceMap[index];
        switch (cmd.op) {
          case 'create': {
            const raw = cmd.entity;
            if (raw.category === 'context' && !scope.createContexts)
              fail('transaction.invalidSource', '未授权创建上下文。');
            const parsed = EntityCreationSchema.parse({
              ...raw,
              ...(raw.category !== 'context' && {
                contextRef: id(raw.contextRef),
              }),
              ...(raw.category === 'evidence' &&
                raw.roleRefs && { roleRefs: raw.roleRefs.map(id) }),
              ...(raw.category === 'evidence' &&
                raw.responsibleRoleRef && {
                  responsibleRoleRef: id(raw.responsibleRoleRef),
                }),
            });
            const entity = { ...parsed, ...identities[nextIdentity++] };
            positions.set(entity.id, at);
            if (entity.category === 'evidence' && entity.kind === 'contract')
              createContractMutator(draft, entity);
            else createEntityMutator(draft, entity);
            if (entity.category === 'context') allowed?.add(entity.id);
            if (entity.category === 'participant') {
              const roots = newRoots.get(entity.contextRef) ?? [];
              roots.push(entity.id);
              newRoots.set(entity.contextRef, roots);
            }
            symbols.set(entity.key, entity.id);
            newIds.add(entity.id);
            break;
          }
          case 'link': {
            const { createdIds } = createTypedRelationshipMutator(draft, {
              kind: cmd.kind,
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
            const principal = resolve(cmd.principalRef),
              role = resolve(cmd.roleRef),
              representative = resolve(cmd.representativeRef);
            if (
              !hasGrant(scope, {
                principal: identity(principal),
                role: identity(role),
                representative: identity(representative),
              })
            )
              fail('transaction.invalidSource', '经办授权未经宿主确认。');
            const edge = draft.relationships.find(
              (e) =>
                e.kind === 'plays_role' &&
                e.sourceRef === principal.id &&
                e.targetRef === role.id,
            );
            if (!edge) fail('relationship.notFound', '被代表方未承担该角色。');
            (edge.representativeRefs ??= []).push(representative.id);
            positions.set(edge.id, at);
            break;
          }
          case 'rule': {
            const rule = cmd.rule;
            const bindings = Object.fromEntries(
              Object.entries(rule.bindings).map(([alias, b]) => [
                alias,
                'ref' in b ? { ...b, ref: id(b.ref) } : b,
              ]),
            );
            const owner = resolve(
              rule.kind === 'derivation'
                ? rule.target.entityRef
                : rule.trigger.subjectRef,
            );
            const ruleId = uniqueId(
              'rule',
              `${owner.key}-${rule.kind}-${rule.target?.attribute ?? rule.label}`,
              modelIds(draft),
            );
            const common = {
              id: ruleId,
              contextRef: id(rule.contextRef),
              bindings,
            };
            const bound: RuleAST =
              rule.kind === 'derivation'
                ? {
                    ...rule,
                    ...common,
                    target: { ...rule.target, entityRef: owner.id },
                  }
                : {
                    ...rule,
                    ...common,
                    trigger: { ...rule.trigger, subjectRef: owner.id },
                  };
            createRuleMutator(draft, bound);
            positions.set(ruleId, at);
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
      for (const [contextId, added] of newRoots) {
        const context = requireContext(draft, contextId);
        at = positions.get(added[0]) ?? at;
        replaceContextRootsMutator(draft, contextId, [
          ...(context.rootRefs ?? []),
          ...added,
        ]);
      }
      if (maintainReads) {
        const after = current(draft);
        const reads = maintainReads(before, after);
        if (reads !== after.readStories) draft.readStories = reads;
      }
      reopenChangedEvidence(before, draft);
      assertValidDomainModel(draft);
    });
    return { status: document === before ? 'unchanged' : 'applied', document };
  } catch (error) {
    if (error instanceof DomainModelValidationError)
      return {
        status: 'invalid',
        diagnostics: error.issues.map(({ code, message, objectId }) => ({
          ...((objectId && positions.get(objectId)) || at),
          code,
          message,
        })),
      };
    if (error instanceof ModelMutationError)
      return invalid(error.code, error.message);
    if (error instanceof ZodError)
      return invalid('plan.shape', error.issues[0].message);
    throw error;
  }
}
