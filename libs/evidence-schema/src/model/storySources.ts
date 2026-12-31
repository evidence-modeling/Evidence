import { z } from 'zod';
import { DomainIdSchema } from '../primitives/identifiers.js';
import {
  StoryProvenanceSchema,
  StoryReadKindSchema,
  StoryStepIdSchema,
  StoryStepRefSchema,
  type StoryFixtureAST,
  type StoryForkAnchor,
} from './story.js';
import {
  storyActorSlot,
  storyBranchFields,
  storyComposition,
  storyDependencyFields,
  storyDetailFields,
  storyEntityRef as entityRef,
  storyHeader,
  storyIssueFields,
  storyQueryFields as query,
  storySourceProvenance,
  storyStepHeader,
  storyStepOptions,
  storyText as text,
  storyWriteFields as write,
  validateStoryFork,
} from './storyPrimitives.js';

const id = StoryStepIdSchema;
const key = '[a-z0-9][a-z0-9._-]*';
const inputRef = z.string().regex(new RegExp(`^input\\.${key}$`, 'u'));
const bindingRef = z
  .string()
  .regex(new RegExp(`^(?:input\\.${key}|${key}#${key})$`, 'u'));
const systemHeader = {
  ...storyHeader,
  contextRef: entityRef,
  ...storyDependencyFields,
};
const sceneHeader = { id, sectionId: id, title: text };
const linkedScene = {
  ...sceneHeader,
  storyRef: DomainIdSchema,
  bindings: z.record(id, bindingRef),
};
const scene = z.discriminatedUnion('kind', [
  z.strictObject({ ...sceneHeader, kind: z.literal('narrative'), text }),
  z.strictObject({ ...linkedScene, kind: z.literal('domain') }),
  z.strictObject({ ...linkedScene, kind: z.literal('fulfillment') }),
]);

const step = { ...storyStepHeader, ...storyStepOptions };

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

const readStep = {
  ...query,
  operation: z.literal('read'),
  targetRef: StoryStepRefSchema.optional(),
  readKind: StoryReadKindSchema.extract([
    'canonical_detail',
    'contextual_detail',
    'async_poll_result',
  ]).optional(),
  entitlementRef: inputRef.optional(),
};
const listStep = {
  ...query,
  operation: z.literal('list'),
  parentRef: StoryStepRefSchema.optional(),
  entitlementRef: inputRef.optional(),
  readKind: StoryReadKindSchema.extract([
    'contextual_collection',
    'top_level_collection',
  ]).optional(),
};
const entityStep = {
  ...step,
  entityRef,
  actorSlot: storyActorSlot,
};
const entityTarget = { ...entityStep, targetRef: StoryStepRefSchema };
const entityWrite = { ...entityTarget, ...write };
const evidenceStep = { ...step, evidenceRef: entityRef };
const domainStep = z.discriminatedUnion('operation', [
  z.strictObject({
    ...entityStep,
    ...write,
    operation: z.literal('create'),
    parentRef: StoryStepRefSchema.optional(),
  }),
  z.strictObject({ ...entityStep, ...readStep }),
  z.strictObject({ ...entityStep, ...listStep }),
  z.strictObject({ ...entityWrite, operation: z.literal('update') }),
  z.strictObject({ ...entityWrite, operation: z.literal('replace') }),
  z.strictObject({
    ...entityTarget,
    uses: write.uses,
    operation: z.literal('delete'),
  }),
]);
const fulfillmentStep = z.discriminatedUnion('operation', [
  z.strictObject({
    ...evidenceStep,
    ...write,
    operation: z.literal('issue'),
    ...storyIssueFields,
  }),
  z.strictObject({ ...evidenceStep, ...readStep }),
  z.strictObject({ ...evidenceStep, ...listStep }),
]);

type Issue = (path: (string | number)[], message: string) => void;
type IssueSink = {
  addIssue(issue: {
    code: 'custom';
    path: (string | number)[];
    message: string;
  }): void;
};
const report =
  (ctx: IssueSink, prefix: (string | number)[] = []): Issue =>
  (path, message) =>
    ctx.addIssue({ code: 'custom', path: [...prefix, ...path], message });

