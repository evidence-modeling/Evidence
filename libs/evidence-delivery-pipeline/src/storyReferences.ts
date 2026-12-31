import type { StoryExecutionInputs } from '@evidence/acceptance-compiler';
import { operationRelsOf, type DeliveryBundle } from '@evidence/api';
import {
  openApiOperationPointer,
  type OperationUse,
} from '@evidence/api/delivery';
import { rehearseStory, type StoryRehearsal } from '@evidence/fulfillment';
import {
  projectModelStories,
  storyExecutionPlans,
  storySources,
  type FlowReadinessInput,
  type StoryScene,
} from '@evidence/model-core';
import {
  canonicalStepRef,
  compactCanonicalJson,
  type BusinessStory,
  type DomainModelDocument,
  type DomainStory,
  type FulfillmentStory,
} from '@evidence/schema';
import { renderStoryReport } from './storyReporter.js';

type SystemStory = DomainStory | FulfillmentStory;
type Source = BusinessStory | SystemStory;
type Step = SystemStory['steps'][number];

export interface StoryOperationBinding {
  operationId: string;
  method: string;
  path: string;
  pointer: string;
  relations: string[];
  use: OperationUse;
}

interface StepDetail {
  storyId: string;
  sourceStepId: string;
  sourceRef?: string;
  operation: Step['operation'];
  activity: string;
  narration?: string;
  actorLabel: string;
  entityLabel: string;
  entityKind?: string;
}

interface Replay extends Omit<StoryRehearsal, 'steps'> {
  steps: (Partial<StepDetail> & {
    sceneId: string;
    stepId: string;
    ref: string;
    receipt?: StoryScene;
    bindings?: StoryOperationBinding[];
  })[];
}

interface StoryReports {
  kind: 'StoryReports';
  source: { modelId: string; modelDigest: string };
  businessStories: (BusinessStory & {
    draft: boolean;
    replay?: Replay;
    readiness?: FlowReadinessInput;
  })[];
  systemStories: ((
    | Omit<DomainStory, 'steps'>
    | Omit<FulfillmentStory, 'steps'>
  ) & {
    contextLabel: string;
    steps: (Step & StepDetail & { bindings: StoryOperationBinding[] })[];
    replay: Replay;
    readiness?: FlowReadinessInput;
  })[];
}

export type StoryReport = (
  | StoryReports['businessStories']
  | StoryReports['systemStories']
)[number];

function operationBindings(delivery: DeliveryBundle) {
  const rels = operationRelsOf(delivery);
  const byStep = new Map<string, StoryOperationBinding[]>();
  for (const route of delivery.routes) {
    if (!route.operationUses) continue;
    const { method, path, operationId } = route;
    const pointer = openApiOperationPointer(path, method);
    const relations = [...(rels.get(route.id) ?? [])];
    for (const use of route.operationUses) {
      const key = canonicalStepRef(use.storyId, use.stepId);
      const entries = byStep.get(key) ?? [];
      entries.push({ operationId, method, path, pointer, relations, use });
      byStep.set(key, entries);
    }
  }
  return byStep;
}

