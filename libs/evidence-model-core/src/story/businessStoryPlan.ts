import {
  expectedStoryRejectionStatus,
  isStoryNavigationRead,
  type BusinessStory,
  type DomainStory,
  type FulfillmentStory,
  type StorySet,
} from '@evidence/schema';
import type { StoryExecutionRow } from './executionPlan.js';

type SourceScene = BusinessStory['scenes'][number];
type SystemStory = DomainStory | FulfillmentStory;
type SystemStep = SystemStory['steps'][number];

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

export interface BusinessStoryInstance {
  readonly type: string;
  readonly id: string;
  readonly data?: Readonly<Record<string, unknown>>;
}

/** A handler's observed failure, not a value copied from the step expectation. */
export interface BusinessStoryRejection {
  readonly kind: 'rejection';
  readonly status: number;
  readonly data?: Readonly<Record<string, unknown>>;
}

type StoryInstances = Readonly<Record<string, BusinessStoryInstance>>;

export interface BusinessStoryStepContext {
  scene: Pick<
    CompiledSystemStoryScene,
    'id' | 'storyRef' | 'sectionId' | 'title' | 'bindings' | 'kind'
  > & {
    story: {
      id: string;
      title: string;
      contextRef?: string;
      rootEntityRef?: string;
      provenance?: 'record' | 'simulation';
    };
  };
  step: SystemStep;
  inputs: StoryInstances;
  target?: BusinessStoryInstance;
  parent?: BusinessStoryInstance;
  entitlement?: BusinessStoryInstance;
  basedOn?: readonly BusinessStoryInstance[];
  uses?: StoryInstances;
  pathParameters?: Readonly<
    Record<string, { instance: BusinessStoryInstance; jsonpath: string }>
  >;
}

type StepResult =
  | BusinessStoryInstance
  | readonly BusinessStoryInstance[]
  | BusinessStoryRejection
  | void;

export type BusinessStorySyncHandler = (
  context: BusinessStoryStepContext,
) => StepResult;

export type BusinessStoryHandler = (
  context: BusinessStoryStepContext,
) => StepResult | PromiseLike<StepResult>;

export interface BusinessStoryStepResult {
  sceneId: string;
  stepId: string;
  result: StepResult;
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

interface Cell {
  value: BusinessStoryInstance;
  parent?: Cell;
  deleted?: true;
}
type Cells = Map<string, Cell>;

function isDeleted(cell: Cell): boolean {
  for (
    let current: Cell | undefined = cell;
    current;
    current = current.parent
  ) {
    if (current.deleted) return true;
  }
  return false;
}

function requireInstance(
  value: unknown,
  type: string,
  location: string,
): asserts value is BusinessStoryInstance {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    !('type' in value) ||
    value.type !== type ||
    !('id' in value) ||
    typeof value.id !== 'string' ||
    value.id.length === 0
  ) {
    throw new Error(
      `${location}: expected a single '${type}' instance with an ID`,
    );
  }
}

class Instances {
  private readonly byType = new Map<string, Cells>();

  remember(
    value: unknown,
    type: string,
    location: string,
    parent?: Cell,
    carrier?: Cell,
  ): Cell {
    requireInstance(value, type, location);
    let byId = this.byType.get(type);
    if (!byId) this.byType.set(type, (byId = new Map()));
    const existing = byId.get(value.id);
    if (existing) {
      if (isDeleted(existing))
        throw new Error(`${location}: instance '${value.id}' was deleted`);
      if (parent && existing.parent !== parent) {
        if (existing.parent)
          throw new Error(
            `${location}: instance '${value.id}' already has a different parent`,
          );
        for (
          let ancestor: Cell | undefined = parent;
          ancestor;
          ancestor = ancestor.parent
        ) {
          if (ancestor === existing)
            throw new Error(
              `${location}: parent would create a cycle for '${value.id}'`,
            );
        }
        existing.parent = parent;
      }
      // A self link can observe the carrier without replacing its bound value.
      if (existing !== carrier) existing.value = value;
      return existing;
    }
    const cell: Cell = parent ? { value, parent } : { value };
    byId.set(value.id, cell);
    return cell;
  }

  seed(
    inputs: StoryInstances,
    declared: Readonly<Record<string, string>>,
    owner: string,
  ): Cells {
    const refs: Cells = new Map();
    for (const [name, type] of Object.entries(declared)) {
      const location = `${owner} input.${name}`;
      if (!Object.hasOwn(inputs, name))
        throw new Error(`${location}: missing input`);
      refs.set(name, this.remember(inputs[name], type, location));
    }
    return refs;
  }
}

function requireCell(
  cell: Cell | undefined,
  ref: string,
  location: string,
  type?: string,
): Cell {
  if (!cell)
    throw new Error(
      `${location}: '${ref}' must refer to an earlier single-instance output or an input`,
    );
  if (isDeleted(cell))
    throw new Error(`${location}: '${ref}' refers to a deleted instance`);
  if (type !== undefined && cell.value.type !== type) {
    throw new Error(
      `${location}: '${ref}' has type '${cell.value.type}', expected '${type}'`,
    );
  }
  return cell;
}

type Steps<Result> = Generator<BusinessStoryStepContext, Result, StepResult>;

/** A rehearsal can stop at one occurrence or leave its output unbound. */
interface StepSelection {
  through?: string;
  omit?: ReadonlySet<string>;
}

interface OperationScope {
  scene: BusinessStoryStepContext['scene'];
  inputs: Cells;
  instances: Instances;
  lookup: (ref: string) => Cell | undefined;
  results?: BusinessStoryStepResult[];
}

