import {
  executeBusinessStorySync,
  executeSystemStorySceneSync,
  simulationRefs,
  storyExecutionPlan,
  storyExecutionPlans,
  storyExecutionSteps,
  storySources,
  StorySourceProjectionError,
  type StoryExecutionPlan,
  type BusinessStoryStepContext,
  type BusinessStoryStepResult,
  type CompiledSystemStoryScene,
} from '@evidence/model-core';
import {
  canonicalStepRef,
  type DomainModelDocument,
  type StorySet,
} from '@evidence/schema';
import type { FulfillmentRuntime } from '../runtime/types.js';
import type { OfflineIssue } from './offlineLineage.js';
import { rehearseAggregate } from './aggregateScenario.js';
import { materializeOfflineStory } from './offlineLineage.js';
import {
  assertObservedResponse,
  createOfflineStorySession,
  StoryExecutionGap,
  type OfflineStepEffects,
  type OfflineStoryOptions,
} from './offlineStorySession.js';
import {
  evaluateGraphScenario,
  resolveGraphScenario,
} from './graphScenario.js';

export type StoryRehearsalKind = 'business' | 'domain' | 'fulfillment';
export interface StoryRehearsalOptions extends OfflineStoryOptions {
  storyId: string;
  kind?: StoryRehearsalKind;
  /** Inclusive scene#step boundary, or the resolved occurrence ref on a graph. */
  through?: string;
  /** Issuance occurrences to leave out of an isolated simulation. */
  omit?: readonly string[];
  onPrepared?: (
    inputs: OfflineStoryOptions['inputs'],
    templateIds: ReadonlyMap<string, string>,
    runtime: FulfillmentRuntime,
  ) => void;
  /** Observe the fully materialized orchestration step during acceptance compilation. */
  onStep?: (
    context: BusinessStoryStepContext,
    result: BusinessStoryStepResult['result'],
    observation: {
      storyId: string;
      issue?: OfflineIssue;
      effects: OfflineStepEffects;
      runtime: FulfillmentRuntime;
    },
  ) => void;
}
export interface StoryRehearsalGap {
  code: string;
  message: string;
  sceneId?: string;
  stepId?: string;
}
export interface StoryRehearsalResult extends BusinessStoryStepResult {
  provenance?: 'simulation';
}
export interface StoryRehearsal {
  storyId: string;
  status: 'passed' | 'failed' | 'incomplete' | 'narrative_only';
  /** Offline observations never attest to an HTTP exchange. */
  observation: 'simulation';
  passed: boolean;
  provenance?: 'simulation';
  steps: { sceneId: string; stepId: string }[];
  results: StoryRehearsalResult[];
  gaps: StoryRehearsalGap[];
}

function emptyRehearsal(storyId: string): StoryRehearsal {
  return {
    storyId,
    observation: 'simulation',
    status: 'incomplete',
    passed: false,
    steps: [],
    results: [],
    gaps: [],
  };
}

/** Rehearse a stored story in isolated domain and fulfillment stores. */
export function rehearseStory(
  model: DomainModelDocument,
  options: StoryRehearsalOptions,
  set?: StorySet,
): StoryRehearsal {
  const { storyId, kind } = options;
  try {
    set ??= storySources(model);
  } catch (error) {
    if (!(error instanceof StorySourceProjectionError)) throw error;
    const result = emptyRehearsal(storyId);
    result.gaps.push({ code: 'story_unavailable', message: error.message });
    return result;
  }
  let plan = storyExecutionPlan(model, storyId, set);
  if (kind && plan?.source.type !== `${kind}_story`) {
    const matches = storyExecutionPlans(model, set).filter(
      (candidate) =>
        candidate.storyId === storyId &&
        candidate.source.type === `${kind}_story`,
    );
    plan = matches.length === 1 ? matches[0] : undefined;
  }
  return rehearsePlan(model, options, set, plan);
}

