import type { ResolvedOperationStep, Story } from './unifiedStory.js';

/** A navigation reads through an earlier instance rather than rereading it. */
export function isStoryNavigationRead(step: {
  operation: string;
  readKind?: string | undefined;
  halRel?: string | undefined;
}): boolean {
  return (
    step.operation === 'read' &&
    (step.readKind === 'async_poll_result' ||
      (step.readKind !== undefined && step.halRel !== undefined))
  );
}

/** An explicit failed outcome must not create or mutate an instance. */
export function expectedStoryRejectionStatus(step: {
  expect?: Readonly<Record<string, unknown>> | undefined;
}): number | undefined {
  const status = step.expect?.['$.status'];
  return typeof status === 'number' && status >= 400 ? status : undefined;
}

type Issue = (path: (string | number)[], message: string) => void;

// Aliases share a resource; deleting it also invalidates all descendants.
interface Instance {
  type: string;
  ref?: string;
  parent?: Instance;
  deleted?: true;
}

function isDeleted(instance: Instance): boolean {
  for (
    let current: Instance | undefined = instance;
    current;
    current = current.parent
  ) {
    if (current.deleted) return true;
  }
  return false;
}
type Instances = Map<string, Instance>;
type OperationSource = Pick<
  Story,
  'id' | 'inputs' | 'prerequisites' | 'forkedFrom' | 'fixtures'
> & { steps: readonly ResolvedOperationStep[] };

function* dependencyEdges(story: OperationSource) {
  for (const [index, edge] of (story.prerequisites ?? []).entries()) {
    yield {
      edge,
      prefix: edge.alias ?? edge.storyId,
      path: ['prerequisites', index],
      fork: false,
    };
  }
  if (story.forkedFrom) {
    const edge = story.forkedFrom;
    yield { edge, prefix: edge.storyId, path: ['forkedFrom'], fork: true };
  }
}

type OperationSources = ReadonlyMap<string, OperationSource>;
interface DependencyOutput {
  readonly type: string;
  readonly ref: string;
  readonly parent?: DependencyOutput;
}

interface DependencyReplay {
  story: OperationSource;
  key: string;
  scope: string;
  cutoff: number;
  forkCutoff?: number;
  ambiguous?: true;
  prerequisites: Set<DependencyReplay>;
  outputs: Instances;
}

const onlyDependency = (story: OperationSource) =>
  (story.prerequisites?.length ?? 0) + Number(!!story.forkedFrom) === 1;

function cutoffOf(
  story: OperationSource,
  stepId: string | undefined,
  fork: boolean,
) {
  const fixtures = story.fixtures?.length ?? 0;
  if (stepId === undefined) return fixtures + story.steps.length;
  const step = story.steps.findIndex(({ id }) => id === stepId);
  if (step !== -1) return fixtures + step + 1;
  return fork
    ? 0
    : (story.fixtures?.findIndex(({ id }) => id === stepId) ?? -1) + 1;
}

/** Dependency outputs visible to one story. An explicit alias isolates the
 * provider's prerequisites from the caller rather than publishing their names. */
export function storyDependencyOutputs(
  story: OperationSource,
  providers: OperationSources,
): ReadonlyMap<string, DependencyOutput> {
  return dependencyOutputs(story, providers);
}

