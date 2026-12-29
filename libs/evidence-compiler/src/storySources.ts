import type { Position } from '@evidence/language';
import {
  isStoryCaller,
  type PlanBuilder,
  type PlanningFlows as Flows,
} from '@evidence/model-core/planning';
import {
  equalJsonData,
  expectedStoryRejectionStatus,
  isStoryNavigationRead,
  StoryQueryParametersSchema,
  StoryQueryScopeSchema,
  type BusinessStory,
  type DomainStory,
  type EntityAST,
  type FulfillmentStory,
} from '@evidence/schema';
import { origin, reject } from './diagnostics.js';
import {
  changeValues,
  clock,
  entityAt,
  factId,
  fieldName,
  list,
  record,
  text,
  values,
  type Call,
  type Options,
  type Value,
} from './values.js';

type System = DomainStory | FulfillmentStory;
type Scene = BusinessStory['scenes'][number];
type SourceStep = {
  tag: 'source-step';
  kind: System['type'];
  story: string;
  id: string;
};
export type SourceValue =
  | { tag: 'business-story'; id: string }
  | { tag: 'domain-story'; id: string }
  | { tag: 'source-input'; story: string; id: string }
  | SourceStep;

export const sourceArities = {
  BusinessStory: 2,
  FindBusinessStory: 1,
  Narrate: 2,
  Scene: 3,
  DomainStory: 2,
  FindDomainStory: 1,
  Read: 3,
  List: 3,
  Create: 3,
  Update: 3,
  Replace: 3,
  Delete: 3,
} as const;

function system(flows: Flows, at: Position, ref: Value): System {
  if (typeof ref === 'object') {
    if (ref.tag === 'domain-story')
      return flows.source('domain_story', ref.id) ?? missing(at);
    if (ref.tag === 'story')
      return flows.source('fulfillment_story', ref.id) ?? missing(at);
  }
  return reject(at, 'type.systemStory', '需要领域故事或履约故事引用。');
}

function missing(at: Position): never {
  return reject(at, 'flow.notFound', '找不到此故事。');
}

export function inputEntity(at: Position, value: Value) {
  const entity = entityAt(at, value);
  if (
    entity.category !== 'participant' &&
    entity.category !== 'evidence' &&
    !(entity.category === 'role' && entity.kind === 'evidence')
  )
    reject(at, 'story.input', '输入需要资源、凭证或凭证角色槽。');
  return entity.id;
}

function bindings(
  at: Position,
  value: Value | undefined,
  bind: (value: Value, name: string) => string,
) {
  const result = new Map<string, string>();
  if (value !== undefined)
    for (const [key, item] of record(at, value)) {
      const name = fieldName(at, key);
      if (result.has(name)) reject(at, 'story.duplicate', `重复绑定 ${name}。`);
      result.set(name, bind(item, name));
    }
  return Object.fromEntries(result);
}

export function storyInputs(at: Position, options: Options) {
  return bindings(at, options.get('inputs'), (item) => inputEntity(at, item));
}

function business(flows: Flows, at: Position, value: Value) {
  if (typeof value !== 'object' || value.tag !== 'business-story')
    reject(at, 'type.businessStory', '需要业务故事引用。');
  const story = flows.source('business_story', value.id) ?? missing(at);
  if (story.provenance !== 'simulation')
    reject(at, 'story.provenance', '不能用模拟草稿改写真实记录。');
  return story;
}

function addInput(flows: Flows, at: Call, [a, b, c]: Value[]): SourceValue {
  const story =
    typeof a === 'object' && a.tag === 'domain-story'
      ? (flows.source('domain_story', a.id) ?? missing(at))
      : business(flows, at, a);
  const id = factId(at, b);
  if (Object.hasOwn(story.inputs, id))
    reject(at, 'story.duplicate', `「${story.title}」已有输入 ${id}。`);
  flows.saveSource(origin(at), {
    ...story,
    inputs: { ...story.inputs, [id]: inputEntity(at, c) },
  });
  return { tag: 'source-input', story: story.id, id };
}

function inputType(story: BusinessStory | System, ref: string) {
  const name = ref.slice('input.'.length);
  if (ref.startsWith('input.') && Object.hasOwn(story.inputs, name))
    return story.inputs[name];
  return undefined;
}

function outputType(story: System, ref: string, before = story.steps.length) {
  const step = story.steps.find(
    ({ id }, index) => index < before && id === ref,
  );
  if (
    !step ||
    step.operation === 'list' ||
    step.operation === 'delete' ||
    expectedStoryRejectionStatus(step) !== undefined
  )
    return undefined;
  return 'entityRef' in step ? step.entityRef : step.evidenceRef;
}

