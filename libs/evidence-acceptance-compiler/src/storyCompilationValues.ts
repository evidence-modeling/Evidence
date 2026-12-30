import { HTTP_VALUE_SCHEMAS } from '@evidence/delivery-contracts';
import {
  equalJsonData,
  isAttributeSourceReference,
  isValueType,
  type StoryStepAST,
  type RuleAST,
} from '@evidence/schema';
import {
  deriveStoryStepInputs,
  storyStepObservations,
  validateStoryStepValues,
  storyStepInstanceId,
  type StoryStepValueIssue,
  type DomainGraph,
} from '@evidence/model-core';
import { deriveExampleValues, parseResponsePath } from '@evidence/fulfillment';
import type { BoundStoryStep, DeliveryRoute } from '@evidence/api/delivery';
import {
  AcceptanceCompileError,
  compilerFail,
  type DiagnoseStoryStep,
  type StoryReadinessGapKind,
} from './storyCompilationDiagnostics.js';
import type { CausalInputs, StoryCase } from './storyCompilationLineage.js';

export function storyStepValueGap(
  kind: StoryStepValueIssue['kind'],
): StoryReadinessGapKind {
  return kind === 'missing-observation'
    ? 'missing_required_observation'
    : kind === 'missing'
      ? 'missing_required_input'
      : 'invalid_example_attribute';
}

function httpValueIssue(
  values: Readonly<Record<string, unknown>>,
  fields: DeliveryRoute['fields'],
  direction: 'request' | 'response',
): StoryStepValueIssue | undefined {
  for (const { name, valueType } of fields) {
    if (!Object.hasOwn(values, name)) continue;
    const type = isValueType(valueType) ? valueType : 'string';
    if (!HTTP_VALUE_SCHEMAS[type].safeParse(values[name]).success)
      return {
        kind: 'invalid',
        name,
        message: `HTTP ${direction} field '${name}' cannot represent this ${type} example`,
      };
  }
  return undefined;
}

export function requireHttpValues(
  ref: string,
  values: Readonly<Record<string, unknown>>,
  fields: DeliveryRoute['fields'],
  direction: 'request' | 'response',
): void {
  const issue = httpValueIssue(values, fields, direction);
  if (issue)
    compilerFail(ref, issue.message, 'invalid_example_attribute', issue.name);
}

export function storyStepValueIssues(
  graph: DomainGraph,
  entityRef: string,
  values: StoryStepAST['values'],
  http?: Pick<BoundStoryStep, 'route' | 'expectedStatus'>,
): StoryStepValueIssue[] {
  const entity = graph.getEntity(entityRef);
  if (!entity) return [];
  const issues = validateStoryStepValues(
    deriveStoryStepInputs(entity, graph.rules(), graph.outgoing(entityRef), {
      get: graph.getEntity,
    }),
    values,
    storyStepObservations(entity, graph.rules(), graph),
  );
  if (http?.route) {
    const { route, expectedStatus } = http;
    const requestIssue =
      route.method === 'GET'
        ? undefined
        : httpValueIssue(values, route.fields, 'request');
    const transportIssue =
      requestIssue ??
      (hasRepresentation(expectedStatus)
        ? httpValueIssue(values, route.outputFields, 'response')
        : undefined);
    if (
      transportIssue &&
      !issues.some(({ name }) => name === transportIssue.name)
    )
      issues.push(transportIssue);
  }
  return issues;
}

export function resolveDerivationRule(
  graph: Pick<DomainGraph, 'getRule'>,
  route: DeliveryRoute,
  field: DeliveryRoute['derived'][number],
): RuleAST | undefined {
  const rule =
    field.ruleRef === undefined ? undefined : graph.getRule(field.ruleRef);
  return rule?.kind === 'derivation' &&
    rule.target?.entityRef === route.entityRef &&
    rule.target.attribute === field.name
    ? rule
    : undefined;
}

export const fieldPath = (name: string): string => `$[${JSON.stringify(name)}]`;

/** The story's list envelope is {items, count}; HTTP exposes HAL summaries. */
export function applyStoryExpectations(
  ref: string,
  route: DeliveryRoute,
  status: number,
  expected: Readonly<Record<string, unknown>> | undefined,
  assertions: Record<string, unknown>,
) {
  for (const [key, value] of Object.entries(expected ?? {})) {
    let path = key.startsWith('$') ? key : fieldPath(key);
    const [name, ...tail] = parseResponsePath(path);
    if (status >= 400) {
      if (name === 'message') path = '$.detail';
    } else if (route.responseShape === 'collection') {
      if (name === 'count' || name === 'total') {
        if (route.pagination?.style === 'cursor')
          return compilerFail(ref, 'Cursor collections do not publish a total');
        path = '$.total';
      } else if (name === 'items') {
        path = `$._embedded[${JSON.stringify(route.collectionRel)}]`;
        for (const part of tail) path += `[${JSON.stringify(part)}]`;
      }
    }
    assertions[path] = value;
  }
  return assertions;
}

