import {
  expectedStoryRejectionStatus,
  resolveOperationSemantics,
  tryResolveOperationSemantics,
  type ResolvedOperationStep,
} from './operationSemantics.js';
import {
  type ContextEntityAST,
  type EntityAST,
  type OperationStep,
  type RelationshipAST,
  type Story,
} from '@evidence/schema';
import {
  indexDomainHierarchies,
  rootedAggregateRefs,
  type DomainHierarchy,
  type RootedParticipant,
} from '../queries/domainHierarchy.js';
import { isStoryWorkObject } from '../queries/storyWorkObject.js';
import { signingContextsOf } from '../validation/validateRelationship.js';
import { StorySourceProjectionError } from './storySourceProjectionError.js';

export interface Owner {
  contextRef: string;
  rootEntityRef?: string;
}

export type ResolveOwner = (story: Story, step: OperationStep) => Owner;

export function operationOwners(
  stories: readonly Story[],
  entities: readonly EntityAST[],
  relationships: readonly RelationshipAST[],
  modelNodes?: ReadonlyMap<string, EntityAST>,
) {
  const nodes = modelNodes ?? new Map(entities.map((node) => [node.id, node]));
  const aggregates = new Map<string, ReadonlyMap<string, RootedParticipant>>();
  let hierarchy: ((context: ContextEntityAST) => DomainHierarchy) | undefined;
  return (story: Story, step: OperationStep): Owner => {
    const node = nodes.get(step.objectRef);
    const location = `${story.id}#${step.id}: '${step.objectRef}'`;
    const invalid = (message: string) =>
      StorySourceProjectionError.atStep(
        message,
        stories,
        story,
        step,
        'objectRef',
      );
    if (!node && modelNodes)
      throw invalid(
        `${story.id}#${step.id}: unknown target '${step.objectRef}'`,
      );
    if (node && node.category !== 'participant' && !isStoryWorkObject(node))
      throw invalid(`${location} is not an operation target`);
    if (node && !tryResolveOperationSemantics(node, step.operation))
      throw StorySourceProjectionError.atStep(
        `${story.id}#${step.id}: Cannot ${step.operation.action} a ${node.category} node`,
        stories,
        story,
        step,
        'operation',
      );
    const contextRef = step.contextRef ?? story.contextRef ?? node?.contextRef;
    if (!contextRef) throw invalid(`${location} has no context`);
    if (node && contextRef !== node.contextRef) {
      const signedContract =
        node.category === 'evidence' &&
        node.kind === 'contract' &&
        step.operation.action === 'read' &&
        (('targetRef' in step && step.targetRef) ||
          ('parentRef' in step && step.parentRef)) &&
        relationships.some(
          (edge) =>
            edge.targetRef === node.id &&
            signingContextsOf(edge, (id) => nodes.get(id))?.channelId ===
              contextRef,
        );
      if (!signedContract)
        throw invalid(`${location} does not belong to context '${contextRef}'`);
    }
    const root =
      step.rootEntityRef ??
      (story.contextRef &&
      step.contextRef &&
      step.contextRef !== story.contextRef
        ? undefined
        : story.rootEntityRef);
    if (!node)
      return root ? { contextRef, rootEntityRef: root } : { contextRef };
    if (node.category !== 'participant') {
      if (root)
        throw invalid(`${location} cannot belong to aggregate '${root}'`);
      return { contextRef };
    }
    const context = nodes.get(contextRef);
    if (!context) return { contextRef, rootEntityRef: root ?? node.id };
    if (context.category !== 'context' || context.kind !== 'domain')
      throw invalid(`${location} requires a domain context`);
    let members = aggregates.get(contextRef);
    if (!members) {
      hierarchy ??= indexDomainHierarchies({ entities, relationships });
      members = rootedAggregateRefs(hierarchy(context));
      aggregates.set(contextRef, members);
    }
    const inferred = members.get(node.id)?.rootRef;
    if (!inferred || (root && root !== inferred))
      throw invalid(
        `${location} has no unique path to ${root ? `aggregate '${root}'` : 'a domain root'}`,
      );
    return { contextRef, rootEntityRef: inferred };
  };
}

export function leafOwner(story: Story, ownerOf: ResolveOwner) {
  if (story.composition || story.scenes.length !== 1) return;
  let common: Owner | undefined;
  for (const step of story.scenes[0]!.steps) {
    // Structured activities annotate the existing operation scope. Plain
    // narrative steps delimit inline calls and keep their own output aliases.
    if (step.kind === 'narrative' && step.activity) continue;
    if (step.kind !== 'operation') return;
    if (
      'entitlementRef' in step &&
      step.entitlementRef &&
      !step.entitlementRef.startsWith('input.')
    )
      return;
    const owner = ownerOf(story, step);
    if (
      common &&
      (common.contextRef !== owner.contextRef ||
        common.rootEntityRef !== owner.rootEntityRef)
    )
      return;
    common = owner;
  }
  return common;
}

export function emitsInstance(step: OperationStep) {
  const { operation } = step;
  return (
    operation.action !== 'delete' &&
    !(operation.action === 'read' && operation.cardinality === 'many') &&
    expectedStoryRejectionStatus(step) === undefined
  );
}

export function resolveStep(
  nodes: ReadonlyMap<string, EntityAST>,
  step: OperationStep,
): ResolvedOperationStep {
  const { kind, objectRef, operation, contextRef, rootEntityRef, ...fields } =
    step;
  const node = nodes.get(objectRef);
  if (!node) throw new Error(`${step.id}: unknown target '${objectRef}'`);
  const method = resolveOperationSemantics(node, operation);
  const objectKind = node.category === 'participant' ? 'resource' : 'evidence';
  if (objectKind === 'evidence' && method === 'create') {
    delete fields.actorSlot;
    if ('parentRef' in fields) delete fields.parentRef;
  }
  // Operation semantics checks the target/action pair before flattening the source union.
  return {
    ...fields,
    objectRef,
    objectKind,
    operation: method,
  } as ResolvedOperationStep;
}