/** A string is a source-local alias, never a model identifier or an implicit prerequisite. */
export function localBinding(
  at: Position,
  story: System,
  value: Value | undefined,
  expected?: string,
  before?: number,
) {
  let ref: string;
  if (typeof value === 'string') ref = factId(at, value);
  else if (
    typeof value === 'object' &&
    (value.tag === 'source-step' ||
      value.tag === 'source-input' ||
      (value.tag === 'step' && !value.instance)) &&
    value.story === story.id
  )
    ref =
      value.tag === 'source-input' || (value.tag === 'step' && value.input)
        ? `input.${value.id}`
        : value.id;
  else return reject(at, 'story.binding', '需要本故事的输入或此前的单个实例。');
  const type = inputType(story, ref) ?? outputType(story, ref, before);
  if (!type || (expected && type !== expected))
    reject(at, 'story.binding', `${ref} 不是所需类型的输入或前序实例。`);
  return ref;
}

export function uses(
  at: Position,
  story: System,
  options: Options,
  before?: number,
) {
  return bindings(at, options.get('uses'), (item) =>
    localBinding(at, story, item, undefined, before),
  );
}

function sceneBindings(
  flows: Flows,
  at: Position,
  story: BusinessStory,
  index: number,
  linked: System,
  raw: Value | undefined,
) {
  const result = bindings(at, raw, (item, name) => {
    if (!Object.hasOwn(linked.inputs, name))
      reject(at, 'story.binding', `「${linked.title}」没有输入 ${name}。`);
    const ref =
      typeof item === 'object' &&
      item.tag === 'source-input' &&
      item.story === story.id
        ? `input.${item.id}`
        : text(at, item);
    const separator = ref.indexOf('#');
    let type: string | undefined;
    if (separator < 0) type = inputType(story, ref);
    else {
      const alias = ref.slice(0, separator);
      const prior = story.scenes.find(
        (scene, i) => i < index && scene.id === alias,
      );
      if (prior && prior.kind !== 'narrative') {
        const provider = flows.source(
          prior.kind === 'domain' ? 'domain_story' : 'fulfillment_story',
          prior.storyRef,
        );
        if (provider) type = outputType(provider, ref.slice(separator + 1));
      }
    }
    if (type !== linked.inputs[name])
      reject(
        at,
        'story.binding',
        `${name} 需要类型匹配的业务输入或前幕单个实例，不能使用 ${ref}。`,
      );
    return ref;
  });
  for (const name of Object.keys(linked.inputs))
    if (!Object.hasOwn(result, name))
      reject(at, 'story.binding', `请为「${linked.title}」绑定输入 ${name}。`);
  return result;
}

function composeScene(flows: Flows, at: Call, [a, b, c]: Value[]): Value {
  const story = business(flows, at, a);
  const narrative = at.name === 'Narrate';
  const options = narrative
    ? record(at, b, ['id', 'text', 'title'])
    : record(at, c, ['id', 'title', 'sectionId', 'bindings']);
  const id = factId(at, options.get('id'));
  let index = story.scenes.findIndex((scene) => scene.id === id);
  const old = story.scenes[index];
  const sectionId = options.has('sectionId')
    ? factId(at, options.get('sectionId'))
    : (old?.sectionId ?? id);
  // Completing an earlier narrative section must not move it behind later scenes.
  const last = story.scenes.findLastIndex(
    (scene) => scene.sectionId === sectionId,
  );
  if (!old) index = last < 0 ? story.scenes.length : last + 1;
  const title = options.has('title')
    ? text(at, options.get('title'))
    : (story.scenes[last]?.title ?? old?.title);
  let next: Scene;
  if (narrative) {
    if (old && old.kind !== 'narrative')
      reject(at, 'story.scene', '不能用叙述覆盖已有的系统幕。');
    const body = text(at, options.get('text'));
    next = {
      kind: 'narrative',
      id,
      sectionId,
      title: title ?? body,
      text: body,
    };
  } else {
    const linked = system(flows, at, b);
    const reuse = old && old.kind !== 'narrative' && old.storyRef === linked.id;
    next = {
      kind: linked.type === 'domain_story' ? 'domain' : 'fulfillment',
      id,
      sectionId,
      title: title ?? linked.title,
      storyRef: linked.id,
      bindings:
        reuse && !options.has('bindings')
          ? old.bindings
          : sceneBindings(
              flows,
              at,
              story,
              index,
              linked,
              options.get('bindings'),
            ),
    };
  }
  const scenes = story.scenes.slice();
  scenes.splice(index, old ? 1 : 0, next);
  for (const [i, scene] of scenes.entries()) {
    if (scene.sectionId !== sectionId || i === index) continue;
    if ((i < index ? scenes[i + 1] : scenes[i - 1]).sectionId !== sectionId)
      reject(at, 'story.scene', '同一章节的幕必须连续。');
    if (scene.title !== next.title)
      reject(at, 'story.scene', '同一章节的幕必须使用相同标题。');
  }
  if (!old || !equalJsonData(old, next))
    flows.saveSource(origin(at), { ...story, scenes }, id);
  return { tag: 'effect' };
}