function dependencyOutputs(
  story: OperationSource,
  providers: OperationSources,
  issue?: Issue,
  compositions?: ReadonlySet<string>,
): ReadonlyMap<string, DependencyOutput> {
  if (!story.prerequisites?.length && !story.forkedFrom) return new Map();
  const replays = new Map<string, DependencyReplay>();
  const ordered: DependencyReplay[] = [];
  const active = new Set<OperationSource>();
  const root: DependencyReplay = {
    story,
    key: story.id,
    scope: '',
    cutoff: Infinity,
    prerequisites: new Set(),
    outputs: new Map(),
  };
  replays.set(root.key, root);

  function visit(replay: DependencyReplay, origin: (string | number)[]) {
    active.add(replay.story);
    const prefixes = new Set([replay.story.id]);
    for (const { edge, prefix, path, fork } of dependencyEdges(replay.story)) {
      const at = replay === root ? path : origin;
      if (prefixes.has(prefix)) {
        if (replay === root)
          issue?.(at, `Duplicate or reserved dependency prefix '${prefix}'`);
        continue;
      }
      prefixes.add(prefix);
      const provider = providers.get(edge.storyId);
      if (!provider) {
        if (replay !== root || !issue) continue;
        if (!compositions?.has(edge.storyId)) {
          issue(
            [...at, 'storyId'],
            `Unknown prerequisite story '${edge.storyId}'`,
          );
        } else if (
          fork ||
          edge.stepId !== undefined ||
          story.steps.some(
            ({ operation }) => operation !== 'read' && operation !== 'list',
          )
        ) {
          issue(
            [...at, edge.stepId === undefined ? 'storyId' : 'stepId'],
            `Composition '${edge.storyId}' is only a query context and has no step outputs`,
          );
        }
        continue;
      }
      if (active.has(provider)) {
        issue?.(at, `Cyclic story dependency at '${provider.id}'`);
        continue;
      }
      const cutoff = cutoffOf(provider, edge.stepId, fork);
      if (cutoff === 0) {
        if (replay === root)
          issue?.(
            [...at, 'stepId'],
            `Unknown dependency step '${edge.storyId}#${edge.stepId}'`,
          );
        continue;
      }
      const key = `${replay.scope}${prefix}`;
      const scope =
        'alias' in edge && edge.alias !== undefined ? `${key}/` : replay.scope;
      let entry = replays.get(key);
      if (entry) {
        if (entry.story !== provider || entry.scope !== scope) {
          issue?.(at, `Ambiguous dependency prefix '${prefix}'`);
          entry.ambiguous = true;
          continue;
        }
        entry.cutoff = Math.max(entry.cutoff, cutoff);
        if (fork)
          entry.forkCutoff = Math.min(entry.forkCutoff ?? cutoff, cutoff);
        if (entry.forkCutoff !== undefined && entry.cutoff > entry.forkCutoff)
          issue?.(
            at,
            `Dependency '${prefix}' continues past its fork cutoff; use an independent alias`,
          );
      } else {
        entry = {
          story: provider,
          key,
          scope,
          cutoff,
          ...(fork && { forkCutoff: cutoff }),
          prerequisites: new Set(),
          outputs: new Map(),
        };
        replays.set(key, entry);
        visit(entry, at);
        ordered.push(entry);
      }
      replay.prerequisites.add(entry);
    }
    active.delete(replay.story);
  }
  visit(root, []);

  // Replays share unaliased instances. An aliased edge instead gets a fresh
  // subtree, so its deletions cannot reach a different invocation of a provider.
  for (const replay of ordered) {
    if (replay.ambiguous) continue;
    const { story: provider, key, scope } = replay;
    const through = Math.min(replay.cutoff, replay.forkCutoff ?? Infinity);
    let reachable: Set<DependencyReplay> | undefined;
    const lookup: ResolveDependency = (ref) => {
      const separator = ref.indexOf('#');
      const entry =
        separator === -1
          ? onlyDependency(provider)
            ? replay.prerequisites.values().next().value
            : undefined
          : replays.get(`${scope}${ref.slice(0, separator)}`);
      if (!entry || entry.ambiguous) return;
      if (!reachable) {
        reachable = new Set(replay.prerequisites);
        for (const ancestor of reachable)
          for (const dependency of ancestor.prerequisites)
            reachable.add(dependency);
      }
      return reachable.has(entry)
        ? entry.outputs.get(ref.slice(separator + 1))
        : undefined;
    };
    walkSteps(provider, initialInputs(provider.inputs, key), {
      outputs: replay.outputs,
      resolveDependency: lookup,
      instancePrefix: key,
      through,
    });
  }

  const output = new Map<string, DependencyOutput>();
  const materialized = new Map<Instance, DependencyOutput>();
  const describe = (instance: Instance): DependencyOutput => {
    const previous = materialized.get(instance);
    if (previous) return previous;
    const result = {
      type: instance.type,
      ref: instance.ref!,
      ...(instance.parent && { parent: describe(instance.parent) }),
    };
    materialized.set(instance, result);
    return result;
  };
  const only = onlyDependency(story)
    ? root.prerequisites.values().next().value
    : undefined;
  for (const replay of ordered) {
    if (replay.ambiguous || replay.key.includes('/')) continue;
    for (const [id, instance] of replay.outputs) {
      if (isDeleted(instance)) continue;
      const result = describe(instance);
      output.set(`${replay.key}#${id}`, result);
      if (replay === only) output.set(id, result);
    }
  }
  return output;
}

