import { current, produce } from 'immer';
import { ZodError } from 'zod';
import {
  AssumptionSchema,
  AttributeASTSchema,
  DisputePlaybackSchema,
  DomainJourneyASTSchema,
  EntityCreationSchema,
  type DomainJourneyAST,
  type DomainModelDocument,
  type DomainStoryAST,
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
  deleteEntitiesMutator,
  renameEntityMutator,
  replaceContextRootsMutator,
} from '../mutations/entityMutations.js';
import {
  fail,
  modelIds,
  requireContext,
  requireEntity,
} from '../mutations/guards.js';
import {
  createTypedRelationshipMutator,
  deleteRelationshipMutator,
} from '../mutations/relationshipMutations.js';
import {
  stageStoryChanges,
  UpsertStoriesInputSchema,
} from '../mutations/batchStories.js';
import {
  createRuleMutator,
  deleteRuleMutator,
  updateRuleMutator,
} from '../mutations/ruleMutations.js';
import { requireStory } from '../mutations/storyMutations.js';
import { addAttributeMutator } from '../mutations/attributeMutations.js';
import { uniqueId } from '../mutations/uniqueId.js';
import { ModelMutationError } from '../mutations/errors.js';
import {
  recordAssumptions,
  reopenChangedEvidence,
  upsertDisputePlaybacks,
} from '../mutations/storyReviewMutations.js';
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
  const stepPositions = new Map<string, (SourcePosition | undefined)[]>();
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
      const resolveBindings = (bindings: RuleAST['bindings']) =>
        Object.fromEntries(
          Object.entries(bindings).map(([alias, binding]) => [
            alias,
            'ref' in binding ? { ...binding, ref: id(binding.ref) } : binding,
          ]),
        );
      const newRoots = new Map<string, string[]>();
      const stories: { kind: 'fulfillment'; story: DomainStoryAST }[] = [];
      const journeys: DomainJourneyAST[] = [];
      const reviews: {
        at: SourcePosition;
        command: Extract<
          ChangePlan['commands'][number],
          { op: 'assumption' | 'dispute' }
        >;
      }[] = [];
      const removals: {
        at: SourcePosition;
        kind: 'story' | 'journey';
        ref: string;
      }[] = [];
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
          case 'rule': {
            const rule = cmd.rule;
            const bindings = resolveBindings(rule.bindings);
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
                    trigger: {
                      ...rule.trigger,
                      subjectRef: owner.id,
                      ...(rule.trigger.requestRef && {
                        requestRef: id(rule.trigger.requestRef),
                      }),
                    },
                  };
            createRuleMutator(draft, bound);
            positions.set(ruleId, at);
            break;
          }
          case 'change_rule': {
            const found = draft.rules.find(({ id }) => id === cmd.ref);
            if (!found) fail('rule.notFound', '找不到此规则。');
            resolve(found.contextRef);
            resolve(
              found.kind === 'derivation'
                ? found.target.entityRef
                : found.trigger.subjectRef,
            );
            updateRuleMutator(draft, found.id, {
              expression: cmd.expression,
              bindings: resolveBindings(cmd.bindings),
            });
            positions.set(found.id, at);
            break;
          }
          case 'remove':
            if (allowed)
              fail(
                'transaction.invalidSource',
                '未授权移除可能影响其他上下文的对象。',
              );
            positions.set(cmd.ref, at);
            switch (cmd.kind) {
              case 'entity':
                deleteEntitiesMutator(draft, [id(cmd.ref)]);
                break;
              case 'relationship':
                deleteRelationshipMutator(draft, cmd.ref);
                break;
              case 'rule':
                deleteRuleMutator(draft, cmd.ref);
                break;
              case 'story':
              case 'journey':
                removals.push({ at, kind: cmd.kind, ref: cmd.ref });
                break;
            }
            break;
          case 'assumption':
          case 'dispute':
            if (allowed)
              fail(
                'transaction.invalidSource',
                '未授权修改跨上下文的审阅事项。',
              );
            reviews.push({ at, command: cmd });
            break;
          case 'story': {
            if (allowed)
              fail('transaction.invalidSource', '未授权修改跨上下文的故事。');
            const { story } = cmd;
            positions.set(story.id, at);
            stepPositions.set(
              story.id,
              story.steps.map((step) => cmd.positions[step.id]),
            );
            stories.push({ kind: 'fulfillment', story });
            break;
          }
          case 'journey': {
            if (allowed)
              fail('transaction.invalidSource', '未授权修改跨上下文的旅程。');
            const journey = DomainJourneyASTSchema.parse(cmd.journey);
            positions.set(journey.id, at);
            journeys.push(journey);
            break;
          }
          case 'declare_fields': {
            const evidence = resolve(cmd.ref);
            if (evidence.category !== 'evidence')
              fail('entity.shape', '只能补充凭证定义的字段。');
            for (const field of cmd.fields)
              addAttributeMutator(
                draft,
                evidence.id,
                AttributeASTSchema.parse(field),
              );
            positions.set(evidence.id, at);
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
      if (stories.length || journeys.length)
        stageStoryChanges(
          draft,
          UpsertStoriesInputSchema.parse({ stories, journeys }),
        );
      for (const removal of removals) {
        at = removal.at;
        const { kind, ref } = removal;
        if (kind === 'story') {
          requireStory(draft, ref);
          draft.stories = draft.stories.filter(({ id }) => id !== ref);
        } else {
          if (!draft.journeys.some(({ id }) => id === ref))
            fail('journey.notFound', '找不到此旅程。');
          draft.journeys = draft.journeys.filter(({ id }) => id !== ref);
        }
      }
      for (const review of reviews) {
        at = review.at;
        const cmd = review.command;
        if (cmd.op === 'assumption') {
          const id = uniqueId(
            'assumption',
            cmd.assumption.summary,
            modelIds(draft),
          );
          recordAssumptions(draft, [
            AssumptionSchema.parse({
              ...cmd.assumption,
              id,
              status: 'ai_assumed',
            }),
          ]);
          positions.set(id, at);
        } else {
          const id = uniqueId('dispute', cmd.dispute.title, modelIds(draft));
          upsertDisputePlaybacks(draft, [
            DisputePlaybackSchema.parse({
              ...cmd.dispute,
              id,
              status: 'pending_review',
            }),
          ]);
          positions.set(id, at);
        }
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
        diagnostics: error.issues.map(({ code, message, objectId, path }) => {
          const step = /\.steps(?:\.|\[)(\d+)/u.exec(path)?.[1];
          const authored =
            objectId && step !== undefined
              ? stepPositions.get(objectId)?.[Number(step)]
              : undefined;
          return {
            ...(authored ??
              (objectId ? positions.get(objectId) : undefined) ??
              at),
            code,
            message,
          };
        }),
      };
    if (error instanceof ModelMutationError)
      return invalid(error.code, error.message);
    if (error instanceof ZodError)
      return invalid('plan.shape', error.issues[0].message);
    throw error;
  }
}
