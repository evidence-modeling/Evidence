import {
  isChannelEvidence,
  nearestSourceFact,
  type DomainGraph,
} from '@evidence/model-core';
import { validateTypedValue } from '@evidence/cel';
import { isAttributeSourceReference, isTimestampText } from '@evidence/schema';
import type { FulfillmentFactStore } from './fulfillmentFactStore.js';
import type { FulfillmentModelIndexes } from './fulfillmentModelIndexes.js';
import type { RejectFixed } from './fulfillmentCommand.js';
import type { DispatchCommand, RuntimePorts } from './types.js';

export function assembleFulfillmentCommand(
  graph: DomainGraph,
  {
    routesById,
    routesByEntity,
    hasChannelSigning,
    allowed,
    fields,
  }: Pick<
    FulfillmentModelIndexes,
    'routesById' | 'routesByEntity' | 'hasChannelSigning' | 'allowed' | 'fields'
  >,
  facts: Pick<
    FulfillmentFactStore,
    'get' | 'has' | 'lineage' | 'emittedCount' | 'isAvailableId'
  >,
  ports: Pick<RuntimePorts, 'idGenerator'>,
  command: DispatchCommand,
  asOf: string,
  failFixed: RejectFixed,
) {
  const { entityRef, actingRoleRef, callerInputs, parentInstanceIds } = command;
  const entity = graph.getEntity(entityRef);
  if (entity?.category !== 'evidence')
    return failFixed(
      'input.invalid',
      `Unknown writable entity '${entityRef}'.`,
    );
  if (graph.isAutomaticExpiryRecord(entityRef))
    return failFixed(
      'role.forbidden',
      'Automatic expiry records are emitted by the business clock.',
    );
  let routeId = command.routeId;
  const entityRoutes = routesByEntity.get(entityRef) ?? [];
  if (routeId !== undefined && routesById.get(routeId)?.entityRef !== entityRef)
    return failFixed('input.invalid', 'Operation does not emit this entity.');
  const parentTypes = new Set(
    parentInstanceIds.map((id) => facts.get(id)?.entityRef),
  );
  if (routeId === undefined && entity.kind === 'contract') {
    // Model-only scenario commands select the entrance by their channel dependency.
    const entrances = [...parentTypes]
      .map((ref) => `route.sign-from-${ref}.${entityRef}`)
      .filter((id) => hasChannelSigning(id));
    if (entrances.length > 1)
      return failFixed('input.invalid', 'Ambiguous channel signing entrance.');
    routeId = entrances[0];
  }
  if (routeId === undefined && isChannelEvidence(entity)) {
    const entrances = entityRoutes.filter(
      ({ channelBasisRef }) =>
        !channelBasisRef || parentTypes.has(channelBasisRef),
    );
    if (entrances.length !== 1 && entityRoutes.length)
      return failFixed(
        'input.invalid',
        'Missing or ambiguous negotiation predecessor.',
      );
    routeId = entrances[0]?.id;
  }
  const route = routeId === undefined ? undefined : routesById.get(routeId);
  if (!allowed(entity, actingRoleRef, routeId))
    return failFixed('role.forbidden', `Role cannot emit ${entity.label}.`);
  const basis =
    route?.channelBasisRef === undefined
      ? []
      : parentInstanceIds.filter(
          (id) => facts.get(id)?.entityRef === route.channelBasisRef,
        );
  if (route?.channelBasisRef && new Set(basis).size !== 1)
    return failFixed(
      'input.invalid',
      'Expected one selected negotiation predecessor.',
    );
  if (!isTimestampText(asOf))
    return failFixed('input.invalid', 'Invalid business clock.');
  const attributes = fields(entityRef, route);
  for (const key of Object.keys(callerInputs))
    if (
      key === 'id' ||
      attributes.find((f) => f.name === key)?.reason !== 'caller'
    )
      return failFixed(
        'input.forbiddenField',
        `Field '${key}' is not a caller field.`,
      );
  const missing = parentInstanceIds.find((id) => !facts.has(id));
  if (missing) return failFixed('input.invalid', `缺少前置用例 ${missing}。`);
  if (
    command.basedOn?.some((id) => !parentInstanceIds.includes(id)) ||
    (command.uses &&
      Object.values(command.uses).some((id) => !parentInstanceIds.includes(id)))
  )
    return failFixed(
      'input.invalid',
      'A named fact or causal basis is not a direct parent.',
    );
  const subjectIds: string[] = [];
  for (const { name, targetRef, cardinality } of route?.subjectInputs ?? []) {
    const value = callerInputs[name];
    const ids =
      value === undefined ? [] : cardinality.max === 1 ? [value] : value;
    if (
      !Array.isArray(ids) ||
      ids.length < cardinality.min ||
      (cardinality.max !== 'many' && ids.length > cardinality.max) ||
      new Set(ids).size !== ids.length ||
      ids.some(
        (id) =>
          typeof id !== 'string' || facts.get(id)?.entityRef !== targetRef,
      )
    )
      return failFixed(
        'input.invalid',
        `Invalid participant references in '${name}'.`,
      );
    subjectIds.push(...ids);
  }
  const parents = [...new Set([...parentInstanceIds, ...subjectIds])];
  const ancestors = facts.lineage(parents, true);
  const id =
    command.injectedInstanceId ??
    ports.idGenerator(entity.key, facts.emittedCount + 1);
  if (!facts.isAvailableId(id))
    return failFixed('state.conflict', `Unavailable instance ID '${id}'.`);
  const values: Record<string, unknown> = {};
  for (const field of attributes) {
    if (field.reason === 'derived') {
      if (
        !field.ruleRef ||
        graph.getRule(field.ruleRef)?.target?.attribute !== field.name
      )
        return failFixed(
          'derivation.failed',
          `Missing derivation '${field.ruleRef}'.`,
          field.ruleRef,
        );
      continue;
    }
    if (field.capability) continue;
    const source = graph.attribute(entityRef, field.name)?.source;
    let inherited: unknown;
    if (
      field.reason === 'service-value' &&
      isAttributeSourceReference(source)
    ) {
      const provider = nearestSourceFact(
        source.entityRef,
        parents,
        facts.get,
        (fact) => fact.parentRefs,
      );
      if (provider === null)
        return failFixed(
          'input.invalid',
          `多份前置原件可提供【${entity.label}.${field.label}】，请明确引用哪一份。`,
        );
      inherited = provider?.values[source.attribute];
    }
    const value =
      field.reason === 'caller'
        ? callerInputs[field.name]
        : field.reason === 'service-id'
          ? id
          : field.reason === 'service-time'
            ? asOf
            : inherited;
    if (value === undefined) {
      if (field.required)
        return failFixed(
          'input.invalid',
          field.reason === 'service-value' && isAttributeSourceReference(source)
            ? `缺少上游引用【${source.entityRef}.${source.attribute}】以填充【${entity.label}.${field.label}】。`
            : `尚未输入【${entity.label}.${field.label}】。`,
        );
      continue;
    }
    const problem = validateTypedValue(value, field.valueType);
    if (problem)
      return {
        ...failFixed('input.invalid', `【${field.label}】：${problem}`),
        invalidField: field.name,
      };
    values[field.name] = structuredClone(value);
  }
  return {
    ok: true as const,
    entity,
    route,
    routeId,
    attributes,
    parents,
    ancestors,
    id,
    values,
  };
}