type OperationRefs = Partial<
  Pick<
    StoryExecutionRow,
    | 'targetRef'
    | 'parentRef'
    | 'entitlementRef'
    | 'basedOn'
    | 'uses'
    | 'pathParameters'
  >
>;

/** Both local legacy steps and resolved rows share the same live instance cells. */
function* operation(
  { scene, inputs, instances, lookup, results }: OperationScope,
  step: SystemStep,
  location: string,
  refs: OperationRefs,
): Steps<Cell | undefined> {
  const type = 'entityRef' in step ? step.entityRef : step.evidenceRef;
  const resolve = (ref: string, expected?: string) =>
    requireCell(lookup(ref), ref, location, expected);
  const navigates = isStoryNavigationRead(step);
  const target = refs.targetRef
    ? resolve(refs.targetRef, navigates ? undefined : type)
    : undefined;
  const parent = refs.parentRef ? resolve(refs.parentRef) : undefined;
  const liveInputs: Record<string, BusinessStoryInstance> = {};
  for (const [name, cell] of inputs) {
    if (!isDeleted(cell)) liveInputs[name] = cell.value;
  }
  const context: BusinessStoryStepContext = { scene, step, inputs: liveInputs };
  if (target) context.target = target.value;
  if (parent) context.parent = parent.value;
  if (refs.entitlementRef)
    context.entitlement = resolve(refs.entitlementRef).value;
  if (refs.basedOn && (refs.basedOn.length || 'basedOn' in step))
    context.basedOn = refs.basedOn.map((ref) => resolve(ref).value);
  if (refs.uses) {
    const uses = Object.entries(refs.uses);
    if (uses.length || 'uses' in step)
      context.uses = Object.fromEntries(
        uses.map(([name, ref]) => [name, resolve(ref).value]),
      );
  }
  if (refs.pathParameters) {
    context.pathParameters = Object.fromEntries(
      Object.entries(refs.pathParameters).map(
        ([name, { stepRef, jsonpath }]) => [
          name,
          { instance: resolve(stepRef).value, jsonpath },
        ],
      ),
    );
  }

  const expectedRejection = expectedStoryRejectionStatus(step);
  const result = yield context;
  const rejection =
    result &&
    typeof result === 'object' &&
    'kind' in result &&
    result.kind === 'rejection'
      ? result
      : undefined;
  let output: Cell | undefined;
  if (expectedRejection !== undefined) {
    if (!rejection)
      throw new Error(
        `${location}: expected observed rejection ${expectedRejection}`,
      );
    if (rejection.status !== expectedRejection)
      throw new Error(
        `${location}: observed rejection ${rejection.status}, expected ${expectedRejection}`,
      );
  } else if (rejection) {
    throw new Error(`${location}: unexpected rejection ${rejection.status}`);
  } else if (step.operation === 'list') {
    if (!Array.isArray(result))
      throw new Error(`${location}: expected a list of '${type}' instances`);
    for (const value of result) requireInstance(value, type, location);
  } else if (step.operation === 'delete') {
    if (result !== undefined)
      throw new Error(`${location}: delete cannot return an instance`);
    target!.deleted = true;
  } else if (target && !navigates) {
    requireInstance(result, type, location);
    if (result.id !== target.value.id) {
      throw new Error(
        `${location}: returned '${result.id}', expected target '${target.value.id}'`,
      );
    }
    // A read or write observes the same resource through a new output alias.
    target.value = result;
    output = target;
  } else {
    output = instances.remember(
      result,
      type,
      location,
      step.operation === 'create' ? parent : undefined,
      target,
    );
  }
  results?.push({ sceneId: scene.id, stepId: step.id, result });
  return output;
}

/** Execute a selected operation prefix. Only the exact resolved ref publishes an output. */
export function executeStoryRowsSync(
  rows: readonly StoryExecutionRow[],
  declarations: Readonly<Record<string, string>>,
  inputs: StoryInstances,
  handler: BusinessStorySyncHandler,
  omit?: ReadonlySet<string>,
): void {
  if (!rows.length) return;
  const instances = new Instances();
  const external = instances.seed(inputs, declarations, rows[0]!.rootId);
  const outputs: Cells = new Map();
  const lookup = (ref: string) =>
    ref.startsWith('input.') && !ref.includes('#')
      ? external.get(ref.slice(6))
      : outputs.get(ref);
  let scope: OperationScope | undefined;
  for (const row of rows) {
    const { sceneId, storyId, sectionId, title, bindings, step, ref } = row;
    if (omit?.has(ref)) continue;
    if (!('operation' in step))
      throw new Error(`${ref}: expected a resolved operation`);
    if (
      !scope ||
      scope.scene.id !== sceneId ||
      scope.scene.story.id !== storyId
    ) {
      const bound: Cells = new Map();
      for (const [name, binding] of Object.entries(bindings))
        bound.set(
          name,
          requireCell(lookup(binding), binding, `${sceneId} binding '${name}'`),
        );
      scope = {
        inputs: bound,
        instances,
        lookup,
        scene: {
          id: sceneId,
          kind: 'entityRef' in step ? 'domain' : 'fulfillment',
          storyRef: storyId,
          sectionId,
          title,
          bindings,
          story: {
            id: storyId,
            title,
            contextRef: row.contextRef,
            rootEntityRef: row.rootEntityRef,
            provenance: row.provenance,
          },
        },
      };
    }
    const output = runSync(operation(scope, step, ref, row), handler);
    if (output) outputs.set(ref, output);
  }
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

function runSync<Result>(
  steps: Steps<Result>,
  handler: BusinessStorySyncHandler,
): Result {
  let next = steps.next();
  while (!next.done) next = steps.next(handler(next.value));
  return next.value;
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