export const hasRepresentation = (status: number): boolean =>
  [200, 201, 202].includes(status);

export function prepareStoryValues(graph: DomainGraph, item: StoryCase) {
  const { ref, route, source: test, status } = item;
  if (!route.responses.some((response) => response.status === status))
    compilerFail(ref, `status ${status} is not declared by ${route.id}`);
  const issue = storyStepValueIssues(graph, route.entityRef, test.values)[0];
  if (issue)
    compilerFail(ref, issue.message, storyStepValueGap(issue.kind), issue.name);
  const values = structuredClone(test.values);
  const instanceIdForWrite = storyStepInstanceId(ref, test.values);
  const generatedId =
    route.method === 'POST' && route.serviceIds.length
      ? instanceIdForWrite
      : undefined;
  if (generatedId !== undefined) values.id = generatedId;
  return { values, instanceIdForWrite, generatedId };
}

export function deriveStoryRequest(
  graph: DomainGraph,
  { ref, route, source: test }: StoryCase,
  {
    values,
    instanceIdForWrite,
  }: { values: Record<string, unknown>; instanceIdForWrite: string },
  { facts: causalFacts, sourceOf }: CausalInputs,
  diagnose: DiagnoseStoryStep,
) {
  if (route.method === 'POST') {
    for (const { name } of route.stamped) values[name] = test.asOf;
    for (const field of route.serviceValues) {
      if (field.capability) continue;
      const source = graph.attribute(route.entityRef, field.name)?.source;
      if (!isAttributeSourceReference(source)) continue;
      const provider = sourceOf(source.entityRef);
      if (provider === null)
        compilerFail(
          ref,
          `ambiguous upstream reference '${source.entityRef}.${source.attribute}' for '${field.name}'`,
          'missing_causal_dependency',
          field.name,
        );
      const inherited = provider?.values[source.attribute];
      if (inherited === undefined) {
        if (field.required)
          compilerFail(
            ref,
            `missing upstream reference '${source.entityRef}.${source.attribute}' for '${field.name}'`,
            'missing_causal_dependency',
            field.name,
          );
        delete values[field.name];
      }
      if (inherited !== undefined)
        values[field.name] = structuredClone(inherited);
    }
  }
  for (const field of route.derived)
    if (!resolveDerivationRule(graph, route, field))
      compilerFail(
        ref,
        `missing derivation for '${field.name}'`,
        'unresolvable_derivation',
      );
  const derivationFacts = causalFacts
    .filter(({ entityRef }) => entityRef !== route.entityRef)
    .sort((a, b) => a.order - b.order);
  const error = deriveExampleValues(
    graph,
    { entityRef: route.entityRef, emittedAt: test.asOf },
    [
      ...derivationFacts,
      { instanceId: instanceIdForWrite, entityRef: route.entityRef, values },
    ],
    values,
    [],
  );
  if (error)
    throw new AcceptanceCompileError(
      ref,
      `cannot evaluate derivations: ${error.error}`,
      'unresolvable_derivation',
      undefined,
      undefined,
      undefined,
      diagnose(ref, route, {
        binding: error.bindingError,
        currentInstanceId: instanceIdForWrite,
      }),
    );
  const inputs =
    route.method === 'GET'
      ? {}
      : Object.fromEntries(
          route.fields
            .filter((field) => Object.hasOwn(values, field.name))
            .map((field) => [field.name, values[field.name]]),
        );
  requireHttpValues(ref, inputs, route.fields, 'request');
  const assertions: Record<string, unknown> = Object.fromEntries(
    Object.entries(values).map(([name, value]) => [fieldPath(name), value]),
  );
  for (const [path, value] of Object.entries(test.expect ?? {})) {
    if (
      Object.hasOwn(assertions, path) &&
      !equalJsonData(assertions[path], value)
    ) {
      const field = route.derived.find(({ name }) => fieldPath(name) === path);
      const rule = field && resolveDerivationRule(graph, route, field);
      if (rule) {
        throw new AcceptanceCompileError(
          ref,
          `conflicting assertion '${path}'`,
          'rule_failure',
          field.name,
          undefined,
          {
            ruleId: rule.id,
            values: { actual: value, expected: assertions[path] },
          },
        );
      }
      compilerFail(
        ref,
        `conflicting assertion '${path}'`,
        'invalid_example_attribute',
        path,
      );
    }
    assertions[path] = value;
  }
  return { inputs, assertions };
}
