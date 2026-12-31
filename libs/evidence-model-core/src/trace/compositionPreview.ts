import type {
  DomainModelDocument,
  RelationshipAST,
  RelationshipFlowKind,
  RuleAST,
} from '@evidence/schema';
import { createDomainGraph } from '../model/graph.js';
import {
  executeRule,
  matchesRuleBinding,
  resolveRuleBindings,
} from './ruleEvaluation.js';
import type { FlowScenarioTrace, FlowStepTrace } from './types.js';

export interface CompositionRulePreview {
  readonly id: string;
  readonly label: string;
  readonly kind: RuleAST['kind'];
  readonly value?: unknown;
  readonly error?: string;
}

export interface CompositionStepPreview {
  readonly flowKind: RelationshipFlowKind;
  readonly triggeredRuleIds: readonly string[];
  readonly rules: readonly CompositionRulePreview[];
}

const isBranch = ({ kind, flowKind }: RelationshipAST) =>
  kind === 'references' && flowKind !== undefined && flowKind !== 'primary';

/** Evaluates only rules with all their bindings visible at this story step. */
export function previewCompositionStep(
  document: DomainModelDocument,
  flow: FlowScenarioTrace,
  step: FlowStepTrace,
  graph = createDomainGraph(document),
): CompositionStepPreview {
  const established = new Set<string>();
  const fixtures = flow.fixtures.filter(({ ref, dependsOn }) => {
    if (!dependsOn.every((dependency) => established.has(dependency)))
      return false;
    established.add(ref);
    return true;
  });
  const prefix = flow.steps.filter(({ sequence }) => sequence <= step.sequence);
  const facts = [...fixtures, ...prefix].map(({ entityId, values }) => ({
    entityRef: entityId,
    values,
  }));
  const explicit =
    graph.getEntity(step.entityId)?.kind === 'contract'
      ? []
      : graph.outgoing(step.entityId).filter(isBranch);
  const rules: CompositionRulePreview[] = [];
  const triggeredRuleIds: string[] = [];
  const triggeredRefs = new Set<string>();
  for (const rule of graph.rules()) {
    if (!step.asOf) break;
    const inputs = resolveRuleBindings(
      graph,
      rule,
      facts,
      step.asOf,
      'preview',
    );
    if (!inputs) continue;
    const { ruleRef, ...outcome } = executeRule(graph, rule, () => inputs);
    rules.push({ id: ruleRef, kind: rule.kind, ...outcome });
    if (rule.kind !== 'breach' || outcome.value !== true) continue;
    const refs = Object.values(rule.bindings).flatMap((binding) =>
      'ref' in binding ? [binding.ref] : [],
    );
    if (
      explicit.length > 0 ||
      refs.some((ref) => matchesRuleBinding(graph, step.entityId, ref))
    ) {
      triggeredRuleIds.push(ruleRef);
      for (const ref of refs) triggeredRefs.add(ref);
    }
  }
  const modeled = [
    ...explicit,
    ...[...triggeredRefs].flatMap((ref) =>
      graph.incoming(ref).filter(isBranch),
    ),
  ];
  const automatic = modeled.some(
    ({ terminalRemedyKind }) => terminalRemedyKind === 'auto_expire',
  );
  const escalation = modeled.some(
    ({ terminalRemedyKind, flowKind }) =>
      terminalRemedyKind !== 'auto_expire' && flowKind === 'escalation',
  );
  const flowKind = graph.isAutomaticExpiryRecord(step.entityId)
    ? 'automatic_expiry'
    : escalation
      ? 'escalation'
      : automatic
        ? 'automatic_expiry'
        : explicit.length || triggeredRuleIds.length
          ? 'breach_compensation'
          : 'primary';
  return { flowKind, triggeredRuleIds, rules };
}
