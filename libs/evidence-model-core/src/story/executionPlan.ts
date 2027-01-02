import { expectedStoryRejectionStatus } from './operationSemantics.js';
import { type DomainModelDocument, type Story } from '@evidence/schema';
import {
  resolveComposition,
  resolveStory,
  type ResolvedStoryLineage,
} from '../trace/storyResolver.js';
import { digestOf } from '../validation/modelDigest.js';
import { evidenceExecutionSources } from './operationFacts.js';
import {
  operationCalls,
  operationIndex,
  type OperationCall,
  type StoryTimelineEntry,
} from './operationCalls.js';
import {
  executionRow,
  type StoryExecutionRow,
  type Operation,
} from './executionRow.js';
import {
  materializeStoryProgram,
  StoryProgramError,
  type Program,
} from './executionProgram.js';
import { isGeneratedStoryComposition } from './storyComposition.js';
import { StorySourceProjectionError } from './storySourceProjectionError.js';
import { resolveStep } from './storyOperations.js';
import { withLineageReading } from './stepReading.js';
export type { StoryExecutionRow } from './executionRow.js';

interface Diagnostic {
  code: string;
  message: string;
  storyId: string;
  path: readonly (string | number)[];
}
export interface StoryExecutionPlan {
  storyId: string;
  title: string;
  source: Story;
  readonly snapshot: { modelId: string; modelDigest: string };
  readonly composite: boolean;
  readonly route: 'graph' | 'aggregate' | 'query' | 'scenes';
  readonly graph: ResolvedStoryLineage | undefined;
  readonly rows: readonly StoryExecutionRow[];
  readonly diagnostics: readonly Diagnostic[];
  readonly narrativeOnly: boolean;
  readonly timeline: readonly StoryTimelineEntry[];
  readonly occurrences: readonly {
    sceneId: string;
    storyRef: string;
    bindings: Record<string, string>;
  }[];
  program(through?: string): Program;
}

export function storyTarget(
  model: DomainModelDocument,
  storyId: string,
  stepId: string,
): StoryExecutionRow | undefined {
  const plan = storyExecutionPlan(model, storyId);
  return plan && storyPlanTarget(plan, stepId);
}

export function storyPlanTarget(
  plan: StoryExecutionPlan,
  stepId: string,
): StoryExecutionRow | undefined {
  if (plan.diagnostics.length) return;
  let found: StoryExecutionRow | undefined;
  for (const row of plan.rows) {
    if (
      stepId !== row.ref &&
      stepId !== row.stepId &&
      stepId !== row.instanceId &&
      stepId !== row.alias &&
      !(
        (plan.source.composition || plan.source.prerequisites?.length) &&
        'entityRef' in row.step &&
        stepId === row.storyId + '#' + row.stepId
      )
    )
      continue;
    if (found) return;
    found = row;
  }
  return found;
}

