import {
  type KeyDataSourceKind,
  classifyKeyDataSource,
  isKeyDataDecisionOwed,
} from './keyDataSource.js';
import {
  ownerContextOf,
  isContextEntity,
  type DomainModelDocument,
  type RuleAST,
  type ValueType,
  isAttributeSourceReference,
} from '@evidence/schema';
import {
  inspectFieldLineage,
  type AttributeAccess,
} from '../validation/traceability.js';
import type { ModelAdvisory } from '../validation/lintRules.js';

export interface KeyDataProvider {
  alias: string;
  ref: string;
  attribute?: string;
  valueType?: ValueType;
  cardinality?: 'one' | 'many';
}

export interface KeyDataEntry {
  entityRef: string;
  entityLabel: string;
  entityKind: string;
  entitySignature: string;
  contextRef?: string;
  attribute: string;
  label: string;
  meaning: string;
  valueType?: ValueType;
  source: KeyDataSourceKind;
  ruleRef?: string;
  expression?: string;
  providers: readonly KeyDataProvider[];
  decisionOwed: boolean;
}

export interface KeyDataLedger {
  entries: readonly KeyDataEntry[];
  counts: Readonly<Record<KeyDataSourceKind, number>>;
  decisionOwed: readonly KeyDataEntry[];
  derived: readonly KeyDataEntry[];
  sourceIssueOf(
    entityRef: string,
    attribute: string,
  ): ModelAdvisory | undefined;
}

const emptyCounts = (): Record<KeyDataSourceKind, number> => ({
  derived: 0,
  'capability-output': 0,
  'contract-term': 0,
  'domain-source': 0,
  'negotiation-source': 0,
  'preceding-evidence': 0,
  'result-fact': 0,
  'request-input': 0,
  'needs-decision': 0,
  other: 0,
});

function bindingProviders(
  rule: RuleAST,
  reads: readonly AttributeAccess[],
  used: ReadonlySet<string> | undefined,
): KeyDataProvider[] {
  const providers: KeyDataProvider[] = [];
  for (const [alias, binding] of Object.entries(rule.bindings)) {
    if ('type' in binding) {
      if (used?.has(alias))
        providers.push({ alias, ref: '', valueType: binding.type });
      continue;
    }
    for (const input of reads) {
      if (input.binding !== alias) continue;
      providers.push({
        alias,
        ref: binding.ref,
        attribute: input.attribute,
        ...(binding.cardinality && { cardinality: binding.cardinality }),
      });
    }
  }
  return providers;
}

export const buildKeyDataLedger = (
  document: DomainModelDocument,
): KeyDataLedger => {
  const ruleById = new Map(document.rules.map((rule) => [rule.id, rule]));
  const entities = new Map(
    document.entities.map((entity) => [entity.id, entity]),
  );
  const { warnings, derivations } = inspectFieldLineage(document);
  const counts = emptyCounts();
  const entries: KeyDataEntry[] = [];

  for (const entity of document.entities) {
    const contextRef = isContextEntity(entity)
      ? undefined
      : ownerContextOf(entity);
    for (const attribute of entity.attributes ?? []) {
      if (attribute.keyData !== true) {
        continue;
      }

      const unverified = warnings.has(`${entity.id}#${attribute.name}`);
      const source = unverified
        ? 'needs-decision'
        : classifyKeyDataSource(entity, attribute, entities);
      const rule =
        unverified || attribute.derivedByRuleRef === undefined
          ? undefined
          : ruleById.get(attribute.derivedByRuleRef);
      const declared = unverified ? undefined : attribute.source;
      const reads = rule && derivations.get(rule);
      const providers: KeyDataProvider[] =
        rule && reads
          ? bindingProviders(rule, reads.accesses, reads.free)
          : isAttributeSourceReference(declared)
            ? [
                {
                  alias: declared.attribute,
                  ref: declared.entityRef,
                  attribute: declared.attribute,
                },
              ]
            : declared?.kind === 'capability-output'
              ? [
                  {
                    alias: declared.operation,
                    ref: declared.roleRef,
                    attribute: declared.output,
                  },
                ]
              : [];
      counts[source] += 1;

      entries.push({
        entityRef: entity.id,
        entityLabel: entity.label,
        entityKind: entity.kind,
        entitySignature: `${entity.category}.${entity.kind}`,
        ...(contextRef !== undefined && { contextRef }),
        attribute: attribute.name,
        label: attribute.label,
        meaning: attribute.meaning,
        ...(attribute.valueType === undefined
          ? {}
          : { valueType: attribute.valueType }),
        source,
        ...(rule === undefined
          ? {}
          : { ruleRef: rule.id, expression: rule.expression }),
        providers,
        decisionOwed: isKeyDataDecisionOwed(source),
      });
    }
  }

  return {
    entries,
    counts,
    decisionOwed: entries.filter((entry) => entry.decisionOwed),
    derived: entries.filter((entry) => entry.source === 'derived'),
    sourceIssueOf: (entityRef, attribute) =>
      warnings.get(`${entityRef}#${attribute}`),
  };
};

export const keyDataEntryOf = (
  document: DomainModelDocument,
  entityRef: string,
  attributeName: string,
): KeyDataEntry | undefined =>
  buildKeyDataLedger(document).entries.find(
    (entry) =>
      entry.entityRef === entityRef && entry.attribute === attributeName,
  );
