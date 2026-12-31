import {
  createDomainGraph,
  type RuleExecutionOutcome,
  type RuleFact,
} from '@evidence/model-core';
import {
  fixedProblem,
  type ProblemCode,
  type ProblemHttpStatus,
} from '@evidence/delivery-contracts';
import {
  equalJsonData,
  expectedStoryRejectionStatus,
  type ResourceProgram,
  type DomainModelDocument,
  type ResourceOperation,
} from '@evidence/schema';
import { fieldFor } from '../delivery/fieldOrigin.js';
import { StoryExecutionGap } from './offlineStorySession.js';
import {
  prepareAggregateRuntime,
  type AggregateCommand,
  type AggregateResult,
} from '../runtime/aggregateRuntime.js';

type Instance = {
  entityRef: string;
  address: string[];
  root: string;
  ids: string[];
};
type Collection = {
  ok: true;
  status: 200;
  id?: never;
  etag?: never;
  values: {
    items: (Record<string, unknown> & { id: string })[];
    count: number;
  };
};

export interface AggregateRehearsalEvent {
  step: ResourceOperation;
  command?: AggregateCommand;
  result:
    | Extract<AggregateResult, { ok: true }>
    | Collection
    | {
        ok: false;
        status: ProblemHttpStatus;
        code: ProblemCode;
        id?: never;
        etag?: never;
        message?: string;
        failedRuleRef?: string;
        field?: string;
        values: Record<string, unknown>;
      };
  root: string;
  ancestors: string[];
}

/** Resolve references once for OpenAPI examples, HTTP compilation and negative replay. */
export function rehearseAggregate(
  model: DomainModelDocument,
  story: ResourceProgram,
  creationIds?: ReadonlyMap<string, string>,
  canRead?: (step: ResourceOperation) => boolean,
  observeRules?: (
    storyId: string,
    ref: string,
    outcomes: readonly RuleExecutionOutcome[],
  ) => void,
): AggregateRehearsalEvent[] {
  const graph = createDomainGraph(model);
  const runtime = prepareAggregateRuntime(model, { graph })();
  const prior = new Map<string, Instance>();
  const latest = new Map<string, string>();
  return story.steps.map((step) => {
    const ref = `${story.id}#${step.id}`;
    function resolve(name: string) {
      const id = name.startsWith(`${story.id}#`)
        ? name.slice(story.id.length + 1)
        : name;
      const instance = prior.get(id);
      if (!instance) throw new Error(`${ref}: Unbound instance '${name}'`);
      return instance;
    }
    const source = step.parentStepRef ?? step.targetStepRef;
    const from = source ? resolve(source) : undefined;
    const address = from?.address ?? [];
    const root = from?.root ?? step.id;
    const version = latest.get(root);
    const { operation, entityRef, actingRoleRef } = step;
    const created = operation === 'create';
    const query = operation === 'read' || operation === 'list';
    const actor = step.actorSlot ?? 'primary';
    const injectedInstanceId = created ? creationIds?.get(step.id) : undefined;
    let values = step.values ?? {};
    let facts: Record<string, RuleFact> | undefined;
    if (step.uses) {
      values = { ...values };
      facts = Object.create(null) as Record<string, RuleFact>;
      for (const [name, binding] of Object.entries(step.uses)) {
        const instance = resolve(binding);
        const live = runtime.inspect(instance.entityRef, instance.address);
        if (!live.ok) throw new Error(`${ref}: ${live.code} ${binding}`);
        facts[name] = {
          entityRef: instance.entityRef,
          instanceId: live.id,
          values: live.values,
        };
        const field = graph.attribute(entityRef, name);
        if (
          !field ||
          query ||
          operation === 'delete' ||
          name === 'id' ||
          fieldFor(field, graph, entityRef, { purpose: operation }).reason !==
            'caller'
        )
          continue;
        if (Object.hasOwn(values, name) && values[name] !== live.id)
          throw new Error(`${ref}: Conflicting binding for '${name}'`);
        values[name] = live.id;
      }
    }
    const reader = {
      actingRoleRef,
      actor,
      scope: step.scope,
      asOf: step.asOf,
      entitlement: step.entitlementRef
        ? resolve(step.entitlementRef)
        : undefined,
    };
    const command: AggregateCommand | undefined =
      operation === 'list'
        ? undefined
        : {
            operation,
            entityRef,
            ...reader,
            address,
            values,
            ...(facts && { facts }),
            ...(injectedInstanceId !== undefined && { injectedInstanceId }),
            ...(!query && version && { ifMatch: version }),
          };
    function execute(): AggregateResult | Collection {
      if (!query) {
        const outcomes: RuleExecutionOutcome[] | undefined = observeRules && [];
        const result = runtime.execute(command!, outcomes);
        if (outcomes?.length) observeRules!(story.id, ref, outcomes);
        return result;
      }
      if (canRead && !canRead(step))
        return { ok: false, ...fixedProblem('role.forbidden') };
      const filters = Object.entries(step.queryParams ?? {}).filter(
        ([name]) => name === 'id' || graph.attribute(entityRef, name),
      );
      const matches = (item: Record<string, unknown>) =>
        filters.every(([key, value]) => equalJsonData(item[key], value));
      if (command) {
        const result = runtime.execute(command);
        if (!result.ok) return result;
        if (!matches(result.values))
          return { ok: false, ...fixedProblem('resource.missing') };
        return result;
      }
      const collection = runtime.list(entityRef, address, reader);
      if (!collection) return { ok: false, ...fixedProblem('role.forbidden') };
      const items: Collection['values']['items'] = [];
      for (const { instanceId, values } of collection) {
        if (!matches(values)) continue;
        items.push(Object.assign(values, { id: instanceId }));
      }
      return { ok: true, status: 200, values: { items, count: items.length } };
    }
    const actual = execute();
    const expected = expectedStoryRejectionStatus(step);
    if (!actual.ok && expected !== actual.status)
      throw new StoryExecutionGap(
        'execution_failed',
        `${ref}: ${actual.status} ${actual.code} ${actual.failedRuleRef ?? actual.field ?? ''}${actual.message ? `: ${actual.message}` : ''}`,
        expected === undefined &&
        actual.code === 'input.invalid' &&
        (!actual.field || !Object.hasOwn(values, actual.field))
          ? 'incomplete'
          : 'failed',
      );
    if (actual.ok && expected !== undefined)
      throw new StoryExecutionGap(
        'assertion_failed',
        `${ref}: runtime accepted the operation, expected ${expected}`,
        'failed',
      );
    if (actual.ok && actual.id !== undefined) {
      if (operation !== 'delete')
        prior.set(step.id, {
          entityRef,
          root,
          address: created ? [...address, actual.id] : address,
          ids: created ? [...(from?.ids ?? []), step.id] : from!.ids,
        });
      if (operation !== 'read') latest.set(root, actual.etag);
    }
    // Neither a collection validator nor a problem response versions a root.
    const result: AggregateRehearsalEvent['result'] = actual.ok
      ? actual
      : {
          ...actual,
          values: {
            code: actual.code,
            status: actual.status,
            ...(actual.failedRuleRef && {
              failedRuleRef: actual.failedRuleRef,
            }),
            ...(actual.field && { field: actual.field }),
            ...(actual.message && { message: actual.message }),
          },
        };
    return {
      step,
      command,
      result,
      root,
      ancestors: from?.ids ?? [],
    };
  });
}
