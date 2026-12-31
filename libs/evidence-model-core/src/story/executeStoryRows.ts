import {
  expectedStoryRejectionStatus,
  isStoryNavigationRead,
  type DomainStory,
  type FulfillmentStory,
} from '@evidence/schema';
import type { StoryExecutionRow } from './executionPlan.js';

type SystemStep =
  | DomainStory['steps'][number]
  | FulfillmentStory['steps'][number];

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

export type StoryInstances = Readonly<Record<string, BusinessStoryInstance>>;

export interface BusinessStoryStepContext {
  scene: {
    id: string;
    storyRef: string;
    sectionId: string;
    title: string;
    bindings: Record<string, string>;
    kind: 'domain' | 'fulfillment';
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

export interface Cell {
  value: BusinessStoryInstance;
  parent?: Cell;
  deleted?: true;
}
export type Cells = Map<string, Cell>;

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

export class Instances {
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

export function requireCell(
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

export type Steps<Result> = Generator<
  BusinessStoryStepContext,
  Result,
  StepResult
>;

export interface OperationScope {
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
export function* operation(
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

export function runSync<Result>(
  steps: Steps<Result>,
  handler: BusinessStorySyncHandler,
): Result {
  let next = steps.next();
  while (!next.done) next = steps.next(handler(next.value));
  return next.value;
}
