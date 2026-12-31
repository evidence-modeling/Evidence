import {
  expectedStoryRejectionStatus,
  AggregateStorySchema,
  DomainStoryASTSchema,
  ReadStorySchema,
  storyExecutionLinkIssues,
  isContractContext,
  isPartyRole,
  isPreContractContext,
  isStoryNavigationRead,
  storyDependencyOutputs,
  type ContextEntityAST,
  type DomainModelDocument,
  type StorySet,
} from '@evidence/schema';
import {
  rootedAggregateRefs,
  type DomainHierarchy,
} from '../queries/domainHierarchy.js';
import { signingContextsOf } from './validateRelationship.js';
import type { ValidationCode } from './errors.js';
import {
  addIssue,
  entityOf,
  type IssueContext,
  type ModelIndex,
  type Path,
} from './modelIndex.js';
import { isStoryInputResource } from './storyInputResource.js';
import { validateDelivery } from './validateDelivery.js';
import { resolveParticipantAccess } from '../model/participantAccess.js';
import type { StoryExecutionIndex } from '../story/storySources.js';

type SystemStory = StorySet['domainStories' | 'fulfillmentStories'][number];
type SystemStep = SystemStory['steps'][number];
type Report = (path: Path, message: string, code?: ValidationCode) => void;

export type SourceIndex = ReadonlyMap<string, SystemStory>;

export function indexSystemStorySources(sources: StorySet): SourceIndex {
  const byId = new Map<string, SystemStory>();
  for (const story of sources.domainStories) byId.set(story.id, story);
  for (const story of sources.fulfillmentStories) byId.set(story.id, story);
  return byId;
}

function stepEntity(step: SystemStep): string {
  return 'entityRef' in step ? step.entityRef : step.evidenceRef;
}

