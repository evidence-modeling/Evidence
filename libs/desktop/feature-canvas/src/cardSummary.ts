import { createDomainGraph } from '@evidence/model-core';
import {
  type DomainModelDocument,
  isEvidenceEntity,
  type TerminalRemedyKind,
} from '@evidence/schema';

export interface CardSummary {
  responsibility: string | null;
  responsibilityRef: string | null;
  partyBadge: PartyBadge | null;
  subjectMatters: readonly { id: string; label: string }[];
  compensation: boolean;
  terminalRemedies: readonly TerminalRemedyKind[];
  attributes: readonly {
    name: string;
    label: string;
    valueType: string | undefined;
    key: boolean;
    derived: boolean;
  }[];
  totalAttributes: number;
  derivedCount: number;
  keyDataCount: number;
  rules: string[];
}

export interface PartyBadge {
  participants: readonly { id: string; label: string }[];
  label: string;
  total: number;
}

export const summarizeCards = (
  document: DomainModelDocument,
  graph = createDomainGraph(document),
): ReadonlyMap<string, CardSummary> => {
  const compensationIds = new Set<string>();
  const terminalRemedies = new Map<string, Set<TerminalRemedyKind>>();
  for (const { request } of graph.fulfillmentDefinitions()) {
    for (const outcome of graph.breachOutcomesOf(request.id)) {
      if (outcome.kind === 'compensation_pair') {
        compensationIds.add(outcome.compensation.request.id);
        for (const confirmation of outcome.compensation.confirmations) {
          compensationIds.add(confirmation.id);
        }
      } else {
        const kinds = terminalRemedies.get(outcome.handoff.id) ?? new Set();
        kinds.add(outcome.remedyKind);
        terminalRemedies.set(outcome.handoff.id, kinds);
      }
    }
  }

  return new Map(
    graph.entities().map((entity) => {
      const ref = isEvidenceEntity(entity)
        ? (entity.responsibleRoleRef ?? null)
        : null;
      const participants =
        ref === null
          ? []
          : graph.partiesOfRole(ref).map(({ id, label }) => ({ id, label }));
      const first = participants[0];
      const attributes = [...(entity.attributes ?? [])].sort(
        (left, right) =>
          Number(right.keyData === true) - Number(left.keyData === true),
      );
      return [
        entity.id,
        {
          responsibility:
            ref === null ? null : (graph.getEntity(ref)?.label ?? null),
          responsibilityRef: ref,
          partyBadge: first
            ? { participants, label: first.label, total: participants.length }
            : null,
          subjectMatters: graph
            .subjectMattersOf(entity.id)
            .map(({ id, label }) => ({ id, label })),
          compensation: compensationIds.has(entity.id),
          terminalRemedies: [...(terminalRemedies.get(entity.id) ?? [])],
          attributes: attributes.map((attribute) => ({
            name: attribute.name,
            label: attribute.label,
            valueType: attribute.valueType,
            derived: !!attribute.derivedByRuleRef,
            key: attribute.keyData === true,
          })),
          totalAttributes: attributes.length,
          derivedCount: attributes.filter(
            (attribute) => !!attribute.derivedByRuleRef,
          ).length,
          keyDataCount: attributes.filter(
            (attribute) => attribute.keyData === true,
          ).length,
          rules: graph.rulesAffecting(entity.id).map((rule) => rule.label),
        },
      ];
    }),
  );
};
