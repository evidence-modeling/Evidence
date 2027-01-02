import { evaluateRuleOnExample } from '@evidence/cel';
import {
  isEvidenceCreation,
  matchesRuleBinding,
  storyCapabilitySource,
  storyReplaySource,
  type DomainGraph,
  type FlowFixtureTrace,
  type FlowScenarioTrace,
  type FlowStepTrace,
  storyOperation,
} from '@evidence/model-core';
import type {
  ModelingRef as Ref,
  ModelingInspectResponseSchema,
} from '@evidence/protocol/modeling';
import { z, type output } from 'zod';
import {
  equalJsonData,
  isJsonValue,
  isRuleClockBinding,
  ownerContextOf,
  type DomainModelDocument,
  type EntityAST,
  type RuleAST,
} from '@evidence/schema';
import type { References } from './inspect.js';
import type { SourcePath, SourceStep } from './sourceStories.js';

type Inspection = Extract<
  output<typeof ModelingInspectResponseSchema>,
  { status: 'ok' }
>;
type Page = Extract<Inspection['data'], { items: unknown[] }>;
type Items<View extends Page['view']> = Extract<Page, { view: View }>['items'];
type Fact = FlowStepTrace | FlowFixtureTrace;
export type Occurrence = { flow: FlowScenarioTrace; fact: Fact };

export const occurrenceKey = (flow: FlowScenarioTrace, traceRef: string) =>
  flow.flowId + '/' + traceRef;

export function findOccurrence(
  flows: readonly FlowScenarioTrace[],
  key: string,
): Occurrence | undefined {
  const separator = key.indexOf('/');
  if (separator < 0) return;
  const flowId = key.slice(0, separator);
  const flow = flows.find(
    (f) => f.flowId === flowId && f.source === 'authored',
  );
  if (!flow) return;
  const traceRef = key.slice(separator + 1);
  const fact =
    flow.steps.find(({ ref }) => ref === traceRef) ??
    flow.fixtures.find(({ ref }) => ref === traceRef);
  return fact ? { flow, fact } : undefined;
}

const dependencies = (fact: Fact) =>
  'stepId' in fact ? fact.basedOn : fact.dependsOn;
const fieldsOf = (fact: Fact) =>
  'stepId' in fact ? fact.receiptFields : undefined;

function sourceAncestry(facts: readonly Fact[], focus: Fact) {
  const byRef = new Map(facts.map((fact) => [fact.ref, fact]));
  const selected = new Set([focus.ref]);
  for (const ref of selected) {
    const fact = byRef.get(ref);
    if (!fact) continue;
    for (const parent of dependencies(fact)) selected.add(parent);
    for (const field of Object.values(fieldsOf(fact) ?? {})) {
      if (field.kind === 'reference') selected.add(field.source.ref);
      else for (const operand of field.operands) selected.add(operand.ref);
    }
  }
  return selected;
}

type Declaration = Items<'sources'>[number] & {
  declaration: NonNullable<Items<'sources'>[number]['declaration']>;
};
const declarationValue = z.json();
export function* inspectDeclarations(
  document: DomainModelDocument,
  entity: EntityAST,
  rules: Iterable<RuleAST>,
  refs: References,
  include: (field: string) => boolean,
): Generator<Declaration> {
  if (
    entity.category === 'role' ||
    entity.category === 'context' ||
    !entity.attributes?.length
  )
    return;
  for (const rule of rules) {
    if (
      rule.kind !== 'derivation' ||
      !rule.declaredValue ||
      rule.target?.entityRef !== entity.id
    )
      continue;
    const field = `values.${rule.target.attribute}`;
    if (!include(field)) continue;
    const attribute = entity.attributes.find(
      ({ name }) => name === rule.target?.attribute,
    );
    if (!attribute) continue;
    let value: unknown;
    try {
      value = evaluateRuleOnExample(document, rule, {
        bindings: {},
        asOf: null,
      });
    } catch {
      continue;
    }
    const parsed = declarationValue.safeParse(value);
    if (!parsed.success || JSON.stringify(parsed.data).length > 4096) continue;
    yield {
      ref: refs.issue('entity', entity.id),
      field,
      ...(attribute.label && { fieldLabel: attribute.label }),
      valueType: attribute.valueType ?? rule.resultType,
      value: parsed.data,
      declaration: { title: entity.label, rule: refs.issue('rule', rule.id) },
    };
  }
}

