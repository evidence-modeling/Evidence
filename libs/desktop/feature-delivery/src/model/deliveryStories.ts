import {
  indexDeliveryOccurrences,
  type DeliveryOccurrenceIndex,
} from '@evidence/acceptance-compiler';
import type {
  DeliveryReviewRoute,
  LiveDeliveryPreview,
} from '@evidence/desktop-contracts/delivery';

import { storyExecutionIndex, uniqueMatch } from '@evidence/model-core';
import {
  canonicalStepRef,
  type BusinessStory,
  type DomainModelDocument,
  type DomainStory,
  type FulfillmentStory,
  type StorySet,
} from '@evidence/schema';

type SystemStory = DomainStory | FulfillmentStory;
type Scene = BusinessStory['scenes'][number];
type Use = NonNullable<DeliveryReviewRoute['operationUses']>[number];

interface SourceIndex {
  byId: Map<string, BusinessStory | SystemStory>;
  generated: Map<string, SystemStory>;
  operations: WeakMap<DeliveryOccurrenceIndex, OperationFlows>;
}

function indexSources(set: StorySet, helpers: readonly string[]): SourceIndex {
  const byId = new Map<string, BusinessStory | SystemStory>();
  const generated = new Map<string, SystemStory>();
  const hidden = new Set(helpers);
  for (const story of set.businessStories) byId.set(story.id, story);
  // Inline operations are selectable through the owning story, not as stories
  // that can be reviewed or deleted independently.
  for (const items of [set.domainStories, set.fulfillmentStories]) {
    for (const story of items) {
      if (hidden.has(story.id)) generated.set(story.id, story);
      else byId.set(story.id, story);
    }
  }
  return { byId, generated, operations: new WeakMap() };
}

const sources = new WeakMap<DomainModelDocument, SourceIndex>();

/** Editor snapshots are immutable. Share the detached source projection across both tabs. */
export function deliverySources(document?: DomainModelDocument) {
  if (!document) return;
  let index = sources.get(document);
  if (!index) {
    const { sources: set, generated } = storyExecutionIndex(document);
    index = indexSources(set, generated);
    sources.set(document, index);
  }
  return index;
}

export interface DeliveryOperationFlow {
  kind: 'scenes' | 'assembly' | 'system';
  steps: ReadonlyMap<string, DeliveryOperation>;
}

type OperationFlows = Map<string, DeliveryOperationFlow>;
export interface DeliveryOperation {
  flowId: string;
  flowTitle: string;
  ref: string;
  sequence: number;
  scene?: Scene;
  sceneNumber?: number;
  system: SystemStory;
  sourceTitle: string;
  sourceRef: string;
  step: SystemStory['steps'][number];
  route?: DeliveryReviewRoute;
}

export function operationInstanceRef(use: Use) {
  return use.businessStoryId && use.sceneId
    ? `${use.businessStoryId}/${canonicalStepRef(use.sceneId, use.stepId)}`
    : canonicalStepRef(use.storyId, use.stepId);
}

const bindings = new WeakMap<
  DeliveryOccurrenceIndex,
  Map<string, DeliveryReviewRoute | null>
>();

/** A dependency grants a supporting route, never an additional authored step. */
export function operationRoutes(index: DeliveryOccurrenceIndex) {
  const cached = bindings.get(index);
  if (cached) return cached;
  const routes = new Map<string, DeliveryReviewRoute | null>();
  const bind = (key: string, route: DeliveryReviewRoute) => {
    const previous = routes.get(key);
    routes.set(
      key,
      previous === undefined || previous === route ? route : null,
    );
  };
  for (const route of index.routes.values()) {
    for (const use of route.operationUses ?? []) {
      if (use.origin !== 'explicit') continue;
      bind(operationInstanceRef(use), route);
      if (use.businessStoryId)
        bind(canonicalStepRef(use.storyId, use.stepId), route);
    }
  }
  for (const { location, route } of index.readCalls())
    bind(location.stepKey, route);
  bindings.set(index, routes);
  return routes;
}

