import { evaluateCelExpression, prepareTypedValue } from '@evidence/cel';
import {
  aggregateCollectionName,
  aggregateTree,
  decideParticipantRead,
  resolveParticipantAccess,
  createDomainGraph,
  deriveValues,
  matchesRuleBinding,
  type DomainGraph,
  type RuleExecutionOutcome,
  type RuleFact,
} from '@evidence/model-core';
import {
  compactCanonicalJson,
  digestBytes,
  ruleRejectionContract,
  isPartyRole,
  isTimestampText,
  type DomainModelDocument,
  type DomainOperation,
  type RuleAST,
} from '@evidence/schema';
import {
  fixedProblem,
  HTTP_VALUE_SCHEMAS,
  ownershipRejectionContract,
  type OwnershipRejectionStatus,
  type ProblemResponse,
} from '@evidence/delivery-contracts';
import { childShape } from '../delivery/routeAddressing.js';
import { fieldFor } from '../delivery/fieldOrigin.js';

type Values = Record<string, unknown>;
const addressedOperations: readonly string[] = [
  'create',
  'read',
  'update',
  'replace',
  'delete',
];
export interface AggregateReader {
  actingRoleRef: string;
  actor: string;
  scope?: 'own' | 'authorized' | 'public';
  /** Address only. Neither entitlement values nor owner are caller inputs. */
  entitlement?: { entityRef: string; address: readonly string[] };
  asOf?: string;
}
export interface AggregateCommand extends AggregateReader {
  operation: Exclude<DomainOperation, 'list'>;
  entityRef: string;
  /** IDs from root to parent for creation, or root to target otherwise. */
  address: readonly string[];
  values?: Values;
  /** Explicit trusted rehearsal bindings for named guard inputs. */
  facts?: Readonly<Record<string, RuleFact & { readonly emittedAt?: string }>>;
  ifMatch?: string;
  /** Trusted creation identity supplied by a rehearsal or transport adapter. */
  injectedInstanceId?: string;
}
export interface DeliveryWrite {
  operation: 'create' | 'update' | 'replace';
  asOf?: string;
  facts?: AggregateCommand['facts'];
  invariantRefs: string[];
  values: Values;
}
interface Instance {
  id: string;
  entityRef: string;
  values: Values;
  children: Instance[];
}
interface Aggregate {
  root: Instance;
  owner?: string;
  version: number;
  etag: string;
}
export type AggregateResult =
  | {
      ok: true;
      status: 200 | 201 | 204;
      id: string;
      values: Values;
      etag: string;
      version: number;
    }
  | (ProblemResponse & {
      ok: false;
      failedRuleRef?: string;
      field?: string;
      message?: string;
    });

export function createAggregateRuntime(
  model: DomainModelDocument,
  generateId?: (key: string, n: number) => string,
) {
  return prepareAggregateRuntime(model)(generateId);
}

/** Share the model indexes between sessions with independent roots and IDs. */
export function prepareAggregateRuntime(
  model: DomainModelDocument,
  {
    ownershipRejectionStatus = fixedProblem('role.forbidden').status,
    graph = createDomainGraph(model),
  }: {
    ownershipRejectionStatus?: OwnershipRejectionStatus;
    graph?: DomainGraph;
  } = {},
) {
  const index = indexAggregateModel(model, graph);
  const ownershipRejection = ownershipRejectionContract(
    ownershipRejectionStatus,
  );
  return (generateId = (key: string, n: number) => `${key}-${n}`) =>
    bindAggregateRuntime(index, generateId, ownershipRejection);
}

