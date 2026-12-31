import {
  indexDeliveryOccurrences,
  type DeliveryOccurrenceIndex,
} from '@evidence/acceptance-compiler';
import type {
  DeliveryReviewRoute,
  LiveDeliveryPreview,
} from '@evidence/desktop-contracts/delivery';

import {
  selectStoryPlans,
  type StoryExecutionPlan,
  type StoryExecutionRow,
} from '@evidence/model-core';
import {
  canonicalStepRef,
  type DomainModelDocument,
  type Story,
} from '@evidence/schema';

type Use = NonNullable<DeliveryReviewRoute['operationUses']>[number];
interface SourceIndex {
  plans: StoryExecutionPlan[];
  byId: Map<string, Story>;
  operations: WeakMap<DeliveryOccurrenceIndex, OperationFlows>;
}

const sources = new WeakMap<DomainModelDocument, SourceIndex>();

/** Editor snapshots are immutable. Share the detached source projection across both tabs. */
export function deliverySources(document?: DomainModelDocument) {
  if (!document) return;
  let index = sources.get(document);
  if (!index) {
    const plans = selectStoryPlans(document);
    index = {
      plans,
      byId: new Map(plans.map(({ source }) => [source.id, source])),
      operations: new WeakMap(),
    };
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
  scene?: { id: string; sectionId: string; title: string };
  alias: string;
  sceneNumber?: number;
  system: Story;
  sourceTitle: string;
  sourceRef: string;
  step: ReturnType<typeof operationStep>;
  route?: DeliveryReviewRoute;
}

function operationStep({ step }: StoryExecutionRow) {
  if ('operation' in step) return step;
  return {
    ...step,
    operation: 'issue' as const,
    evidenceRef: step.workObjectRef,
  };
}

export function operationInstanceRef(use: Use) {
  if (use.instanceId) return use.instanceId;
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
      if (use.instanceId) bind(use.instanceId, route);
    }
  }
  for (const { location, route } of index.readCalls())
    bind(location.flowId + '/' + location.stepKey, route);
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
  for (const { alias, ref } of flow.steps.values()) refs.set(alias, ref);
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
  for (const plan of sources.plans) {
    const { storyId: id, title: flowTitle } = plan;
    const steps = new Map<string, DeliveryOperation>();
    const kind = !plan.composite
      ? 'system'
      : plan.route === 'graph'
        ? 'assembly'
        : 'scenes';
    const sections = new Map(
      plan.source.scenes.map(({ id }, i) => [id, i + 1]),
    );
    for (const row of plan.rows) {
      const system = sources.byId.get(row.storyId)!;
      const ref = kind === 'scenes' ? row.instanceId : row.ref;
      const { sceneId, sectionId, title } = row;
      const route = routes.get(row.instanceId);
      // A prerequisite belongs to its own story unless actually bound or
      // compiled as part of this invocation.
      if (
        kind === 'system' &&
        system.id !== id &&
        !route &&
        !index.storySteps.get(id)?.has(ref) &&
        !index.compiledSteps.get(id)?.has(ref)
      )
        continue;
      steps.set(ref, {
        flowId: id,
        flowTitle,
        ref,
        alias: row.alias,
        sequence: steps.size + 1,
        system,
        sourceTitle: system.title,
        sourceRef:
          system.id === id ? ref : canonicalStepRef(system.id, row.stepId),
        step: operationStep(row),
        ...(plan.composite && {
          scene: { id: sceneId, sectionId, title },
          sceneNumber: sections.get(sectionId),
        }),
        ...(route && { route }),
      });
    }
    flows.set(id, { kind, steps });
  }
  sources.operations.set(index, flows);
  return flows;
}
