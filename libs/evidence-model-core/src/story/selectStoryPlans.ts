import type { DomainModelDocument, Story } from '@evidence/schema';
import {
  storyExecutionPlan,
  storyExecutionPlans,
  type StoryExecutionPlan,
} from './executionPlan.js';

export interface StoryPlanSelection {
  /** An explicit root may itself be a template. */
  rootId?: string;
  /** Changed source IDs or qualified instance IDs, not local step names. */
  affected?: ReadonlySet<string>;
  required?: ReadonlySet<string>;
  rootsOnly?: boolean;
  includePrerequisites?: boolean;
}

function* prerequisites(source: Story) {
  for (const edge of source.prerequisites ?? []) yield edge.storyId;
  if (source.forkedFrom) yield source.forkedFrom.storyId;
  yield* source.composition?.prerequisites ?? [];
}

function* calls(source: Story) {
  for (const scene of source.scenes)
    for (const step of scene.steps)
      if (step.kind === 'reference') yield step.storyRef;
  if (source.composition) {
    yield source.composition.rootStoryRef;
    for (const binding of source.composition.roleBindings ?? [])
      yield binding.providerStoryId;
  }
}

/** Select before materializing rows: even a broken binding must keep its caller
 * in scope for diagnostics. Only explicit dependencies change source order. */
export function selectStoryPlans(
  model: DomainModelDocument | StoryExecutionPlan[],
  {
    rootId,
    affected,
    required,
    rootsOnly,
    includePrerequisites,
  }: StoryPlanSelection = {},
): StoryExecutionPlan[] {
  if (rootId !== undefined && !includePrerequisites && !Array.isArray(model)) {
    const root = storyExecutionPlan(model, rootId);
    return root ? [root] : [];
  }
  const plans = Array.isArray(model) ? model : storyExecutionPlans(model);
  let selected = plans;
  if (rootId !== undefined) {
    selected = plans.filter((plan) => plan.storyId === rootId);
    if (selected.length !== 1) return [];
  } else if (rootsOnly || affected) {
    const bound = new Set<string>();
    const callers = new Map<string, Set<string>>();
    const byId = new Map(plans.map((plan) => [plan.storyId, plan]));
    for (const { source } of plans) {
      function register(id: string) {
        let owners = callers.get(id);
        if (!owners) callers.set(id, (owners = new Set()));
        owners.add(source.id);
      }
      for (const id of calls(source)) {
        // A composition also presents its prerequisite flows as calls. They
        // still run on their own, with grants distinct from the composition.
        if (!source.composition?.prerequisites?.includes(id)) bound.add(id);
        register(id);
      }
      for (const id of prerequisites(source)) register(id);
    }
    const changed = new Set<string>();
    const instances = new Set<string>();
    if (affected) {
      for (const id of affected) {
        const slash = id.indexOf('/');
        if (slash < 0) changed.add(id);
        else {
          const root = byId.get(id.slice(0, slash));
          if (root?.rows.some((row) => row.instanceId === id))
            instances.add(root.storyId);
        }
      }
      for (const id of changed)
        for (const owner of callers.get(id) ?? []) changed.add(owner);
    }
    // An isolated cycle has no natural root. Keep it visible for diagnostics.
    const reachable = new Set<string>();
    for (const { storyId } of plans)
      if (!bound.has(storyId)) reachable.add(storyId);
    for (const id of reachable) {
      const plan = byId.get(id);
      if (plan) for (const target of calls(plan.source)) reachable.add(target);
    }
    selected = plans.filter(({ source, storyId }) => {
      if (instances.has(storyId)) return true;
      if (affected && !changed.has(storyId)) return false;
      return (
        required?.has(storyId) ||
        !bound.has(storyId) ||
        !reachable.has(storyId) ||
        (!rootsOnly && !Object.keys(source.inputs).length)
      );
    });
  }
  if (!includePrerequisites) return selected;
  const byId = new Map(plans.map((plan) => [plan.storyId, plan]));
  const seen = new Set<string>();
  const ordered: StoryExecutionPlan[] = [];
  function visit(plan: StoryExecutionPlan) {
    if (seen.has(plan.storyId)) return;
    seen.add(plan.storyId);
    for (const id of prerequisites(plan.source)) {
      const dependency = byId.get(id);
      if (dependency) visit(dependency);
    }
    ordered.push(plan);
  }
  for (const plan of selected) visit(plan);
  return ordered;
}