export function validateStorySources(
  document: DomainModelDocument,
  execution: StoryExecutionIndex,
  systems: SourceIndex,
  index: ModelIndex,
  hierarchyOf: (context: ContextEntityAST) => DomainHierarchy,
  ctx: IssueContext,
): void {
  const { sources, domainStories, businessStories, issueStories, readStories } =
    execution;
  // Syntax on the authored scenes alone cannot check execution-only invariants
  // such as duplicate issuance sequence numbers and storytelling anchors.
  for (const [group, stories, schema, code] of [
    ['issueStories', issueStories, DomainStoryASTSchema, 'story.shape'],
    [
      'aggregateStories',
      domainStories,
      AggregateStorySchema,
      'domainStory.invalid',
    ],
    ['readStories', readStories, ReadStorySchema, 'readStory.invalid'],
  ] as const) {
    for (const [i, story] of stories.entries()) {
      const parsed = schema.safeParse(story);
      if (parsed.success) continue;
      for (const issue of parsed.error.issues) {
        const path = issue.path.filter((part) => typeof part !== 'symbol');
        if (issue.code === 'unrecognized_keys') {
          for (const key of issue.keys)
            addIssue(
              ctx,
              code,
              [group, i, ...path, key],
              issue.message,
              story.id,
            );
        } else
          addIssue(ctx, code, [group, i, ...path], issue.message, story.id);
      }
    }
  }
  for (const [i, business] of businessStories.entries()) {
    const path = ['businessStories', i];
    for (const [name, ref] of Object.entries(business.inputs))
      if (!isStoryInputResource(entityOf(index, ref)))
        addIssue(
          ctx,
          'businessStory.invalid',
          [...path, 'inputs', name],
          `Unknown resource or evidence '${ref}'.`,
          business.id,
        );
  }
  const aggregateIds = new Set(domainStories.map(({ id }) => id));
  for (const { path, message } of storyExecutionLinkIssues(sources)) {
    const [collection, i, group, , field] = path;
    if (
      typeof i !== 'number' ||
      (collection !== 'domainStories' &&
        collection !== 'businessStories' &&
        collection !== 'fulfillmentStories')
    )
      continue;
    // The expanded lineage validator distinguishes unresolved draft samples
    // (warnings) from references to future or rejected steps (errors).
    if (
      collection === 'fulfillmentStories' &&
      group === 'steps' &&
      (field === 'basedOn' || field === 'pathParameters')
    )
      continue;
    const code =
      collection === 'businessStories'
        ? 'businessStory.invalid'
        : collection === 'domainStories'
          ? 'domainStory.invalid'
          : 'story.shape';
    addIssue(ctx, code, path, message, sources[collection][i]!.id);
  }
  validateDelivery(document, sources, index, ctx);
  const hasDenials =
    sources.domainStories.some(({ steps }) =>
      steps.some(({ deniedActorRefs }) => deniedActorRefs?.length),
    ) ||
    sources.fulfillmentStories.some(({ steps }) =>
      steps.some(({ deniedActorRefs }) => deniedActorRefs?.length),
    );
  let signsByContract: ReadonlyMap<string, ReadonlySet<string>> | undefined;
  const permissions = new Map<
    string,
    {
      allowed: Set<string>;
      denied: Map<string, { report: Report; path: Path }>;
    }
  >();
  for (const collection of ['domainStories', 'fulfillmentStories'] as const) {
    for (const [i, story] of sources[collection].entries()) {
      const report: Report = (path, message, code) =>
        addIssue(
          ctx,
          code ??
            (collection === 'domainStories'
              ? 'domainStory.invalid'
              : 'story.reference'),
          [collection, i, ...path],
          message,
          story.id,
        );
      const context = entityOf(index, story.contextRef);
      const indexedDomain =
        story.type === 'domain_story' && !aggregateIds.has(story.id);
      const domainHierarchy =
        indexedDomain &&
        context?.category === 'context' &&
        context.kind === 'domain'
          ? hierarchyOf(context)
          : undefined;
      const hierarchy = domainHierarchy?.roots.some(
        ({ id }) => indexedDomain && id === story.rootEntityRef,
      )
        ? rootedAggregateRefs(domainHierarchy)
        : undefined;
      if (indexedDomain && !hierarchy)
        report(['rootEntityRef'], 'Expected a root in this domain context.');
      if (
        story.type === 'fulfillment_story' &&
        !isContractContext(context) &&
        !isPreContractContext(context)
      )
        report(['contextRef'], 'Expected a Contract or Pre-contract Context.');

      const inherited =
        story.prerequisites?.length ||
        (story.type === 'fulfillment_story' && story.forkedFrom)
          ? storyDependencyOutputs(story, systems)
          : undefined;
      const local = new Map<string, string>();
      for (const [name, ref] of Object.entries(story.inputs))
        local.set(`input.${name}`, ref);
      if (story.type === 'fulfillment_story')
        for (const fixture of story.fixtures ?? [])
          local.set(fixture.id, fixture.workObjectRef);
      const ownPrefix = `${story.id}#`;
      const resolve = (ref: string) => {
        if (ref.startsWith(ownPrefix))
          return local.get(ref.slice(ownPrefix.length));
        return local.get(ref) ?? inherited?.get(ref)?.type;
      };
      for (const [j, step] of story.steps.entries()) {
        const at = (...path: Path): Path => ['steps', j, ...path];
        const resourceRef = stepEntity(step);
        const resource = entityOf(index, resourceRef);
        const resourceIsInRoot =
          indexedDomain &&
          hierarchy?.get(resourceRef)?.rootRef === story.rootEntityRef;
        if (indexedDomain && hierarchy && !resourceIsInRoot)
          report(at('entityRef'), 'Expected a participant in this aggregate.');
        const actor = entityOf(index, step.actorRef);
        const query = step.operation === 'read' || step.operation === 'list';
        const denied = step.deniedActorRefs ?? [];
        if (query && story.type === 'fulfillment_story') {
          const anchor =
            step.operation === 'read' ? step.targetRef : step.parentRef;
          let linkedContract = false;
          if (
            resource?.category === 'evidence' &&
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
            resource?.category !== 'evidence' ||
            (resource.contextRef !== story.contextRef && !linkedContract)
          )
            report(
              at('evidenceRef'),
              'Expected evidence owned by this context or a contract linked through its signing channel.',
            );
          const contract = isContractContext(context)
            ? entityOf(index, context.rootRefs?.[0])
            : undefined;
          if (
            !isPartyRole(actor) ||
            actor.contextRef !== story.contextRef ||
            (contract?.category === 'evidence' &&
              !contract.roleRefs?.includes(actor.id))
          )
            report(
              at('actorRef'),
              'Expected a party role authorized to read in this context.',
            );
        } else if (query && indexedDomain && !isPartyRole(actor)) {
          report(
            at('actorRef'),
            'Expected a party role for this domain query.',
          );
        }
        const entitlementType =
          query && step.entitlementRef
            ? resolve(step.entitlementRef)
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
          resource?.category === 'participant' &&
          expectedStoryRejectionStatus(step) !== 403
        ) {
          const grant = resolveParticipantAccess(
            resource,
            step.operation,
            step.actorRef,
            entitlementType,
          );
          if (!grant || grant.scope !== step.scope)
            report(
              at(step.entitlementRef ? 'entitlementRef' : 'scope'),
              'This operation, caller, scope and entitlement must match one access declaration.',
            );
        }
        if (step.operation === 'read') {
          if (step.targetRef !== undefined) {
            const target = resolve(step.targetRef);
            if (
              target === undefined ||
              (!isStoryNavigationRead(step) && target !== resourceRef)
            )
              report(
                at('targetRef'),
                `Expected an earlier single resource for '${step.targetRef}'.`,
              );
          }
        }
        let parentType: string | undefined;
        if (step.operation === 'list') {
          if (step.parentRef !== undefined)
            parentType = resolve(step.parentRef);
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
            resourceIsInRoot &&
            !contextualNavigation &&
            parentType !== hierarchy?.get(resourceRef)?.parentRef
          )
            report(
              at('parentRef'),
              'Expected the collection parent from this aggregate.',
            );
          if (
            story.type === 'fulfillment_story' &&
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
          ) {
            report(
              at('parentRef'),
              'Expected a resource related to this evidence collection.',
            );
          }
        }
        if (story.type === 'fulfillment_story' && step.operation === 'issue') {
          for (const [name, ref] of Object.entries(step.uses ?? {}))
            if (resolve(ref) === undefined)
              report(
                at('uses', name),
                `Expected an earlier single resource at '${ref}'.`,
              );
        }
        const rejects = expectedStoryRejectionStatus(step) !== undefined;
        if (
          !rejects &&
          step.operation !== 'list' &&
          step.operation !== 'delete'
        )
          local.set(step.id, resourceRef);

        if (
          !hasDenials ||
          ('actorSlot' in step && step.actorSlot === 'foreign')
        )
          continue;
        if (
          resource?.category === 'participant' &&
          step.operation !== 'issue'
        ) {
          for (const [k, role] of denied.entries()) {
            const grant = resolveParticipantAccess(
              resource,
              step.operation,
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
                at('deniedActorRefs', k),
                `Role '${role}' has unconditional access to this operation and scope.`,
                'story.permissionConflict',
              );
          }
        }
        const key = JSON.stringify([
          story.contextRef,
          resourceRef,
          step.operation,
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
        for (const [k, role] of denied.entries())
          if (role !== step.actorRef && !permission.denied.has(role))
            permission.denied.set(role, {
              report,
              path: at('deniedActorRefs', k),
            });
      }
    }
  }
  for (const { allowed, denied } of permissions.values())
    for (const [role, { report, path }] of denied)
      if (allowed.has(role))
        report(
          path,
          `Conflicting permission: role '${role}' is both allowed and denied for this operation and scope.`,
          'story.permissionConflict',
        );
}