export function rehearsePlan(
  model: DomainModelDocument,
  options: StoryRehearsalOptions & { simulatedRefs?: ReadonlySet<string> },
  set: StorySet,
  execution: StoryExecutionPlan | undefined,
  observe?: (
    context: BusinessStoryStepContext,
    effects: OfflineStepEffects,
    issue?: OfflineIssue,
  ) => void,
): StoryRehearsal {
  const { storyId } = options;
  const result = emptyRehearsal(storyId);
  if (!execution) {
    result.gaps.push({
      code: 'story_unavailable',
      message: `没有唯一的故事 '${storyId}'。`,
    });
    return result;
  }
  const { source } = execution;
  let { through } = options;
  let omit = options.omit?.length ? new Set(options.omit) : undefined;
  if (execution.narrativeOnly && through === undefined && !omit) {
    result.status = 'narrative_only';
    if ('provenance' in source && source.provenance === 'simulation')
      result.provenance = 'simulation';
    result.gaps.push({
      code: 'no_steps',
      message: '故事只有叙述，没有可验证的系统步骤。',
    });
    return result;
  }
  let graphLocations: Map<string, StoryRehearsal['steps'][number]> | undefined;
  const cursor: { context?: BusinessStoryStepContext } = {};
  let executing = false;
  try {
    const graph = execution.route === 'graph';
    if (
      graph &&
      !options.asOf &&
      !options.capabilities &&
      !options.inputs &&
      !options.seeds &&
      !options.actors &&
      !options.sceneActors &&
      !options.onPrepared &&
      !options.onStep &&
      !options.beforeIssue &&
      !options.canRead &&
      !options.actorForStep &&
      !options.useActorSlots
    )
      return graphReplay(model, set, execution, result, options, omit);
    // Later scenes must not demand external inputs or materialize a second
    // instance of a shared template before the selected step is reached.
    let selected = source;
    if (!graph && through !== undefined && source.type === 'business_story') {
      const boundary = source.scenes.findIndex((scene) =>
        options.through?.startsWith(`${scene.id}#`),
      );
      if (boundary < 0)
        throw new StoryExecutionGap('step_unavailable', '所选步骤不在故事中。');
      if (boundary < source.scenes.length - 1) {
        const scenes = source.scenes.slice(0, boundary + 1);
        const inputs: Record<string, string> = {};
        for (const scene of scenes) {
          if (scene.kind === 'narrative') continue;
          for (const ref of Object.values(scene.bindings)) {
            if (!ref.startsWith('input.')) continue;
            const name = ref.slice(6);
            inputs[name] = source.inputs[name]!;
          }
        }
        selected = { ...source, scenes, inputs };
      }
    }
    const available = materializeOfflineStory(model, set, selected, options);
    const { story } = available;
    // Host hooks require the offline session. Translate graph identities only at
    // the planner boundary; never select a repeated provider by its bare ID.
    if (graph) graphLocations = new Map();
    let reached = false;
    let skipped = 0;
    const localOmissions = graph && omit ? new Set<string>() : omit;
    for (const occurrence of storyExecutionSteps(story, available.set)) {
      const { sceneId, step, ref } = occurrence;
      let identity = ref;
      if (graphLocations) {
        const issued = available.issues.get(ref)?.step.ref;
        const location = issued
          ? { sceneId: storyId, stepId: issued }
          : { sceneId: occurrence.storyId, stepId: step.id };
        graphLocations.set(ref, location);
        identity = canonicalStepRef(location.sceneId, location.stepId);
      }
      if (omit?.has(identity) && step.operation === 'issue') {
        skipped++;
        if (graph) localOmissions!.add(ref);
      }
      result.steps.push({ sceneId, stepId: step.id });
      if (through === identity) {
        through = ref;
        reached = true;
        break;
      }
    }
    omit = localOmissions;
    if (through !== undefined && !reached)
      throw new StoryExecutionGap('step_unavailable', '所选步骤不在故事中。');
    if (omit) {
      if (omit.size !== options.omit?.length || skipped !== omit.size)
        throw invalidOmission();
      result.provenance = 'simulation';
    }
    const simulated = available.simulatedSeeds;
    const session = createOfflineStorySession(
      model,
      available.options,
      available.issues,
      simulated,
      source.type === 'business_story' && source.provenance === 'simulation'
        ? source.id
        : undefined,
    );
    const inputs = session.inputInstances(story.inputs);
    const simulatedStory =
      'provenance' in story && story.provenance === 'simulation';
    if (simulatedStory) result.provenance = 'simulation';
    session.loadSeeds();
    options.onPrepared?.(
      available.options.inputs,
      available.templateIds,
      session.fulfillment,
    );
    const handle = (context: BusinessStoryStepContext) => {
      cursor.context = context;
      const effects: OfflineStepEffects = {};
      const ref = `${context.scene.id}#${context.step.id}`;
      const issue = available.issues.get(ref);
      let value: BusinessStoryStepResult['result'];
      try {
        value = session.handle(context, effects);
      } finally {
        observe?.(context, effects, issue);
      }
      for (const change of effects.clockTransitions ?? [])
        if (change.provenance === 'simulation')
          simulated.add(change.requestInstanceId);
      const {
        scene,
        step,
        target,
        parent,
        entitlement,
        uses,
        basedOn,
        pathParameters,
      } = context;
      const dependencies = [
        target,
        parent,
        entitlement,
        ...Object.values(uses ?? {}),
        ...(basedOn ?? []),
        ...Object.values(pathParameters ?? {}).map(({ instance }) => instance),
      ];
      const outputs =
        value === undefined || 'kind' in value
          ? []
          : 'id' in value
            ? [value]
            : value;
      const isSimulated =
        !!omit ||
        simulatedStory ||
        options.simulatedRefs?.has(ref) ||
        (scene.story.type === 'fulfillment_story' &&
          scene.story.provenance === 'simulation') ||
        ('provenance' in step && step.provenance === 'simulation') ||
        dependencies.some(
          (dependency) => dependency && simulated.has(dependency.id),
        ) ||
        outputs.some(({ id }) => simulated.has(id)) ||
        effects.dispatchedTransitions?.some(
          ({ provenance }) => provenance === 'simulation',
        );
      if (isSimulated) {
        result.provenance = 'simulation';
        if (value && 'id' in value) simulated.add(value.id);
        for (const change of effects.dispatchedTransitions ?? [])
          simulated.add(change.requestInstanceId);
      }
      result.results.push({
        sceneId: scene.id,
        stepId: step.id,
        result: value,
        ...(isSimulated && { provenance: 'simulation' }),
      });
      options.onStep?.(context, value, {
        storyId: available.templateIds.get(scene.story.id) ?? scene.story.id,
        issue,
        effects,
        runtime: session.fulfillment,
      });
      delete cursor.context;
      return value;
    };
    const selection = { through, omit };
    executing = true;
    if (story.type === 'business_story') {
      executeBusinessStorySync(
        available.set,
        storyId,
        inputs,
        handle,
        selection,
      );
    } else {
      const scene = {
        id: storyId,
        storyRef: storyId,
        sectionId: storyId,
        title: story.title,
        bindings: {},
      };
      const compiled: CompiledSystemStoryScene =
        story.type === 'domain_story'
          ? { ...scene, kind: 'domain', story }
          : { ...scene, kind: 'fulfillment', story };
      executeSystemStorySceneSync(compiled, inputs, handle, selection);
    }
    if (!omit && result.results.length === 0)
      result.gaps.push({
        code: 'no_steps',
        message: '故事只有叙述，没有可验证的系统步骤。',
      });
  } catch (error) {
    const current = cursor.context;
    // A missing local output or scene binding fails in the planner before handle().
    let blocked = current
      ? { sceneId: current.scene.id, stepId: current.step.id }
      : undefined;
    if (!blocked && executing) {
      let completed = result.results.length;
      for (const step of result.steps) {
        if (omit?.has(`${step.sceneId}#${step.stepId}`)) continue;
        if (completed-- === 0) {
          blocked = step;
          break;
        }
      }
    }
    if (error instanceof StoryExecutionGap) result.status = error.status;
    result.gaps.push({
      code:
        error instanceof StoryExecutionGap ? error.code : 'execution_failed',
      message: error instanceof Error ? error.message : String(error),
      ...blocked,
    });
  }
  if (executing && omit)
    for (const step of result.steps)
      if (omit.has(`${step.sceneId}#${step.stepId}`))
        result.gaps.push({
          code: 'missing_evidence',
          message: '此凭证在隔离推演中缺失。',
          ...step,
        });
  if (graphLocations)
    for (const entries of [result.steps, result.results, result.gaps])
      for (const entry of entries)
        if (entry.sceneId && entry.stepId) {
          const location = graphLocations.get(
            `${entry.sceneId}#${entry.stepId}`,
          );
          if (location) Object.assign(entry, location);
        }
  return finish(result);
}