export const BusinessStorySchema = z
  .strictObject({
    ...storyHeader,
    type: z.literal('business_story'),
    provenance: storySourceProvenance,
    scenes: z.array(scene).min(1),
    assembly: storyComposition.optional(),
  })
  .superRefine(({ scenes }, ctx) => {
    const aliases = new Set<string>();
    const sections = new Map<string, string>();
    let previousSection: string | undefined;
    for (const [index, scene] of scenes.entries()) {
      const issue = report(ctx, ['scenes', index]);
      if (aliases.has(scene.id))
        issue(['id'], `Duplicate scene alias: ${scene.id}`);
      aliases.add(scene.id);
      const title = sections.get(scene.sectionId);
      if (title === undefined) sections.set(scene.sectionId, scene.title);
      else {
        if (scene.sectionId !== previousSection)
          issue(['sectionId'], 'Section scenes must be consecutive');
        if (scene.title !== title)
          issue(['title'], 'Section scenes must have the same title');
      }
      previousSection = scene.sectionId;
    }
  });

// Aliases share a resource; deleting it also invalidates all descendants.
interface Instance {
  type?: string;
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
type Step = z.infer<typeof domainStep> | z.infer<typeof fulfillmentStep>;
type SystemStory = {
  id: string;
  steps: Step[];
  inputs: Record<string, string>;
  prerequisites?: z.infer<typeof systemHeader.prerequisites>;
  forkedFrom?: StoryForkAnchor;
  fixtures?: StoryFixtureAST[];
};

function* dependencyEdges(story: SystemStory) {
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

type SystemStories = ReadonlyMap<string, SystemStory>;
interface DependencyOutput {
  readonly type: string;
  readonly ref: string;
  readonly parent?: DependencyOutput;
}

interface DependencyReplay {
  story: SystemStory;
  key: string;
  scope: string;
  cutoff: number;
  forkCutoff?: number;
  ambiguous?: true;
  prerequisites: Set<DependencyReplay>;
  outputs: Instances;
}

const onlyDependency = (story: SystemStory) =>
  (story.prerequisites?.length ?? 0) + Number(!!story.forkedFrom) === 1;

function cutoffOf(
  story: SystemStory,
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
  story: SystemStory,
  systems: SystemStories,
): ReadonlyMap<string, DependencyOutput> {
  return dependencyOutputs(story, systems);
}

function dependencyOutputs(
  story: SystemStory,
  systems: SystemStories,
  issue?: Issue,
  assemblies?: ReadonlySet<string>,
): ReadonlyMap<string, DependencyOutput> {
  if (!story.prerequisites?.length && !story.forkedFrom) return new Map();
  const replays = new Map<string, DependencyReplay>();
  const ordered: DependencyReplay[] = [];
  const active = new Set<SystemStory>();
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
      const provider = systems.get(edge.storyId);
      if (!provider) {
        if (replay !== root || !issue) continue;
        if (!assemblies?.has(edge.storyId)) {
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
            `Assembly '${edge.storyId}' is only a query context and has no step outputs`,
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
    walkSteps(provider, initialInputs(provider.inputs, key), ignoreIssue, {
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
      type: instance.type!,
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
// The provider reports its own diagnostics; replay only computes live outputs at the cutoff.
const ignoreIssue: Issue = () => undefined;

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
  story: SystemStory,
  refs: Instances,
  issue: Issue,
  {
    outputs,
    resolveDependency,
    storyIssue,
    instancePrefix,
    through = Infinity,
  }: {
    outputs?: Instances;
    resolveDependency?: ResolveDependency;
    storyIssue?: Issue;
    instancePrefix?: string;
    through?: number;
  } = {},
) {
  const emit = (id: string, instance: Instance) => {
    if (instancePrefix !== undefined)
      instance.ref ??= `${instancePrefix}#${id}`;
    refs.set(id, instance);
    outputs?.set(id, instance);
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
      storyIssue?.(
        at,
        `Fixture alias conflicts with the input namespace: ${fixture.id}`,
      );
      continue;
    }
    if (ids.has(fixture.id)) {
      storyIssue?.(at, `Duplicate fixture alias: ${fixture.id}`);
      continue;
    }
    ids.add(fixture.id);
    if (localIds?.has(fixture.id))
      storyIssue?.(at, `Fixture alias conflicts with a step: ${fixture.id}`);
    const instance = { type: fixture.workObjectRef };
    if (instancePrefix === undefined) refs.set(fixture.id, instance);
    else emit(fixture.id, instance);
  }
  for (const [index, step] of story.steps.entries()) {
    if (index + fixtures.length >= through) break;
    const fail: Issue = (path, message) => issue([index, ...path], message);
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
      if (!value && hasDependencies && external) {
        value = resolveDependency?.(ref);
        if (!value && !resolveDependency) {
          // Standalone syntax lacks the provider graph, including aliases
          // introduced by transitive prerequisites and fork ancestors.
          value = {};
          if (prefix) refs.set(ref, value);
        }
      }
      if (!value)
        fail(
          path,
          `${ref} must reference an input or an earlier single-instance output`,
        );
      else if (isDeleted(value))
        fail(path, `${ref} refers to a deleted instance`);
      else if (type && value.type && type !== value.type)
        fail(path, `${ref} has type ${value.type}; expected ${type}`);
      else {
        if (type) value.type ??= type;
        return value;
      }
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
  providers: SystemStories,
  compositions: ReadonlySet<string>,
) {
  const visible = initialInputs(inputs);
  return (
    operations: SystemStory,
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
    walkSteps(
      operations,
      refs,
      (path, message) => issue(['steps', ...path], message),
      {
        outputs,
        storyIssue: issue,
        resolveDependency: importDependencies(dependencies),
      },
    );
    for (const [id, output] of outputs) visible.set(`${alias}#${id}`, output);
  };
}

function validateSteps(story: SystemStory, ctx: IssueSink) {
  walkSteps(story, initialInputs(story.inputs), report(ctx, ['steps']), {
    storyIssue: report(ctx),
  });
}

export const DomainStorySchema = z
  .strictObject({
    ...systemHeader,
    type: z.literal('domain_story'),
    rootEntityRef: entityRef,
    provenance: StoryProvenanceSchema.optional(),
    steps: z.array(domainStep).min(1),
  })
  .superRefine(validateSteps);

export const FulfillmentStorySchema = z
  .strictObject({
    ...systemHeader,
    type: z.literal('fulfillment_story'),
    ...storyBranchFields,
    provenance: StoryProvenanceSchema.optional(),
    ...storyDetailFields,
    steps: z.array(fulfillmentStep).min(1),
  })
  .superRefine(validateStoryFork)
  .superRefine(validateSteps);

function indexStories<T extends { id: string }>(stories: T[], issue: Issue) {
  const index = new Map<string, T>();
  for (const [position, story] of stories.entries()) {
    if (index.has(story.id))
      issue([position, 'id'], `Duplicate story ID: ${story.id}`);
    else index.set(story.id, story);
  }
  return index;
}

const legacyStorySet = z.strictObject({
  businessStories: z.array(BusinessStorySchema),
  domainStories: z.array(DomainStorySchema),
  fulfillmentStories: z.array(FulfillmentStorySchema),
});

function validateLinks(set: StorySet, ctx: IssueSink) {
  indexStories(set.businessStories, report(ctx, ['businessStories']));
  const domains = indexStories(
    set.domainStories,
    report(ctx, ['domainStories']),
  );
  const fulfillments = indexStories(
    set.fulfillmentStories,
    report(ctx, ['fulfillmentStories']),
  );
  const systems = new Map<string, SystemStory>(domains);
  for (const [id, story] of fulfillments) systems.set(id, story);
  const assemblies = new Set<string>();
  for (const business of set.businessStories)
    if (business.assembly) assemblies.add(business.id);
  const resolved = new Map<
    SystemStory,
    ReadonlyMap<string, DependencyOutput>
  >();
  for (const collection of ['domainStories', 'fulfillmentStories'] as const) {
    for (const [index, story] of set[collection].entries()) {
      const fork = 'forkedFrom' in story && story.forkedFrom;
      if (!story.prerequisites?.length && !fork) continue;
      const issue = report(ctx, [collection, index]);
      const outputs = dependencyOutputs(story, systems, issue, assemblies);
      if (set.businessStories.length) resolved.set(story, outputs);
      walkSteps(
        story,
        initialInputs(story.inputs),
        (path, message) => issue(['steps', ...path], message),
        { resolveDependency: importDependencies(outputs) },
      );
    }
  }

  // Inputs can carry either kind as data, but entity declarations cannot change systems.
  const evidenceTypes = new Set<string>();
  for (const story of set.fulfillmentStories) {
    for (const step of story.steps) evidenceTypes.add(step.evidenceRef);
  }
  const checkEntity = (ref: string, path: (string | number)[]) => {
    if (evidenceTypes.has(ref)) {
      ctx.addIssue({
        code: 'custom',
        path: ['domainStories', ...path],
        message: `${ref} is fulfillment evidence, not a domain entity`,
      });
    }
  };
  for (const [storyIndex, story] of set.domainStories.entries()) {
    checkEntity(story.rootEntityRef, [storyIndex, 'rootEntityRef']);
    for (const [stepIndex, step] of story.steps.entries()) {
      checkEntity(step.entityRef, [
        storyIndex,
        'steps',
        stepIndex,
        'entityRef',
      ]);
    }
  }

  for (const [businessIndex, business] of set.businessStories.entries()) {
    const businessInputs = initialInputs(business.inputs);
    const priorScenes = new Map<string, Instances>();
    for (const [sceneIndex, scene] of business.scenes.entries()) {
      if (scene.kind === 'narrative') continue;
      const issue = report(ctx, [
        'businessStories',
        businessIndex,
        'scenes',
        sceneIndex,
      ]);
      const stories = scene.kind === 'domain' ? domains : fulfillments;
      const story = stories.get(scene.storyRef);
      if (!story) {
        issue(['storyRef'], `Unknown ${scene.kind} story: ${scene.storyRef}`);
        continue;
      }

      const refs: Instances = new Map();
      for (const [name, ref] of Object.entries(scene.bindings)) {
        const path = ['bindings', name];
        if (!Object.hasOwn(story.inputs, name)) {
          issue(path, `Unexpected binding: ${name}`);
          continue;
        }
        const separator = ref.indexOf('#');
        const value =
          separator === -1
            ? businessInputs.get(ref)
            : priorScenes
                .get(ref.slice(0, separator))
                ?.get(ref.slice(separator + 1));
        if (!value)
          issue(
            path,
            `${ref} must reference a business input or an earlier single-instance scene output`,
          );
        else if (isDeleted(value))
          issue(path, `${ref} refers to a deleted instance`);
        else if (value.type !== story.inputs[name])
          issue(
            path,
            `${ref} has type ${value.type}; expected ${story.inputs[name]}`,
          );
        else refs.set(`input.${name}`, value);
      }
      const names = Object.keys(story.inputs);
      for (const name of names) {
        if (!Object.hasOwn(scene.bindings, name))
          issue(['bindings', name], `Missing binding: ${name}`);
      }
      if (refs.size !== names.length) continue;

      // A valid story template can receive two bindings to the same resource.
      const outputs: Instances = new Map();
      const dependencies = resolved.get(story);
      walkSteps(
        story,
        refs,
        (path, message) =>
          issue(['storyRef'], `steps.${path.join('.')}: ${message}`),
        {
          outputs,
          ...(dependencies && {
            resolveDependency: importDependencies(dependencies),
          }),
        },
      );
      priorScenes.set(scene.id, outputs);
    }
  }
}

export const StorySetSchema = legacyStorySet.superRefine(validateLinks);

/** Check live outputs after lowering, without re-parsing execution records as source files. */
function checkExecutionLinks(set: StorySet, sink: IssueSink) {
  for (const collection of ['domainStories', 'fulfillmentStories'] as const)
    for (const [index, story] of set[collection].entries())
      validateSteps(story, {
        addIssue({ path, message }) {
          sink.addIssue({
            code: 'custom',
            path: [collection, index, ...path],
            message,
          });
        },
      });
  validateLinks(set, sink);
}

export function storyExecutionLinkIssues(set: StorySet) {
  const issues: { path: (string | number)[]; message: string }[] = [];
  checkExecutionLinks(set, {
    addIssue({ path, message }) {
      issues.push({ path, message });
    },
  });
  return issues;
}

export function assertStoryExecutionLinks(set: StorySet) {
  checkExecutionLinks(set, {
    addIssue({ path: [collection, index, ...path], message }) {
      const owner = set[collection as keyof StorySet][Number(index)]!;
      throw new Error(`${owner.id}: ${path.join('.')}: ${message}`);
    },
  });
}

export type BusinessStory = z.infer<typeof BusinessStorySchema>;
export type DomainStory = z.infer<typeof DomainStorySchema>;
export type FulfillmentStory = z.infer<typeof FulfillmentStorySchema>;
export type StorySet = z.infer<typeof legacyStorySet>;