export function inspectRelatedDeclarations(
  graph: DomainGraph,
  flow: FlowScenarioTrace,
  focus: Fact | undefined,
  refs: References,
) {
  const facts = [...flow.steps, ...flow.fixtures];
  const selected = focus && sourceAncestry(facts, focus);
  const considered = new Set<string>();
  const declarations: Declaration[] = [];
  const add = (entityId: string) => {
    if (considered.has(entityId)) return;
    considered.add(entityId);
    const entity = graph.getEntity(entityId);
    if (!entity) return;
    for (const item of inspectDeclarations(
      graph.document,
      entity,
      graph.rulesAffecting(entityId),
      refs,
      () => true,
    ))
      declarations.push(item);
  };
  for (const fact of facts) {
    if (selected && !selected.has(fact.ref)) continue;
    add(fact.objectRef);
    for (const edge of graph.outgoing(fact.objectRef))
      if (edge.kind === 'references') add(edge.targetRef);
  }
  return declarations;
}

type SourceFocus = Extract<Page, { view: 'sources' }>['focus'];

export function inspectStorySources(
  graph: DomainGraph,
  { flow, steps, plan }: SourcePath,
  selected: SourceStep | undefined,
  upstream: boolean,
  refs: References,
  include: (name: string) => boolean,
  trace: FlowScenarioTrace | undefined,
) {
  const flowRef = refs.issue('story', flow.id);
  const items: Items<'sources'> = [];
  const scope = selected && new Set([selected.ref]);
  if (scope && upstream)
    for (const key of scope)
      for (const parent of steps.get(key)!.dependencies)
        if (steps.has(parent)) scope.add(parent);
  // Receipt fields use the projection of this occurrence; authored action,
  // binding and expectation metadata still come from the execution plan.
  const fact = selected && trace?.steps.find(({ ref }) => ref === selected.ref);
  const projected =
    trace && (!selected || fact)
      ? inspectSources(graph, trace, fact, upstream, refs, include)
      : [];
  const bySource = new Map<string, Map<string, (typeof projected)[number]>>();
  for (const item of projected) {
    let fields = bySource.get(item.ref.id);
    if (!fields) bySource.set(item.ref.id, (fields = new Map()));
    fields.set(item.field, item);
  }
  if (!selected)
    for (const scene of plan.timeline) {
      const field = `scenes.${scene.id}.text`;
      if (scene.text !== undefined && include(field))
        items.push({
          ref: flowRef,
          field,
          fieldLabel: scene.title,
          value: scene.text,
          ...(flow.provenance === 'simulation' && { provenance: 'simulation' }),
        });
    }
  for (const item of steps.values()) {
    if (scope && !scope.has(item.ref)) continue;
    const { key, step, owner, entityId, provenance } = item;
    const ref = refs.issue('source', key);
    const origin = {
      flow: flowRef,
      story: owner === flow ? flowRef : refs.issue('story', owner.id),
      step: refs.issue('step', key),
      evidence: refs.issue(
        graph.getEntity(entityId)?.category === 'role' ? 'role' : 'entity',
        entityId,
      ),
      instancePath: [...item.path],
      valueSource: { kind: 'authored' as const },
    };
    const projectedFields = bySource.get(ref.id);
    const add = (field: string, value: unknown, name?: string) => {
      const resolved = projectedFields?.get(field);
      if (resolved) {
        items.push(resolved);
        projectedFields?.delete(field);
        return;
      }
      if ((!include(field) && !(name && include(name))) || !isJsonValue(value))
        return;
      const attribute = name ? graph.attribute(entityId, name) : undefined;
      items.push({
        ref,
        field,
        value: value as Items<'sources'>[number]['value'],
        origin,
        provenance,
        fieldLabel: attribute?.label,
        valueType: field === 'asOf' ? 'timestamp' : attribute?.valueType,
      });
    };
    add('activity', step.activity);
    add('operation', storyOperation(step.operation));
    if (item.bindings) add('bindings', item.bindings);
    if ('uses' in step && step.uses) add('uses', step.uses);
    if (isEvidenceCreation(step) && step.basedOn) add('basedOn', step.basedOn);
    if ('scope' in step) add('scope', step.scope);
    if ('targetRef' in step && step.targetRef) add('targetRef', step.targetRef);
    if ('parentRef' in step && step.parentRef) add('parentRef', step.parentRef);
    if ('entitlementRef' in step && step.entitlementRef)
      add('entitlementRef', step.entitlementRef);
    if (step.asOf) add('asOf', step.asOf);
    if ('values' in step)
      for (const [name, value] of Object.entries(step.values ?? {}))
        add(`values.${name}`, value, name);
    for (const [name, value] of Object.entries(step.expect ?? {}))
      add(`expect.${name}`, value);
  }
  for (const fields of bySource.values()) items.push(...fields.values());
  let focus: SourceFocus;
  if (selected) {
    const describe = (item: SourceStep) => ({
      ref: refs.issue('step', item.key),
      evidence: graph.getEntity(item.entityId)?.label ?? item.entityId,
      activity: item.step.activity,
      provenance: item.provenance,
    });
    const previous = [],
      next = [];
    for (const item of steps.values()) {
      if (previous.length < 4 && selected.dependencies.includes(item.ref))
        previous.push(describe(item));
      if (next.length < 4 && item.dependencies.includes(selected.ref))
        next.push(describe(item));
    }
    focus = {
      ...describe(selected),
      flow: flowRef,
      flowTitle: flow.title,
      story:
        selected.owner === flow
          ? flowRef
          : refs.issue('story', selected.owner.id),
      storyTitle: selected.owner.title,
      stepId: selected.stepId,
      actor: graph.getEntity(selected.step.actorRef)?.label,
      instancePath: [...selected.path],
      previous,
      next,
    };
  }
  return { items, focus };
}
export function inspectSourceFocus(
  graph: DomainGraph,
  { flow, fact }: Occurrence,
  refs: References,
): SourceFocus {
  if (!('stepId' in fact)) return;
  const story = graph.document.stories.find(({ id }) => id === fact.storyId);
  if (!story) return;
  const describe = (step: FlowStepTrace) => ({
    ref: refs.issue('step', occurrenceKey(flow, step.ref)),
    evidence: step.entityLabel,
    activity: step.activity,
    ...(step.provenance && { provenance: step.provenance }),
  });
  const related = (select: (step: FlowStepTrace) => boolean) => {
    const steps = [];
    for (const step of flow.steps) {
      if (select(step)) steps.push(describe(step));
      if (steps.length === 4) break;
    }
    return steps;
  };
  const derived: NonNullable<NonNullable<SourceFocus>['derived']> = [];
  outputs: for (const step of flow.steps) {
    for (const [name, trace] of Object.entries(step.receiptFields ?? {})) {
      if (trace.kind !== 'derivation') continue;
      const inputs = new Set<string>();
      for (const input of trace.operands) {
        if (input.ref === fact.ref && input.included !== false)
          inputs.add(`values.${input.attribute}`);
        if (inputs.size === 12) break;
      }
      if (!inputs.size) continue;
      derived.push({
        ref: refs.issue('step', occurrenceKey(flow, step.ref)),
        evidence: step.entityLabel,
        field: `values.${name}`,
        ...(step.provenance && { provenance: step.provenance }),
        inputs: [...inputs],
      });
      if (derived.length === 4) break outputs;
    }
  }
  return {
    ...describe(fact),
    ...(derived.length && { derived }),
    flow: refs.issue('story', flow.flowId),
    flowTitle: flow.flowTitle,
    story: refs.issue('story', story.id),
    storyTitle: story.title,
    stepId: fact.stepId,
    actor: graph.getEntity(fact.actorRef)?.label,
    target: fact.targetActorRef
      ? graph.getEntity(fact.targetActorRef)?.label
      : undefined,
    instancePath: fact.ref.slice(0, fact.ref.indexOf('#')).split('/'),
    previous: related((step) => fact.basedOn.includes(step.ref)),
    next: related((step) => step.basedOn.includes(fact.ref)),
  };
}