export function deniedActors(
  at: Position,
  options: Options,
  actor: string,
  { scope, issuance }: { scope?: Value; issuance?: EntityAST },
) {
  const denied = list(at, options.get('deniedActors')).map((value) => {
    const role = entityAt(at, value, 'role');
    if (!isStoryCaller(role, issuance))
      reject(
        at,
        'story.deniedActors',
        `「${role.label}」不能发起此操作。拒绝名单只列当事方角色${issuance?.kind === 'fulfillment_confirmation' ? '或本确认声明的第三方回调' : ''}，不列计算器或角色槽。`,
      );
    return role.id;
  });
  if (
    (scope === 'public' && denied.length) ||
    denied.includes(actor) ||
    new Set(denied).size !== denied.length
  )
    reject(
      at,
      'story.deniedActors',
      '公开查询不能拒绝角色，拒绝名单不能重复或包含执行者。',
    );
  return denied;
}

function queryScope(at: Position, options: Options) {
  const parsed = StoryQueryScopeSchema.safeParse(options.get('scope'));
  if (!parsed.success)
    reject(
      at,
      'story.scope',
      '请明确查询可见范围。',
      StoryQueryScopeSchema.options,
    );
  return parsed.data;
}

function query(at: Call, story: System, entity: string, options: Options) {
  const scope = queryScope(at, options);
  const params = options.get('queryParams');
  const parsed = StoryQueryParametersSchema.optional().safeParse(
    params === undefined ? undefined : Object.fromEntries(record(at, params)),
  );
  if (!parsed.success)
    reject(at, 'story.queryParams', '查询条件只接受文本、数字或布尔值。');
  const entitlement = options.get('entitlement');
  const entitlementRef =
    entitlement === undefined
      ? undefined
      : localBinding(at, story, entitlement);
  if (
    entitlementRef &&
    (scope !== 'authorized' || !entitlementRef.startsWith('input.'))
  )
    reject(at, 'story.entitlement', '权益必须来自输入，且仅用于授权查询。');
  const fields = {
    scope,
    ...(entitlementRef && { entitlementRef }),
    ...(parsed.data && { queryParams: parsed.data }),
    ...(options.has('halRel') && { halRel: text(at, options.get('halRel')) }),
  };
  const readKind = options.get('readKind');
  if (at.name === 'List') {
    if (
      readKind !== undefined &&
      readKind !== 'contextual_collection' &&
      readKind !== 'top_level_collection'
    )
      reject(at, 'story.readKind', 'List 需要集合查询类型。');
    return {
      ...fields,
      operation: 'list',
      ...(readKind && ({ readKind } as const)),
      ...(options.has('parent') && {
        parentRef: localBinding(at, story, options.get('parent')),
      }),
    } as const;
  }
  if (
    readKind !== undefined &&
    readKind !== 'canonical_detail' &&
    readKind !== 'async_poll_result'
  )
    reject(at, 'story.readKind', 'Read 需要单个实例查询类型。');
  const navigation =
    readKind === 'async_poll_result' || (readKind && fields.halRel);
  return {
    ...fields,
    operation: 'read',
    ...(options.has('target')
      ? {
          targetRef: localBinding(
            at,
            story,
            options.get('target'),
            navigation ? undefined : entity,
          ),
          ...(readKind && ({ readKind } as const)),
        }
      : ({ readKind: readKind ?? 'canonical_detail' } as const)),
  } as const;
}

