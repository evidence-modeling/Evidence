import {
  expectedStoryRejectionStatus,
  isStoryNavigationRead,
  resolveOperationSemantics,
} from '../story/operationSemantics.js';
import {
  isContractContext,
  isPartyRole,
  isPreContractContext,
  type DomainModelDocument,
  type Story,
} from '@evidence/schema';
import type { DomainValidationGraph } from './validateResourceProgram.js';
import { operationDependencies } from '../story/operationFacts.js';
import type { StoryExecutionPlan } from '../story/executionPlan.js';
import { signingContextsOf } from './validateRelationship.js';
import type { ValidationCode } from './errors.js';
import {
  addIssue,
  entityOf,
  type InlineScope,
  type IssueContext,
  type ModelIndex,
  type Path,
} from './modelIndex.js';
import { isStoryInputResource } from './storyInputResource.js';
import { resolveParticipantAccess } from '../model/participantAccess.js';

function linkCode(
  story: Story,
  path: Path,
  index: ModelIndex,
): ValidationCode | undefined {
  const step =
    path[2] === 'scenes'
      ? story.scenes[Number(path[3])]?.steps[Number(path[5])]
      : undefined;
  if (step?.kind === 'reference' || path[2] === 'composition')
    return 'story.call';
  if (step?.kind === 'operation') {
    if (entityOf(index, step.objectRef)?.category === 'participant')
      return 'story.resource';
    if (
      step.operation.action === 'create' &&
      (path[6] === 'basedOn' || path[6] === 'pathParameters')
    )
      return;
  }
  return 'story.shape';
}

