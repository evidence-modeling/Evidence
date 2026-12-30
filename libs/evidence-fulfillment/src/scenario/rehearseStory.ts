import {
  executeBusinessStorySync,
  executeSystemStorySceneSync,
  resolveJourney,
  resolveStory,
  simulationRefs,
  storySources,
  type BusinessStoryStepContext,
  type BusinessStoryStepResult,
  type CompiledSystemStoryScene,
} from '@evidence/model-core';
import type { DomainModelDocument, StorySet } from '@evidence/schema';
import type { FulfillmentRuntime } from '../runtime/types.js';
import type { OfflineIssue } from './offlineLineage.js';
import { rehearseAggregate } from './aggregateScenario.js';
import { materializeOfflineStory } from './offlineLineage.js';
import {
  createOfflineStorySession,
  StoryExecutionGap,
  type OfflineStepEffects,
  type OfflineStoryOptions,
} from './offlineStorySession.js';
import { evaluateScenario } from './scenarioStudio.js';

export type StoryRehearsalKind = 'business' | 'domain' | 'fulfillment';
export interface StoryRehearsalOptions extends OfflineStoryOptions {
  storyId: string;
  kind?: StoryRehearsalKind;
  /** Inclusive scene#step boundary (story#step for standalone sources). */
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
  passed: boolean;
  provenance?: 'simulation';
  steps: { sceneId: string; stepId: string }[];
  results: StoryRehearsalResult[];
  gaps: StoryRehearsalGap[];
}

