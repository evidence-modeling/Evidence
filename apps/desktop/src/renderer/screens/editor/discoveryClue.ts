import type { ClueTarget } from '@evidence/desktop-contracts/discussions';
import {
  uniqueMatch,
  type DomainGraph,
  type FlowScenarioTrace,
} from '@evidence/model-core';
import { digestCanonicalJson } from '@evidence/schema';

export function discoveryClueFingerprint(
  target: ClueTarget,
  graph: DomainGraph,
  flows: readonly FlowScenarioTrace[],
): string | undefined {
  if (target.kind === 'project') return 'discovery:project';
  if (target.kind !== 'call') return;
  const flow = uniqueMatch(
    flows.filter(({ flowId }) => flowId === target.storyId),
  );
  if (!flow) return;
  const steps = new Map(flow.steps.map((step) => [step.ref, step]));
  const step = target.stepRef ? steps.get(target.stepRef) : undefined;
  if (
    (target.stepRef && !step) ||
    (target.entityId && step?.entityId !== target.entityId) ||
    (target.fieldKey &&
      (!step || !graph.attribute(step.entityId, target.fieldKey)))
  )
    return;
  const visited = new Set<string>();
  const trace = (ref: string, field?: string): unknown => {
    const key = JSON.stringify([ref, field]);
    if (visited.has(key)) return { ref, field };
    visited.add(key);
    const origin = steps.get(ref);
    if (!origin) {
      const fixture = flow.fixtures.find((candidate) => candidate.ref === ref);
      return (
        fixture && {
          ref,
          entityId: fixture.entityId,
          provenance: fixture.provenance,
          value: field ? fixture.values[field] : fixture.values,
          inputs: fixture.dependsOn.map((input) => trace(input)),
        }
      );
    }
    const attribute = field
      ? graph.attribute(origin.entityId, field)
      : undefined;
    const rule = field
      ? graph.derivationRule(origin.entityId, field)
      : undefined;
    const source = field ? origin.receiptFields?.[field] : undefined;
    return {
      ref,
      entityId: origin.entityId,
      actor: origin.actorRef,
      recipient: origin.targetActorRef,
      actorInstance: origin.actorInstanceName,
      recipientInstance: origin.recipientInstanceName,
      provenance: origin.provenance,
      asOf: origin.asOf,
      value: field ? origin.values[field] : origin.values,
      expected: field
        ? origin.derivedAssertions?.[field]
        : origin.derivedAssertions,
      attribute: attribute && {
        valueType: attribute.valueType,
        source: attribute.source,
      },
      rule: rule && {
        id: rule.id,
        expression: rule.expression,
        bindings: rule.bindings,
      },
      source,
      inputs: source
        ? (source.kind === 'reference' ? [source.source] : source.operands).map(
            (input) => trace(input.ref, input.attribute),
          )
        : origin.basedOn.map((input) => trace(input)),
    };
  };
  return `discovery:${digestCanonicalJson(step ? trace(step.ref, target.fieldKey) : flow.steps.map(({ ref }) => trace(ref)))}`;
}