export function validateStorySources(
  document: DomainModelDocument,
  plans: readonly StoryExecutionPlan[],
  scopes: ReadonlyMap<string, InlineScope>,
  links: readonly { path: Path; message: string }[],
  index: ModelIndex,
  { rooted }: DomainValidationGraph,
  ctx: IssueContext,
): void {
  for (const { path, message } of links) {
    const story = document.stories[Number(path[1])]!;
    const code = linkCode(story, path, index);
    if (code) addIssue(ctx, code, path, message, story.id);
  }
  const hasDenials = document.stories.some(({ scenes }) =>
    scenes.some(({ steps }) =>
      steps.some(
        (step) => step.kind === 'operation' && step.deniedActorRefs?.length,
      ),
    ),
  );
  let signsByContract: ReadonlyMap<string, ReadonlySet<string>> | undefined;
  const permissions = new Map<
    string,
    {
      allowed: Set<string>;
      denied: Map<string, { storyId: string; path: Path }>;
    }
  >();
  for (const [i, plan] of plans.entries()) {
    const story = plan.source;
    let contractOperation = false;
    const local = new Map<string, string>();
    for (const [name, ref] of Object.entries(story.inputs)) {
      local.set(`input.${name}`, ref);
      if (plan.composite && !isStoryInputResource(entityOf(index, ref)))
        addIssue(
          ctx,
          'story.call',
          ['stories', i, 'inputs', name],
          `Unknown resource or evidence '${ref}'.`,
          story.id,
        );
    }
    for (const fixture of story.fixtures ?? [])
      local.set(fixture.id, fixture.objectRef);
    const inherited =
      story.prerequisites?.length || story.forkedFrom
        ? operationDependencies(document, story.id)
        : undefined;
    const ownPrefix = `${story.id}#`;
    const resolve = (ref: string) => {
      if (ref.startsWith(ownPrefix))
        return local.get(ref.slice(ownPrefix.length));
      return local.get(ref) ?? inherited?.get(ref)?.type;
    };
    const inline = scopes.get(story.id);
    if (inline)
      for (const row of inline.outputs.values())
        local.set(row.ref, row.step.objectRef);
    for (const [j, scene] of story.scenes.entries()) {
      for (const [k, step] of scene.steps.entries()) {
        const at = (...path: Path): Path => [
          'stories',
          i,
          'scenes',
          j,
          'steps',
          k,
          ...path,
        ];
        if (step.kind === 'narrative') {
          const objectRef = step.activity?.objectRef;
          if (objectRef && !entityOf(index, objectRef))
            addIssue(
              ctx,
              'story.reference',
              at('activity', 'objectRef'),
              `找不到故事活动的工作对象 '${objectRef}'`,
              story.id,
            );
        }
        if (step.kind !== 'operation') continue;
        const resourceRef = step.objectRef;
        const resource = entityOf(index, resourceRef)!;
        const operation = resolveOperationSemantics(resource, step.operation);
        const query = 'scope' in step;
        const participant = resource.category === 'participant';
        const report = (path: Path, message: string, code?: ValidationCode) =>
          addIssue(
            ctx,
            code ?? (participant ? 'story.resource' : 'story.reference'),
            path,
            message,
            story.id,
          );
        const contextRef =
          step.contextRef ??
          story.contextRef ??
          ('contextRef' in resource ? resource.contextRef : undefined);
        const context = entityOf(index, contextRef);
        const actor = entityOf(index, step.actorRef);
        if (isContractContext(context)) contractOperation = true;
        const row = inline?.local.get(step.id);
        const denied = step.deniedActorRefs ?? [];
        if (!participant && operation === 'create') {
          if (step.actorSlot !== undefined)
            report(
              at('actorSlot'),
              'Creating evidence cannot select a resource owner slot.',
              'story.shape',
            );
          if ('parentRef' in step && step.parentRef !== undefined)
            report(
              at('parentRef'),
              'Use basedOn or uses to identify the basis for the evidence.',
              'story.shape',
            );
        }
        if (query && !participant) {
          if (!isContractContext(context) && !isPreContractContext(context))
            report(
              at('contextRef'),
              'Expected a Contract or Pre-contract Context.',
            );
          const anchor = operation === 'read' ? step.targetRef : step.parentRef;
          let linkedContract = false;
          if (
            resource.category === 'evidence' &&
            resource.kind === 'contract' &&
            anchor !== undefined &&
            isPreContractContext(context)
          ) {
            if (!signsByContract) {
              const channels = new Map<string, Set<string>>();
              for (const edge of document.relationships) {
                const signing = signingContextsOf(edge, (ref) =>
                  entityOf(index, ref),
                );
                if (!signing) continue;
                const linked =
                  channels.get(edge.targetRef) ?? new Set<string>();
                linked.add(signing.channelId);
                channels.set(edge.targetRef, linked);
              }
              signsByContract = channels;
            }
            linkedContract =
              signsByContract.get(resource.id)?.has(context.id) === true;
          }
          if (
            resource.category !== 'evidence' ||
            (resource.contextRef !== contextRef && !linkedContract)
          )
            report(
              at('objectRef'),
              'Expected evidence owned by this context or a contract linked through its signing channel.',
            );
          const contract = isContractContext(context)
            ? entityOf(index, context.rootRefs?.[0])
            : undefined;
          if (
            !isPartyRole(actor) ||
            actor.contextRef !== contextRef ||
            (contract?.category === 'evidence' &&
              !contract.roleRefs?.includes(actor.id))
          )
            report(
              at('actorRef'),
              'Expected a party role authorized to read in this context.',
            );
        } else if (query && !isPartyRole(actor)) {
          report(
            at('actorRef'),
            'Expected a party role for this domain query.',
          );
        }
        const entitlementType =
          query && step.entitlementRef
            ? resolve(row?.entitlementRef ?? step.entitlementRef)
            : undefined;
        if (query && step.entitlementRef) {
          const entitlement = entityOf(index, entitlementType);
          const owner =
            entitlement?.category === 'participant'
              ? entityOf(index, entitlement.contextRef)
              : undefined;
          if (owner?.category !== 'context' || owner.kind !== 'domain')
            report(
              at('entitlementRef'),
              'Use the domain resource that records the entitlement as a story input. A payment receipt or role cannot stand in for that resource.',
            );
        }
        if (
          query &&
          participant &&
          (operation === 'read' || operation === 'list') &&
          expectedStoryRejectionStatus(step) !== 403
        ) {
          const grant = resolveParticipantAccess(
            resource,
            operation,
            step.actorRef,
            entitlementType,
          );
          if (!grant || grant.scope !== step.scope)
            report(
              at(step.entitlementRef ? 'entitlementRef' : 'scope'),
              'This operation, caller, scope and entitlement must match one access declaration.',
            );
        }
        if (query && operation === 'read' && step.targetRef !== undefined) {
          const target = resolve(row?.targetRef ?? step.targetRef);
          if (
            target === undefined ||
            (!isStoryNavigationRead({
              operation,
              halRel: step.halRel,
              readKind: step.readKind,
            }) &&
              target !== resourceRef)
          )
            report(
              at('targetRef'),
              `Expected an earlier single resource for '${step.targetRef}'.`,
            );
        }
        let parentType: string | undefined;
        if (query && operation === 'list') {
          if (step.parentRef !== undefined)
            parentType = resolve(row?.parentRef ?? step.parentRef);
          if (step.parentRef !== undefined && parentType === undefined)
            report(
              at('parentRef'),
              `Unknown earlier parent '${step.parentRef}'.`,
            );
          const contextualNavigation =
            step.parentRef === undefined &&
            step.readKind === 'contextual_collection' &&
            (step.halRel !== undefined || !!story.prerequisites?.length);
          if (
            participant &&
            !contextualNavigation &&
            parentType !== rooted.get(resourceRef)?.parentRef
          )
            report(
              at('parentRef'),
              'Expected the collection parent from this aggregate.',
            );
          if (
            !participant &&
            parentType !== undefined &&
            parentType !== resourceRef &&
            !(
              context?.category === 'context' &&
              context.kind === 'contract' &&
              context.rootRefs?.includes(parentType)
            ) &&
            !index.outgoing
              .get(resourceRef)
              ?.some(
                (edge) =>
                  edge.kind === 'references' && edge.targetRef === parentType,
              ) &&
            !index.outgoing
              .get(parentType)
              ?.some(
                (edge) =>
                  edge.targetRef === resourceRef &&
                  (edge.kind === 'references' || edge.kind === 'signs'),
              )
          )
            report(
              at('parentRef'),
              'Expected a resource related to this evidence collection.',
            );
        }
        if (!participant && operation === 'create' && 'uses' in step) {
          for (const [name, ref] of Object.entries(step.uses ?? {}))
            if (resolve(row?.uses[name] ?? ref) === undefined)
              report(
                at('uses', name),
                `Expected an earlier single resource at '${ref}'.`,
              );
        }
        const rejects = expectedStoryRejectionStatus(step) !== undefined;
        if (!rejects && operation !== 'list' && operation !== 'delete')
          local.set(step.id, resourceRef);
        if (!hasDenials || step.actorSlot === 'foreign') continue;
        if (participant) {
          for (const [n, role] of denied.entries()) {
            const grant = resolveParticipantAccess(
              resource,
              operation,
              role,
              entitlementType,
            );
            if (
              grant?.scope === 'global' ||
              (query &&
                grant?.scope === 'authorized' &&
                step.scope === 'authorized' &&
                !grant.condition)
            )
              report(
                at('deniedActorRefs', n),
                `Role '${role}' has unconditional access to this operation and scope.`,
                'story.permissionConflict',
              );
          }
        }
        const key = JSON.stringify([
          contextRef,
          resourceRef,
          operation,
          query ? step.scope : undefined,
          parentType,
          entitlementType,
        ]);
        let permission = permissions.get(key);
        if (!permission) {
          permission = { allowed: new Set(), denied: new Map() };
          permissions.set(key, permission);
        }
        if (!rejects) permission.allowed.add(step.actorRef);
        for (const [n, role] of denied.entries())
          if (role !== step.actorRef && !permission.denied.has(role))
            permission.denied.set(role, {
              storyId: story.id,
              path: at('deniedActorRefs', n),
            });
      }
    }
    if (story.forkedFrom && !contractOperation)
      addIssue(
        ctx,
        'story.fork',
        ['stories', i, 'forkedFrom'],
        'A breach branch requires a local operation in a Contract Context.',
        story.id,
      );
  }
  for (const { allowed, denied } of permissions.values())
    for (const [role, { storyId, path }] of denied)
      if (allowed.has(role))
        addIssue(
          ctx,
          'story.permissionConflict',
          path,
          `Conflicting permission: role '${role}' is both allowed and denied for this operation and scope.`,
          storyId,
        );
}
