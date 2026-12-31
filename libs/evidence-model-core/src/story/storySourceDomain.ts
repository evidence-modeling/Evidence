import type {
  AggregateStory,
  DomainStory,
  DomainStoryStep,
  ReadStoryAST,
} from '@evidence/schema';
import {
  compileInputs,
  compileQuery,
  isQuery,
  orderSteps,
  projectInputs,
  projectQuery,
  requiresStepPositions,
} from './storySourceQueries.js';
import { StorySourceProjectionError } from './storySourceProjectionError.js';

type AggregateStep = DomainStory['steps'][number];

export function compileDomainStep(step: AggregateStep): DomainStoryStep {
  const query = isQuery(step);
  const {
    operation,
    entityRef,
    actorRef,
    id,
    actorSlot,
    activity,
    sequence,
    asOf,
    deniedActorRefs,
    expect,
  } = step;
  return {
    id,
    entityRef,
    operation,
    actingRoleRef: actorRef,
    actorSlot,
    activity: activity === id ? undefined : activity,
    sequence,
    asOf,
    deniedActorRefs,
    expect,
    ...('parentRef' in step && { parentStepRef: step.parentRef }),
    ...('targetRef' in step && { targetStepRef: step.targetRef }),
    ...('entitlementRef' in step && { entitlementRef: step.entitlementRef }),
    ...('uses' in step && { uses: step.uses }),
    ...(query && {
      scope: step.scope === 'authorized' ? undefined : step.scope,
      queryParams: step.queryParams,
      halRel: step.halRel,
      readKind: step.readKind,
    }),
    values: 'values' in step ? (step.values ?? {}) : {},
    ...('values' in step &&
      step.values !== undefined &&
      Object.keys(step.values).length === 0 && { sourceValues: true }),
  };
}

export function compileDomainStory(
  story: DomainStory,
  sourceOrder: number | undefined,
): AggregateStory | ReadStoryAST {
  const { inputs, steps, origin, contextRef, ...header } = story;
  const compiledInputs = compileInputs(inputs);
  if (origin !== undefined && steps.every(isQuery)) {
    const storePosition = requiresStepPositions(steps);
    return {
      ...header,
      type: 'read_story',
      sourceOrder,
      origin,
      primaryContextRef: contextRef,
      inputs: compiledInputs,
      steps: steps.map((step, index) =>
        compileQuery(step, index + 1, storePosition),
      ),
    };
  }
  return {
    ...header,
    origin,
    contextRef,
    sourceOrder,
    inputs: compiledInputs,
    steps: steps.map(compileDomainStep),
  };
}

function projectDomainStep(
  step: DomainStoryStep,
  storyId: string,
  storyIndex: number,
  stepIndex: number,
): AggregateStep {
  const {
    id,
    actingRoleRef,
    activity,
    entityRef,
    actorSlot,
    sequence,
    asOf,
    expect,
    deniedActorRefs,
    uses,
    operation,
    parentStepRef,
    targetStepRef,
  } = step;
  const common = {
    id,
    actorRef: actingRoleRef,
    activity: activity ?? id,
    entityRef,
    actorSlot,
    sequence,
    asOf,
    expect,
    deniedActorRefs,
  };
  const values =
    step.sourceValues || Object.keys(step.values).length
      ? step.values
      : undefined;
  switch (operation) {
    case 'create':
      return { ...common, operation, parentRef: parentStepRef, uses, values };
    case 'read':
    case 'list': {
      const query = {
        ...common,
        scope: step.scope ?? ('authorized' as const),
        queryParams: step.queryParams,
        halRel: step.halRel,
      };
      if (operation === 'list') {
        const readKind =
          step.readKind === 'top_level_collection' ||
          step.readKind === 'contextual_collection'
            ? step.readKind
            : undefined;
        return {
          ...query,
          operation,
          parentRef: parentStepRef,
          readKind,
          entitlementRef: step.entitlementRef,
        };
      }
      const readKind =
        step.readKind === 'contextual_detail' ||
        step.readKind === 'async_poll_result' ||
        step.readKind === 'canonical_detail'
          ? step.readKind
          : targetStepRef === undefined
            ? 'canonical_detail'
            : undefined;
      return {
        ...query,
        operation,
        targetRef: targetStepRef,
        entitlementRef: step.entitlementRef,
        readKind,
      };
    }
    case 'update':
    case 'replace':
    case 'delete':
      if (targetStepRef === undefined) {
        throw new StorySourceProjectionError(
          `Domain step '${id}' requires a target before it can be saved.`,
          storyId,
          ['domainStories', storyIndex, 'steps', stepIndex, 'targetStepRef'],
        );
      }
      return operation === 'delete'
        ? { ...common, operation, targetRef: targetStepRef, uses }
        : { ...common, operation, targetRef: targetStepRef, uses, values };
  }
}

export function projectAggregateStory(
  story: AggregateStory,
  storyIndex: number,
): DomainStory {
  const { sourceOrder: _sourceOrder, inputs, steps, ...header } = story;
  return {
    ...header,
    inputs: projectInputs(inputs),
    steps: steps.map((step, index) =>
      projectDomainStep(step, story.id, storyIndex, index),
    ),
  };
}

export function projectStandaloneDomainQuery(
  read: ReadStoryAST,
  rootEntityRef: string,
): DomainStory {
  const {
    id,
    title,
    description,
    tags,
    origin,
    primaryContextRef,
    inputs,
    prerequisites,
    steps,
  } = read;
  return {
    type: 'domain_story',
    id,
    title,
    description,
    tags,
    origin,
    contextRef: primaryContextRef,
    rootEntityRef,
    provenance: read.provenance,
    inputs: projectInputs(inputs),
    prerequisites,
    steps: orderSteps(steps).map((step, index) => ({
      ...projectQuery(step, index + 1),
      entityRef: step.targetEntityRef,
      actorSlot: step.actorSlot,
    })),
  };
}
