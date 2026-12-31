import {
  createDomainGraph,
  type BusinessStoryInstance,
  type BusinessStoryRejection,
  type BusinessStoryStepContext,
  type RuleExecutionOutcome,
  type RuleFact,
} from '@evidence/model-core';
import {
  canonicalStepRef,
  equalJsonData,
  isStoryNavigationRead,
  isTimestampText,
  type DomainModelDocument,
} from '@evidence/schema';
import { fieldFor } from '../delivery/fieldOrigin.js';
import { buildRouteAddresses } from '../delivery/routeAddressing.js';
import {
  indexStoryRoutes,
  selectStepRoute,
} from '../delivery/storyRouteSelection.js';
import {
  prepareAggregateRuntime,
  type AggregateResult,
} from '../runtime/aggregateRuntime.js';
import { prepareFulfillmentRuntime } from '../runtime/fulfillmentRuntime.js';
import type {
  DispatchCommand,
  DispatchResult,
  DeliverySource,
  FulfillmentRuntime,
  EvidenceFactInstance,
  EvidenceFactSeed,
  RequestTransition,
  RuntimePorts,
} from '../runtime/types.js';
import { readResponsePath } from './responsePath.js';
import { exampleInputs } from './storyReplay.js';
import type { OfflineIssue } from './offlineLineage.js';

type Values = Readonly<Record<string, unknown>>;
type Step = BusinessStoryStepContext['step'];
export interface OfflineStepEffects {
  readDenial?: 'policy' | 'simulation' | 'ownership';
  actor?: string;
  recipient?: { actor: string; actorRef: string };
  asOf?: string;
  status?: number;
  response?: Values;
  dispatch?: DispatchResult;
  command?: DispatchCommand;
  domainInputs?: Values;
  domainRules?: RuleExecutionOutcome[];
  clockTransitions?: readonly RequestTransition[];
  dispatchedTransitions?: readonly RequestTransition[];
}
export interface RehearsalSeed extends BusinessStoryInstance {
  /** Direct parent for a nested domain resource. */
  parentId?: string;
  /** Existing owner identity, not a role ID. */
  owner?: string;
  /** Explicit recorded evidence metadata; never inferred from the story's assertions. */
  evidence?: Pick<
    EvidenceFactSeed,
    | 'emittedAt'
    | 'actingRoleRef'
    | 'parentRefs'
    | 'requestState'
    | 'matchedRuleRefs'
  >;
}

export interface OfflineStoryOptions {
  collectDomainRules?: boolean;
  /** Use the projected operation's caller set when rehearsing HTTP acceptance. */
  canRead?: (context: BusinessStoryStepContext) => boolean;
  /** A trusted principal resolver takes precedence over all story and slot inputs. */
  actorForStep?: (
    context: BusinessStoryStepContext,
    roleRef: string,
  ) => string | undefined;
  /** Acceptance adapters share transport slots across roles unless a real party was bound. */
  useActorSlots?: boolean;
  /** Observe the predecessor's available actions before dispatch mutates its state. */
  beforeIssue?: (
    context: BusinessStoryStepContext,
    command: DispatchCommand,
    runtime: FulfillmentRuntime,
    delivery: DeliverySource,
  ) => void;
  /** Trial a resource write on the live prefix, or on an isolated replay through
   * an earlier scene#step (null selects only seeds). Never commit the trial. */
  beforeDomainWrite?: (
    context: BusinessStoryStepContext,
    preview: (inputs?: Values, through?: string | null) => AggregateResult,
  ) => void;
  inputs?: Readonly<Record<string, RehearsalSeed>>;
  /** Additional existing records, including parents and candidates for list queries. */
  seeds?: readonly RehearsalSeed[];
  actors?: Readonly<Record<string, string>>;
  sceneActors?: Readonly<Record<string, Readonly<Record<string, string>>>>;
  asOf?: string;
  capabilities?: RuntimePorts['capabilities'];
  /** Host-only additional check for simulated entitlement reads. Cannot override a denial. */
  authorizeEntitlement?: (request: {
    simulation?: { modelId: string; storyId: string };
    actorRef: string;
    actor: string;
    target: BusinessStoryInstance;
    entitlement: BusinessStoryInstance;
    inputs: Readonly<Record<string, BusinessStoryInstance>>;
  }) => boolean;
}

export class StoryExecutionGap extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: 'failed' | 'incomplete' = 'incomplete',
  ) {
    super(message);
  }
}

const fail = (code: string, message: string): never => {
  throw new StoryExecutionGap(
    code,
    message,
    code === 'assertion_failed' || code === 'state.conflict'
      ? 'failed'
      : 'incomplete',
  );
};

