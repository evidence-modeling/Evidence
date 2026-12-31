import type { StorySet } from '@evidence/schema';
import type { DomainGraph } from '../model/graph.js';
import { computeStepHash } from '../trace/storyResolver.js';
import type { FlowScenarioTrace, FlowStepTrace } from '../trace/types.js';
import { digestOf } from '../validation/modelDigest.js';
import {
  storyExecutionPlan,
  type StoryExecutionPlan,
} from './executionPlan.js';
import { storySources } from './storySources.js';

/** Project an occurrence, not its template. Resource bindings are executed by
 * the scene session; only evidence dependencies belong in the receipt trace. */
export function storyScenarioStep(
  graph: DomainGraph,
  flows: readonly FlowScenarioTrace[],
  sources?: StorySet,
) {
  const plans = new Map<string, StoryExecutionPlan | undefined>();
  function plan(id: string) {
    if (!plans.has(id)) {
      sources ??= storySources(graph.document);
      plans.set(id, storyExecutionPlan(graph.document, id, sources));
    }
    return plans.get(id);
  }
  return (
    flowId: string,
    stepRef: string,
    root = plan(flowId),
    observed?: ReadonlyMap<string, Readonly<Record<string, unknown>>>,
  ) => {
    if (!root?.authored || root.storyId !== flowId || root.diagnostics.length)
      return;
    if (root.route === 'graph') {
      const matches = flows.filter((flow) => flow.flowId === flowId);
      if (matches.length !== 1) return;
      const flow = matches[0]!;
      const steps = flow.steps.filter((step) => step.ref === stepRef);
      if (steps.length !== 1) return;
      return { flow, step: steps[0]!, title: root.title };
    }
    if (root.route !== 'scenes') return;
    const steps: FlowStepTrace[] = [];
    const issued = new Set<string>();
    for (const row of root.rows) {
      const { step, ref, storyId, stepId, entityRef } = row;
      if (!('operation' in step) || step.operation !== 'issue') continue;
      const entity = graph.getEntity(entityRef);
      if (entity?.category !== 'evidence') continue;
      const source = row.issue;
      const input = {
        entityId: entityRef,
        entityKind: entity.kind,
        actorRef: step.actorRef,
        activity: step.activity,
        targetActorRef: step.targetActorRef ?? source?.targetActorRef,
        asOf: step.asOf,
        basedOn: row.dependencies.filter((ref) => issued.has(ref)),
        values: observed?.get(ref) ?? source?.values ?? step.values ?? {},
      };
      steps.push({
        ...input,
        storyId,
        stepId,
        ref,
        origin: source?.origin ?? 'local',
        sequence: steps.length + 1,
        stepHash: computeStepHash(input),
        entityLabel: entity.label,
        contextRef: entity.contextRef,
        responsibleRoleRef: entity.responsibleRoleRef,
        gaps: [],
      });
      issued.add(ref);
    }
    const step = steps.find(({ ref }) => ref === stepRef);
    if (!step) return;
    const flow: FlowScenarioTrace = {
      flowId,
      flowTitle: root.title,
      source: 'authored',
      kind: 'primary',
      involvedContextRefs: [
        ...new Set(steps.flatMap((s) => s.contextRef ?? [])),
      ],
      involvedRoleRefs: [...new Set(steps.map((s) => s.actorRef))],
      steps,
      fixtures: [],
      traceDigest: digestOf(steps.map((s) => [s.ref, s.stepHash])),
    };
    return { flow, step, title: root.title };
  };
}
