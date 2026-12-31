import type { DomainGraph } from '../model/graph.js';
import { computeStepHash } from '../trace/storyResolver.js';
import type { FlowScenarioTrace, FlowStepTrace } from '../trace/types.js';
import { digestOf } from '../validation/modelDigest.js';
import {
  storyExecutionPlan,
  storyPlanTarget,
  type StoryExecutionPlan,
} from './executionPlan.js';

/** Project an occurrence, not its template. Resource bindings are executed by
 * the scene session; only evidence dependencies belong in the receipt trace. */
export function storyScenarioStep(
  graph: DomainGraph,
  flows: readonly FlowScenarioTrace[],
) {
  const plans = new Map<string, StoryExecutionPlan | undefined>();
  function plan(id: string) {
    if (!plans.has(id)) plans.set(id, storyExecutionPlan(graph.document, id));
    return plans.get(id);
  }
  return (
    flowId: string,
    stepRef: string,
    root = plan(flowId),
    observed?: ReadonlyMap<string, Readonly<Record<string, unknown>>>,
  ) => {
    if (!root || root.storyId !== flowId) return;
    const target = storyPlanTarget(root, stepRef);
    if (
      !target ||
      ('operation' in target.step && target.step.operation !== 'issue')
    )
      return;
    const matches = flows.filter((flow) => flow.flowId === flowId);
    if (matches.length > 1) return;
    const trace = matches[0];
    if (trace && !observed) {
      const steps = trace.steps.filter((step) => step.ref === target.ref);
      if (steps.length !== 1) return;
      return { flow: trace, step: steps[0]!, title: root.title };
    }
    const steps: FlowStepTrace[] = [];
    const issued = new Set<string>();
    for (const row of root.rows) {
      const { step, ref, storyId, stepId, entityRef } = row;
      if ('operation' in step && step.operation !== 'issue') continue;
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
    const step = steps.find(({ ref }) => ref === target.ref);
    if (!step) return;
    const flow: FlowScenarioTrace = {
      flowId,
      flowTitle: root.title,
      source: 'authored',
      kind: trace?.kind ?? root.source.kind ?? 'primary',
      involvedContextRefs: [
        ...new Set(steps.flatMap((s) => s.contextRef ?? [])),
      ],
      involvedRoleRefs: [...new Set(steps.map((s) => s.actorRef))],
      steps,
      fixtures: trace?.fixtures ?? [],
      traceDigest: digestOf(steps.map((s) => [s.ref, s.stepHash])),
    };
    return { flow, step, title: root.title };
  };
}