/** Source declarations determine membership and order. Traces only add facts to a selected occurrence. */
export function projectStoryReports(
  model: DomainModelDocument,
  delivery: DeliveryBundle,
  readiness: readonly FlowReadinessInput[] = [],
  selection?: { targetFlow?: string; detailedReplay?: boolean },
  execution?: StoryExecutionInputs,
): StoryReports {
  const set = storySources(model);
  const systems = [...set.domainStories, ...set.fulfillmentStories];
  const byId = new Map<string, SystemStory>(systems.map((s) => [s.id, s]));
  const plans = new Map(
    storyExecutionPlans(model, set)
      .filter((p) => p.authored)
      .map((p) => [p.storyId, p]),
  );
  const selected = (story: Source) =>
    plans.has(story.id) &&
    (selection?.targetFlow === undefined || selection.targetFlow === story.id);
  const business = set.businessStories.filter(selected);
  const engineering = systems.filter(selected);
  const bindings =
    engineering.length || (selection?.detailedReplay && business.length)
      ? operationBindings(delivery)
      : undefined;
  const readRoles = new Map<string, readonly string[]>();
  for (const route of delivery.routes) {
    if (route.method !== 'GET') continue;
    for (const use of route.operationUses ?? []) {
      if (use.origin === 'explicit')
        readRoles.set(
          canonicalStepRef(use.storyId, use.stepId),
          route.allowedPartyRoleRefs,
        );
    }
  }
  const entities = new Map(model.entities.map((entity) => [entity.id, entity]));
  const label = (id: string) => entities.get(id)?.label ?? id;
  const describe = (storyId: string, step: Step) => {
    const target = 'entityRef' in step ? step.entityRef : step.evidenceRef;
    return {
      storyId,
      sourceStepId: step.id,
      operation: step.operation,
      activity: step.activity,
      ...(step.operation === 'issue' &&
        step.narration && { narration: step.narration }),
      actorLabel: label(step.actorRef),
      entityLabel: label(target),
      entityKind: entities.get(target)?.kind,
    };
  };
  const acceptance = new Map(readiness.map((r) => [r.storyId, r]));
  const graphStories = new Set(
    [...business, ...engineering].filter(
      (s) => plans.get(s.id)?.route === 'graph',
    ),
  );
  const projections = new Map(
    graphStories.size
      ? projectModelStories(model, {
          readiness,
          targetFlowId: selection?.targetFlow,
          allFlows: true,
        }).projections.map((projection) => [projection.flowId, projection])
      : [],
  );
  const replay = (source: Source) => {
    const graph = graphStories.has(source);
    const facts = new Map<string, StoryScene>();
    if (graph) {
      const projection = projections.get(source.id);
      for (const scene of projection?.receiptTrace?.prerequisiteScenes ?? [])
        if (scene.stepRef) facts.set(scene.stepRef, scene);
      for (const scene of projection?.scenes ?? [])
        if (scene.stepRef) facts.set(scene.stepRef, scene);
    }
    // A provider or fork prefix can author a different step from the scene template.
    const observed = new Map<string, StepDetail>();
    let templates: ReadonlyMap<string, string>;
    const run = rehearseStory(
      model,
      {
        storyId: source.id,
        inputs: execution?.storyInputs?.[source.id],
        authorizeEntitlement: execution?.authorizeEntitlement,
        onPrepared: graph
          ? undefined
          : (_, ids) => {
              templates = ids;
            },
        canRead: graph
          ? undefined
          : ({ scene, step }) => {
              const id = templates.get(scene.story.id) ?? scene.story.id;
              const roles = readRoles.get(canonicalStepRef(id, step.id));
              return (
                !!roles && (!roles.length || roles.includes(step.actorRef))
              );
            },
        useActorSlots: !graph,
        onStep: graph
          ? undefined
          : ({ scene, step }, _result, { issue, storyId }) => {
              const detail: StepDetail = describe(
                issue?.step.storyId ?? storyId,
                step,
              );
              if (issue) {
                detail.sourceStepId = issue.step.id;
                detail.sourceRef = issue.step.ref;
              }
              observed.set(canonicalStepRef(scene.id, step.id), detail);
            },
      },
      set,
    );
    const scenes = new Map(
      source.type === 'business_story'
        ? source.scenes.map((scene) => [scene.id, scene])
        : [],
    );
    return {
      ...run,
      steps: run.steps.map(({ sceneId, stepId }) => {
        const ref = canonicalStepRef(sceneId, stepId);
        const receipt = facts.get(ref);
        const scene = scenes.get(sceneId);
        const storyId =
          receipt?.storyId ??
          (scene && scene.kind !== 'narrative' ? scene.storyRef : sceneId);
        let detail = observed.get(ref);
        if (!detail) {
          const step = byId
            .get(storyId)
            ?.steps.find((step) => step.id === (receipt?.stepId ?? stepId));
          if (step) detail = describe(storyId, step);
        }
        let links: StoryOperationBinding[] | undefined;
        if (selection?.detailedReplay && detail) {
          links =
            bindings!.get(
              canonicalStepRef(detail.storyId, detail.sourceStepId),
            ) ?? [];
          // A template lists all uses; an invocation must not borrow a sibling's binding.
          if (source.type === 'business_story') {
            links = links.filter(
              ({ use }) =>
                !use.businessStoryId ||
                (use.businessStoryId === source.id &&
                  (!scene || use.sceneId === scene.id)),
            );
          }
        }
        return {
          sceneId,
          stepId,
          ref,
          ...detail,
          ...(links && { bindings: links }),
          ...(receipt && { receipt }),
        };
      }),
    };
  };
  return {
    kind: 'StoryReports' as const,
    source: { modelId: delivery.modelId, modelDigest: delivery.digests.model },
    businessStories: business.map((story) => {
      const draft = plans.get(story.id)!.narrativeOnly;
      return {
        ...story,
        draft,
        ...(draft && !selection?.detailedReplay
          ? {}
          : { replay: replay(story) }),
        readiness: acceptance.get(story.id),
      };
    }),
    systemStories: engineering.map((story) => ({
      ...story,
      contextLabel: label(story.contextRef),
      steps: story.steps.map((step) => ({
        ...describe(story.id, step),
        ...step,
        bindings: bindings!.get(canonicalStepRef(story.id, step.id)) ?? [],
      })),
      replay: replay(story),
      readiness: acceptance.get(story.id),
    })),
  };
}

export function publishStoryReports(
  model: DomainModelDocument,
  delivery: DeliveryBundle,
  readiness?: readonly FlowReadinessInput[],
  execution?: StoryExecutionInputs,
) {
  const reports = projectStoryReports(
    model,
    delivery,
    readiness,
    undefined,
    execution,
  );
  return {
    'stories.json': compactCanonicalJson(reports) + '\n',
    ...renderStoryReports(reports),
  };
}

export function renderStoryReports({
  businessStories,
  systemStories,
}: StoryReports) {
  return {
    'story.md':
      renderStoryReport(businessStories, {
        markdown: true,
        publication: 'business',
      }) + '\n',
    'system.md':
      renderStoryReport(systemStories, {
        markdown: true,
        publication: 'system',
      }) + '\n',
  };
}