function initialInputs(
  inputs: Record<string, string>,
  prefix?: string,
): Instances {
  const refs: Instances = new Map();
  for (const [name, type] of Object.entries(inputs)) {
    const id = `input.${name}`;
    refs.set(
      id,
      prefix === undefined ? { type } : { type, ref: `${prefix}#${id}` },
    );
  }
  return refs;
}

type ResolveDependency = (ref: string) => Instance | undefined;

function importDependencies(
  outputs: ReadonlyMap<string, DependencyOutput>,
): ResolveDependency {
  const imported: Instances = new Map();
  const intern = (output: DependencyOutput): Instance => {
    const previous = imported.get(output.ref);
    if (previous) return previous;
    const instance = {
      type: output.type,
      ...(output.parent && { parent: intern(output.parent) }),
    };
    imported.set(output.ref, instance);
    return instance;
  };
  return (ref) => {
    const output = outputs.get(ref);
    return output && intern(output);
  };
}

function walkSteps(
  story: OperationSource,
  refs: Instances,
  {
    outputs,
    resolveDependency,
    issue,
    instancePrefix,
    through = Infinity,
  }: {
    outputs: Instances;
    resolveDependency: ResolveDependency;
    // Replay computes live outputs; the provider reports its own diagnostics.
    issue?: Issue;
    instancePrefix?: string;
    through?: number;
  },
) {
  const emit = (id: string, instance: Instance) => {
    if (instancePrefix !== undefined)
      instance.ref ??= `${instancePrefix}#${id}`;
    refs.set(id, instance);
    outputs.set(id, instance);
  };
  const hasDependencies = Boolean(
    story.forkedFrom || story.prerequisites?.length,
  );
  const localIds =
    hasDependencies || story.fixtures?.length
      ? new Set(story.steps.map(({ id }) => id))
      : undefined;
  const ids = new Set<string>();
  const fixtures = story.fixtures ?? [];
  for (const [index, fixture] of fixtures.entries()) {
    if (index >= through) break;
    const at = ['fixtures', index, 'id'];
    if (
      fixture.id.startsWith('input.') ||
      Object.hasOwn(story.inputs, fixture.id)
    ) {
      issue?.(
        at,
        `Fixture alias conflicts with the input namespace: ${fixture.id}`,
      );
      continue;
    }
    if (ids.has(fixture.id)) {
      issue?.(at, `Duplicate fixture alias: ${fixture.id}`);
      continue;
    }
    ids.add(fixture.id);
    if (localIds?.has(fixture.id))
      issue?.(at, `Fixture alias conflicts with a step: ${fixture.id}`);
    const instance = { type: fixture.workObjectRef };
    if (instancePrefix === undefined) refs.set(fixture.id, instance);
    else emit(fixture.id, instance);
  }
  for (const [index, step] of story.steps.entries()) {
    if (index + fixtures.length >= through) break;
    const fail: Issue = (path, message) =>
      issue?.(['steps', index, ...path], message);
    if (ids.has(step.id)) {
      fail(['id'], `Duplicate step alias: ${step.id}`);
      continue;
    }
    ids.add(step.id);
    if (step.id.startsWith('input.')) {
      fail(['id'], `Step alias conflicts with the input namespace: ${step.id}`);
      continue;
    }
    const denied = step.deniedActorRefs;
    if (denied?.length) {
      if ('scope' in step && step.scope === 'public') {
        fail(['deniedActorRefs'], 'Public queries cannot deny actors');
      }
      if (denied.includes(step.actorRef)) {
        fail(
          ['deniedActorRefs'],
          `Actor ${step.actorRef} cannot also be denied`,
        );
      }
      if (new Set(denied).size !== denied.length) {
        fail(['deniedActorRefs'], 'Duplicate denied actor');
      }
    }
    const resolve = (ref: string, path: (string | number)[], type?: string) => {
      const separator = ref.indexOf('#');
      const prefix = separator === -1 ? undefined : ref.slice(0, separator);
      const local = prefix === story.id ? ref.slice(separator + 1) : ref;
      let value = refs.get(local);
      const external = prefix
        ? prefix !== story.id
        : !ref.startsWith('input.') &&
          !localIds?.has(ref) &&
          (step.operation === 'read' || step.operation === 'list') &&
          !!step.readKind;
      if (!value && hasDependencies && external) value = resolveDependency(ref);
      if (!value)
        fail(
          path,
          `${ref} must reference an input or an earlier single-instance output`,
        );
      else if (isDeleted(value))
        fail(path, `${ref} refers to a deleted instance`);
      else if (type && type !== value.type)
        fail(path, `${ref} has type ${value.type}; expected ${type}`);
      else return value;
      return undefined;
    };
    const parent =
      'parentRef' in step && step.parentRef
        ? resolve(step.parentRef, ['parentRef'])
        : undefined;
    if ('uses' in step && step.uses) {
      for (const [name, ref] of Object.entries(step.uses))
        resolve(ref, ['uses', name]);
    }
    if (step.operation === 'issue') {
      for (const [index, ref] of (step.basedOn ?? []).entries())
        resolve(ref, ['basedOn', index]);
      for (const [name, { stepRef }] of Object.entries(
        step.pathParameters ?? {},
      ))
        resolve(stepRef, ['pathParameters', name, 'stepRef']);
    }
    if (
      step.operation === 'read' &&
      step.readKind === 'contextual_detail' &&
      step.halRel
    )
      fail(
        ['halRel'],
        'Contextual detail uses an explicit target, not a navigation link',
      );
    if (
      step.operation === 'read' &&
      !step.targetRef &&
      (!step.readKind || step.readKind === 'contextual_detail')
    )
      fail(['targetRef'], 'A read must name its target instance');
    if ('entitlementRef' in step && step.entitlementRef) {
      if (step.scope !== 'authorized')
        fail(['entitlementRef'], 'An entitlement requires authorized scope');
      resolve(step.entitlementRef, ['entitlementRef']);
    }

    const rejected = expectedStoryRejectionStatus(step) !== undefined;
    const type = 'entityRef' in step ? step.entityRef : step.evidenceRef;
    if (
      step.operation === 'create' ||
      step.operation === 'issue' ||
      (step.operation === 'read' && !step.targetRef && step.readKind)
    ) {
      if (!rejected) emit(step.id, parent ? { type, parent } : { type });
    } else if ('targetRef' in step && step.targetRef) {
      // An explicitly indexed navigation reads another resource using the
      // earlier result as a link carrier rather than reading that result itself.
      const navigates = isStoryNavigationRead(step);
      const target = resolve(
        step.targetRef,
        ['targetRef'],
        navigates ? undefined : type,
      );
      if (!target || rejected) continue;
      if (step.operation === 'delete') target.deleted = true;
      else emit(step.id, navigates ? { type } : target);
    }
  }
}

