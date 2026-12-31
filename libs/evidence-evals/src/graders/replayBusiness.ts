import { rehearsePlan } from '@evidence/fulfillment';
import { storyExecutionIndex, storyExecutionPlans } from '@evidence/model-core';
import { simulationOptions } from '@evidence/runtime';
import type { DomainModelDocument } from '@evidence/schema';

interface Observation {
  template?: string;
  operation: string;
  actor?: string;
  at?: string;
  status?: number;
  scope?: string;
  target?: string;
  parent?: string;
  entitlement?: string;
  uses?: Record<string, string>;
  parentInstanceIds?: readonly string[];
  transitions?: readonly unknown[];
}

/** Calls share a session with their caller, never with another root. */
export function replayBusiness(document: DomainModelDocument) {
  const { sources } = storyExecutionIndex(document);
  const called = new Set(
    sources.businessStories.flatMap((story) =>
      story.scenes.flatMap((s) => (s.kind === 'narrative' ? [] : [s.storyRef])),
    ),
  );
  return storyExecutionPlans(document, sources)
    .filter((plan) => plan.authored && !called.has(plan.storyId))
    .map((plan) => {
      const observed = new Map<string, Observation>();
      const options = simulationOptions(undefined, document, plan);
      if (plan.route === 'graph') {
        const steps = new Map(plan.graph!.steps.map((s) => [s.ref, s]));
        options.onGraphStep = ({ ref, evidence, status }) => {
          const step = steps.get(ref)!;
          observed.set(ref, {
            template: step.storyId,
            operation: 'issue',
            actor: step.actorRef,
            at: step.asOf,
            status,
            parentInstanceIds: evidence?.parentInstanceIds,
            transitions: evidence?.requestTransitions,
          });
        };
      } else {
        options.onStep = (
          { scene, step, uses, target, parent, entitlement, basedOn },
          _value,
          { storyId, effects },
        ) => {
          observed.set(`${scene.id}#${step.id}`, {
            template: storyId,
            operation: step.operation,
            scope: 'scope' in step ? step.scope : undefined,
            at: effects.asOf,
            actor: effects.actor,
            status: effects.status,
            target: target?.id,
            parent: parent?.id,
            entitlement: entitlement?.id,
            uses:
              uses &&
              Object.fromEntries(
                Object.entries(uses).map(([name, instance]) => [
                  name,
                  instance.id,
                ]),
              ),
            parentInstanceIds:
              effects.command?.parentInstanceIds ?? basedOn?.map((p) => p.id),
            transitions: effects.dispatchedTransitions,
          });
        };
      }
      const run = rehearsePlan(document, options, sources, plan);
      return {
        ...run,
        route: plan.route,
        results: run.results.map((r) => ({
          ...r,
          ...observed.get(
            plan.route === 'graph' && r.sceneId === plan.storyId
              ? r.stepId
              : `${r.sceneId}#${r.stepId}`,
          ),
        })),
      };
    });
}

export type ReplayStep = ReturnType<
  typeof replayBusiness
>[number]['results'][number];

export function instance(step: ReplayStep) {
  const value = step.result;
  return value && 'id' in value ? value : undefined;
}