function indexAggregateModel(model: DomainModelDocument, graph: DomainGraph) {
  const nodes = aggregateTree(model, undefined, graph.domainHierarchyOf);
  const childrenByParent = Map.groupBy(
    nodes.values(),
    ({ parentRef }) => parentRef,
  );
  const derivations = Map.groupBy(
    model.rules.filter((rule) => rule.kind === 'derivation'),
    (rule) => rule.target.entityRef,
  );
  type GuardField = [string, 'int' | 'uint' | 'timestamp' | 'duration'];
  const typedFields = new Map<string, GuardField[]>();
  for (const entity of model.entities) {
    let fields: GuardField[] | undefined;
    for (const { name, valueType } of entity.attributes ?? [])
      if (
        valueType === 'int' ||
        valueType === 'uint' ||
        valueType === 'timestamp' ||
        valueType === 'duration'
      )
        (fields ??= []).push([name, valueType]);
    if (fields) typedFields.set(entity.id, fields);
  }
  const beforeWrite = new Map<string, RuleAST[]>();
  const onWrite = new Map<string, RuleAST[]>();
  const invariantRoots = new Set<string>();
  for (const rule of model.rules) {
    const trigger = rule.trigger;
    if (trigger?.event !== 'before_write' && trigger?.event !== 'on_write')
      continue;
    const index = trigger.event === 'before_write' ? beforeWrite : onWrite;
    const rules = index.get(trigger.subjectRef) ?? [];
    rules.push(rule);
    index.set(trigger.subjectRef, rules);
    const root = nodes.get(trigger.subjectRef)?.rootRef;
    if (root && trigger.event === 'on_write') invariantRoots.add(root);
  }
  const delivered = new Set(
    model.entities.flatMap((entity) =>
      entity.category === 'evidence' && entity.delivery
        ? [entity.delivery.resourceRef]
        : [],
    ),
  );
  const singleton = new Set(
    [...nodes.values()].flatMap(({ entity, parentRef }) =>
      parentRef && childShape(graph, parentRef, entity.id) === 'singleton'
        ? [entity.id]
        : [],
    ),
  );
  return {
    graph,
    nodes,
    childrenByParent,
    derivations,
    typedFields,
    beforeWrite,
    onWrite,
    invariantRoots,
    singleton,
    delivered,
  };
}

function findInstance(
  instance: Instance | undefined,
  path: readonly string[],
  address: readonly string[],
  positions?: number[],
) {
  for (let i = 1; instance && i < address.length; i++) {
    const index = instance.children.findIndex(
      (child) => child.id === address[i] && child.entityRef === path[i],
    );
    if (index < 0) return undefined;
    positions?.push(index);
    instance = instance.children[index];
  }
  return instance;
}