const commonFields = ['id', 'actor', 'activity', 'deniedActors', 'asOf'];
const queryFields = [
  ...commonFields,
  'scope',
  'queryParams',
  'readKind',
  'halRel',
];
const writeFields = [...commonFields, 'uses'];
const stepFields = {
  List: [...queryFields, 'parent', 'entitlement'],
  Read: [...queryFields, 'target', 'entitlement'],
  Create: [...writeFields, 'parent', 'values'],
  Update: [...writeFields, 'target', 'values'],
  Replace: [...writeFields, 'target', 'values'],
  Delete: [...writeFields, 'target'],
};

function appendStep(flows: Flows, at: Call, [a, b, c]: Value[]): SourceStep {
  const story = system(flows, at, a);
  const options = record(at, c, stepFields[at.name as keyof typeof stepFields]);
  const id = factId(at, options.get('id'));
  if (
    id.startsWith('input.') ||
    story.steps.some((step) => step.id === id) ||
    (story.type === 'fulfillment_story' &&
      story.fixtures?.some((step) => step.id === id))
  )
    reject(at, 'story.duplicate', `「${story.title}」不能使用步骤名 ${id}。`);
  const actorRef = entityAt(at, options.get('actor'), 'role', 'party').id;
  const fields = {
    id,
    actorRef,
    activity: text(at, options.get('activity')),
    ...(options.has('asOf') && { asOf: clock(at, options.get('asOf')) }),
    ...(options.has('deniedActors') && {
      deniedActorRefs: deniedActors(at, options, actorRef, {
        scope: options.get('scope'),
      }),
    }),
  };
  const pos = origin(at);
  const ref: SourceStep = {
    tag: 'source-step',
    kind: story.type,
    story: story.id,
    id,
  };
  const reads = at.name === 'Read' || at.name === 'List';
  if (story.type === 'fulfillment_story') {
    if (!reads)
      reject(
        at,
        'story.operation',
        '履约故事通过 Perform 出具凭证，不能写入领域资源。',
      );
    const evidenceRef = entityAt(at, b, 'evidence').id;
    const step = {
      ...fields,
      evidenceRef,
      ...query(at, story, evidenceRef, options),
    };
    flows.saveSource(pos, { ...story, steps: [...story.steps, step] }, id);
    return ref;
  }
  const entity = entityAt(at, b, 'participant');
  if (entity.contextRef !== story.contextRef)
    reject(at, 'story.context', '资源不属于所选领域上下文。');
  const entityRef = entity.id;
  let step: DomainStory['steps'][number];
  if (reads) {
    step = { ...fields, entityRef, ...query(at, story, entityRef, options) };
  } else {
    const write = {
      ...fields,
      entityRef,
      ...(options.has('uses') && { uses: uses(at, story, options) }),
    };
    const body = options.has('values')
      ? { values: values(at, options.get('values'), entity) }
      : {};
    if (at.name === 'Create') {
      step = {
        ...write,
        ...body,
        operation: 'create',
        ...(options.has('parent') && {
          parentRef: localBinding(at, story, options.get('parent')),
        }),
      };
    } else {
      const targetRef = localBinding(
        at,
        story,
        options.get('target'),
        entityRef,
      );
      step =
        at.name === 'Delete'
          ? { ...write, operation: 'delete', targetRef }
          : {
              ...write,
              ...body,
              operation: at.name === 'Update' ? 'update' : 'replace',
              targetRef,
            };
    }
  }
  flows.saveSource(pos, { ...story, steps: [...story.steps, step] }, id);
  return ref;
}

export function selectSourceStep(
  flows: Flows,
  at: Position,
  story: string,
  kind: System['type'],
  id: string,
): SourceStep {
  const source = flows.source(kind, story) ?? missing(at);
  if (!source.steps.some((step) => step.id === id))
    reject(at, 'story.stepNotFound', `「${source.title}」没有步骤 ${id}。`);
  return { tag: 'source-step', kind, story, id };
}