export function unresolvedDispatch(
  failure: Extract<DispatchResult, { ok: false }>,
) {
  return (
    (failure.code === 'input.invalid' && !failure.invalidField) ||
    failure.code === 'capability.missingProvider' ||
    (failure.code === 'derivation.failed' && !failure.ruleOutcomes.length) ||
    failure.ruleOutcomes.some((outcome) => outcome.bindingError)
  );
}

export function assertObservedResponse(
  step: Pick<Step, 'id' | 'expect'>,
  payload: Values | undefined,
) {
  for (const [path, expected] of Object.entries(step.expect ?? {})) {
    const actual = path.startsWith('$')
      ? readResponsePath(payload, path)
      : payload && Object.hasOwn(payload, path)
        ? payload[path]
        : undefined;
    if (!equalJsonData(actual, expected))
      fail('assertion_failed', `步骤 '${step.id}' 的 '${path}' 与预期不一致。`);
  }
}

const fixtureClock = '2000-01-01T00:00:00Z';
const instance = (
  type: string,
  id: string,
  data: Values,
): BusinessStoryInstance => ({ type, id, data });
const evidenceInstance = (fact: EvidenceFactInstance) =>
  instance(
    fact.entityRef,
    fact.instanceId,
    fact.requestState === undefined
      ? fact.values
      : { ...fact.values, requestState: fact.requestState },
  );

