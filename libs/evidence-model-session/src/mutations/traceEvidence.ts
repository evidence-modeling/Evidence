import type { TraceSourcesSchema } from '@evidence/model-core/host-inputs';
import type { z } from 'zod';
import {
  analyzeTraceability,
  isChannelEvidence,
  referenceConstraintIssues,
} from '@evidence/model-core';
import {
  findAttribute,
  isContextEntity,
  isEvidenceEntity,
  isFulfillmentConfirmation,
  isFulfillmentRequest,
  type DomainModelDocument,
} from '@evidence/schema';
import { addAttributeMutator } from './attributeMutations.js';
import { fieldFromCapabilityOutput } from './fieldSource.js';
import { upsertRelationships } from './batchRelationships.js';
import { mutateRules } from './batchRules.js';
import { fail, requireAttribute } from './guards.js';
import { attachRootContract } from './evidenceGrowth.js';
import { linkFulfillmentConfirmationMutator } from './fulfillmentPairMutations.js';
import { applySources, type GrowthEdge } from './growthDrafts.js';
import { resolveEntityInDraft } from './resolveRef.js';

export function requireEvidenceAnchor(draft: DomainModelDocument, ref: string) {
  const entity = resolveEntityInDraft(draft, ref);
  if (!isEvidenceEntity(entity)) fail('entity.shape', `${ref} 必须是凭证。`);
  return entity;
}

// Infer edges only after the explicit links and all support objects are staged.
export function resolveTraceSources(
  draft: DomainModelDocument,
  before: DomainModelDocument,
  input: z.output<typeof TraceSourcesSchema>,
) {
  const createdIds: string[] = [];
  const anchor = requireEvidenceAnchor(draft, input.anchorEvidenceRef);
  const context = resolveEntityInDraft(draft, input.contextRef);
  if (!isContextEntity(context))
    fail('context.notFound', `${context.key} 必须是上下文。`);

  const existingTraceErrors = input.derivationRules.length
    ? new Set(analyzeTraceability(before).errors)
    : undefined;

  const sourceUpdates = [
    ...input.supportingEvidences,
    {
      key: anchor.key,
      attributes: input.attributes,
      keyDataSources: input.keyDataSources,
    },
  ];
  const inferredEdges: GrowthEdge[] = [];
  const references = draft.relationships.filter(
    ({ kind }) => kind === 'references',
  );
  const resolveId = (id: string) =>
    draft.entities.find((entity) => entity.id === id);
  const explicitlyLinked = new Set(
    references.flatMap(({ sourceRef, targetRef }) => [sourceRef, targetRef]),
  );
  for (const item of input.supportingEvidences) {
    const evidence = requireEvidenceAnchor(draft, item.key);
    const upstreamAnchor = item.anchorRef
      ? requireEvidenceAnchor(draft, item.anchorRef)
      : anchor;
    const cardinalities = {
      sourceCardinality: item.sourceCardinality,
      targetCardinality: item.targetCardinality,
    };
    if (!explicitlyLinked.has(evidence.id)) {
      if (
        isFulfillmentConfirmation(upstreamAnchor) &&
        isFulfillmentRequest(evidence)
      ) {
        const edge = linkFulfillmentConfirmationMutator(
          draft,
          evidence,
          upstreamAnchor,
          cardinalities,
        );
        if (edge) createdIds.push(edge.id);
      } else if (
        !(isChannelEvidence(upstreamAnchor) && isChannelEvidence(evidence))
      ) {
        // Negotiation rounds need an explicit direction; never invent a round or a cycle.
        const edge = {
          type: 'relationship',
          kind: 'references',
          sourceRef: upstreamAnchor.id,
          targetRef: evidence.id,
          ...cardinalities,
        } as const;
        if (
          [
            ...referenceConstraintIssues(
              { ...edge, id: evidence.id, label: '支撑凭证' },
              upstreamAnchor,
              evidence,
              resolveId,
            ),
          ].length === 0
        )
          inferredEdges.push(edge);
      }
    }
    if (isFulfillmentRequest(evidence)) attachRootContract(draft, evidence);
  }
  for (const { key, attributes, keyDataSources = {} } of sourceUpdates) {
    const evidence = resolveEntityInDraft(draft, key);
    const targets = new Set(
      references
        .filter(({ sourceRef }) => sourceRef === evidence.id)
        .map(({ targetRef }) => targetRef),
    );
    const sources = [
      ...(attributes
        ?.filter(({ name }) => !Object.hasOwn(keyDataSources, name))
        .map(({ source }) => source) ?? []),
      ...Object.values(keyDataSources).map((decision) =>
        decision.kind === 'direct' ? decision.source : undefined,
      ),
    ];
    for (const source of sources) {
      if (source?.kind !== 'capability-output') continue;
      const targetRef = resolveEntityInDraft(draft, source.roleRef).id;
      if (targets.has(targetRef)) continue;
      targets.add(targetRef);
      inferredEdges.push({
        kind: 'references',
        sourceRef: evidence.id,
        targetRef,
      });
    }
  }
  createdIds.push(
    ...upsertRelationships(draft, { relationships: inferredEdges }).createdIds,
  );

  if (input.derivationRules.length) {
    // CEL needs the shape of capability outputs before sources are bound.
    for (const { key, keyDataSources } of sourceUpdates) {
      const evidence = resolveEntityInDraft(draft, key);
      for (const [attribute, decision] of Object.entries(
        keyDataSources ?? {},
      )) {
        if (findAttribute(evidence, attribute)) continue;
        const field = fieldFromCapabilityOutput(draft, attribute, decision);
        if (field) addAttributeMutator(draft, evidence.id, field);
      }
    }
  }

  createdIds.push(
    ...mutateRules(draft, {
      upsert: input.derivationRules.map((rule) => {
        const target = resolveEntityInDraft(
          draft,
          rule.target.entityRef ?? anchor.id,
        );
        const field = requireAttribute(target, rule.target.attribute);
        return {
          rule: {
            ...rule,
            type: 'rule',
            kind: 'derivation',
            contextRef:
              rule.contextRef ??
              (isEvidenceEntity(target) ? target.contextRef : context.id),
            target: { entityRef: target.id, attribute: field.name },
            resultType: rule.resultType ?? field.valueType,
          },
        };
      }),
    }).createdIds,
  );

  for (const { key, keyDataSources } of sourceUpdates)
    createdIds.push(...applySources(draft, key, keyDataSources));
  if (existingTraceErrors) {
    const errors = analyzeTraceability(draft).errors.filter(
      (error) => !existingTraceErrors.has(error),
    );
    if (errors.length)
      fail('derivation.lineage', '派生公式未通过字段来源校验。', errors);
  }
  return { createdIds };
}