function planner(
  model: DomainModelDocument,
  snapshot: StoryExecutionPlan['snapshot'],
) {
  const index = operationIndex(model);
  const plans = new Map<Story, StoryExecutionPlan>();
  let storyIndex: ReturnType<typeof evidenceExecutionSources> | undefined;
  const sources = () => (storyIndex ??= evidenceExecutionSources(model));
  const resolved = new Map<string, ResolvedStoryLineage>();
  function lineageOf(call: OperationCall) {
    const owner = call.source;
    const key = call.composition?.id ?? owner.id;
    const ops = call.leaf.scenes[0].steps;
    const edited = ops !== owner.scenes[0]!.steps;
    const prior = !edited && resolved.get(key);
    if (prior) return prior;
    let map = sources().stories;
    if (edited) {
      const base = map.get(owner.id);
      if (base) {
        const changes = new Map(ops.map((op) => [op.id, op]));
        const steps = base.steps.map((step) => {
          const op = changes.get(step.id);
          return op
            ? {
                ...step,
                asOf: op.asOf,
                activity: op.activity,
                ...('narration' in op && { narration: op.narration }),
                ...('values' in op && { values: op.values ?? {} }),
              }
            : step;
        });
        map = new Map(map).set(owner.id, {
          ...base,
          steps,
          cast: call.leaf.cast,
        });
      }
    }
    const lineage = call.composition
      ? resolveComposition(model, key, map)
      : resolveStory(model, key, map);
    if (!edited) resolved.set(key, lineage);
    return lineage;
  }
  function create(source: Story): StoryExecutionPlan {
    const diagnostics: Diagnostic[] = [];
    let expansion:
      | { calls: OperationCall[]; timeline: StoryTimelineEntry[] }
      | undefined;
    function expand() {
      return (expansion ??= operationCalls(model, index, source));
    }
    let engine: StoryExecutionPlan['route'] | undefined;
    let graph: ResolvedStoryLineage | undefined;
    let program: Program | undefined;
    let rows: readonly StoryExecutionRow[] | undefined;
    let reading: readonly StoryTimelineEntry[] | undefined;
    let failure: Error | undefined;
    const composition = source.composition;
    function route(): StoryExecutionPlan['route'] {
      if (Object.keys(source.inputs).length) return 'scenes';
      const { calls } = expand();
      if (composition) {
        if (!isGeneratedStoryComposition(model, source)) return 'scenes';
        for (const call of calls) {
          if (call.composition) continue;
          if (
            !call.leaf.rootEntityRef ||
            call.source.prerequisites?.length ||
            call.leaf.scenes[0].steps.some(
              (step) =>
                ('entitlementRef' in step && step.entitlementRef) ||
                ('uses' in step && step.uses),
            ) ||
            model.rules.some((rule) =>
              rule.counterexamples?.some(
                (example) =>
                  example.storyId === source.id &&
                  call.leaf.scenes[0].steps.some(
                    (step) =>
                      example.atStepId === step.id ||
                      example.atStepId.endsWith('#' + step.id),
                  ),
              ),
            )
          )
            return 'scenes';
        }
      } else if (!index.owner(source)) return 'scenes';
      const target = composition
        ? calls.find((c) => c.composition === source)
        : calls[0];
      if (!target) return 'scenes';
      const ops = target.leaf.scenes[0].steps;
      const resourceRoot =
        target.leaf.rootEntityRef ?? index.owner(source)?.rootEntityRef;
      if (ops.some((step) => 'entitlementRef' in step && step.entitlementRef))
        return 'scenes';
      if (
        (!resourceRoot || source.origin) &&
        ops.every((step) => step.operation.action === 'read')
      ) {
        if (
          source.prerequisites?.length &&
          model.rules.some((rule) =>
            rule.counterexamples?.some(
              (example) => example.storyId === source.id,
            ),
          )
        )
          return 'scenes';
        return 'query';
      }
      if (resourceRoot)
        return source.prerequisites?.length ? 'scenes' : 'aggregate';
      if (ops.some((step) => step.operation.action !== 'create'))
        return 'scenes';
      const lineage = lineageOf(target);
      if (
        lineage.steps.some(
          (step) =>
            step.uses || expectedStoryRejectionStatus(step) !== undefined,
        )
      )
        return 'scenes';
      graph = lineage;
      return 'graph';
    }
    function graphRows(lineage: ResolvedStoryLineage) {
      const { calls } = expand();
      const main = calls.find((c) => c.composition === source) ?? calls[0]!;
      const result: StoryExecutionRow[] = [];
      const seen = new Set(lineage.fixtures.map((f) => f.ref));
      for (const call of calls) {
        if (!call.leaf.rootEntityRef) continue;
        for (const op of call.leaf.scenes[0].steps) {
          const step = resolveStep(index.nodes, op, true) as Operation;
          const ref = call.source.id + '#' + step.id;
          result.push(
            executionRow(source.id, call, step, call.bindings, undefined, {
              ref,
            }),
          );
          seen.add(ref);
        }
      }
      const { operationFor } = sources();
      for (const step of lineage.steps) {
        const path = step.ref.slice(0, step.ref.indexOf('#'));
        const call =
          path === main.source.id ? main : { ...main, reference: { id: path } };
        const row = executionRow(
          source.id,
          call,
          operationFor(step),
          {},
          step,
          {
            ref: step.ref,
            resolvedPath: path.split('/'),
          },
        );
        const frame = step.callStack?.[0];
        if (
          frame &&
          frame.parentStoryId === main.source.id &&
          step.callStack?.length === 1 &&
          composition?.roleBindings?.some(
            (binding) =>
              (binding.slotStepRef === frame.slotStepId ||
                binding.slotStepRef ===
                  frame.parentStoryId + '#' + frame.slotStepId) &&
              binding.providerStoryId === step.storyId &&
              binding.returnStepId === step.id,
          )
        ) {
          row.alias = main.reference.id + '#' + frame.slotStepId;
        }
        const entity = index.nodes.get(row.entityRef);
        if (entity && 'contextRef' in entity)
          row.contextRef = entity.contextRef;
        if (seen.has(step.ref))
          throw new StoryProgramError(
            'ambiguous_step',
            'Duplicate graph ref: ' + step.ref,
            step.storyId,
            row.path,
          );
        for (const key of row.dependencies)
          if (!seen.has(key))
            throw new StoryProgramError(
              'unresolved_binding',
              step.ref + ': missing earlier output ' + key,
              step.storyId,
              row.path,
            );
        seen.add(step.ref);
        result.push(row);
      }
      return result;
    }
    function record(error: unknown) {
      if (
        !(error instanceof Error) ||
        error instanceof TypeError ||
        error instanceof RangeError
      )
        throw error;
      if (failure) return;
      failure = error;
      const projection = error instanceof StorySourceProjectionError;
      const scoped = error instanceof StoryProgramError;
      const code = scoped
        ? error.code
        : projection && error.path.includes('bindings')
          ? 'unresolved_binding'
          : error.message.includes('cross-context remedy')
            ? 'missing_evidence'
            : 'unresolved_lineage';
      diagnostics.push({
        code,
        message: error.message,
        storyId:
          (projection ? error.ownerId : scoped ? error.storyId : undefined) ??
          source.id,
        path: (projection || scoped ? error.path : undefined) ?? [
          'stories',
          model.stories.indexOf(source),
        ],
      });
    }
    function compile() {
      if (rows) return rows;
      try {
        if (plan.route === 'graph') return (rows = graphRows(graph!));
        if (!failure) return (rows = plan.program().rows);
      } catch (error) {
        record(error);
      }
      return (rows = []);
    }
    const plan: StoryExecutionPlan = {
      source,
      storyId: source.id,
      title: source.title,
      snapshot,
      get composite() {
        try {
          return !index.owner(source);
        } catch (error) {
          record(error);
          return false;
        }
      },
      get route() {
        if (!engine) {
          try {
            engine = route();
          } catch (error) {
            record(error);
            engine = 'scenes';
          }
        }
        return engine;
      },
      get graph() {
        return plan.route === 'graph' ? graph : undefined;
      },
      get rows() {
        return compile();
      },
      get diagnostics() {
        compile();
        return diagnostics;
      },
      get narrativeOnly() {
        return (
          !compile().length && !diagnostics.length && !!plan.timeline.length
        );
      },
      get timeline() {
        try {
          if (reading) return reading;
          const { calls, timeline } = expand();
          return (reading = withLineageReading(
            index,
            calls,
            timeline,
            compile(),
            plan.route === 'graph',
          ));
        } catch (error) {
          record(error);
          return [];
        }
      },
      get occurrences() {
        try {
          return expand().calls.map(({ reference, source, bindings }) => ({
            sceneId: reference.id,
            storyRef: source.id,
            bindings,
          }));
        } catch (error) {
          record(error);
          return [];
        }
      },
      program(through) {
        if (!through && program) return program;
        if (!through && failure) throw failure;
        const calls = through
          ? operationCalls(model, index, source, through).calls
          : expand().calls;
        const built = materializeStoryProgram(
          model,
          index,
          source,
          calls,
          sources,
          lineageOf,
          through,
        );
        if (!through) program = built;
        return built;
      },
    };
    return plan;
  }
  function plan(source: Story) {
    let current = plans.get(source);
    if (!current) {
      current = create(source);
      plans.set(source, current);
    }
    return current;
  }
  return {
    snapshot,
    all: () => model.stories.map(plan),
    one(id: string) {
      const story = index.stories.get(id);
      return story && !index.duplicates.has(id) ? plan(story) : undefined;
    },
  };
}

interface Plans {
  snapshot: StoryExecutionPlan['snapshot'];
  all(): StoryExecutionPlan[];
  one(id: string): StoryExecutionPlan | undefined;
}
const cache = new WeakMap<DomainModelDocument, Plans>();
function plansFor(model: DomainModelDocument) {
  const previous = cache.get(model);
  const modelDigest = digestOf(model);
  if (previous?.snapshot.modelDigest === modelDigest) return previous;
  const current = planner(model, { modelId: model.manifest.id, modelDigest });
  cache.set(model, current);
  return current;
}
export function storyExecutionPlans(
  model: DomainModelDocument,
): StoryExecutionPlan[] {
  return plansFor(model).all();
}
export function storyExecutionPlan(
  model: DomainModelDocument,
  storyId: string,
): StoryExecutionPlan | undefined {
  return plansFor(model).one(storyId);
}