export function inspectSources(
  graph: DomainGraph,
  flow: FlowScenarioTrace,
  focus: Fact | undefined,
  upstream: boolean,
  refs: References,
  include: (field: string) => boolean,
): Items<'sources'> {
  const facts =
    focus && !upstream ? [focus] : [...flow.fixtures, ...flow.steps];
  const source = (ref: string) =>
    refs.issue('source', occurrenceKey(flow, ref));
  const selected = focus && upstream ? sourceAncestry(facts, focus) : undefined;
  const stories = new Map(
    graph.document.stories.map((story) => [story.id, story]),
  );
  const flowRef = refs.issue('story', flow.flowId);
  const items: Items<'sources'> = [];
  for (const fact of facts) {
    if (selected && !selected.has(fact.ref)) continue;
    const id = 'stepId' in fact ? fact.stepId : fact.fixtureId;
    const story = stories.get(fact.storyId);
    const step = 'stepId' in fact;
    const saved = step
      ? story?.scenes
          .find((scene) => scene.steps.some((s) => s.id === id))
          ?.steps.find((s) => s.id === id)
      : story?.fixtures?.find((f) => f.id === id);
    const savedValues = saved && 'values' in saved ? saved.values : undefined;
    const resolved = step ? storyReplaySource(fact) : storyReplaySource(fact);
    const provenance = fact.provenance && { provenance: fact.provenance };
    const entity = graph.getEntity(fact.objectRef);
    if (!entity) continue;
    const origin = {
      flow: flowRef,
      story: refs.issue('story', fact.storyId),
      step: refs.issue(step ? 'step' : 'source', occurrenceKey(flow, fact.ref)),
      evidence: refs.issue(
        entity.category === 'role' ? 'role' : 'entity',
        fact.objectRef,
      ),
      instancePath: fact.ref.slice(0, fact.ref.indexOf('#')).split('/'),
    };
    if (step && fact.asOf && include('asOf'))
      items.push({
        ref: source(fact.ref),
        field: 'asOf',
        value: fact.asOf,
        valueType: 'timestamp',
        ...provenance,
        origin: {
          ...origin,
          valueSource: {
            kind:
              resolved && 'instanceClock' in resolved && resolved.instanceClock
                ? 'instance'
                : 'authored',
          },
        },
      });
    for (const [name, value] of Object.entries(fact.values)) {
      const field = `values.${name}`;
      if ((!include(field) && !include(name)) || !isJsonValue(value)) continue;
      const attribute = graph.attribute(fact.objectRef, name);
      const fieldTrace = fieldsOf(fact)?.[name];
      let valueSource: NonNullable<
        Items<'sources'>[number]['origin']
      >['valueSource'];
      if (fieldTrace?.kind === 'reference')
        valueSource = {
          kind: 'reference',
          ref: source(fieldTrace.source.ref),
          field: `values.${fieldTrace.source.attribute}`,
        };
      else if (fieldTrace?.kind === 'derivation')
        valueSource = {
          kind: 'derivation',
          rule: refs.issue('rule', fieldTrace.ruleRef),
          inputs: fieldTrace.operands.map(
            ({ ref, attribute, binding, included }) => ({
              ref: source(ref),
              field: `values.${attribute}`,
              binding,
              ...(included !== undefined && { included }),
            }),
          ),
        };
      else if (attribute && storyCapabilitySource(entity, attribute, graph))
        valueSource = { kind: 'capability' };
      else if (
        attribute?.timeRole === 'start' ||
        attribute?.timeRole === 'occurrence'
      )
        valueSource = { kind: 'clock' };
      else
        valueSource = {
          kind:
            (resolved &&
              'instanceOverrideFields' in resolved &&
              resolved.instanceOverrideFields?.includes(name)) ||
            !equalJsonData(savedValues?.[name], resolved?.values[name])
              ? 'instance'
              : 'authored',
        };
      items.push({
        ref: source(fact.ref),
        field,
        ...(attribute?.label && { fieldLabel: attribute.label }),
        ...(attribute?.valueType && { valueType: attribute.valueType }),
        value: value as Items<'sources'>[number]['value'],
        ...provenance,
        origin: { ...origin, valueSource },
      });
    }
  }
  return items;
}