function finish(result: StoryRehearsal) {
  if (result.results.length && !result.gaps.length) {
    result.passed = true;
    result.status = 'passed';
  }
  return result;
}

function graphReplay(
  model: DomainModelDocument,
  set: StorySet,
  plan: StoryExecutionPlan,
  result: StoryRehearsal,
  options: StoryRehearsalOptions,
  omit?: ReadonlySet<string>,
) {
  const { source: story, storyId: ref } = plan;
  const { through } = options;
  if (story.type === 'business_story') {
    if (story.assembly?.status === 'NEEDS_REBIND') {
      result.gaps.push({
        code: 'unavailable_journey',
        message: '故事需要重新绑定后才能演练。',
      });
      return result;
    }
    for (const prerequisite of story.assembly?.prerequisites ?? []) {
      const domain = set.domainStories.find(({ id }) => id === prerequisite);
      if (!domain) continue; // Fulfillment prerequisites are part of the resolved lineage below.
      const aggregate = model.domainStories?.find(
        ({ id }) => id === prerequisite,
      );
      if (!aggregate)
        throw new StoryExecutionGap(
          'domain_prerequisite_failed',
          `缺少领域前提 '${prerequisite}'。`,
        );
      const boundary =
        through === undefined
          ? -1
          : aggregate.steps.findIndex(
              (step) => canonicalStepRef(prerequisite, step.id) === through,
            );
      const runs = rehearseAggregate(
        model,
        boundary < 0
          ? aggregate
          : { ...aggregate, steps: aggregate.steps.slice(0, boundary + 1) },
      );
      for (const { step, result: actual } of runs) {
        result.steps.push({ sceneId: prerequisite, stepId: step.id });
        try {
          assertObservedResponse(
            step,
            actual.ok && step.operation === 'delete'
              ? undefined
              : actual.values,
          );
        } catch (error) {
          if (!(error instanceof StoryExecutionGap)) throw error;
          result.status = error.status;
          result.gaps.push({
            code: error.code,
            message: error.message,
            sceneId: prerequisite,
            stepId: step.id,
          });
          return result;
        }
        result.results.push({
          sceneId: prerequisite,
          stepId: step.id,
          result: !actual.ok
            ? { kind: 'rejection', status: actual.status, data: actual.values }
            : step.operation === 'delete'
              ? undefined
              : actual.id === undefined
                ? actual.values.items.map((data) => ({
                    id: data.id,
                    type: step.entityRef,
                    data,
                  }))
                : { id: actual.id, type: step.entityRef, data: actual.values },
        });
      }
      if (boundary >= 0) {
        if (omit) throw invalidOmission();
        return finish(result);
      }
    }
  }
  const lineage = resolveGraphScenario(model, plan);
  let { steps } = lineage;
  if (through !== undefined) {
    const boundary = steps.findIndex((step) => step.ref === through);
    if (boundary < 0)
      throw new StoryExecutionGap('step_unavailable', '所选步骤不在故事中。');
    steps = steps.slice(0, boundary + 1);
  }
  const selected = omit ? steps.filter((step) => !omit.has(step.ref)) : steps;
  if (
    omit &&
    (omit.size !== options.omit?.length ||
      steps.length - selected.length !== omit.size)
  )
    throw invalidOmission();
  const simulated = simulationRefs(lineage);
  const allSimulated =
    !!omit ||
    ('provenance' in story && story.provenance === 'simulation') ||
    (story.type === 'business_story' &&
      set.fulfillmentStories.find(
        ({ id }) => id === story.assembly?.rootStoryRef,
      )?.provenance === 'simulation');
  if (allSimulated) result.provenance = 'simulation';
  result.steps.push(
    ...steps.map(({ ref: stepId }) => ({ sceneId: ref, stepId })),
  );
  const actual = evaluateGraphScenario(
    model,
    plan,
    { steps: selected, fixtures: lineage.fixtures },
    { includeGapDetails: true, simulatedRefs: simulated },
  );
  for (const [index, step] of selected.entries()) {
    const sceneId = ref,
      stepId = step.ref;
    const run = actual[index];
    if (!run) {
      result.gaps.push({
        code: step.asOf ? 'not_executed' : 'missing_as_of',
        message: step.asOf ? '该步骤未执行。' : '尚未设定本步的演练时点。',
        sceneId,
        stepId,
      });
      break;
    }
    for (const message of run.gaps)
      result.gaps.push({ code: 'execution_failed', message, sceneId, stepId });
    for (const outcome of run.rules)
      if (outcome.error)
        result.gaps.push({
          code: 'rule_failed',
          message: outcome.error,
          sceneId,
          stepId,
        });
    if (result.gaps.length) {
      const cause = run.gapDetails?.[0];
      if (
        cause?.kind !== 'fixture' &&
        !cause?.incomplete &&
        !run.bindingDiagnostic
      )
        result.status = 'failed';
      break;
    }
    if (!run.evidence?.instanceId)
      throw new StoryExecutionGap(
        'not_executed',
        `凭证步骤 '${stepId}' 未返回实例。`,
      );
    const provenance =
      allSimulated || simulated?.has(step.ref) ? 'simulation' : undefined;
    if (provenance) result.provenance = provenance;
    result.results.push({
      sceneId,
      stepId,
      ...(provenance && { provenance }),
      result: {
        id: run.evidence.instanceId,
        type: step.workObjectRef,
        data: run.values,
      },
    });
  }
  if (omit)
    for (const step of steps)
      if (omit.has(step.ref))
        result.gaps.push({
          code: 'missing_evidence',
          message: '此凭证在隔离推演中缺失。',
          sceneId: ref,
          stepId: step.ref,
        });
  if (result.steps.length === 0)
    result.gaps.push({
      code: 'no_steps',
      message: '故事没有可验证的系统步骤。',
    });
  return finish(result);
}

function invalidOmission() {
  return new StoryExecutionGap(
    'unsupported_what_if',
    '只能省略所选范围内的签发步骤，且不能重复省略。',
  );
}
