import type { StoryExecutionInputs } from '@evidence/acceptance-compiler';
import { operationRelsOf, type DeliveryBundle } from '@evidence/api';
import {
  openApiOperationPointer,
  type OperationUse,
} from '@evidence/api/delivery';
import { rehearsePlan, type StoryRehearsal } from '@evidence/fulfillment';
import {
  authoredStories,
  occurrenceScene,
  projectModelStories,
  type StoryExecutionPlan,
  storyExecutionPlans,
  storySources,
  type FlowReadinessInput,
  type StoryScene,
} from '@evidence/model-core';
import {
  canonicalStepRef,
  compactCanonicalJson,
  storyOperation,
  type Story,
  type StoryOperation,
  type DomainModelDocument,
  type DomainStory,
  type FulfillmentStory,
} from '@evidence/schema';
import { storyReplayPolicy } from './simulationReadPolicy.js';
import { renderStoryReport } from './storyReporter.js';

type SystemStory = DomainStory | FulfillmentStory;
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
  operation: StoryOperation;
  activity: string;
  narration?: string;
  actorLabel: string;
  entityLabel: string;
  entityKind?: string;
}

interface Replay extends Omit<StoryRehearsal, 'steps'> {
  contextLabel?: string;
  /** Flatten nested references only for reading; the source scenes stay intact. */
  timeline?: { id: string; sectionId: string; title: string; text?: string }[];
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
  stories: StoryReport[];
}
export type StoryReport = Story & {
  draft: boolean;
  replay: Replay;
  readiness?: FlowReadinessInput;
};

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
  selection?: { targetFlow?: string },
  execution?: StoryExecutionInputs,
): StoryReports {
  const set = storySources(model);
  const systems = [...set.domainStories, ...set.fulfillmentStories];
  const byId = new Map<string, SystemStory>(systems.map((s) => [s.id, s]));
  const plans = new Map(
    storyExecutionPlans(model, set)
      .filter(
        (p) =>
          p.authored &&
          (selection?.targetFlow === undefined ||
            p.storyId === selection.targetFlow),
      )
      .map((p) => [p.storyId, p]),
  );
  const bindings = operationBindings(delivery);
  const policy = storyReplayPolicy(() => delivery);
  const entities = new Map(model.entities.map((entity) => [entity.id, entity]));
  const label = (id: string) => entities.get(id)?.label ?? id;
  const describe = (storyId: string, step: Step) => {
    const target = 'entityRef' in step ? step.entityRef : step.evidenceRef;
    return {
      storyId,
      sourceStepId: step.id,
      operation: storyOperation(step.operation),
      activity: step.activity,
      ...(step.operation === 'issue' &&
        step.narration && { narration: step.narration }),
      actorLabel: label(step.actorRef),
      entityLabel: label(target),
      entityKind: entities.get(target)?.kind,
    };
  };
  const acceptance = new Map(readiness.map((r) => [r.storyId, r]));
  const issuances = new Set(model.stories.map((story) => story.id));
  const projected = new Map<string, Map<string, StoryScene>>();
  const hasReceipts = Array.from(plans.values()).some(
    (plan) =>
      plan.route === 'graph' ||
      plan.occurrences.some((call) => issuances.has(call.storyRef)),
  );
  if (hasReceipts) {
    const { projections } = projectModelStories(model, {
      readiness,
      allFlows: true,
    });
    for (const projection of projections) {
      const facts = new Map<string, StoryScene>();
      for (const scene of projection.receiptTrace?.prerequisiteScenes ?? [])
        if (scene.stepRef) facts.set(scene.stepRef, scene);
      for (const scene of projection.scenes)
        if (scene.stepRef) facts.set(scene.stepRef, scene);
      projected.set(projection.flowId, facts);
    }
  }
  const replay = (plan: StoryExecutionPlan): Replay => {
    const { source } = plan;
    const graph = plan.route === 'graph';
    const issued = new Set<string>();
    // A provider or fork prefix can author a different step from the scene template.
    const observed = new Map<string, StepDetail>();
    const run = rehearsePlan(
      model,
      {
        storyId: source.id,
        inputs: execution?.storyInputs?.[source.id],
        authorizeEntitlement: execution?.authorizeEntitlement,
        ...policy(plan),
        onStep: graph
          ? undefined
          : ({ scene, step }, _result, { issue, storyId }) => {
              if (step.operation === 'issue' && _result && 'id' in _result)
                issued.add(canonicalStepRef(scene.id, step.id));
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
      plan,
    );
    const scenes = new Map(
      source.type === 'business_story'
        ? source.scenes.map((scene) => [scene.id, scene])
        : [],
    );
    // Materialized calls use the receipt facts for their own lineage. Remap
    // links and ordinals inside that call, even when two calls share a template.
    const facts = graph
      ? projected.get(source.id)
      : new Map<string, StoryScene>();
    if (!graph && facts && source.type === 'business_story') {
      const root = source.assembly?.rootStoryRef;
      const bound =
        root && plan.occurrences.find((o) => o.storyRef === root)?.sceneId;
      const groups = new Map<
        string,
        Map<string, { ref: string; sequence: number; scene: StoryScene }>
      >();
      for (const [i, { sceneId, stepId }] of run.steps.entries()) {
        const ref = canonicalStepRef(sceneId, stepId);
        const op = observed.get(ref);
        if (op?.operation.action !== 'create' || !issued.has(ref)) continue;
        const call = scenes.get(sceneId);
        if (
          !call ||
          call.kind !== 'fulfillment' ||
          Object.keys(call.bindings).length
        )
          continue;
        const projection = projected.get(
          sceneId === bound ? source.id : call.storyRef,
        );
        const original =
          op.sourceRef ?? canonicalStepRef(op.storyId, op.sourceStepId);
        const scene = projection?.get(original);
        if (
          !scene ||
          scene.storyId !== op.storyId ||
          scene.stepId !== op.sourceStepId
        )
          continue;
        const group = groups.get(sceneId) ?? new Map();
        group.set(original, { ref, sequence: i + 1, scene });
        groups.set(sceneId, group);
      }
      for (const group of groups.values()) {
        const indices = new Map(
          Array.from(group.values(), (v) => [v.scene.stepIndex, v]),
        );
        for (const op of group.values())
          facts.set(op.ref, occurrenceScene(op.scene, op, indices, group));
      }
    }
    return {
      ...run,
      ...(source.type === 'business_story'
        ? {
            timeline: source.scenes.map((scene) => ({
              id:
                scene.kind === 'narrative' || !graph
                  ? scene.id
                  : scene.kind === 'domain'
                    ? scene.storyRef
                    : source.id,
              sectionId: scene.sectionId,
              title: scene.title,
              ...(scene.kind === 'narrative' && { text: scene.text }),
            })),
          }
        : { contextLabel: label(source.contextRef) }),
      steps: run.steps.map(({ sceneId, stepId }) => {
        const ref = canonicalStepRef(sceneId, stepId);
        const receipt = facts?.get(ref);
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
        if (detail) {
          links =
            bindings.get(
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
    stories: authoredStories(model)
      .filter((story) => plans.has(story.id))
      .map((story) => {
        const plan = plans.get(story.id)!;
        return {
          ...story,
          draft: plan.narrativeOnly,
          replay: replay(plan),
          readiness: acceptance.get(story.id),
        };
      }),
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

export function renderStoryReports({ stories }: StoryReports) {
  return { 'story.md': renderStoryReport(stories, { markdown: true }) + '\n' };
}
