import { rehearsePlan, type StoryRehearsalResult } from '@evidence/fulfillment';
import { selectStoryPlans, storyPlanTarget } from '@evidence/model-core';
import { simulationOptions } from '@evidence/runtime';
import { canonicalStepRef, type DomainModelDocument } from '@evidence/schema';

interface Observation {
  basedOn?: readonly string[];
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
export function replayBusiness(
  document: DomainModelDocument,
  selection?: { rootId: string; through?: string; omit?: readonly string[] },
) {
  const plans = selectStoryPlans(
    document,
    selection ? { rootId: selection.rootId } : { rootsOnly: true },
  );
  if (selection && !plans.length) throw Error('FLOW_NOT_FOUND');
  return plans.map((plan) => {
    const observed = new Map<string, Observation>();
    const options = simulationOptions(undefined, document, plan);
    if (selection) {
      const executionRef = (ref: string) => {
        const row = storyPlanTarget(plan, ref);
        if (row) return row.ref;
        if (plan.diagnostics.length) return ref;
        throw Error('STEP_NOT_FOUND');
      };
      if (selection.through !== undefined)
        options.through = executionRef(selection.through);
      options.omit = selection.omit?.map(executionRef);
    }
    if (plan.route === 'graph') {
      options.onGraphStep = ({ ref, evidence, status }) => {
        observed.set(ref, {
          status,
          parentInstanceIds: evidence?.parentInstanceIds,
          transitions: evidence?.requestTransitions,
        });
      };
    } else {
      options.onStep = (
        { scene, step, uses, target, parent, entitlement, basedOn },
        _value,
        { effects },
      ) => {
        observed.set(`${scene.id}#${step.id}`, {
          basedOn: effects.command?.basedOn,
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
    const run = rehearsePlan(document, options, plan);
    // A valid prefix may precede an unbound call in an unfinished draft.
    const selected =
      options.through && run.results.length && plan.diagnostics.length
        ? plan.program(options.through).rows
        : plan.rows;
    const rows = new Map(selected.map((row) => [row.ref, row]));
    return {
      ...run,
      route: plan.route,
      results: run.results.map((r) => {
        const ref = canonicalStepRef(r.sceneId, r.stepId);
        const row = rows.get(ref)!;
        const { step } = row;
        return {
          ...r,
          ref,
          alias: row.alias,
          instanceId: row.instanceId,
          template: row.storyId,
          sourceStepId: row.stepId,
          operation: 'workObjectRef' in step ? 'issue' : step.operation,
          scope: 'scope' in step ? step.scope : undefined,
          actor: row.actorRef,
          at: step.asOf,
          ...observed.get(ref),
        };
      }),
    };
  });
}

export function instance(step: StoryRehearsalResult) {
  const value = step.result;
  return value && 'id' in value ? value : undefined;
}