export function createOfflineStorySession(
  model: DomainModelDocument,
  options: OfflineStoryOptions,
  sceneIssues: ReadonlyMap<string, OfflineIssue>,
  simulated: ReadonlySet<string>,
  simulatedBusinessId?: string,
) {
  const graph = createDomainGraph(model);
  const routes = buildRouteAddresses(model, graph);
  const { commands } = indexStoryRoutes(model, routes);
  const seeds = new Map<string, RehearsalSeed>();
  let clock = fixtureClock;
  for (const seed of [
    ...(options.seeds ?? []),
    ...Object.values(options.inputs ?? {}),
  ]) {
    const prior = seeds.get(seed.id);
    if (!seed.id || (prior && !equalJsonData(prior, seed)))
      fail('fixture_conflict', `故事前提的实例 ID 重复或无效：${seed.id}。`);
    seeds.set(seed.id, seed);
    const recordedAt = seed.evidence?.emittedAt;
    if (recordedAt && Date.parse(recordedAt) > Date.parse(clock))
      clock = recordedAt;
  }
  const occupied = new Set(seeds.keys());
  let serial = 0;
  const generateId = (key: string, reserve = true) => {
    let n = serial;
    let id: string;
    do id = `${key}-${++n}`;
    while (occupied.has(id));
    if (reserve) {
      serial = n;
      occupied.add(id);
    }
    return id;
  };
  const aggregate = prepareAggregateRuntime(model, { graph })((key) =>
    generateId(key),
  );
  const fulfillment = prepareFulfillmentRuntime(
    model,
    graph,
    routes,
  )({
    clock: () => options.asOf ?? clock,
    idGenerator: (key) => generateId(key),
    capabilities: options.capabilities,
    isSimulatedFact: (id) => simulated.has(id),
  });
  const addresses = new Map<string, readonly string[]>();
  const owners = new Map<string, string>();
  const created = new Set<string>();
  // Planner cells follow updates. A delivery receipt additionally needs the
  // specific write occurrence named by the scene, not a refreshed older alias.
  const currentWrite = new Map<string, string>();
  const readOrigin = new Map<string, string>();
  function origin({ scene }: BusinessStoryStepContext, ref: string) {
    const local = ref.startsWith(`${scene.story.id}#`)
      ? ref.slice(scene.story.id.length + 1)
      : ref;
    const key =
      local.startsWith('input.') && !local.includes('#')
        ? scene.bindings[local.slice(6)]
        : canonicalStepRef(scene.id, local);
    return key && (readOrigin.get(key) ?? key);
  }
  const available = new Map<string, BusinessStoryInstance>();
  const inProgress = new Set<string>();
  const lineageActors = new Map<string, Set<string>>();
  for (const [key, { step }] of sceneIssues) {
    const scene = key.slice(0, key.indexOf('#'));
    for (const [role, actor] of [
      [step.actorRef, step.actorInstanceName],
      [step.targetActorRef, step.recipientInstanceName],
    ]) {
      if (!role || !actor) continue;
      const actorKey = `${scene}#${role}`;
      const candidates = lineageActors.get(actorKey) ?? new Set<string>();
      candidates.add(actor);
      lineageActors.set(actorKey, candidates);
    }
  }
  function actorOf(context: BusinessStoryStepContext, roleRef: string) {
    const { scene, inputs } = context;
    if (options.actorForStep)
      return options.actorForStep(context, roleRef) ?? '';
    const explicit =
      options.sceneActors?.[scene.id]?.[roleRef] ?? options.actors?.[roleRef];
    if (explicit !== undefined) return explicit;
    if ('actorSlot' in context.step && context.step.actorSlot === 'foreign')
      return 'foreign';
    const cast = lineageActors.get(`${scene.id}#${roleRef}`);
    if (cast?.size === 1) return cast.values().next().value;
    const candidates = new Set(
      Object.values(inputs)
        // The object being addressed (or presented as a grant) is not a credential.
        .filter(
          (input) =>
            input.id !== context.target?.id &&
            input.id !== context.parent?.id &&
            input.id !== context.entitlement?.id,
        )
        .filter((input) =>
          graph
            .outgoing(input.type)
            .some(
              (edge) =>
                edge.kind === 'plays_role' && edge.targetRef === roleRef,
            ),
        )
        .map(({ id }) => id),
    );
    if (candidates.size === 1) return candidates.values().next().value;
    if (candidates.size || cast?.size) return '';
    return options.useActorSlots ? 'primary' : undefined;
  }

  function get(ref: BusinessStoryInstance): BusinessStoryInstance {
    const address = addresses.get(ref.id);
    if (address) {
      const value = aggregate.inspect(ref.type, address);
      if (!value.ok) return fail(value.code, `领域资源 '${ref.id}' 不可用。`);
      return instance(ref.type, ref.id, value.values);
    }
    const fact = fulfillment.get(ref.id);
    if (fact && fact.entityRef === ref.type)
      return fact.emittedAt === undefined
        ? instance(ref.type, ref.id, fact.values)
        : evidenceInstance(fact);
    return fail('instance_missing', `找不到 '${ref.type}' 实例 '${ref.id}'。`);
  }

  function publishDomain(ref: BusinessStoryInstance): void {
    const current = get(ref);
    const address = addresses.get(ref.id);
    if (!address) return; // A participant already stored as a domain fact, or immutable evidence.
    const parentId = address.at(-2);
    if (parentId) {
      const parentType = aggregate.nodeOf(ref.type)!.parentRef!;
      publishDomain(instance(parentType, parentId, {}));
    }
    const data = current.data!;
    const attributes = graph.attributesOf(ref.type);
    const values = attributes.some(({ name }) => name === 'id')
      ? data
      : Object.fromEntries(
          Object.entries(data).filter(([name]) => name !== 'id'),
        );
    fulfillment.seedDomainFact(
      {
        instanceId: ref.id,
        entityRef: ref.type,
        parentRefs: parentId ? [parentId] : [],
        values,
      },
      { refresh: true },
    );
  }

  function load(id: string): BusinessStoryInstance {
    const loaded = available.get(id);
    if (loaded) return loaded;
    const seed = seeds.get(id);
    if (!seed) return fail('fixture_missing', `缺少现有实例 '${id}'。`);
    if (inProgress.has(id))
      return fail('fixture_cycle', `故事前提 '${id}' 的父实例存在循环。`);
    inProgress.add(id);
    if (!seed.data)
      return fail('fixture_data_missing', `缺少 '${id}' 的现有数据。`);
    const entity = graph.getEntity(seed.type);
    if (entity?.category === 'evidence') {
      if (!seed.evidence)
        return fail(
          'evidence_snapshot_missing',
          `缺少凭证 '${id}' 的签发快照。`,
        );
      for (const parentId of seed.evidence.parentRefs)
        publishDomain(load(parentId));
      fulfillment.seedEvidenceFact({
        ...seed.evidence,
        instanceId: id,
        entityRef: seed.type,
        values: seed.data,
      });
    } else if (aggregate.nodeOf(seed.type)) {
      if (seed.parentId) load(seed.parentId);
      const parent = seed.parentId && addresses.get(seed.parentId);
      if (
        seed.parentId &&
        (!parent ||
          seeds.get(seed.parentId)?.type !==
            aggregate.nodeOf(seed.type)?.parentRef)
      )
        return fail(
          'fixture_parent_missing',
          `领域资源 '${id}' 的父实例类型不匹配。`,
        );
      const address = [...(parent || []), id];
      aggregate.seed(seed.type, address, seed.data, seed.owner);
      addresses.set(id, address);
    } else {
      if (seed.parentId) publishDomain(load(seed.parentId));
      fulfillment.seedDomainFact({
        entityRef: seed.type,
        instanceId: id,
        parentRefs: seed.parentId ? [seed.parentId] : [],
        values: seed.data,
      });
    }
    if (seed.owner) owners.set(id, seed.owner);
    const value = get(seed);
    available.set(id, value);
    inProgress.delete(id);
    return value;
  }

  function inputInstances(declarations: Readonly<Record<string, string>>) {
    return Object.fromEntries(
      Object.entries(declarations).map(([key, type]) => {
        const input = options.inputs?.[key];
        if (!input)
          return fail(
            'input_missing',
            `缺少故事输入 '${key}'（${graph.getEntity(type)?.label ?? type}）。`,
          );
        if (input.type !== type)
          return fail(
            'input_type',
            `故事输入 '${key}' 类型为 '${input.type}'，预期 '${type}'。`,
          );
        return [key, load(input.id)];
      }),
    );
  }

  function permitted(
    context: BusinessStoryStepContext,
    value: BusinessStoryInstance,
    actor: string,
  ) {
    const { step, entitlement, inputs } = context;
    if (!('scope' in step) || step.scope === 'public') return true;
    if (step.scope === 'own') {
      if (addresses.has(value.id)) return true; // The aggregate checked its root owner.
      const owner = owners.get(value.id);
      if (owner) return owner === actor;
      return fulfillment
        .ancestors(value.id)
        .some(
          (ancestor) =>
            ancestor.instanceId === actor &&
            graph
              .outgoing(ancestor.entityRef)
              .some(
                (edge) =>
                  edge.kind === 'plays_role' &&
                  edge.targetRef === step.actorRef,
              ),
        );
    }
    if (entitlement && simulatedBusinessId) {
      if (!options.authorizeEntitlement)
        return fail(
          'entitlement_policy_missing',
          `缺少可核验「${graph.getEntity(entitlement.type)?.label ?? entitlement.type}」的模拟授权，未确认读取权限。`,
        );
      return (
        options.authorizeEntitlement({
          simulation: {
            modelId: model.manifest.id,
            storyId: simulatedBusinessId,
          },
          actorRef: step.actorRef,
          actor,
          target: value,
          entitlement: get(entitlement),
          inputs: Object.fromEntries(
            Object.entries(inputs).map(([name, item]) => [name, get(item)]),
          ),
        }) === true
      );
    }
    return true;
  }

  function query(
    context: BusinessStoryStepContext,
    type: string,
    asOf: string,
    effects: OfflineStepEffects,
  ) {
    const { step, parent, target, entitlement } = context;
    if (step.operation !== 'read' && step.operation !== 'list')
      return fail('unsupported_query', '未知查询操作。');
    if (isStoryNavigationRead(step))
      return fail(
        'query_navigation_unavailable',
        `查询步骤 '${step.id}' 只有导航入口，未绑定可离线核验的目标实例。`,
      );
    if (
      (step.operation === 'read' && (!target || target.type !== type)) ||
      ((step.halRel || step.readKind === 'contextual_collection') &&
        step.operation === 'list' &&
        !parent)
    )
      return fail(
        'query_target_unbound',
        `查询步骤 '${step.id}' 缺少可离线核验的实例或父实例。`,
      );
    const role = step.actorRef;
    const scoped = target ?? parent;
    const actor =
      actorOf(context, role) ??
      (scoped && created.has(addresses.get(scoped.id)?.[0] ?? '')
        ? 'actorSlot' in step && step.actorSlot
          ? step.actorSlot
          : 'primary'
        : undefined);
    effects.actor = actor;
    const entity = graph.getEntity(type);
    const forbidden = () =>
      rejection(
        step,
        {
          status: 403,
          code: 'role.forbidden',
          message: `角色 '${role}' 无权查询 '${type}'。`,
        },
        effects,
      );
    if (options.canRead && !options.canRead(context)) return forbidden();
    if (entity?.category === 'evidence') {
      if (
        entitlement ||
        (!options.canRead &&
          step.scope !== 'public' &&
          !entity.roleRefs?.includes(role))
      )
        return forbidden();
      if (step.scope === 'own' && !actor)
        return fail('actor_missing', `缺少角色 '${role}' 的具体执行者。`);
    } else if (entity?.category !== 'participant') return forbidden();
    const right = entitlement && addresses.get(entitlement.id);
    if (entitlement && !right) return forbidden();
    const reader = {
      actingRoleRef: role,
      actor: actor ?? '',
      scope: step.scope,
      // The synthetic fixture epoch is not evidence for a time-limited grant.
      asOf: step.asOf ?? options.asOf,
      entitlement:
        entitlement && right
          ? { entityRef: entitlement.type, address: right }
          : undefined,
    };
    const filters = Object.entries(step.queryParams ?? {});
    for (const [name] of filters)
      if (name !== 'id' && !graph.attribute(type, name))
        return fail(
          'query_field_unknown',
          `无法离线查询未建模字段 '${name}'。`,
        );
    const businessTime = Date.parse(asOf);
    if (entity?.category === 'evidence')
      effects.clockTransitions = fulfillment.advanceClock(asOf);
    const matches = (value: BusinessStoryInstance) =>
      filters.every(([name, expected]) =>
        equalJsonData(name === 'id' ? value.id : value.data?.[name], expected),
      );
    if (step.operation === 'read') {
      if (!target)
        return fail(
          'instance_missing',
          `步骤 '${step.id}' 未绑定要查询的实例。`,
        );
      let value: BusinessStoryInstance;
      if (entity.category === 'participant') {
        const address = addresses.get(target.id);
        if (!address) return forbidden();
        const result = aggregate.execute({
          operation: 'read',
          entityRef: type,
          address,
          ...reader,
        });
        if (!result.ok) {
          if (result.status !== 403) return rejection(step, result, effects);
          effects.readDenial = step.scope === 'own' ? 'ownership' : 'policy';
          return forbidden();
        }
        value = instance(type, result.id, result.values);
      } else value = get(target);
      const emittedAt =
        entity?.category === 'evidence'
          ? fulfillment.get(target.id)?.emittedAt
          : undefined;
      if (emittedAt !== undefined && Date.parse(emittedAt) > businessTime)
        return fail('causal_clock', `凭证 '${target.id}' 在查询时点尚未签发。`);
      if (!permitted(context, value, actor ?? '')) {
        effects.readDenial = step.scope === 'own' ? 'ownership' : 'simulation';
        return rejection(
          step,
          {
            status: 403,
            code: 'role.forbidden',
            message:
              effects.readDenial === 'simulation'
                ? '模拟授权未匹配本次主体、目标与权益快照。'
                : `角色 '${role}' 无权读取该实例。`,
          },
          effects,
        );
      }
      if (!matches(value))
        return fail('resource.missing', `实例 '${value.id}' 不满足查询条件。`);
      return value;
    }
    const parentInstance = parent && get(parent);
    if (entity?.category === 'evidence') {
      const candidates = parentInstance
        ? fulfillment.descendants!(parentInstance.id, type)
        : fulfillment.instances(type);
      return candidates.flatMap((fact) => {
        if (
          fact.emittedAt === undefined ||
          Date.parse(fact.emittedAt) > businessTime
        )
          return [];
        const value = evidenceInstance(fact);
        return matches(value) && permitted(context, value, actor ?? '')
          ? [value]
          : [];
      });
    }
    const address = parentInstance ? addresses.get(parentInstance.id) : [];
    if (!address || aggregate.nodeOf(type)?.parentRef !== parentInstance?.type)
      return fail('resource.missing', `缺少列表 '${type}' 所属的父实例。`);
    const items = aggregate.list(type, address, reader);
    if (!items) return forbidden();
    return items.flatMap(({ instanceId, values }) => {
      const value = instance(type, instanceId, values);
      return matches(value) && permitted(context, value, actor ?? '')
        ? [value]
        : [];
    });
  }

  function inputsForWrite(
    step: Step,
    type: string,
    asOf: string,
    uses?: Readonly<Record<string, BusinessStoryInstance>>,
  ) {
    const operation =
      'scope' in step || step.operation === 'issue'
        ? undefined
        : step.operation;
    const values = {
      ...(operation && 'values' in step ? step.values : undefined),
    };
    const facts: Record<string, RuleFact> = Object.create(null);
    for (const [name, ref] of Object.entries(uses ?? {})) {
      const live = get(ref);
      const emittedAt = fulfillment.get(live.id)?.emittedAt;
      if (emittedAt !== undefined && Date.parse(emittedAt) > Date.parse(asOf))
        return fail('causal_clock', `凭证 '${live.id}' 在写入时点尚未签发。`);
      facts[name] = {
        entityRef: live.type,
        instanceId: live.id,
        values: live.data!,
      };
      const attribute = graph.attribute(type, name);
      if (
        step.operation === 'delete' ||
        !attribute ||
        name === 'id' ||
        fieldFor(
          attribute,
          graph,
          type,
          operation ? { purpose: operation } : undefined,
        ).reason !== 'caller'
      )
        continue;
      assign(values, name, live.id);
    }
    return { facts, values };
  }

  function assign(
    values: Record<string, unknown>,
    name: string,
    value: unknown,
  ) {
    if (Object.hasOwn(values, name) && !equalJsonData(values[name], value))
      fail('binding_conflict', `实例绑定与已填写字段 '${name}' 不一致。`);
    values[name] = value;
  }

  function rejection(
    step: Step,
    failure: {
      status: number;
      code: string;
      message?: string;
      failedRuleRef?: string;
      field?: string;
    },
    effects?: OfflineStepEffects,
  ): BusinessStoryRejection {
    const { code, status, message, failedRuleRef, field } = failure;
    const data = {
      code,
      status,
      ...(message && { message }),
      ...(failedRuleRef && { failedRuleRef }),
      ...(field && { field }),
    };
    if (effects) {
      effects.status = status;
      effects.response = data;
    }
    if (step.expect?.['$.status'] !== status) {
      const unresolved =
        effects?.dispatch && !effects.dispatch.ok
          ? unresolvedDispatch(effects.dispatch)
          : code === 'input.invalid' &&
            (!field ||
              !Object.hasOwn(
                'values' in step ? (step.values ?? {}) : {},
                field,
              ));
      throw new StoryExecutionGap(
        code,
        message ?? failedRuleRef ?? field ?? code,
        unresolved && step.expect?.['$.status'] === undefined
          ? 'incomplete'
          : 'failed',
      );
    }
    for (const [path, expected] of Object.entries(step.expect)) {
      const actual = path.startsWith('$')
        ? readResponsePath(data, path)
        : Reflect.get(data, path);
      if (!equalJsonData(actual, expected))
        return fail(
          'assertion_failed',
          `步骤 '${step.id}' 的拒绝结果 '${path}' 与预期不一致。`,
        );
    }
    return { kind: 'rejection', status, data };
  }

  function issue(
    context: BusinessStoryStepContext,
    asOf: string,
    effects: OfflineStepEffects,
    source?: OfflineIssue,
  ) {
    const { step, uses, basedOn, pathParameters } = context;
    if (step.operation !== 'issue')
      return fail('unsupported_issue', '未知签发操作。');
    const type = step.evidenceRef;
    const entity = graph.getEntity(type);
    if (entity?.category === 'evidence' && entity.delivery) {
      const name = entity.delivery.resultUse;
      const binding = step.uses?.[name];
      const result = uses?.[name];
      if (
        !binding ||
        !result ||
        !currentWrite.has(result.id) ||
        currentWrite.get(result.id) !== origin(context, binding)
      )
        return rejection(
          step,
          {
            status: 422,
            code: 'input.invalid',
            message: `交付结果 '${name}' 必须绑定当前成功写入的实例。`,
          },
          effects,
        );
    }
    const { values } = inputsForWrite(step, type, asOf, uses);
    const used = Object.values(uses ?? {});
    for (const value of used) publishDomain(value);
    for (const value of basedOn ?? []) {
      if (graph.getEntity(get(value).type)?.category !== 'evidence')
        return fail('input.invalid', `签发依据 '${value.id}' 不是凭证。`);
    }
    const boundParents = new Set(used.map(({ id }) => id));
    for (const { instance, jsonpath } of Object.values(pathParameters ?? {})) {
      const live = get(instance);
      if (readResponsePath(live.data, jsonpath) !== live.id)
        return fail(
          'invalid_path_capture',
          `引用 '${jsonpath}' 未捕获实例 '${live.id}'。`,
        );
      publishDomain(live);
      boundParents.add(live.id);
    }
    const causal = (basedOn ?? []).map(({ id }) => id);
    const parents = [...causal];
    for (const id of parents) boundParents.delete(id);
    for (const id of boundParents) parents.push(id);
    const preceding = new Map<string, string>();
    for (const id of parents) {
      preceding.set(id, fulfillment.get(id)!.entityRef);
      for (const ancestor of fulfillment.ancestors(id))
        preceding.set(ancestor.instanceId, ancestor.entityRef);
    }
    const candidates = selectStepRoute(
      { basedOn: parents },
      commands.get(type) ?? [],
      preceding,
      (id) => fulfillment.get(id)?.parentRefs ?? [],
    );
    const route = candidates.length === 1 ? candidates[0] : undefined;
    for (const input of route?.subjectInputs ?? []) {
      const named = uses?.[input.name];
      const subjects = named
        ? [named]
        : used.filter(({ type }) => type === input.targetRef);
      if (!subjects.length) continue;
      if (input.cardinality.max === 1 && subjects.length !== 1)
        return fail('input.invalid', `参与者绑定 '${input.name}' 有多个候选。`);
      assign(
        values,
        input.name,
        input.cardinality.max === 1
          ? subjects[0]!.id
          : subjects.map(({ id }) => id),
      );
    }
    effects.clockTransitions = fulfillment.advanceClock(asOf);
    if (graph.isAutomaticExpiryRecord(type)) {
      const matches = fulfillment
        .instances(type)
        .filter(
          (fact): fact is EvidenceFactInstance =>
            fact.emittedAt !== undefined &&
            fact.parentRefs.some((id) => parents.includes(id)),
        );
      if (matches.length !== 1)
        return fail(
          'state.conflict',
          '未找到由业务时钟为所选请求产生的唯一到期凭证。',
        );
      effects.status = 201;
      return evidenceInstance(matches[0]!);
    }
    const observed = source?.step.values ?? step.values ?? {};
    const supplied = exampleInputs(graph, type, observed, route);
    for (const [name, value] of Object.entries(supplied.callerInputs))
      assign(values, name, value);
    const selectedId =
      source?.instanceId ??
      (typeof observed.id === 'string' ? observed.id : undefined);
    const injectedInstanceId =
      selectedId && !occupied.has(selectedId) ? selectedId : undefined;
    if (injectedInstanceId) occupied.add(injectedInstanceId);
    const command: DispatchCommand = {
      routeId: route?.id,
      entityRef: type,
      actingRoleRef: step.actorRef,
      callerInputs: values,
      injectedCapabilityResults: options.capabilities
        ? undefined
        : supplied.injectedCapabilityResults,
      injectedInstanceId,
      expectedBreachRuleRef: source?.breachRuleRef,
      parentInstanceIds: parents,
      basedOn: causal,
      ...(uses && {
        uses: Object.fromEntries(
          Object.entries(uses).map(([name, value]) => [name, value.id]),
        ),
      }),
      asOf,
    };
    effects.actor =
      source?.step.actorInstanceName ?? actorOf(context, step.actorRef);
    effects.command = command;
    options.beforeIssue?.(context, command, fulfillment, aggregate);
    const result = fulfillment.dispatch(command, aggregate);
    effects.status = result.status;
    effects.dispatch = result;
    if (!result.ok) return rejection(step, result, effects);
    effects.response = result.instance.values;
    effects.dispatchedTransitions = result.transitionedRequests;
    for (const outcome of result.ruleOutcomes)
      if (outcome.error)
        throw new StoryExecutionGap(
          'rule_failed',
          outcome.error,
          outcome.bindingError ? 'incomplete' : 'failed',
        );
    for (const [field, expected] of Object.entries(observed))
      if (
        field !== 'id' &&
        !equalJsonData(result.instance.values[field], expected)
      )
        return fail(
          'assertion_failed',
          `步骤 '${step.id}' 的 '${field}' 与已存观测值不一致。`,
        );
    const recipientRole = step.targetActorRef ?? source?.step.targetActorRef;
    const actor = recipientRole
      ? (source?.step.recipientInstanceName ?? actorOf(context, recipientRole))
      : effects.actor;
    if (recipientRole && actor)
      effects.recipient = { actor, actorRef: recipientRole };
    if (actor) owners.set(result.instance.instanceId, actor);
    return evidenceInstance(result.instance);
  }

  const history = options.beforeDomainWrite
    ? new Map<string, BusinessStoryStepContext>()
    : undefined;

  function writeResource(
    context: BusinessStoryStepContext,
    asOf: string,
    effects: OfflineStepEffects,
    override?: Values,
  ): { values: Values; applied: AggregateResult } {
    const { step, parent, target, uses } = context;
    if (
      !('entityRef' in step) ||
      step.operation === 'read' ||
      step.operation === 'list'
    )
      return fail('unsupported_write', '所选步骤不是资源写入。');
    const type = step.entityRef;
    const ref = step.operation === 'create' ? parent : target;
    const address = ref ? addresses.get(get(ref).id) : [];
    if (!address)
      return fail('resource.missing', `缺少领域地址 '${ref?.id}'。`);
    const previous = ref && aggregate.inspect(ref.type, address);
    const actor =
      actorOf(context, step.actorRef) ??
      (!address.length || created.has(address[0]!)
        ? (step.actorSlot ?? 'primary')
        : undefined);
    if (!actor)
      return fail(
        'actor_missing',
        `缺少角色 '${step.actorRef}' 的具体执行者。`,
      );
    effects.actor = actor;
    const { values, facts } = inputsForWrite(step, type, asOf, uses);
    const command = {
      operation: step.operation,
      address,
      entityRef: type,
      actingRoleRef: step.actorRef,
      actor,
      asOf,
      ifMatch: previous?.ok ? previous.etag : undefined,
      values,
      facts,
    };
    const preview = (inputs: Values) =>
      aggregate.preview({
        ...command,
        values: { ...values, ...inputs },
        // Aggregate preview still asks for a creation ID. Do not spend one.
        injectedInstanceId:
          step.operation === 'create'
            ? generateId(graph.getEntity(type)!.key, false)
            : undefined,
      });
    if (override) return { values, applied: preview(override) };
    options.beforeDomainWrite?.(context, (inputs = {}, through) => {
      if (through === undefined) return preview(inputs);
      if (through !== null && !history!.has(through))
        return fail('step_unavailable', `找不到前置步骤 '${through}'。`);
      // Re-read facts and aggregate versions at the selected boundary. In
      // particular, a later update to a bound instance must not leak back.
      const trial = createOfflineStorySession(
        model,
        { ...options, beforeDomainWrite: undefined, beforeIssue: undefined },
        sceneIssues,
        simulated,
        simulatedBusinessId,
      );
      trial.loadSeeds();
      if (through !== null)
        for (const [ref, prior] of history!) {
          trial.handle(prior, {});
          if (ref === through) break;
        }
      return trial.writeResource(context, asOf, {}, inputs).applied;
    });
    for (const input of Object.values(uses ?? {})) publishDomain(input);
    if (options.collectDomainRules) effects.domainRules = [];
    const applied = aggregate.execute(command, effects.domainRules);
    if (applied.ok && step.operation === 'create') {
      if (!address.length) created.add(applied.id);
      addresses.set(applied.id, [...address, applied.id]);
    }
    return { values, applied };
  }

  function handle(
    context: BusinessStoryStepContext,
    effects: OfflineStepEffects,
  ) {
    const { scene, step } = context;
    const source = sceneIssues.get(`${scene.id}#${step.id}`);
    const type = 'entityRef' in step ? step.entityRef : step.evidenceRef;
    if (source && !step.asOf && !options.asOf)
      return fail('missing_as_of', `尚未设定步骤 '${step.id}' 的演练时点。`);
    const asOf = step.asOf ?? options.asOf ?? fulfillment.clock();
    effects.asOf = asOf;
    if (!isTimestampText(asOf))
      return fail('clock_invalid', '演练时点必须包含秒和时区。');
    let result:
      | BusinessStoryInstance
      | readonly BusinessStoryInstance[]
      | undefined;
    if (step.operation === 'read' || step.operation === 'list') {
      const observed = query(context, type, asOf, effects);
      if ('kind' in observed) return observed;
      result = observed;
      effects.status = 200;
      if (step.operation === 'read' && step.targetRef) {
        const source = origin(context, step.targetRef);
        if (source) readOrigin.set(`${scene.id}#${step.id}`, source);
      }
    } else if (step.operation === 'issue') {
      const issued = issue(context, asOf, effects, source);
      if ('kind' in issued) return issued;
      result = issued;
    } else {
      const { values, applied } = writeResource(context, asOf, effects);
      effects.domainInputs = values;
      effects.status = applied.status;
      if (!applied.ok) {
        effects.response = { ...applied };
        if (
          simulatedBusinessId &&
          (step.operation === 'create' || step.operation === 'replace') &&
          step.expect?.['$.status'] === undefined &&
          applied.code === 'input.invalid' &&
          applied.field &&
          !Object.hasOwn(values, applied.field)
        ) {
          const attr = graph.attribute(type, applied.field);
          if (
            attr?.required &&
            fieldFor(attr, graph, type, { purpose: step.operation }).reason ===
              'caller'
          )
            return fail(
              'domain_input_missing',
              `「${step.activity}」还缺少${graph.getEntity(type)?.label ?? type}的必填字段「${attr.label}」（${attr.name}）。请提供演练样本或绑定上游实例。`,
            );
        }
        return rejection(step, applied);
      }
      if (step.operation !== 'delete') {
        currentWrite.set(applied.id, `${scene.id}#${step.id}`);
        result = instance(type, applied.id, applied.values);
      }
    }
    const payload =
      result === undefined
        ? undefined
        : 'id' in result
          ? { ...result.data, id: result.id }
          : {
              items: result.map(({ id, data }) => ({ ...data, id })),
              count: result.length,
            };
    effects.response = payload;
    assertObservedResponse(step, payload);
    return result;
  }

  return {
    graph,
    fulfillment,
    inputInstances,
    writeResource,
    handle(context: BusinessStoryStepContext, effects: OfflineStepEffects) {
      const result = handle(context, effects);
      history?.set(`${context.scene.id}#${context.step.id}`, context);
      return result;
    },
    loadSeeds: () => {
      for (const id of seeds.keys()) load(id);
    },
  };
}