export function inspectRuleScope(
  graph: DomainGraph,
  rule: RuleAST,
  refs: References,
  include: (name: string) => boolean,
): Items<'rule_scope'> {
  const fields: Items<'rule_scope'> = [];
  for (const [name, binding] of Object.entries(rule.bindings)) {
    if (!include(name)) continue;
    if ('type' in binding) {
      fields.push({
        name,
        type: binding.type,
        value: {
          source: isRuleClockBinding(name, binding) ? 'clock' : 'input',
        },
      });
      continue;
    }
    const entity = graph.getEntity(binding.ref);
    if (!entity) continue;
    const many = binding.cardinality === 'many';
    const attributes = graph
      .attributesOf(binding.ref)
      .map(({ name, label, valueType, required }) => ({
        name,
        label,
        type: valueType ?? 'dynamic',
        required,
      }));
    const integerField = attributes.find(({ type }) => type === 'int');
    const moneyField = attributes.find(({ type }) => type === 'money');
    const example = moneyField
      ? `cnySum(${name}.map(item, item.${moneyField.name}))`
      : integerField
        ? `${name}.map(item, item.${integerField.name}).sum()`
        : `${name}.size()`;
    fields.push({
      name,
      type: many ? 'list' : 'record',
      sourceRefs: [
        refs.issue(
          entity.category === 'role'
            ? 'role'
            : entity.category === 'context'
              ? 'context'
              : 'entity',
          entity.id,
        ),
      ],
      value: {
        cardinality: many ? 'many' : 'one',
        fields: attributes,
        ...(many
          ? {
              operations: [
                'size',
                'all',
                'exists',
                'exists_one',
                'map',
                'filter',
                ...(integerField ? ['sum'] : []),
                ...(moneyField ? ['cnySum'] : []),
                ...(attributes.some(
                  ({ type }) => type === 'string' || type === 'id',
                )
                  ? ['uniqueKeys', 'sameKeys']
                  : []),
              ],
              example,
            }
          : {
              operations: [
                'field selection',
                'in',
                ...(integerField ? ['intDivide'] : []),
                ...(moneyField
                  ? [
                      'cnyExact',
                      'cnyPercentage',
                      'cnyMin',
                      'cnyAdd',
                      'cnySubtract',
                      'cnyMultiply',
                      'cnyDivide',
                    ]
                  : []),
              ],
              ...(attributes[0] && {
                example: `${name}.${attributes[0].name}`,
              }),
            }),
      },
    });
  }
  if (
    rule.trigger &&
    rule.trigger.event !== 'on_deadline' &&
    graph.getEntity(rule.trigger.subjectRef)?.category === 'participant'
  )
    for (const name of ['previous', 'next', 'operation'])
      if (include(name) && !Object.hasOwn(rule.bindings, name))
        fields.push({
          name,
          type: name === 'operation' ? 'string' : 'dynamic',
          value: { source: 'write' },
        });
  return fields;
}

