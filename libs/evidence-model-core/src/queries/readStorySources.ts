import {
  expectedStoryRejectionStatus,
  type DomainModelDocument,
  type ReadStoryAST,
  type ReadStoryStep,
} from '@evidence/schema';
import { operationDependencies } from '../story/operationFacts.js';
import { emitsInstance } from '../story/storyOperations.js';
import { selectStoryPlans } from '../story/selectStoryPlans.js';
import { uniqueMatch } from '../trace/storyLocations.js';

type ReadStorySource =
  | { readonly kind: 'prerequisite'; readonly entityRef: string }
  | { readonly kind: 'read'; readonly index: number };

interface ResolvedReadStoryStep {
  index: number;
  step: Readonly<ReadStoryStep>;
  source: ReadStorySource | undefined;
  entitlement?: ReadStorySource;
}

interface ReadStoryPrerequisiteIssue {
  readonly index: number;
  readonly storyId: string;
  readonly prefix: string;
  readonly reason: 'missing' | 'invalid' | 'needsRebind';
}

/** Resolve source references in sequence order while retaining the document's indices. */
export function createReadStoryResolver(model: DomainModelDocument) {
  const plans = Map.groupBy(selectStoryPlans(model), (plan) => plan.storyId);
  return (
    story: ReadStoryAST,
  ): {
    readonly steps: readonly Readonly<ResolvedReadStoryStep>[];
    readonly prerequisiteIssues: readonly ReadStoryPrerequisiteIssue[];
  } => {
    const plan = uniqueMatch(plans.get(story.id));
    const owner = plan?.source;
    const fork = owner?.forkedFrom ?? story.forkedFrom;
    const dependencies = owner?.prerequisites ?? story.prerequisites ?? [];
    const prerequisites = fork ? [...dependencies, fork] : dependencies;
    const prerequisiteIssues: ReadStoryPrerequisiteIssue[] = [];
    const sources = new Map<string, ReadStorySource>();
    let inherited: ReadonlyMap<string, { type: string }> | undefined;
    if (prerequisites.length) {
      const prefixes = new Set([story.id]);
      for (const [index, dependency] of prerequisites.entries()) {
        const { storyId, stepId } = dependency;
        const prefix = ('alias' in dependency && dependency.alias) || storyId;
        const provider = uniqueMatch(plans.get(storyId))?.source;
        let reason: ReadStoryPrerequisiteIssue['reason'] | undefined;
        if (!provider) reason = 'missing';
        else if (
          prefixes.has(prefix) ||
          (stepId !== undefined &&
            (provider.composition ||
              (!provider.scenes.some(({ steps }) =>
                steps.some(
                  (step) => step.kind === 'operation' && step.id === stepId,
                ),
              ) &&
                (dependency === fork ||
                  !provider.fixtures?.some(({ id }) => id === stepId)))))
        )
          reason = 'invalid';
        else if (provider.composition?.status === 'NEEDS_REBIND')
          reason = 'needsRebind';
        prefixes.add(prefix);
        if (reason) prerequisiteIssues.push({ index, storyId, prefix, reason });
      }
      if (owner) inherited = operationDependencies(model, story.id);
    }
    if (owner)
      for (const [id, entityRef] of Object.entries(owner.inputs))
        sources.set(`input.${id}`, { kind: 'prerequisite', entityRef });
    for (const input of story.inputs ?? [])
      sources.set(`input.${input.sourceId ?? input.id}`, {
        kind: 'prerequisite',
        entityRef: input.entityRef,
      });
    for (const fixture of owner?.fixtures ?? story.fixtures ?? [])
      sources.set(fixture.id, {
        kind: 'prerequisite',
        entityRef: fixture.workObjectRef,
      });
    // Even a later or rejected local operation shadows a bare dependency.
    const reads = new Set(story.steps.map(({ id }) => id));
    const local = new Set(reads);
    const positions = new Map<string, number>();
    const outputs = new Map<string, string>();
    let position = 0;
    for (const scene of owner?.scenes ?? []) {
      for (const step of scene.steps) {
        positions.set(step.id, ++position);
        if (step.kind !== 'operation') continue;
        local.add(step.id);
        if (step.operation.action !== 'read' && emitsInstance(step))
          outputs.set(step.id, step.objectRef);
      }
    }
    // An inline read can explicitly consume a call's output. Only the plan
    // knows the execution key of the selected return (including overrides).
    const planned = new Map<
      string,
      { source?: string; entitlement?: string }
    >();
    if (plan?.composite && !plan.diagnostics.length) {
      const earlier = new Map<string, string>();
      for (const row of plan.rows) {
        if (row.storyId === story.id && reads.has(row.stepId)) {
          planned.set(row.stepId, {
            source: earlier.get(row.targetRef ?? row.parentRef ?? ''),
            entitlement: row.entitlementRef && earlier.get(row.entitlementRef),
          });
        } else if (row.output?.cardinality === 'one') {
          earlier.set(row.ref, row.output.type);
        }
      }
    }
    const steps: ResolvedReadStoryStep[] = story.steps.map((step, index) => ({
      index,
      step,
      source: undefined,
    }));
    steps.sort(
      (a, b) =>
        (a.step.sourcePosition ?? a.step.sequence) -
        (b.step.sourcePosition ?? b.step.sequence),
    );
    for (const entry of steps) {
      const { id, sourceStepRef, entitlementRef } = entry.step;
      function resolve(
        sourceStepRef: string,
        bound?: string,
      ): ReadStorySource | undefined {
        if (bound) return { kind: 'prerequisite', entityRef: bound };
        const ref = sourceStepRef.startsWith(`${story.id}#`)
          ? sourceStepRef.slice(story.id.length + 1)
          : sourceStepRef;
        const source = sources.get(ref);
        if (source) return source;
        const entityRef = outputs.get(ref);
        if (entityRef && positions.get(ref)! < (positions.get(id) ?? 0))
          return { kind: 'prerequisite', entityRef };
        if (ref === sourceStepRef && !local.has(ref)) {
          const output = inherited?.get(ref);
          if (output) return { kind: 'prerequisite', entityRef: output.type };
        }
        return undefined;
      }
      const bound = planned.get(id);
      if (sourceStepRef) entry.source = resolve(sourceStepRef, bound?.source);
      if (entitlementRef)
        entry.entitlement = resolve(entitlementRef, bound?.entitlement);
      if (
        !entry.step.readKind.endsWith('_collection') &&
        expectedStoryRejectionStatus(entry.step) === undefined
      )
        sources.set(id, { kind: 'read', index: entry.index });
    }
    return { steps, prerequisiteIssues };
  };
}
