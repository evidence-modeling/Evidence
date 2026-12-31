import type { StoryExecutionInputs } from '@evidence/acceptance-compiler';
import { operationRelsOf, type DeliveryBundle } from '@evidence/api';
import {
  openApiOperationPointer,
  type OperationUse,
} from '@evidence/api/delivery';
import { rehearsePlan, type StoryRehearsal } from '@evidence/fulfillment';
import {
  authoredStories,
  createDomainGraph,
  projectModelStories,
  type StoryExecutionPlan,
  type StoryExecutionRow,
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
} from '@evidence/schema';
import { storyReplayPolicy } from './simulationReadPolicy.js';
import { collectStoryReceipts } from './storyReceipts.js';
import { renderStoryReport } from './storyReporter.js';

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
  const domain = createDomainGraph(model);
  const label = (id: string) => domain.getEntity(id)?.label ?? id;
  const describe = ({
    storyId,
    stepId,
    step,
    entityRef,
  }: StoryExecutionRow): StepDetail => ({
    storyId,
    sourceStepId: stepId,
    operation: storyOperation('operation' in step ? step.operation : 'issue'),
    activity: step.activity,
    ...('narration' in step && step.narration && { narration: step.narration }),
    actorLabel: label(step.actorRef),
    entityLabel: label(entityRef),
    entityKind: domain.getEntity(entityRef)?.kind,
  });
  const acceptance = new Map(readiness.map((r) => [r.storyId, r]));
  const projected = new Map<string, Map<string, StoryScene>>();
  if (Array.from(plans.values()).some((plan) => plan.route === 'graph')) {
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
    const rows = new Map(plan.rows.map((row) => [row.ref, row]));
    const observed = graph
      ? undefined
      : collectStoryReceipts(domain, plan, rows, acceptance.get(source.id));
    const run = rehearsePlan(
      model,
      {
        storyId: source.id,
        inputs: execution?.storyInputs?.[source.id],
        authorizeEntitlement: execution?.authorizeEntitlement,
        ...policy(plan),
        onStep: observed?.onStep,
      },
      set,
      plan,
    );
    const facts = observed?.project(run) ?? projected.get(source.id);
    const completed = new Set(
      run.results.flatMap(({ sceneId, stepId, result }) =>
        result && 'id' in result ? [canonicalStepRef(sceneId, stepId)] : [],
      ),
    );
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
        const row = rows.get(ref);
        if (!row) return { sceneId, stepId, ref };
        const receipt = completed.has(ref) ? facts?.get(ref) : undefined;
        const sourceRef = observed?.sourceRefs.get(ref);
        const owner =
          'workObjectRef' in row.step
            ? row.ref.slice(0, row.ref.indexOf('#'))
            : row.sceneId;
        let links =
          bindings.get(canonicalStepRef(row.storyId, row.stepId)) ?? [];
        // A template lists all uses; an invocation must not borrow a sibling's binding.
        if (source.type === 'business_story')
          links = links.filter(
            ({ use }) =>
              use.businessStoryId === source.id && use.sceneId === owner,
          );
        return {
          sceneId,
          stepId,
          ref,
          ...describe(row),
          ...(sourceRef && { sourceRef }),
          bindings: links,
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