/** Rehearse a stored story in isolated domain and fulfillment stores. */
export function rehearseStory(
  model: DomainModelDocument,
  options: StoryRehearsalOptions,
  set = storySources(model),
): StoryRehearsal {
  const { storyId, kind } = options;
  const result: StoryRehearsal = {
    storyId,
    passed: false,
    steps: [],
    results: [],
    gaps: [],
  };
  const matches = [
    ...(!kind || kind === 'business'
      ? set.businessStories.filter(({ id }) => id === storyId)
      : []),
    ...(!kind || kind === 'domain'
      ? set.domainStories.filter(({ id }) => id === storyId)
      : []),
    ...(!kind || kind === 'fulfillment'
      ? set.fulfillmentStories.filter(({ id }) => id === storyId)
      : []),
  ];
  const source = matches[0];
  if (!source || matches.length !== 1) {
    result.gaps.push({
      code: 'story_unavailable',
      message: `没有唯一的故事 '${storyId}'。`,
    });
    return result;
  }
  const { through } = options;
  const omit = options.omit?.length ? new Set(options.omit) : undefined;
  const cursor: { context?: BusinessStoryStepContext } = {};
  let executing = false;
  try {
    const graph = useGraphStoryReplay(model, source);
    if (graph && (through !== undefined || omit))
      throw new StoryExecutionGap(
        'unsupported_selection',
        '图路径需要用图实例引用选择和推演。',
      );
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
      return graphReplay(model, set, source, result);
    // Later scenes must not demand external inputs or materialize a second
    // instance of a shared template before the selected step is reached.
    let selected = source;
    if (through !== undefined && source.type === 'business_story') {
      const boundary = source.scenes.findIndex((scene) =>
        through.startsWith(`${scene.id}#`),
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
    let reached = false;
    let skipped = 0;
    const plan = (sceneId: string, step: BusinessStoryStepContext['step']) => {
      if (reached) return;
      const ref = `${sceneId}#${step.id}`;
      if (omit?.has(ref) && step.operation === 'issue') skipped++;
      result.steps.push({ sceneId, stepId: step.id });
      reached = through === ref;
    };
    if (story.type === 'business_story') {
      for (const scene of story.scenes) {
        if (scene.kind === 'narrative') continue;
        const templates =
          scene.kind === 'domain'
            ? available.set.domainStories
            : available.set.fulfillmentStories;
        for (const step of templates.find(({ id }) => id === scene.storyRef)
          ?.steps ?? [])
          plan(scene.id, step);
        if (reached) break;
      }
    } else {
      for (const step of story.steps) plan(storyId, step);
    }
    if (through !== undefined && !reached)
      throw new StoryExecutionGap('step_unavailable', '所选步骤不在故事中。');
    if (omit) {
      if (omit.size !== options.omit?.length || skipped !== omit.size)
        throw new StoryExecutionGap(
          'unsupported_what_if',
          '只能省略所选范围内的签发步骤，且不能重复省略。',
        );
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
      const value = session.handle(context, effects);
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
        issue: available.issues.get(`${scene.id}#${step.id}`),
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
    if (!blocked && executing && omit) {
      let completed = result.results.length;
      for (const step of result.steps) {
        if (omit.has(`${step.sceneId}#${step.stepId}`)) continue;
        if (completed-- === 0) {
          blocked = step;
          break;
        }
      }
    }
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
  result.passed = result.results.length > 0 && result.gaps.length === 0;
  return result;
}

type SourceStory = StorySet[keyof StorySet][number];

/** The established scenario runner resolves saved, role-bound graph paths. */
export function useGraphStoryReplay(
  model: DomainModelDocument,
  story: SourceStory,
) {
  if (story.type === 'business_story') {
    if (!story.assembly || Object.keys(story.inputs).length) return false;
    const assembly = story.assembly;
    if (
      model.readStories.some(
        ({ fulfillmentStoryRef }) =>
          fulfillmentStoryRef === assembly.rootStoryRef,
      ) ||
      model.domainStories?.some(
        (candidate) =>
          assembly.prerequisites?.includes(candidate.id) &&
          candidate.steps.some(
            (step) =>
              step.operation === 'read' ||
              step.operation === 'list' ||
              step.uses,
          ),
      )
    )
      return false;
    if (
      !story.scenes.every(
        (scene) =>
          scene.kind === 'narrative' ||
          (scene.kind === 'fulfillment' &&
            scene.id === 'root' &&
            scene.storyRef === assembly.rootStoryRef &&
            Object.keys(scene.bindings).length === 0) ||
          (scene.kind === 'domain' &&
            scene.id.startsWith('prerequisite-') &&
            assembly.prerequisites?.includes(scene.storyRef) &&
            Object.keys(scene.bindings).length === 0),
      )
    )
      return false;
  } else if (
    story.type !== 'fulfillment_story' ||
    story.kind === undefined ||
    Object.keys(story.inputs).length ||
    !story.steps.every((step) => step.operation === 'issue' && !step.uses) ||
    !model.stories.some(({ id }) => id === story.id)
  ) {
    return false;
  }
  if (
    !model.stories.some((candidate) => candidate.steps.some(({ uses }) => uses))
  )
    return true;
  try {
    const resolved =
      story.type === 'business_story'
        ? resolveJourney(model, story.id)
        : resolveStory(model, story.id);
    return resolved.steps.every(({ uses }) => !uses);
  } catch {
    return false;
  }
}

function graphReplay(
  model: DomainModelDocument,
  set: StorySet,
  story: SourceStory,
  result: StoryRehearsal,
) {
  const ref = story.id;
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
      const runs = rehearseAggregate(model, aggregate);
      for (const { step, result: actual } of runs) {
        result.steps.push({ sceneId: prerequisite, stepId: step.id });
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
    }
  }
  const lineage =
    story.type === 'business_story'
      ? resolveJourney(model, ref)
      : resolveStory(model, ref);
  const { steps } = lineage;
  const simulated = simulationRefs(lineage);
  const allSimulated =
    ('provenance' in story && story.provenance === 'simulation') ||
    (story.type === 'business_story' &&
      set.fulfillmentStories.find(
        ({ id }) => id === story.assembly?.rootStoryRef,
      )?.provenance === 'simulation');
  if (allSimulated) result.provenance = 'simulation';
  result.steps.push(
    ...steps.map(({ ref: stepId }) => ({ sceneId: ref, stepId })),
  );
  const actual = new Map(
    evaluateScenario(model, ref).map((step) => [step.ref, step]),
  );
  for (const step of steps) {
    const sceneId = ref,
      stepId = step.ref;
    const run = actual.get(step.ref);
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
    if (result.gaps.length) break;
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
  if (result.steps.length === 0)
    result.gaps.push({
      code: 'no_steps',
      message: '故事没有可验证的系统步骤。',
    });
  result.passed = result.results.length > 0 && result.gaps.length === 0;
  return result;
}
