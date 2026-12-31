import type { StoryExecutionInputs } from '@evidence/acceptance-compiler';
import {
  operationRelsOf,
  storyReplayPolicy,
  type DeliveryBundle,
} from '@evidence/api';
import {
  openApiOperationPointer,
  type OperationUse,
} from '@evidence/api/delivery';
import { rehearsePlan, type StoryRehearsal } from '@evidence/fulfillment';
import {
  createDomainGraph,
  occurrenceScene,
  projectModelStories,
  selectStoryPlans,
  type StoryExecutionPlan,
  type StoryExecutionRow,
  type FlowReadinessInput,
  type StoryScene,
} from '@evidence/model-core';
import {
  canonicalStepRef,
  compactCanonicalJson,
  type Story,
  type StoryOperation,
  type DomainModelDocument,
} from '@evidence/schema';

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
  alias: string;
  instanceId: string;
  sourceRef?: string;
  timelineId?: string;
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
  const instances = new Map<string, StoryOperationBinding[]>();
  const templates = new Map<string, StoryOperationBinding[]>();
  for (const route of delivery.routes) {
    if (!route.operationUses) continue;
    const { method, path, operationId } = route;
    const pointer = openApiOperationPointer(path, method);
    const relations = [...(rels.get(route.id) ?? [])];
    for (const use of route.operationUses) {
      if (!use.instanceId) continue;
      const binding = { operationId, method, path, pointer, relations, use };
      const entries = instances.get(use.instanceId) ?? [];
      entries.push(binding);
      instances.set(use.instanceId, entries);
      const key = canonicalStepRef(use.storyId, use.stepId);
      const calls = templates.get(key) ?? [];
      calls.push(binding);
      templates.set(key, calls);
    }
  }
  // Only a template's own declaration lists all its callers. An execution
  // without a grant must never inherit one from another root or invocation.
  return (row: StoryExecutionRow, template: boolean) =>
    template && row.storyId === row.rootId
      ? (templates.get(canonicalStepRef(row.storyId, row.stepId)) ?? [])
      : (instances.get(row.instanceId) ?? []);
}

/** Source declarations determine membership and order. Traces only add facts to a selected occurrence. */
export function projectStoryReports(
  model: DomainModelDocument,
  delivery: DeliveryBundle,
  readiness: readonly FlowReadinessInput[] = [],
  selection?: { targetFlow?: string },
  execution?: StoryExecutionInputs,
): StoryReports {
  const catalog = selectStoryPlans(model);
  const plans = selectStoryPlans(catalog, { rootId: selection?.targetFlow });
  const roots = new Set(selectStoryPlans(catalog, { rootsOnly: true }));
  const bindings = operationBindings(delivery);
  const policy = storyReplayPolicy(() => delivery);
  const domain = createDomainGraph(model);
  const label = (id: string) => domain.getEntity(id)?.label ?? id;
  const describe = ({
    storyId,
    stepId,
    step,
    alias,
    instanceId,
    action,
    issue,
    entityRef,
  }: StoryExecutionRow): StepDetail => ({
    storyId,
    sourceStepId: stepId,
    alias,
    instanceId,
    ...(issue && { sourceRef: issue.ref }),
    operation: action,
    activity: step.activity,
    ...('narration' in step && step.narration && { narration: step.narration }),
    actorLabel: label(step.actorRef),
    entityLabel: label(entityRef),
    entityKind: domain.getEntity(entityRef)?.kind,
  });
  const acceptance = new Map(readiness.map((r) => [r.storyId, r]));
  const projected = new Map<string, Map<string, StoryScene>>();
  if (plans.some((plan) => plan.route === 'graph')) {
    const { projections } = projectModelStories(model, {
      readiness,
      targetFlowId: selection?.targetFlow,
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
    const template = !roots.has(plan);
    const calls = new Set(
      plan.timeline
        .filter((item) => item.text === undefined)
        .map((item) => item.id),
    );
    const root = source.composition?.rootStoryRef;
    const graphCall =
      graph && root
        ? plan.timeline.find((item) => item.storyId === root)?.id
        : undefined;
    function timelineId(row: StoryExecutionRow) {
      if (graph && row.issue) return graphCall;
      if (calls.has(row.sceneId)) return row.sceneId;
      // A materialized query prerequisite belongs to its enclosing call,
      // even when a sibling declares a query with the same local step name.
      for (let i = row.path.length - 1; i > 0; i--) {
        const parent = row.path.slice(0, i).join('.');
        if (calls.has(parent)) return parent;
      }
      return undefined;
    }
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
      plan,
    );
    const facts = observed?.project(run) ?? projected.get(source.id);
    if (graph && facts) {
      // Graph projection numbers only issuances. The report also shows
      // resource prerequisites, so translate every link via its exact ref.
      const byRef = new Map<string, { ref: string; sequence: number }>();
      const byIndex = new Map<number, { ref: string; sequence: number }>();
      for (const [index, { sceneId, stepId }] of run.steps.entries()) {
        const ref = canonicalStepRef(sceneId, stepId);
        const scene = facts.get(ref);
        if (!scene) continue;
        const position = { ref, sequence: index + 1 };
        byRef.set(ref, position);
        byIndex.set(scene.stepIndex, position);
      }
      for (const [ref, position] of byRef)
        facts.set(
          ref,
          occurrenceScene(facts.get(ref)!, position, byIndex, byRef),
        );
    }
    const completed = new Set(
      run.results.flatMap(({ sceneId, stepId, result }) =>
        result && 'id' in result ? [canonicalStepRef(sceneId, stepId)] : [],
      ),
    );
    return {
      ...run,
      ...(plan.composite
        ? {
            timeline: plan.timeline.map((scene) => ({
              id: scene.id,
              sectionId: scene.sectionId,
              title: scene.title,
              ...(scene.text !== undefined && { text: scene.text }),
            })),
          }
        : {
            contextLabel: label(
              source.contextRef ?? plan.rows[0]?.contextRef ?? source.id,
            ),
          }),
      steps: run.steps.map(({ sceneId, stepId }) => {
        const ref = canonicalStepRef(sceneId, stepId);
        const row = rows.get(ref);
        if (!row)
          throw new Error(`Unknown replay occurrence ${source.id}/${ref}`);
        const receipt = completed.has(ref) ? facts?.get(ref) : undefined;
        const call = plan.composite && timelineId(row);
        return {
          sceneId,
          stepId,
          ref,
          ...describe(row),
          ...(call && call !== sceneId && { timelineId: call }),
          bindings: bindings(row, template),
          ...(receipt && { receipt }),
        };
      }),
    };
  };
  return {
    kind: 'StoryReports' as const,
    source: { modelId: delivery.modelId, modelDigest: delivery.digests.model },
    stories: plans.map((plan) => ({
      ...plan.source,
      draft: plan.narrativeOnly,
      replay: replay(plan),
      readiness: acceptance.get(plan.storyId),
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

export function renderStoryReports({ stories }: StoryReports) {
  return { 'story.md': renderStoryReport(stories, { markdown: true }) + '\n' };
}
