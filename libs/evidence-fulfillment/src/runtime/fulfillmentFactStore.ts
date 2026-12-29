import { validateTypedValue } from '@evidence/cel';
import { isDomainParticipant, type DomainGraph } from '@evidence/model-core';
import { isFulfillmentRequest, isTimestampText } from '@evidence/schema';
import type { FulfillmentModelIndexes } from './fulfillmentModelIndexes.js';
import type {
  DomainFactInstance,
  DomainFactSeed,
  EvidenceFactInstance,
  EvidenceFactSeed,
  FactInstance,
  RequestTransition,
} from './types.js';

/** The session's fact map and its indexes are updated together here. */
export function createFulfillmentFactStore(
  instances: Map<string, FactInstance>,
  tracksDeadline: (entityRef: string) => boolean,
) {
  const positions = new Map<string, number>();
  const byEntity = new Map<string, string[]>();
  const children = new Map<string, string[]>();
  const openRequests = new Set<string>();
  let emittedCount = 0;
  function index(fact: FactInstance) {
    const id = fact.instanceId;
    positions.set(id, positions.size);
    const sameType = byEntity.get(fact.entityRef) ?? [];
    sameType.push(id);
    byEntity.set(fact.entityRef, sameType);
    for (const parent of fact.parentRefs) {
      const siblings = children.get(parent) ?? [];
      siblings.push(id);
      children.set(parent, siblings);
    }
    if (fact.requestState === 'open' && tracksDeadline(fact.entityRef))
      openRequests.add(id);
    if (fact.emittedAt !== undefined) emittedCount++;
  }
  for (const fact of instances.values()) index(fact);
  const inFactOrder = (ids: Iterable<string>) =>
    [...ids].sort((a, b) => positions.get(a)! - positions.get(b)!);
  function lineage(
    ids: readonly string[],
    nearestFirst = false,
  ): FactInstance[] {
    const seen = new Set(ids);
    for (const id of seen)
      for (const parent of instances.get(id)?.parentRefs ?? [])
        seen.add(parent);
    const known = [...seen].filter((id) => instances.has(id));
    return (nearestFirst ? known : inFactOrder(known)).map(
      (id) => instances.get(id)!,
    );
  }
  // Stop at the nearest owner of this type on each path, including across renewals.
  function nearestOfType(ids: readonly string[], entityRef: string) {
    const pending = new Set(ids),
      found: FactInstance[] = [];
    for (const id of pending) {
      const fact = instances.get(id);
      if (!fact) continue;
      if (fact.entityRef === entityRef) found.push(fact);
      else for (const parent of fact.parentRefs) pending.add(parent);
    }
    return found;
  }
  function* descendantIds(ownerId: string, shadowType?: string) {
    // Another occurrence of the owner's type shadows this owner on that path.
    const reached = new Set(children.get(ownerId));
    for (const id of reached) {
      yield id;
      if (instances.get(id)!.entityRef !== shadowType)
        for (const child of children.get(id) ?? []) reached.add(child);
    }
  }
  function alreadyEmitted(entityRef: string, owner: FactInstance) {
    for (const id of descendantIds(owner.instanceId, owner.entityRef))
      if (instances.get(id)!.entityRef === entityRef) return true;
    return false;
  }
  const isAvailableId = (id: string) =>
    !!id && id !== '.' && id !== '..' && !instances.has(id);
  function add(fact: FactInstance) {
    instances.set(fact.instanceId, fact);
    index(fact);
  }
  function closeRequest(
    request: EvidenceFactInstance,
    change: RequestTransition,
  ) {
    openRequests.delete(change.requestInstanceId);
    instances.set(change.requestInstanceId, {
      ...request,
      requestState: change.nextState,
      matchedRuleRefs: change.matchedRuleRefs,
    });
  }
  const orderedFacts = (ids: Iterable<string>) =>
    inFactOrder(ids).map((id) => instances.get(id)!);
  return {
    get: (id: string) => instances.get(id),
    has: (id: string) => instances.has(id),
    list: (entityRef?: string) =>
      entityRef === undefined
        ? [...instances.values()]
        : (byEntity.get(entityRef) ?? []).map((id) => instances.get(id)!),
    ancestors: (id: string) => lineage(instances.get(id)?.parentRefs ?? []),
    descendants(id: string, entityRef: string) {
      if (!byEntity.has(entityRef)) return [];
      const matches = [...descendantIds(id)].filter(
        (child) => instances.get(child)!.entityRef === entityRef,
      );
      return orderedFacts(matches);
    },
    *descendantsInRequest(request: FactInstance) {
      for (const id of inFactOrder(
        descendantIds(request.instanceId, request.entityRef),
      ))
        yield instances.get(id)!;
    },
    lineage,
    nearestOfType,
    alreadyEmitted,
    isAvailableId,
    add,
    replaceDomainFact: (fact: DomainFactInstance) =>
      instances.set(fact.instanceId, fact),
    closeRequest,
    get emittedCount() {
      return emittedCount;
    },
    openRequestIds: () => [...openRequests],
    snapshot: () => new Map(instances),
  };
}

