import { z } from 'zod';

const key = '[a-z0-9]+(?:-[a-z0-9]+)*';
const id = z.string().regex(new RegExp(`^${key}$`));
const inputRef = z.string().regex(new RegExp(`^input\\.${key}$`));
const localRef = z.union([inputRef, id]);
const bindingRef = z
  .string()
  .regex(new RegExp(`^(?:input\\.${key}|${key}#${key})$`));
const text = z.string().regex(/\S/);
const inputs = z.record(id, id);
const data = z.record(z.string(), z.unknown());
const header = { id, title: text, inputs };
const sceneHeader = { id, sectionId: id, title: text };
const linkedScene = {
  ...sceneHeader,
  storyRef: id,
  bindings: z.record(id, bindingRef),
};
const scene = z.discriminatedUnion('kind', [
  z.strictObject({ ...sceneHeader, kind: z.literal('narrative'), text }),
  z.strictObject({ ...linkedScene, kind: z.literal('domain') }),
  z.strictObject({ ...linkedScene, kind: z.literal('fulfillment') }),
]);

const step = {
  id,
  actorRef: id,
  activity: text,
  deniedActorRefs: z.array(id).optional(),
  expect: data.optional(),
};
const write = {
  uses: z.record(id, localRef).optional(),
  values: data.optional(),
};
const query = {
  scope: z.enum(['public', 'own', 'authorized']),
  queryParams: z
    .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
    .optional(),
  halRel: text.optional(),
};
const readStep = {
  ...query,
  operation: z.literal('read'),
  targetRef: localRef,
  entitlementRef: inputRef.optional(),
};
const listStep = {
  ...query,
  operation: z.literal('list'),
  parentRef: localRef.optional(),
};
const entityStep = { ...step, entityRef: id };
const entityTarget = { ...entityStep, targetRef: localRef };
const entityWrite = { ...entityTarget, ...write };
const evidenceStep = { ...step, evidenceRef: id };
const domainStep = z.discriminatedUnion('operation', [
  z.strictObject({
    ...entityStep,
    ...write,
    operation: z.literal('create'),
    parentRef: localRef.optional(),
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
    basedOn: z.array(localRef).optional(),
  }),
  z.strictObject({ ...evidenceStep, ...readStep }),
  z.strictObject({ ...evidenceStep, ...listStep }),
]);

type Issue = (path: (string | number)[], message: string) => void;
const report =
  (ctx: z.RefinementCtx, prefix: (string | number)[] = []): Issue =>
  (path, message) =>
    ctx.addIssue({ code: 'custom', path: [...prefix, ...path], message });

export const BusinessStorySchema = z
  .strictObject({
    ...header,
    type: z.literal('business_story'),
    provenance: z.enum(['simulation', 'record']),
    scenes: z.array(scene).min(1),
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

// Aliases share a resource so deleting it invalidates every reference to it.
interface Instance {
  type: string;
  deleted?: true;
}
type Instances = Map<string, Instance>;
type Step = z.infer<typeof domainStep> | z.infer<typeof fulfillmentStep>;

function initialInputs(inputs: Record<string, string>): Instances {
  const refs: Instances = new Map();
  for (const [name, type] of Object.entries(inputs))
    refs.set(`input.${name}`, { type });
  return refs;
}

function walkSteps(steps: Step[], refs: Instances, issue: Issue) {
  const ids = new Set<string>();
  for (const [index, step] of steps.entries()) {
    const fail: Issue = (path, message) => issue([index, ...path], message);
    if (ids.has(step.id)) {
      fail(['id'], `Duplicate step alias: ${step.id}`);
      continue;
    }
    ids.add(step.id);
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
      const value = refs.get(ref);
      if (!value)
        fail(
          path,
          `${ref} must reference an input or an earlier single-instance output`,
        );
      else if (value.deleted) fail(path, `${ref} refers to a deleted instance`);
      else if (type && type !== value.type)
        fail(path, `${ref} has type ${value.type}; expected ${type}`);
      else return value;
      return undefined;
    };
    if ('parentRef' in step && step.parentRef)
      resolve(step.parentRef, ['parentRef']);
    if ('uses' in step && step.uses) {
      for (const [name, ref] of Object.entries(step.uses))
        resolve(ref, ['uses', name]);
    }
    if (step.operation === 'issue' && step.basedOn) {
      for (const [index, ref] of step.basedOn.entries())
        resolve(ref, ['basedOn', index]);
    }
    if (step.operation === 'read' && step.entitlementRef) {
      if (step.scope !== 'authorized')
        fail(['entitlementRef'], 'An entitlement requires authorized scope');
      resolve(step.entitlementRef, ['entitlementRef']);
    }

    const type = 'entityRef' in step ? step.entityRef : step.evidenceRef;
    if (step.operation === 'create' || step.operation === 'issue') {
      refs.set(step.id, { type });
    } else if ('targetRef' in step) {
      const target = resolve(step.targetRef, ['targetRef'], type);
      if (!target) continue;
      if (step.operation === 'delete') target.deleted = true;
      else refs.set(step.id, target);
    }
  }
}

function validateSteps(
  { steps, inputs }: { steps: Step[]; inputs: Record<string, string> },
  ctx: z.RefinementCtx,
) {
  walkSteps(steps, initialInputs(inputs), report(ctx, ['steps']));
}

export const DomainStorySchema = z
  .strictObject({
    ...header,
    type: z.literal('domain_story'),
    contextRef: id,
    rootEntityRef: id,
    steps: z.array(domainStep).min(1),
  })
  .superRefine(validateSteps);

export const FulfillmentStorySchema = z
  .strictObject({
    ...header,
    type: z.literal('fulfillment_story'),
    contextRef: id,
    steps: z.array(fulfillmentStep).min(1),
  })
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

export const StorySetSchema = z
  .strictObject({
    businessStories: z.array(BusinessStorySchema),
    domainStories: z.array(DomainStorySchema),
    fulfillmentStories: z.array(FulfillmentStorySchema),
  })
  .superRefine((set, ctx) => {
    indexStories(set.businessStories, report(ctx, ['businessStories']));
    const domains = indexStories(
      set.domainStories,
      report(ctx, ['domainStories']),
    );
    const fulfillments = indexStories(
      set.fulfillmentStories,
      report(ctx, ['fulfillmentStories']),
    );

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
          else if (value.deleted)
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
        walkSteps(story.steps, refs, (path, message) =>
          issue(['storyRef'], `steps.${path.join('.')}: ${message}`),
        );
        priorScenes.set(scene.id, refs);
      }
    }
  });

export type StorySet = z.infer<typeof StorySetSchema>;