function bindAggregateRuntime(
  {
    graph,
    nodes,
    childrenByParent,
    derivations,
    typedFields,
    beforeWrite,
    onWrite,
    invariantRoots,
    singleton,
    delivered,
  }: ReturnType<typeof indexAggregateModel>,
  generateId: (key: string, n: number) => string,
  ownershipRejection: ReturnType<typeof ownershipRejectionContract>,
) {
  const store = new Map<string, Aggregate>();
  // Copy-on-write keeps values stable through sibling edits; replacing or deleting
  // the item makes its old proof unreachable. Fixtures and previews have no proof.
  const writes = new WeakMap<Values, DeliveryWrite>();
  const effectiveAt = new WeakMap<Values, number>();
  let serial = 0;
  const keyOf = (ref: string, id: string) => JSON.stringify([ref, id]);
  const fail = (
    problem: ProblemResponse,
    failedRuleRef?: string,
    field?: string,
    message?: string,
  ): AggregateResult => ({
    ok: false,
    ...problem,
    failedRuleRef,
    field,
    ...(message !== undefined && { message }),
  });
  const rejectRule = (rule: RuleAST) =>
    fail(ruleRejectionContract(rule.kind)!, rule.id);
  const missing = () => fail(fixedProblem('resource.missing'));
  const tag = (root: Instance, version: number) =>
    `"${digestBytes(compactCanonicalJson({ version, root }))}"`;
  // Guards read dynamic maps. Convert numeric and temporal values without changing stored JSON.
  function guardValues(entityRef: string, values: Values) {
    const fields = typedFields.get(entityRef);
    if (!fields) return values;
    let typed = values;
    for (const [name, type] of fields) {
      if (!Object.hasOwn(values, name)) continue;
      if (typed === values) typed = { ...values };
      typed[name] = prepareTypedValue(values[name], type, name);
    }
    return typed;
  }
  function snapshot(root: Instance) {
    const all = new Map<Instance, Values>();
    const parents = new Map<Instance, Instance>();
    function visit(instance: Instance) {
      let value = guardValues(instance.entityRef, instance.values);
      const definitions = childrenByParent.get(instance.entityRef);
      if (definitions && value === instance.values) value = { ...value };
      all.set(instance, value);
      if (definitions) {
        const childrenByType = Map.groupBy(
          instance.children,
          ({ entityRef }) => entityRef,
        );
        for (const { entity } of definitions)
          value[aggregateCollectionName(entity.key)] = (
            childrenByType.get(entity.id) ?? []
          ).map((child) => {
            parents.set(child, instance);
            return visit(child);
          });
      }
      return value;
    }
    visit(root);
    return { all, parents };
  }
  function locate(entityRef: string, address: readonly string[]) {
    const node = nodes.get(entityRef);
    if (!node || address.length !== node.path.length) return;
    const aggregate = store.get(keyOf(node.rootRef, address[0]!));
    const item = findInstance(aggregate?.root, node.path, address);
    if (aggregate && item) return { aggregate, item };
    return undefined;
  }
  /** Trusted adapter snapshot for resolving facts and preconditions, not a GET. */
  function inspect(
    entityRef: string,
    address: readonly string[],
  ): AggregateResult {
    const found = locate(entityRef, address);
    if (!found) return missing();
    return snapshotOf(found.aggregate, found.item);
  }
  function snapshotOf(aggregate: Aggregate, item: Instance): AggregateResult {
    return {
      ok: true,
      status: 200,
      id: item.id,
      values: structuredClone(item.values),
      version: aggregate.version,
      etag: aggregate.etag,
    };
  }
  function policy(
    entityRef: string,
    operation: 'read' | 'list',
    reader?: AggregateReader,
  ) {
    const entity = nodes.get(entityRef)?.entity;
    if (!entity) return;
    const roleRef = reader?.actingRoleRef ?? '';
    const actor = reader?.actor;
    const ref = reader?.entitlement;
    const grant = resolveParticipantAccess(
      entity,
      operation,
      roleRef,
      ref?.entityRef,
    );
    if (
      !grant ||
      grant.scope === 'global' ||
      (reader?.scope && reader.scope !== grant.scope)
    )
      return;
    if (
      grant.scope !== 'public' &&
      (!actor || !isPartyRole(graph.getEntity(roleRef)))
    )
      return;
    const right = ref && locate(ref.entityRef, ref.address)?.item;
    if (ref && !right) return;
    const time = reader?.asOf && Date.parse(reader.asOf);
    if (reader?.asOf !== undefined && !isTimestampText(reader.asOf)) return;
    if (
      right &&
      typeof time === 'number' &&
      (effectiveAt.get(right.values) ?? -Infinity) > time
    )
      return;
    const entitlement = right && {
      type: right.entityRef,
      id: right.id,
      data: right.values,
    };
    const scope = grant.scope;
    return (item: Instance, owner?: string) =>
      (typeof time !== 'number' ||
        (effectiveAt.get(item.values) ?? -Infinity) <= time) &&
      decideParticipantRead(
        entity,
        {
          operation,
          roleRef,
          actor,
          owner,
          scope,
          asOf: reader?.asOf,
          target: { type: entityRef, id: item.id, data: item.values },
          entitlement,
        },
        graph.getEntity,
      );
  }
  function apply(
    command: AggregateCommand,
    commit: boolean,
    outcomes?: RuleExecutionOutcome[],
  ): AggregateResult {
    const { operation, entityRef, address, actingRoleRef, actor, ifMatch } =
      command;
    if (
      !addressedOperations.includes(operation) ||
      (command.asOf !== undefined && !isTimestampText(command.asOf))
    )
      return fail(fixedProblem('input.invalid'));
    const node = nodes.get(entityRef);
    const create = operation === 'create';
    const reading = operation === 'read';
    if (!node || address.length !== node.path.length - Number(create))
      return missing();
    if (reading) {
      const found = locate(entityRef, address);
      if (!found) return missing();
      const allows = policy(entityRef, 'read', command);
      if (!allows) return fail(fixedProblem('role.forbidden'));
      if (!allows(found.item, found.aggregate.owner))
        return fail(ownershipRejection);
      return snapshotOf(found.aggregate, found.item);
    }
    const grant = resolveParticipantAccess(
      node.entity,
      operation,
      actingRoleRef,
    );
    if (
      !actor ||
      !grant ||
      !(grant.scope === 'own'
        ? node.ownerRoleRefs.includes(actingRoleRef)
        : grant.scope === 'global' &&
          node.globalRoleRefs.includes(actingRoleRef))
    )
      return fail(fixedProblem('role.forbidden'));
    const current = address.length
      ? store.get(keyOf(node.rootRef, address[0]!))
      : undefined;
    if (address.length && !current) return missing();
    if (current && grant.scope === 'own' && current.owner !== actor)
      return fail(ownershipRejection);
    const positions: number[] = [];
    const stored = findInstance(current?.root, node.path, address, positions);
    if (address.length && !stored) return missing();
    if (current && ifMatch !== current.etag)
      return fail(fixedProblem('request.preconditionFailed'));
    for (const { emittedAt } of Object.values(command.facts ?? {})) {
      if (
        emittedAt !== undefined &&
        (!command.asOf ||
          !isTimestampText(emittedAt) ||
          Date.parse(emittedAt) > Date.parse(command.asOf))
      )
        return fail(
          fixedProblem('input.invalid'),
          undefined,
          undefined,
          'Dependency clock is after the write.',
        );
    }
    const id = create
      ? (command.injectedInstanceId ?? generateId(node.entity.key, serial + 1))
      : stored!.id;
    if (
      create &&
      (node.parentRef
        ? stored?.children.some(
            (item) =>
              item.entityRef === entityRef &&
              (singleton.has(entityRef) || item.id === id),
          )
        : store.has(keyOf(entityRef, id)))
    )
      return fail(fixedProblem('state.conflict'));
    const previous = create ? null : stored!.values;
    const input = structuredClone(command.values ?? {});
    const fields = new Map(
      (node.entity.attributes ?? []).map((attr) => [
        attr.name,
        {
          attr,
          field: fieldFor(attr, graph, entityRef, { purpose: operation }),
        },
      ]),
    );
    for (const [name, value] of Object.entries(input)) {
      const spec = fields.get(name);
      if (
        operation === 'delete' ||
        name === 'id' ||
        !spec ||
        spec.field.reason !== 'caller'
      )
        return fail(fixedProblem('input.forbiddenField'), undefined, name);
      if (
        !HTTP_VALUE_SCHEMAS[spec.attr.valueType ?? 'string'].safeParse(value)
          .success
      )
        return fail(fixedProblem('input.invalid'), undefined, name);
    }
    const values: Values = { ...previous, ...input, id };
    if (operation !== 'delete')
      for (const [name, { attr, field }] of fields) {
        if (field.reason === 'derived') delete values[name];
        const source = attr.source;
        if (
          field.reason === 'service-value' &&
          source?.kind === 'reference' &&
          (create || !attr.immutable)
        ) {
          // Consume the already computed upstream output, never a body claim.
          const providers = Object.values(command.facts ?? {}).filter(
            (fact) => fact.entityRef === source.entityRef,
          );
          if (providers.length > 1)
            return fail(fixedProblem('input.invalid'), undefined, name);
          const value = providers[0]?.values[source.attribute];
          if (value !== undefined) {
            if (
              !HTTP_VALUE_SCHEMAS[attr.valueType ?? 'string'].safeParse(value)
                .success
            )
              return fail(fixedProblem('input.invalid'), undefined, name);
            values[name] = structuredClone(value);
          } else if (
            field.required &&
            (create || providers.length || !Object.hasOwn(values, name))
          )
            return fail(fixedProblem('input.invalid'), undefined, name);
        }
        if (field.reason === 'service-time' && create && command.asOf)
          values[name] = command.asOf;
        if (field.reason !== 'caller') continue;
        if (operation === 'replace' && !Object.hasOwn(input, name))
          delete values[name];
        if (field.required && !Object.hasOwn(values, name))
          return fail(fixedProblem('input.invalid'), undefined, name);
      }
    const next = operation === 'delete' ? null : values;
    if (next) {
      const rules = derivations.get(entityRef);
      const failed = (ruleRef: string, field: string, message: string) =>
        fail(fixedProblem('derivation.failed'), ruleRef, field, message);
      if (rules) {
        for (const rule of rules) {
          const field = rule.target.attribute;
          if (field === 'id')
            return failed(
              rule.id,
              field,
              'Aggregate identity is generated, not derived.',
            );
          if (!fields.has(field))
            return failed(
              rule.id,
              field,
              `Unknown derivation target '${field}'.`,
            );
          for (const [alias, binding] of Object.entries(rule.bindings))
            if ('ref' in binding && !node.path.includes(binding.ref))
              return failed(
                rule.id,
                field,
                `Binding '${alias}' must refer to the written resource or one of its ancestors.`,
              );
        }
        // Derivations read modeled values on this command's branch. Child
        // collections belong to aggregate guards, not per-resource derivations.
        const facts: RuleFact[] = [];
        let ancestor = current?.root;
        for (let depth = 0; ancestor && depth < node.path.length - 1; depth++) {
          facts.push({
            entityRef: ancestor.entityRef,
            instanceId: ancestor.id,
            values: ancestor.values,
          });
          ancestor = ancestor.children[positions[depth]!];
        }
        facts.push({ entityRef, instanceId: id, values });
        const issue = deriveValues(
          graph,
          { entityRef, emittedAt: command.asOf ?? null },
          facts,
          values,
          outcomes ?? [],
        );
        if (issue)
          return failed(
            issue.ruleRef,
            rules.find(({ id }) => id === issue.ruleRef)!.target.attribute,
            issue.error!,
          );
        for (const rule of rules) {
          const field = rule.target.attribute;
          const { attr } = fields.get(field)!;
          const schema = HTTP_VALUE_SCHEMAS[attr.valueType ?? 'string'];
          const parsed = schema.safeParse(values[field]);
          if (!parsed.success)
            return failed(
              rule.id,
              field,
              `Invalid derived value for '${field}': ${parsed.error.issues[0]!.message}`,
            );
        }
      }
      for (const [name, { field }] of fields)
        if (field.reason === 'derived' && !Object.hasOwn(values, name))
          return failed(
            field.ruleRef!,
            name,
            `Missing derivation for '${name}'.`,
          );
    }
    let transition: Values | undefined;
    const applies = (
      rule: RuleAST,
      subject: Instance,
      { all, parents }: ReturnType<typeof snapshot>,
    ) => {
      const activation: Values = {
        ...(transition ??= {
          previous: previous && guardValues(entityRef, previous),
          next: next && guardValues(entityRef, next),
          operation,
        }),
      };
      for (const [alias, binding] of Object.entries(rule.bindings)) {
        if (Object.hasOwn(activation, alias) || !('ref' in binding)) continue;
        const selected = command.facts?.[alias];
        if (selected) {
          if (!matchesRuleBinding(graph, selected.entityRef, binding.ref))
            return false;
          const value = guardValues(selected.entityRef, { ...selected.values });
          activation[alias] = binding.cardinality === 'many' ? [value] : value;
          continue;
        }
        if (binding.cardinality === 'many') {
          const matches: Values[] = [];
          for (const [record, value] of all)
            if (record.entityRef === binding.ref) matches.push(value);
          activation[alias] = matches;
          continue;
        }
        // Resolve an ancestor on this branch before considering sibling instances.
        let ancestor: Instance | undefined = subject;
        while (ancestor && ancestor.entityRef !== binding.ref)
          ancestor = parents.get(ancestor);
        let match = ancestor && all.get(ancestor);
        if (!match)
          for (const [record, value] of all)
            if (record.entityRef === binding.ref) {
              match = value;
              break;
            }
        activation[alias] = match ?? null;
      }
      let value: unknown;
      try {
        value = evaluateCelExpression(rule.expression, activation);
      } catch (error) {
        outcomes?.push({
          ruleRef: rule.id,
          label: rule.label,
          error: error instanceof Error ? error.message : String(error),
        });
        return false;
      }
      outcomes?.push({ ruleRef: rule.id, label: rule.label, value });
      return value === true;
    };
    // Copy the path to the write. The store only sees a new root once all rules pass.
    const tree = current && { ...current.root };
    let target = tree;
    let parent: Instance | undefined;
    for (const position of positions) {
      parent = target!;
      parent.children = parent.children.slice();
      target = { ...parent.children[position]! };
      parent.children[position] = target;
    }
    const candidate: Instance = {
      id,
      entityRef,
      values,
      children: create ? [] : target!.children,
    };
    if (create) {
      parent = target;
      if (parent) parent.children = [...parent.children, candidate];
    } else if (next) target!.values = next;
    const root = tree ?? candidate;
    const guards = beforeWrite.get(entityRef);
    const before = guards && snapshot(root);
    if (before && guards)
      for (const rule of guards)
        if (!applies(rule, create ? candidate : target!, before))
          return rejectRule(rule);
    if (operation === 'delete' && parent)
      parent.children = parent.children.filter((child) => child !== target);
    const removeRoot = operation === 'delete' && !parent;
    if (!removeRoot && invariantRoots.has(node.rootRef)) {
      const all =
        operation === 'delete' ? snapshot(root) : (before ?? snapshot(root));
      for (const subject of all.all.keys())
        for (const rule of onWrite.get(subject.entityRef) ?? [])
          if (!applies(rule, subject, all)) return rejectRule(rule);
    }
    const version = (current?.version ?? 0) + 1;
    const etag = tag(root, version);
    if (commit) {
      const key = keyOf(node.rootRef, root.id);
      if (removeRoot) store.delete(key);
      else
        store.set(key, {
          root,
          owner: current ? current.owner : actor,
          version,
          etag,
        });
      if (next && command.asOf)
        effectiveAt.set(values, Date.parse(command.asOf));
      if (operation !== 'delete' && delivered.has(entityRef))
        writes.set(values, {
          operation,
          asOf: command.asOf,
          facts: structuredClone(command.facts),
          values,
          invariantRefs: (onWrite.get(entityRef) ?? [])
            .filter((rule) => rule.kind === 'invariant')
            .map((rule) => rule.id),
        });
      if (create) serial++;
    }
    return {
      ok: true,
      status: create ? 201 : removeRoot || operation === 'delete' ? 204 : 200,
      id,
      values: structuredClone(next ?? {}),
      etag,
      version,
    };
  }
  /** Trusted adapter enumeration. All externally returned rows require a policy decision. */
  function inspectCollection(
    entityRef: string,
    address: readonly string[],
    allows?: (item: Instance, owner?: string) => boolean,
  ) {
    const node = nodes.get(entityRef);
    if (!node || address.length !== node.path.length - 1) return undefined;
    const copy = (item: Instance) => ({
      instanceId: item.id,
      values: structuredClone(item.values),
    });
    if (!address.length)
      return [...store.values()].flatMap(({ root, owner }) =>
        root.entityRef === entityRef && (!allows || allows(root, owner))
          ? [copy(root)]
          : [],
      );
    const aggregate = store.get(keyOf(node.rootRef, address[0]!));
    const parent = findInstance(aggregate?.root, node.path, address);
    return parent?.children
      .filter(
        (child) =>
          child.entityRef === entityRef &&
          (!allows || allows(child, aggregate?.owner)),
      )
      .map(copy);
  }
  function list(
    entityRef: string,
    address: readonly string[],
    reader?: AggregateReader,
  ) {
    const allows = policy(entityRef, 'list', reader);
    return allows && inspectCollection(entityRef, address, allows);
  }
  /** Load an already existing resource without replaying its historical writes. */
  function seed(
    entityRef: string,
    address: readonly string[],
    data: Readonly<Values>,
    owner?: string,
  ): void {
    const node = nodes.get(entityRef);
    const id = address.at(-1);
    if (!node || address.length !== node.path.length || !id)
      throw new Error(`Invalid resource fixture address for '${entityRef}'.`);
    const key = keyOf(node.rootRef, address[0]!);
    const aggregate = store.get(key);
    const parent =
      node.parentRef &&
      findInstance(aggregate?.root, node.path, address.slice(0, -1));
    if (node.parentRef && !parent)
      throw new Error(`Missing resource fixture parent for '${id}'.`);
    if (aggregate && owner !== undefined && owner !== aggregate.owner)
      throw new Error(`Fixture '${id}' cannot change its aggregate owner.`);
    if (
      parent
        ? parent.children.some(
            (item) =>
              item.entityRef === entityRef &&
              (item.id === id || singleton.has(entityRef)),
          )
        : aggregate
    )
      throw new Error(`Duplicate resource fixture '${id}'.`);
    if (Object.hasOwn(data, 'id') && data.id !== id)
      throw new Error(`Conflicting fixture identity '${id}'.`);
    const attributes = node.entity.attributes ?? [];
    for (const name of Object.keys(data))
      if (
        name !== 'id' &&
        !attributes.some((attribute) => attribute.name === name)
      )
        throw new Error(`Unknown fixture field '${name}' on '${id}'.`);
    for (const attribute of attributes) {
      const value = attribute.name === 'id' ? id : data[attribute.name];
      if (
        value === undefined
          ? attribute.required
          : !HTTP_VALUE_SCHEMAS[attribute.valueType ?? 'string'].safeParse(
              value,
            ).success
      )
        throw new Error(
          `Invalid or missing fixture field '${attribute.name}' on '${id}'.`,
        );
    }
    const instance: Instance = {
      id,
      entityRef,
      values: structuredClone({ ...data, id }),
      children: [],
    };
    if (parent) parent.children.push(instance);
    const root = aggregate?.root ?? instance;
    const version = aggregate?.version ?? 1;
    store.set(key, {
      root,
      owner: aggregate ? aggregate.owner : owner,
      version,
      etag: tag(root, version),
    });
  }
  // A singleton's URI names its slot. Commands still address the concrete
  // instance, including implicit parents of deeper collection resources.
  function resolveAddress(
    entityRef: string,
    ids: ReadonlyMap<string, string>,
    parentOnly: boolean,
  ) {
    const path = nodes.get(entityRef)?.path;
    if (!path) return [];
    const address: string[] = [];
    for (const ref of parentOnly ? path.slice(0, -1) : path) {
      const id =
        ids.get(ref) ??
        (singleton.has(ref)
          ? inspectCollection(ref, address)?.[0]?.instanceId
          : undefined);
      if (!id) return [];
      address.push(id);
    }
    return address;
  }
  return {
    execute: (command: AggregateCommand, outcomes?: RuleExecutionOutcome[]) =>
      apply(command, true, outcomes),
    preview: (command: AggregateCommand) => apply(command, false),
    hasWriteRules(entityRef: string, event: 'before_write' | 'on_write') {
      return event === 'before_write'
        ? beforeWrite.has(entityRef)
        : invariantRoots.has(nodes.get(entityRef)?.rootRef ?? '');
    },
    list,
    inspect,
    /** Bind one operation to current records. Used for filtering before HTTP pagination. */
    prepareRead(
      entityRef: string,
      operation: 'read' | 'list',
      reader: AggregateReader,
    ) {
      const allows = policy(entityRef, operation, reader);
      return (
        allows &&
        ((address: readonly string[]) => {
          const found = locate(entityRef, address);
          return !!found && allows(found.item, found.aggregate.owner);
        })
      );
    },
    inspectCollection: (entityRef: string, address: readonly string[]) =>
      inspectCollection(entityRef, address),
    deliveryWrite(entityRef: string, address: readonly string[]) {
      const current = locate(entityRef, address);
      return current && structuredClone(writes.get(current.item.values));
    },
    seed,
    nodeOf: (entityRef: string) => nodes.get(entityRef),
    ownerOf(entityRef: string, address: readonly string[]) {
      const node = nodes.get(entityRef);
      return (
        node && address[0] && store.get(keyOf(node.rootRef, address[0]))?.owner
      );
    },
    resolveAddress,
  };
}