export function changeSourceStep(
  flows: Flows,
  plan: PlanBuilder,
  at: Call,
  ref: SourceStep,
  patch: Value,
): Value {
  const source = flows.source(ref.kind, ref.story) ?? missing(at);
  const index = source.steps.findIndex((step) => step.id === ref.id);
  if (index < 0)
    reject(at, 'story.stepNotFound', `「${source.title}」没有步骤 ${ref.id}。`);
  const old = source.steps[index];
  const next = { ...source };
  if (at.name === 'RemoveStep') {
    next.steps = source.steps.toSpliced(index, 1);
    flows.saveSource(origin(at), next);
    return { tag: 'effect' };
  }
  const query = old.operation === 'read' || old.operation === 'list';
  const allowed = ['activity', 'actor', 'deniedActors', 'asOf'];
  if (query) allowed.push('scope');
  else {
    allowed.push('uses');
    if (old.operation !== 'delete') allowed.push('values', 'remove');
  }
  if (old.operation === 'create' || old.operation === 'list')
    allowed.push('parent');
  else allowed.push('target');
  const options = record(at, patch, allowed);
  const actorRef = options.has('actor')
    ? entityAt(at, options.get('actor'), 'role', 'party').id
    : old.actorRef;
  const scope = options.has('scope')
    ? queryScope(at, options)
    : query
      ? old.scope
      : undefined;
  if (
    !options.has('deniedActors') &&
    old.deniedActorRefs?.length &&
    (scope === 'public' || old.deniedActorRefs.includes(actorRef))
  )
    reject(
      at,
      'story.deniedActors',
      '请同步调整与执行者或查询范围冲突的拒绝名单。',
    );
  if ('entitlementRef' in old && old.entitlementRef && scope !== 'authorized')
    reject(at, 'story.entitlement', '权益仅用于授权查询。');
  const entity = 'entityRef' in old ? old.entityRef : old.evidenceRef;
  const changes = {
    actorRef,
    ...(scope && { scope }),
    ...(options.has('deniedActors') && {
      deniedActorRefs: deniedActors(at, options, actorRef, { scope }),
    }),
    ...(options.has('parent') && {
      parentRef: localBinding(
        at,
        source,
        options.get('parent'),
        undefined,
        index,
      ),
    }),
    ...(options.has('target') && {
      targetRef: localBinding(
        at,
        source,
        options.get('target'),
        isStoryNavigationRead(old) ? undefined : entity,
        index,
      ),
    }),
    ...(options.has('uses') && { uses: uses(at, source, options, index) }),
    ...(options.has('activity') && {
      activity: text(at, options.get('activity')),
    }),
    ...(options.has('asOf') && { asOf: clock(at, options.get('asOf')) }),
    ...(old.operation !== 'delete' &&
      !query &&
      'entityRef' in old &&
      (options.has('values') || options.has('remove')) && {
        values: changeValues(
          at,
          options,
          plan.resolve(origin(at), old.entityRef),
          old.values,
        ),
      }),
  };
  const step = { ...old, ...changes };
  if (!equalJsonData(old, step)) {
    next.steps = source.steps.slice();
    next.steps[index] = step;
    flows.saveSource(origin(at), next, ref.id);
  }
  return { tag: 'effect' };
}

export function sourceCall(flows: Flows, at: Call, args: Value[]): Value {
  const [a, b] = args;
  const pos = origin(at);
  switch (at.name) {
    case 'BusinessStory': {
      const title = text(at, a);
      const options = record(at, b, ['provenance', 'inputs']);
      if (options.get('provenance') !== 'simulation')
        reject(
          at,
          'story.provenance',
          '模拟故事请标注 provenance: "simulation"。',
        );
      const id = flows.newSourceId(pos, 'business_story', title);
      flows.saveSource(pos, {
        type: 'business_story',
        id,
        title,
        provenance: 'simulation',
        inputs: storyInputs(at, options),
        scenes: [],
      });
      return { tag: 'business-story', id };
    }
    case 'DomainStory': {
      const title = text(at, a);
      const options = record(at, b, ['context', 'root', 'inputs']);
      const contextRef = entityAt(
        at,
        options.get('context'),
        'context',
        'domain',
      ).id;
      const root = entityAt(at, options.get('root'), 'participant');
      if (root.contextRef !== contextRef)
        reject(at, 'story.context', '根资源不属于所选领域上下文。');
      const id = flows.newSourceId(pos, 'domain_story', title);
      flows.saveSource(pos, {
        type: 'domain_story',
        id,
        title,
        origin: 'authored',
        contextRef,
        rootEntityRef: root.id,
        inputs: storyInputs(at, options),
        steps: [],
      });
      return { tag: 'domain-story', id };
    }
    case 'FindBusinessStory':
      return {
        tag: 'business-story',
        id: flows.findSource(pos, 'business_story', text(at, a)).id,
      };
    case 'FindDomainStory':
      return {
        tag: 'domain-story',
        id: flows.findSource(pos, 'domain_story', text(at, a)).id,
      };
    case 'Input':
      return addInput(flows, at, args);
    case 'Scene':
    case 'Narrate':
      return composeScene(flows, at, args);
    default:
      return appendStep(flows, at, args);
  }
}