/** Validate one root's operation calls. A caller owns the resource lifetime:
 * two different bindings can point to the same object (or its deleted parent).
 * Inputs and outputs are actual qualified references, never generated stories. */
export function operationLinkScope(
  inputs: Record<string, string>,
  providers: OperationSources,
  compositions: ReadonlySet<string>,
) {
  const visible = initialInputs(inputs);
  return (
    operations: OperationSource,
    alias: string,
    bindings: Readonly<Record<string, string>>,
    inline: boolean,
    issue: Issue,
  ) => {
    const refs: Instances = inline ? visible : new Map();
    if (!inline) {
      for (const [name, ref] of Object.entries(bindings)) {
        const value = visible.get(ref);
        if (!value || isDeleted(value)) {
          issue(
            ['bindings', name],
            value
              ? `${ref} refers to a deleted instance`
              : `Unknown binding: ${ref}`,
          );
          return;
        }
        refs.set(`input.${name}`, value);
      }
    }
    const dependencies = dependencyOutputs(
      operations,
      providers,
      issue,
      compositions,
    );
    const outputs: Instances = new Map();
    walkSteps(operations, refs, {
      outputs,
      issue,
      resolveDependency: importDependencies(dependencies),
    });
    for (const [id, output] of outputs) visible.set(`${alias}#${id}`, output);
  };
}
