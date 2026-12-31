import {
  expectedStoryRejectionStatus,
  isStoryNavigationRead,
  type BusinessStory,
  type DomainStory,
  type FulfillmentStory,
  type StorySet,
} from '@evidence/schema';
import {
  Instances,
  operation,
  requireCell,
  runSync,
  type Cells,
  type OperationScope,
  type Steps,
  type StoryInstances,
  type BusinessStoryHandler,
  type BusinessStoryStepResult,
  type BusinessStorySyncHandler,
} from './executeStoryRows.js';

type SourceScene = BusinessStory['scenes'][number];
type SystemStory = DomainStory | FulfillmentStory;

export type CompiledSystemStoryScene =
  | (Extract<SourceScene, { kind: 'domain' }> & { story: DomainStory })
  | (Extract<SourceScene, { kind: 'fulfillment' }> & {
      story: FulfillmentStory;
    });

export type CompiledBusinessStoryScene =
  | Extract<SourceScene, { kind: 'narrative' }>
  | CompiledSystemStoryScene;

export interface BusinessStoryPlan {
  business: BusinessStory;
  scenes: readonly CompiledBusinessStoryScene[];
}

export interface BusinessStoryExecution {
  plan: BusinessStoryPlan;
  results: BusinessStoryStepResult[];
}

function requireMaterialized(story: SystemStory) {
  if (
    story.prerequisites?.length ||
    (story.type === 'fulfillment_story' &&
      (story.forkedFrom || story.fixtures?.length))
  ) {
    throw new Error(
      `Story '${story.id}' requires model-backed lineage resolution`,
    );
  }
}

export function compileBusinessStory(
  set: StorySet,
  businessId: string,
): BusinessStoryPlan {
  const businessStories = set.businessStories.filter(
    ({ id }) => id === businessId,
  );
  const source = businessStories[0];
  if (!source) throw new Error(`Unknown business story '${businessId}'`);
  if (source.assembly) {
    throw new Error(
      `Business story '${businessId}' requires model-backed assembly resolution`,
    );
  }

  const domains = new Set<string>();
  const fulfillments = new Set<string>();
  for (const scene of source.scenes) {
    if (scene.kind === 'domain') domains.add(scene.storyRef);
    if (scene.kind === 'fulfillment') fulfillments.add(scene.storyRef);
  }
  const domainStories = set.domainStories.filter(({ id }) => domains.has(id));
  const fulfillmentStories = set.fulfillmentStories.filter(({ id }) =>
    fulfillments.has(id),
  );
  for (const story of domainStories) requireMaterialized(story);
  for (const story of fulfillmentStories) requireMaterialized(story);

  // The catalog boundary has already validated the source. Keep this compiler
  // focused on selecting and binding the requested path.
  const selected: StorySet = {
    businessStories,
    domainStories,
    fulfillmentStories,
  };
  const business = selected.businessStories[0]!;
  const domainById = new Map(
    selected.domainStories.map((story) => [story.id, story]),
  );
  const fulfillmentById = new Map(
    selected.fulfillmentStories.map((story) => [story.id, story]),
  );
  const scenes = business.scenes.map((scene): CompiledBusinessStoryScene => {
    if (scene.kind === 'domain')
      return { ...scene, story: domainById.get(scene.storyRef)! };
    if (scene.kind === 'fulfillment')
      return { ...scene, story: fulfillmentById.get(scene.storyRef)! };
    return scene;
  });
  const plan = { business, scenes };
  validateBusinessStoryPlan(plan);
  return plan;
}

/** A rehearsal can stop at one occurrence or leave its output unbound. */
interface StepSelection {
  through?: string;
  omit?: ReadonlySet<string>;
}

function* sceneSteps(
  scene: CompiledSystemStoryScene,
  inputs: Cells,
  instances: Instances,
  results: BusinessStoryStepResult[],
  selection?: StepSelection,
): Steps<Cells> {
  const outputs: Cells = new Map();
  const ownPrefix = `${scene.story.id}#`;
  const scope: OperationScope = {
    scene,
    inputs,
    instances,
    results,
    lookup(ref) {
      const local = ref.startsWith(ownPrefix)
        ? ref.slice(ownPrefix.length)
        : ref;
      return local.startsWith('input.')
        ? inputs.get(local.slice('input.'.length))
        : outputs.get(local);
    },
  };
  for (const step of scene.story.steps) {
    const location = `${scene.id}#${step.id}`;
    if (!selection?.omit?.has(location)) {
      const output = yield* operation(scope, step, location, step);
      if (output) outputs.set(step.id, output);
    }
    if (selection?.through === location) break;
  }
  return outputs;
}

