import type { Position } from '@evidence/language';
import {
  isStoryCaller,
  type PlanBuilder,
  type PlanningFlows as Flows,
} from '@evidence/model-core/planning';
import {
  equalJsonData,
  expectedStoryRejectionStatus,
  resolveOperationSemantics,
  StoryOperationSchema,
  StoryProvenanceSchema,
  StoryQueryParametersSchema,
  StoryQueryScopeSchema,
  StoryReadKindSchema,
  type EntityAST,
  type OperationStep,
  type Story,
  type StoryContent,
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
  type Call,
  type Options,
  type Value,
} from './values.js';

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

export function bindings(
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

export function* content(story: Story) {
  for (const scene of story.scenes) yield* scene.steps;
}

export function locate(story: Story, id: string) {
  for (const scene of story.scenes) {
    const index = scene.steps.findIndex((step) => step.id === id);
    if (index >= 0) return { scene, index, step: scene.steps[index] };
  }
  return undefined;
}

/** Resolve a call output by path or by an unambiguous short name, never by a generated story ID. */
export function operationByName(
  flows: Flows,
  at: Position,
  story: Story,
  name: string,
) {
  let match: OperationStep | undefined;
  const active = new Set<string>();
  function visit(current: Story, path: string) {
    if (active.has(current.id))
      reject(at, 'story.cycle', '故事调用不能形成环。');
    active.add(current.id);
    for (const step of content(current)) {
      if (step.kind === 'reference') {
        const source = flows.source(step.storyRef);
        if (source) visit(source, `${path}${step.id}.`);
      } else if (
        step.kind === 'operation' &&
        (step.id === name || path + step.id === name)
      ) {
        if (match)
          reject(at, 'story.binding', `请用完整调用路径区分同名步骤 ${name}。`);
        match = step;
      }
    }
    active.delete(current.id);
  }
  visit(story, '');
  return match;
}

/** A local reference is an input, an earlier operation or a named call output. */
export function localBinding(
  flows: Flows,
  at: Position,
  story: Story,
  value: Value | undefined,
  expected?: string,
  before?: string,
) {
  let ref: string;
  if (typeof value === 'string') ref = value;
  else if (
    typeof value === 'object' &&
    value.tag === 'step' &&
    !value.instance &&
    value.story === story.id
  )
    ref = value.input
      ? `input.${value.id}`
      : value.output
        ? `${value.id}#${value.output}`
        : value.id;
  else return reject(at, 'story.binding', '需要本故事的输入或此前的单个实例。');
  const [alias, name] = ref.split('#');
  let type: string | undefined;
  if (ref.startsWith('input.') && Object.hasOwn(story.inputs, ref.slice(6)))
    type = story.inputs[ref.slice(6)];
  else
    for (const step of content(story)) {
      if (step.id === before) break;
      if (step.id !== alias) continue;
      let output: OperationStep | undefined;
      if (step.kind === 'operation' && ref === alias) output = step;
      if (step.kind === 'reference' && name && ref === `${alias}#${name}`) {
        const provider = flows.source(step.storyRef);
        if (provider) output = operationByName(flows, at, provider, name);
      }
      if (
        output &&
        output.operation.action !== 'delete' &&
        !(
          output.operation.action === 'read' &&
          output.operation.cardinality === 'many'
        ) &&
        expectedStoryRejectionStatus(output) === undefined
      )
        type = output.objectRef;
      break;
    }
  if (!type || (expected && type !== expected))
    reject(at, 'story.binding', `${ref} 不是所需类型的输入或前序实例。`);
  return ref;
}

export function callBindings(
  flows: Flows,
  at: Position,
  story: Story,
  linked: Story,
  raw: Value | undefined,
  before?: string,
) {
  const result = bindings(at, raw, (item, name) => {
    if (!Object.hasOwn(linked.inputs, name))
      reject(at, 'story.binding', `「${linked.title}」没有输入 ${name}。`);
    return localBinding(flows, at, story, item, linked.inputs[name], before);
  });
  for (const name of Object.keys(linked.inputs))
    if (!Object.hasOwn(result, name))
      reject(at, 'story.binding', `请为「${linked.title}」绑定输入 ${name}。`);
  return result;
}

/** A section stays in place when an earlier narrative is completed or a step is edited. */
export function saveContent(
  flows: Flows,
  at: Position,
  story: Story,
  step: StoryContent,
  options: Options,
  fallback: string,
) {
  const old = locate(story, step.id);
  if (
    step.id.startsWith('input.') ||
    story.fixtures?.some(({ id }) => id === step.id)
  )
    reject(
      at,
      'story.duplicate',
      `「${story.title}」不能使用步骤名 ${step.id}。`,
    );
  const id = options.has('sectionId')
    ? factId(at, options.get('sectionId'))
    : (old?.scene.id ??
      (step.kind === 'operation'
        ? (story.scenes.at(-1)?.id ?? 'main')
        : step.id));
  if (old && old.scene.id !== id)
    reject(at, 'story.scene', '修改步骤时不能更换章节。');
  const section = old?.scene ?? story.scenes.find((s) => s.id === id);
  const title = options.has('title')
    ? text(at, options.get('title'))
    : (section?.title ?? fallback);
  if (section && section.title !== title && (!old || section.steps.length > 1))
    reject(at, 'story.scene', '同一章节的步骤必须使用相同标题。');
  if (old && title === old.scene.title && equalJsonData(old.step, step)) return;
  const steps = old
    ? old.scene.steps.with(old.index, step)
    : [...(section?.steps ?? []), step];
  const scene = { id, title, steps };
  const scenes = section
    ? story.scenes.with(story.scenes.indexOf(section), scene)
    : [...story.scenes, scene];
  flows.saveSource(origin(at), { ...story, scenes }, step.id);
}

export function insertionBoundary(
  story: Story,
  at: Position,
  options: Options,
  id: string,
) {
  if (locate(story, id)) return id;
  if (!options.has('sectionId')) return;
  const section = factId(at, options.get('sectionId'));
  const index = story.scenes.findIndex((s) => s.id === section);
  if (index >= 0) return story.scenes[index + 1]?.steps[0].id;
  return;
}

function deniedActors(
  at: Position,
  options: Options,
  actor: string,
  scope?: string,
  issuance?: EntityAST,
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

function queryScope(at: Position, value: Value | undefined) {
  const parsed = StoryQueryScopeSchema.safeParse(value);
  if (!parsed.success)
    reject(
      at,
      'story.scope',
      '请明确查询可见范围。',
      StoryQueryScopeSchema.options,
    );
  return parsed.data;
}

/** Append and ChangeStep use the same operation-specific field and binding checks. */
export function writeOperation(
  flows: Flows,
  plan: PlanBuilder,
  at: Call,
  story: Story,
  entity: EntityAST,
  raw: Value,
  dependency: (value: Value, before?: string) => string,
  old?: OperationStep,
) {
  const options = record(at, raw);
  const id = old?.id ?? factId(at, options.get('id'));
  if (!old && locate(story, id))
    reject(at, 'story.duplicate', `「${story.title}」已使用 ${id}。`);
  const before = insertionBoundary(story, at, options, id);
  const bind = (value: Value | undefined, expected?: string) =>
    localBinding(flows, at, story, value, expected, before);
  const action = old?.operation.action ?? at.name.toLowerCase();
  const position = origin(at);
  const parsed = StoryOperationSchema.safeParse({
    action,
    ...(action === 'read' && {
      cardinality:
        options.get('cardinality') ??
        (old?.operation.action === 'read' ? old.operation.cardinality : 'one'),
    }),
    ...(action === 'update' && {
      mode:
        options.get('mode') ??
        (old?.operation.action === 'update' ? old.operation.mode : 'partial'),
    }),
  });
  if (!parsed.success)
    reject(
      at,
      'story.operation',
      'Read 的 cardinality 只能是 one 或 many，Update 的 mode 只能是 partial 或 full。',
    );
  const operation = parsed.data;
  const slot =
    entity.category === 'role' &&
    entity.kind === 'evidence' &&
    action === 'create';
  if (
    entity.category === 'context' ||
    (!slot &&
      entity.category !== 'participant' &&
      !(
        entity.category === 'evidence' &&
        (action === 'create' || action === 'read')
      ))
  )
    reject(
      at,
      'story.operation',
      `「${entity.label}」不支持 ${operation.action}。`,
    );
  const method = resolveOperationSemantics(
    slot ? 'evidence' : entity.category,
    operation,
  );
  const issue = method === 'issue';
  const read = method === 'read' || method === 'list';
  const allowed = ['actor', 'activity', 'deniedActors', 'asOf'];
  if (!old) allowed.push('id', 'sectionId', 'title', 'context', 'root');
  if (read)
    allowed.push(
      'cardinality',
      'scope',
      'queryParams',
      'readKind',
      'halRel',
      'entitlement',
      method === 'list' ? 'parent' : 'target',
    );
  else {
    allowed.push('uses');
    if (method !== 'delete') {
      allowed.push('values');
      if (old) allowed.push('remove');
    }
    if (issue) allowed.push('narration', 'target', 'basedOn', 'provenance');
    else if (method === 'create') allowed.push('parent');
    else {
      allowed.push('target');
      if (method !== 'delete') allowed.push('mode');
    }
  }
  record(at, raw, allowed);
  const context = options.has('context')
    ? entityAt(at, options.get('context'), 'context')
    : undefined;
  const root = options.has('root')
    ? entityAt(at, options.get('root'), 'participant')
    : undefined;
  const contextRef = context?.id ?? old?.contextRef ?? story.contextRef;
  const signingRead =
    read &&
    entity.category === 'evidence' &&
    entity.kind === 'contract' &&
    (options.has('target') ||
      options.has('parent') ||
      (old && ('targetRef' in old || 'parentRef' in old)));
  if (
    (contextRef && entity.contextRef !== contextRef && !signingRead) ||
    (root &&
      (entity.category !== 'participant' ||
        root.contextRef !== entity.contextRef))
  )
    reject(at, 'story.context', '操作对象与所选上下文或根资源不匹配。');
  const actor =
    options.has('actor') || !old
      ? entityAt(at, options.get('actor'), 'role', issue ? undefined : 'party')
      : plan.resolve(position, old.actorRef, 'role');
  if (issue && !isStoryCaller(actor, entity))
    reject(
      at,
      'story.reference',
      `「${actor.label}」不能签发「${entity.label}」。请用当事方角色或本确认声明的第三方回调。`,
    );
  const scope = read
    ? queryScope(
        at,
        options.get('scope') ?? (old && 'scope' in old ? old.scope : undefined),
      )
    : undefined;
  const denied = options.has('deniedActors')
    ? deniedActors(at, options, actor.id, scope, issue ? entity : undefined)
    : old?.deniedActorRefs;
  if (denied?.length && (scope === 'public' || denied.includes(actor.id)))
    reject(
      at,
      'story.deniedActors',
      '请同步调整与执行者或查询范围冲突的拒绝名单。',
    );
  const fields = {
    ...old,
    kind: 'operation' as const,
    id,
    objectRef: entity.id,
    actorRef: actor.id,
    activity:
      options.has('activity') || !old
        ? text(at, options.get('activity'))
        : old.activity,
    ...(context && { contextRef: context.id }),
    ...(root && { rootEntityRef: root.id }),
    ...(options.has('asOf') && { asOf: clock(at, options.get('asOf')) }),
    ...(denied && { deniedActorRefs: denied }),
  };
  let step: OperationStep;
  if (operation.action === 'read') {
    const many = operation.cardinality === 'many';
    const previous = old && 'scope' in old ? old : undefined;
    const kind = StoryReadKindSchema.optional().safeParse(
      options.get('readKind') ?? previous?.readKind,
    );
    if (
      !kind.success ||
      (kind.data !== undefined &&
        many !==
          (kind.data === 'contextual_collection' ||
            kind.data === 'top_level_collection'))
    )
      reject(at, 'story.readKind', '查询类型与 cardinality 不一致。');
    const readKind = kind.data;
    if ((many && previous?.targetRef) || (!many && previous?.parentRef))
      reject(at, 'story.operation', '查询范围与原有目标不匹配。');
    const params = options.get('queryParams');
    const queryParams = StoryQueryParametersSchema.optional().safeParse(
      params === undefined ? undefined : Object.fromEntries(record(at, params)),
    );
    if (!queryParams.success)
      reject(at, 'story.queryParams', '查询条件只接受文本、数字或布尔值。');
    const entitlementRef = options.has('entitlement')
      ? bind(options.get('entitlement'))
      : previous?.entitlementRef;
    if (entitlementRef && scope !== 'authorized')
      reject(at, 'story.entitlement', '权益仅用于授权查询。');
    const halRel = options.has('halRel')
      ? text(at, options.get('halRel'))
      : previous?.halRel;
    const navigation = readKind === 'async_poll_result' || (readKind && halRel);
    const targetRef = options.has('target')
      ? bind(options.get('target'), navigation ? undefined : entity.id)
      : previous?.targetRef;
    step = {
      ...fields,
      operation,
      scope: scope!,
      ...(queryParams.data && { queryParams: queryParams.data }),
      ...(halRel && { halRel }),
      ...(entitlementRef && { entitlementRef }),
      ...(targetRef && { targetRef }),
      ...(options.has('parent') && { parentRef: bind(options.get('parent')) }),
      ...(readKind !== undefined
        ? { readKind }
        : !many && !targetRef && { readKind: 'canonical_detail' as const }),
    };
  } else {
    const write = {
      ...fields,
      ...(options.has('uses') && {
        uses: bindings(at, options.get('uses'), (item) => bind(item)),
      }),
    };
    const body =
      options.has('values') || options.has('remove') || (issue && !old)
        ? {
            values: changeValues(
              at,
              options,
              entity,
              old && 'values' in old ? old.values : undefined,
            ),
          }
        : {};
    if (operation.action === 'create') {
      const basedOn = options.has('basedOn')
        ? list(at, options.get('basedOn')).map((item) =>
            dependency(item, before),
          )
        : issue && !old
          ? []
          : undefined;
      if (basedOn && new Set(basedOn).size !== basedOn.length)
        reject(at, 'story.dependency', '不能重复绑定同一个步骤来源。');
      const provenance = StoryProvenanceSchema.optional().safeParse(
        options.get('provenance'),
      );
      if (!provenance.success)
        reject(
          at,
          'story.provenance',
          '模拟样例请标注 provenance: "simulation"。',
        );
      let sequence = 0;
      if (issue && !old)
        for (const item of content(story)) {
          if (item.kind === 'operation' && item.operation.action === 'create')
            sequence = Math.max(sequence, item.sequence ?? sequence + 1);
        }
      step = {
        ...write,
        ...body,
        operation,
        ...(issue && !old && { sequence: sequence + 1 }),
        ...(basedOn && { basedOn }),
        ...(provenance.data && { provenance: provenance.data }),
        ...(options.has('narration') && {
          narration: text(at, options.get('narration')),
        }),
        ...(options.has('target') && {
          targetActorRef: entityAt(at, options.get('target'), 'role').id,
        }),
        ...(options.has('parent') && {
          parentRef: bind(options.get('parent')),
        }),
      };
    } else {
      const targetRef =
        options.has('target') || !old || !('targetRef' in old) || !old.targetRef
          ? bind(options.get('target'), entity.id)
          : old.targetRef;
      step =
        operation.action === 'update'
          ? { ...write, ...body, operation, targetRef }
          : { ...write, operation, targetRef };
    }
  }
  saveContent(flows, at, story, step, options, story.title);
  return { tag: 'step' as const, story: story.id, id };
}
