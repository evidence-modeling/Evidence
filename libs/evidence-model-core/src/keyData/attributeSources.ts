import {
  isAttributeSourceReference,
  isCapabilityRole,
  type DomainModelDocument,
  type RelationshipAST,
} from '@evidence/schema';
import { validateAttributeSource } from '../validation/validateAttributeSource.js';
import type { ModelAdvisory } from '../validation/lintRules.js';
import { classifyKeyDataSource } from './keyDataSource.js';

const pathOf = (ref: string, attribute: string) => `${ref}#${attribute}`;

function hasRepeatedName(
  items: readonly { name: string }[] | undefined,
  name: string,
): boolean {
  if (!items) return false;
  const first = items.findIndex((item) => item.name === name);
  return (
    first !== -1 && items.findLastIndex((item) => item.name === name) !== first
  );
}

/** Validate direct declarations before combining references and rule reads. */
export const inspectAttributeSources = (model: DomainModelDocument) => {
  const entities = new Map<string, DomainModelDocument['entities'][number]>();
  const repeatedEntities = new Set<string>();
  for (const entity of model.entities) {
    if (entities.has(entity.id)) repeatedEntities.add(entity.id);
    entities.set(entity.id, entity);
  }
  let outgoing: Map<string, RelationshipAST[]> | undefined;
  const outgoingOf = (ref: string) =>
    (outgoing ??= Map.groupBy(
      model.relationships,
      ({ sourceRef }) => sourceRef,
    )).get(ref) ?? [];
  const warnings = new Map<string, ModelAdvisory>();
  const links = new Map<string, string>();
  const unresolved = new Set<string>();
  const ambiguous = new Set<string>();
  const warn = (path: string, entityId: string, reason: string) => {
    warnings.set(path, {
      code: 'ATTRIBUTE_SOURCE_UNVERIFIED',
      entityId,
      message: `${path}: ${reason}`,
    });
  };

  for (const entity of model.entities) {
    const names = new Set<string>();
    for (const attribute of entity.attributes ?? []) {
      const path = pathOf(entity.id, attribute.name);
      if (repeatedEntities.has(entity.id) || names.has(attribute.name))
        ambiguous.add(path);
      names.add(attribute.name);
      const source = attribute.source;
      // Undeclared key inputs owe a decision only on carriers that require it.
      // Ordinary inputs, signing terms, business clocks and quotes are roots.
      if (source === undefined) {
        if (
          attribute.keyData &&
          classifyKeyDataSource(entity, attribute, entities) ===
            'needs-decision'
        )
          unresolved.add(path);
        continue;
      }
      // Syntax errors are reported by document validation, not lineage analysis.
      if (source === null || typeof source !== 'object') continue;
      if (source.kind === 'reference') {
        const provider = entities.get(source.entityRef);
        if (
          repeatedEntities.has(source.entityRef) ||
          hasRepeatedName(provider?.attributes, source.attribute)
        ) {
          warn(
            path,
            entity.id,
            `Source attribute '${pathOf(source.entityRef, source.attribute)}' is ambiguous.`,
          );
          continue;
        }
      } else if (source.kind === 'capability-output') {
        const role = entities.get(source.roleRef);
        const operations = isCapabilityRole(role)
          ? role.capabilities
          : undefined;
        if (
          repeatedEntities.has(source.roleRef) ||
          hasRepeatedName(operations, source.operation) ||
          hasRepeatedName(
            operations?.find(({ name }) => name === source.operation)?.outputs,
            source.output,
          )
        ) {
          warn(
            path,
            entity.id,
            `Capability output '${source.roleRef}.${source.operation}.${source.output}' is ambiguous.`,
          );
          continue;
        }
      }
      const outgoing =
        source.kind === 'capability-output' ? outgoingOf(entity.id) : undefined;
      const issue = validateAttributeSource(
        entity,
        attribute,
        entities,
        outgoing,
      );
      if (issue !== null) warn(path, entity.id, issue.reason);
      else if (isAttributeSourceReference(source)) {
        links.set(path, pathOf(source.entityRef, source.attribute));
      }
    }
  }

  return { warnings, links, unresolved, ambiguous, warn };
};