/** A scene key and a compiled assembly occurrence need not have the same prefix. */
export function deliverySourceRefs(
  analysis: LiveDeliveryPreview,
  document: DomainModelDocument,
  id: string,
) {
  const index = indexDeliveryOccurrences(analysis);
  const flow = deliveryOperations(index, document).get(id);
  const refs = new Map<string, string>();
  if (!flow) return refs;
  for (const { scene, step, ref } of flow.steps.values()) {
    refs.set(canonicalStepRef(scene?.id ?? id, step.id), ref);
  }
  const business = deliverySources(document)?.byId.get(id);
  if (flow.kind !== 'assembly' || business?.type !== 'business_story')
    return refs;
  const assembly = business.assembly;
  const bound = uniqueMatch(index.flows.get(id));
  if (!assembly || !bound) return refs;
  // Only the matching provider return represents the root's authored slot.
  for (const binding of assembly.roleBindings ?? []) {
    const { slotStepRef, providerStoryId, returnStepId } = binding;
    const root = assembly.rootStoryRef;
    if (slotStepRef.includes('#') && !slotStepRef.startsWith(`${root}#`))
      continue;
    const slot = slotStepRef.slice(slotStepRef.indexOf('#') + 1);
    const returned = uniqueMatch(
      bound.steps.filter(
        ({ storyId, stepId, callStack }) =>
          storyId === providerStoryId &&
          stepId === returnStepId &&
          callStack?.length === 1 &&
          callStack[0]?.parentStoryId === root &&
          callStack[0].slotStepId === slot,
      ),
    );
    if (returned) refs.set(canonicalStepRef('root', slot), returned.ref);
  }
  return refs;
}

const emptyFlows: OperationFlows = new Map();

export function deliveryOperations(
  index: DeliveryOccurrenceIndex,
  document?: DomainModelDocument,
) {
  const sources = deliverySources(document);
  if (!sources) return emptyFlows;
  const cached = sources.operations.get(index);
  if (cached) return cached;
  const flows: OperationFlows = new Map();
  const routes = operationRoutes(index);
  for (const source of sources.byId.values()) {
    const id = source.id;
    const steps = new Map<string, DeliveryOperation>();
    const compiled = index.compiledSteps.get(id);
    const bound = index.storySteps.get(id);
    // An assembly can compile its prerequisites and root using their system
    // keys. Keep the compiler's exact keys; aliases stay in the expanded index.
    const assembled =
      source.type === 'business_story' &&
      source.assembly &&
      bound &&
      !index.compiled
        .get(id)
        ?.some(({ steps }) =>
          steps.some(({ ref }) => ref.startsWith(`${id}/`)),
        );
    const append = (
      system: SystemStory,
      scene?: Scene,
      sceneNumber?: number,
    ) => {
      const inline = sources.generated.has(system.id);
      for (const step of system.steps) {
        const instanceRef = scene
          ? `${id}/${canonicalStepRef(scene.id, step.id)}`
          : canonicalStepRef(id, step.id);
        const ref = assembled
          ? canonicalStepRef(system.id, step.id)
          : instanceRef;
        if (assembled && !compiled?.has(ref) && !bound?.has(ref)) continue;
        const route = routes.get(instanceRef);
        steps.set(ref, {
          flowId: id,
          flowTitle: source.title,
          ref,
          sequence: steps.size + 1,
          system,
          sourceTitle: inline ? source.title : system.title,
          sourceRef:
            !scene || inline ? ref : canonicalStepRef(system.id, step.id),
          step,
          ...(scene && { scene, sceneNumber }),
          ...(route && { route }),
        });
      }
    };
    if (source.type === 'business_story') {
      let number = 0;
      let section: string | undefined;
      for (const scene of source.scenes) {
        if (scene.sectionId !== section) {
          section = scene.sectionId;
          number++;
        }
        if (scene.kind === 'narrative') continue;
        const system =
          sources.byId.get(scene.storyRef) ??
          sources.generated.get(scene.storyRef);
        if (system && system.type !== 'business_story')
          append(system, scene, number);
      }
    } else append(source);
    flows.set(id, {
      kind:
        source.type !== 'business_story'
          ? 'system'
          : assembled
            ? 'assembly'
            : 'scenes',
      steps,
    });
  }
  sources.operations.set(index, flows);
  return flows;
}