export function inspectFlowImpact(
  graph: DomainGraph,
  flows: readonly FlowScenarioTrace[],
  target: { kind: Ref['kind']; key: string; occurrence?: Occurrence },
  refs: References,
  include: (field: string) => boolean,
): Items<'impact'> {
  const results: Items<'impact'> = [];
  const rule =
    target.kind === 'rule'
      ? graph.rules().find(({ id }) => id === target.key)
      : undefined;
  const composition =
    target.kind === 'story' &&
    graph.document.stories.find(({ id }) => id === target.key)?.composition;
  const author =
    target.kind === 'step' &&
    target.occurrence &&
    !target.key.includes(':') &&
    'stepId' in target.occurrence.fact
      ? target.occurrence.fact
      : undefined;
  for (const flow of flows) {
    if (
      flow.source !== 'authored' ||
      (!author && target.occurrence && target.occurrence.flow !== flow)
    )
      continue;
    const affected = new Set<string>();
    const direct = (f: Fact) =>
      target.occurrence
        ? author
          ? 'stepId' in f &&
            f.storyId === author.storyId &&
            f.stepId === author.stepId
          : f === target.occurrence.fact
        : composition
          ? flow.flowId === target.key
          : target.kind === 'story'
            ? f.storyId === target.key
            : target.kind === 'role'
              ? matchesRuleBinding(graph, f.objectRef, target.key) ||
                ('stepId' in f &&
                  (f.actorRef === target.key ||
                    f.targetActorRef === target.key))
              : target.kind === 'context'
                ? ownerContextOf(graph.getEntity(f.objectRef)) === target.key
                : f.objectRef === target.key;
    for (const fact of [...flow.fixtures, ...flow.steps]) {
      const isOrigin = direct(fact);
      const attributes = Object.entries(fieldsOf(fact) ?? {}).flatMap(
        ([field, trace]) => {
          const touched =
            trace.kind === 'reference'
              ? affected.has(trace.source.ref)
              : trace.ruleRef === rule?.id ||
                trace.operands.some(({ ref }) => affected.has(ref));
          return touched ? [`values.${field}`] : [];
        },
      );
      if (rule?.target?.entityRef === fact.objectRef)
        attributes.push(`values.${rule.target.attribute}`);
      const downstream = dependencies(fact).some((ref) => affected.has(ref));
      if (
        !(
          isOrigin ||
          downstream ||
          attributes.length ||
          rule?.trigger?.subjectRef === fact.objectRef
        )
      )
        continue;
      affected.add(fact.ref);
      if (fact === target.occurrence?.fact) continue;
      const fields = [...new Set(attributes)].filter(
        (field) => include(field) || include(field.slice('values.'.length)),
      );
      results.push({
        ref: refs.issue(
          'stepId' in fact ? 'step' : 'source',
          occurrenceKey(flow, fact.ref),
        ),
        summary: `${flow.flowTitle} · ${fact.entityLabel}`,
        ...(fields.length > 0 && { fields }),
      });
    }
    if (affected.size && flow.flowId !== target.key)
      results.push({
        ref: refs.issue('story', flow.flowId),
        summary: flow.flowTitle,
      });
  }
  return results;
}