function* businessSteps(
  plan: BusinessStoryPlan,
  inputs: StoryInstances,
  selection?: StepSelection,
): Steps<BusinessStoryExecution> {
  const instances = new Instances();
  const external = instances.seed(
    inputs,
    plan.business.inputs,
    plan.business.id,
  );
  const completed = new Map<string, Cells>();
  const results: BusinessStoryStepResult[] = [];
  for (const scene of plan.scenes) {
    if (scene.kind === 'narrative') continue;
    const bound: Cells = new Map();
    for (const [name, type] of Object.entries(scene.story.inputs)) {
      const ref = scene.bindings[name]!;
      const separator = ref.indexOf('#');
      const cell =
        separator === -1
          ? external.get(ref.slice('input.'.length))
          : completed
              .get(ref.slice(0, separator))
              ?.get(ref.slice(separator + 1));
      bound.set(
        name,
        requireCell(cell, ref, `${scene.id} binding '${name}'`, type),
      );
    }
    completed.set(
      scene.id,
      yield* sceneSteps(scene, bound, instances, results, selection),
    );
    if (selection?.through?.startsWith(`${scene.id}#`)) break;
  }
  return { plan, results };
}

/**
 * Check bindings without a service call. The generator is deliberately driven
 * with typed placeholder instances so the same reference and deletion rules
 * used by rehearsal are applied at compile time.
 */
function validateBusinessStoryPlan(plan: BusinessStoryPlan): void {
  const inputs = Object.fromEntries(
    Object.entries(plan.business.inputs).map(([name, type]) => [
      name,
      { type, id: `input.${name}` },
    ]),
  );
  try {
    const iterator = businessSteps(plan, inputs);
    let next = iterator.next();
    while (!next.done) {
      const { step, target } = next.value;
      const type = 'entityRef' in step ? step.entityRef : step.evidenceRef;
      const expected = expectedStoryRejectionStatus(step);
      const result =
        expected !== undefined
          ? { kind: 'rejection' as const, status: expected }
          : step.operation === 'list'
            ? []
            : step.operation === 'delete'
              ? undefined
              : target && !isStoryNavigationRead(step)
                ? target
                : { type, id: `${step.id}.instance` };
      next = iterator.next(result);
    }
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    const earlier =
      /'([^']+)' must refer to an earlier single-instance output or an input/.exec(
        error.message,
      );
    if (earlier)
      throw new Error(
        `${earlier[1]} must reference a business input or an earlier single-instance scene output`,
      );
    const deleted = /'([^']+)' refers to a deleted instance/.exec(
      error.message,
    );
    if (deleted) throw new Error(`${deleted[1]} refers to a deleted instance`);
    const typed = /'([^']+)' has type '([^']+)', expected '([^']+)'/.exec(
      error.message,
    );
    if (typed)
      throw new Error(`${typed[1]} has type ${typed[2]}; expected ${typed[3]}`);
    throw error;
  }
}

function* standaloneSteps(
  scene: CompiledSystemStoryScene,
  inputs: StoryInstances,
  selection?: StepSelection,
): Steps<BusinessStoryStepResult[]> {
  requireMaterialized(scene.story);
  const instances = new Instances();
  const results: BusinessStoryStepResult[] = [];
  yield* sceneSteps(
    scene,
    instances.seed(inputs, scene.story.inputs, scene.id),
    instances,
    results,
    selection,
  );
  return results;
}

async function run<Result>(
  steps: Steps<Result>,
  handler: BusinessStoryHandler,
): Promise<Result> {
  let next = steps.next();
  while (!next.done) next = steps.next(await handler(next.value));
  return next.value;
}

export async function executeBusinessStory(
  set: StorySet,
  businessId: string,
  inputs: StoryInstances,
  handler: BusinessStoryHandler,
): Promise<BusinessStoryExecution> {
  return run(
    businessSteps(compileBusinessStory(set, businessId), inputs),
    handler,
  );
}

export function executeBusinessStorySync(
  set: StorySet,
  businessId: string,
  inputs: StoryInstances,
  handler: BusinessStorySyncHandler,
  selection?: StepSelection,
): BusinessStoryExecution {
  return runSync(
    businessSteps(compileBusinessStory(set, businessId), inputs, selection),
    handler,
  );
}

export function executeSystemStoryScene(
  scene: CompiledSystemStoryScene,
  inputs: StoryInstances,
  handler: BusinessStoryHandler,
): Promise<BusinessStoryStepResult[]> {
  return run(standaloneSteps(scene, inputs), handler);
}

export function executeSystemStorySceneSync(
  scene: CompiledSystemStoryScene,
  inputs: StoryInstances,
  handler: BusinessStorySyncHandler,
  selection?: StepSelection,
): BusinessStoryStepResult[] {
  return runSync(standaloneSteps(scene, inputs, selection), handler);
}