export type FulfillmentFactStore = ReturnType<
  typeof createFulfillmentFactStore
>;

export function seedFulfillmentDomainFact(
  graph: DomainGraph,
  {
    entities,
    domainParents,
  }: Pick<FulfillmentModelIndexes, 'entities' | 'domainParents'>,
  facts: Pick<
    FulfillmentFactStore,
    'get' | 'lineage' | 'isAvailableId' | 'add' | 'replaceDomainFact'
  >,
  { instanceId, entityRef, parentRefs, values }: DomainFactSeed,
  refresh?: true,
): DomainFactInstance {
  const entity = entities.get(entityRef);
  if (!isDomainParticipant(entity, entities))
    throw new Error(`Unknown domain participant '${entityRef}'.`);
  const previous = refresh ? facts.get(instanceId) : undefined;
  if (
    previous
      ? previous.emittedAt !== undefined ||
        previous.entityRef !== entityRef ||
        previous.parentRefs.length !== parentRefs.length ||
        previous.parentRefs.some((id, index) => id !== parentRefs[index])
      : !facts.isAvailableId(instanceId)
  )
    throw new Error(`Unavailable instance ID '${instanceId}'.`);
  for (const id of parentRefs) {
    const parent = facts.get(id);
    if (!parent || parent.emittedAt !== undefined)
      throw new Error(`Missing domain parent '${id}'.`);
  }
  const ancestors = facts.lineage(parentRefs, true);
  for (const parent of domainParents.get(entityRef) ?? [])
    if (!ancestors.some((fact) => fact.entityRef === parent))
      throw new Error(`Missing domain parent '${parent}'.`);
  validateSeedValues(graph, entityRef, values, entity.label);
  const fact = {
    instanceId,
    entityRef,
    values: structuredClone(values),
    entityKey: entity.key,
    contextRef: entity.contextRef,
    parentRefs: [...new Set(parentRefs)],
  };
  if (previous) facts.replaceDomainFact(fact);
  else facts.add(fact);
  return fact;
}

export function seedFulfillmentEvidenceFact(
  graph: DomainGraph,
  facts: Pick<FulfillmentFactStore, 'get' | 'isAvailableId' | 'add'>,
  seed: EvidenceFactSeed,
): EvidenceFactInstance {
  const { entityRef, instanceId, values, parentRefs, emittedAt, requestState } =
    seed;
  const entity = graph.getEntity(entityRef);
  if (entity?.category !== 'evidence')
    throw new Error(`Unknown evidence type '${entityRef}'.`);
  if (
    !facts.isAvailableId(instanceId) ||
    !isTimestampText(emittedAt) ||
    Boolean(requestState) !== isFulfillmentRequest(entity)
  )
    throw new Error(`Invalid evidence snapshot '${instanceId}'.`);
  for (const id of parentRefs) {
    const parent = facts.get(id);
    if (
      !parent ||
      (parent.emittedAt !== undefined &&
        Date.parse(parent.emittedAt) > Date.parse(emittedAt))
    )
      throw new Error(`Missing or later evidence snapshot parent '${id}'.`);
  }
  if (Object.hasOwn(values, 'id') && values.id !== instanceId)
    throw new Error(`Conflicting snapshot identity '${instanceId}'.`);
  validateSeedValues(graph, entityRef, values, entity.label);
  const fact = {
    ...structuredClone(seed),
    basedOn: undefined,
    uses: undefined,
    entityKey: entity.key,
    contextRef: entity.contextRef,
  };
  facts.add(fact);
  return fact;
}

function validateSeedValues(
  graph: DomainGraph,
  entityRef: string,
  values: Readonly<Record<string, unknown>>,
  entityLabel: string,
): void {
  const attributes = graph.attributesOf(entityRef);
  for (const name of Object.keys(values))
    if (!attributes.some((field) => field.name === name))
      throw new Error(`Unknown seed attribute '${name}'.`);
  for (const field of attributes) {
    const value = Object.hasOwn(values, field.name)
      ? values[field.name]
      : undefined;
    if (value === undefined) {
      if (field.required)
        throw new Error(`尚未输入【${entityLabel}.${field.label}】。`);
      continue;
    }
    const problem = validateTypedValue(value, field.valueType ?? 'dynamic');
    if (problem) throw new Error(`【${field.label}】：${problem}`);
  }
}
