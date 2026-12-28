import type { OperatorPlan } from './plan.js';
import {
  roleBatch,
  evidenceAttributes,
  participantEntity,
  participantEdges,
  referenceEdges,
} from '../mutations/growthDrafts.js';
import { requireEvidenceAnchor } from '../mutations/traceEvidence.js';
import type { z } from 'zod';
import {
  isContextEntity,
  isCapabilityRole,
  type DomainModelDocument,
  type EvidenceEntityAST,
} from '@evidence/schema';
import { fail } from '../mutations/guards.js';
import { oppositeContractRole } from '../mutations/fulfillmentPairMutations.js';
import {
  entityIdOf,
  findEntityByRef,
  resolveEntityInDraft,
} from '../mutations/resolveRef.js';
import type {
  SupportingEvidenceDraftSchema,
  TraceEvidenceInputSchema,
} from '@evidence/model-core/host-inputs';

type SupportingEvidenceDraft = z.output<typeof SupportingEvidenceDraftSchema>;
type SupportingPlacement = Pick<
  EvidenceEntityAST,
  'kind' | 'contextRef' | 'responsibleRoleRef'
>;

function supportingPlacements(
  model: Readonly<DomainModelDocument>,
  input: z.output<typeof TraceEvidenceInputSchema>,
  contextId: string,
) {
  const pending = new Map(
    input.supportingEvidences.map((item) => [item.key, item]),
  );
  const resolved = new Map<string, SupportingPlacement>();
  const visiting = new Set<string>();
  const placementOf = (item: SupportingEvidenceDraft): SupportingPlacement => {
    const previous = resolved.get(item.key);
    if (previous) return previous;
    if (visiting.has(item.key))
      fail('relationship.endpoint', `支撑凭证的锚点不能成环：${item.key}。`);
    visiting.add(item.key);
    const anchorRef = item.anchorRef ?? input.anchorEvidenceRef;
    const newAnchor = pending.get(anchorRef);
    const anchor = newAnchor
      ? placementOf(newAnchor)
      : requireEvidenceAnchor(model, anchorRef);
    const contextRef = input.contextRef
      ? contextId
      : (anchor.contextRef ?? contextId);
    const anchorRole = anchor.responsibleRoleRef;
    if (
      item.responsibleRoleRef &&
      (isCapabilityRole(findEntityByRef(model, item.responsibleRoleRef)) ||
        input.boundaryRoles.some(
          (role) =>
            role.key === item.responsibleRoleRef &&
            (role.kind === 'domain' || role.kind === 'third_party'),
        ))
    )
      fail(
        'operator.rejected',
        item.key +
          ' 的 responsibleRoleRef 须为本地当事方。若由锚点负责留存，省略该字段。将 ' +
          item.responsibleRoleRef +
          ' 绑定到 capability-output.roleRef，并在能力角色上声明对应的操作和输出。',
      );
    const roleRef =
      item.responsibleRoleRef ??
      (item.kind === 'fulfillment_request' &&
      anchor.kind === 'fulfillment_confirmation' &&
      anchor.contextRef === contextRef &&
      anchorRole
        ? oppositeContractRole(model, contextRef, entityIdOf(model, anchorRole))
        : anchorRole);
    const placement = {
      kind: item.kind,
      contextRef,
      responsibleRoleRef: roleRef,
    };
    resolved.set(item.key, placement);
    visiting.delete(item.key);
    return placement;
  };
  return placementOf;
}

export function planTrace(
  plan: OperatorPlan,
  input: z.output<typeof TraceEvidenceInputSchema>,
  model: Readonly<DomainModelDocument>,
) {
  const anchor = requireEvidenceAnchor(model, input.anchorEvidenceRef);
  const context = resolveEntityInDraft(
    model,
    input.contextRef ?? anchor.contextRef,
  );
  if (!isContextEntity(context))
    fail('context.notFound', `${context.key} 必须是上下文。`);

  const implicitKey = `${context.key}.domain`;
  const implicit = input.domainParticipants.some(
    ({ contextRef }) => !contextRef,
  );
  const existingDomain = implicit
    ? findEntityByRef(model, implicitKey)
    : undefined;
  if (
    existingDomain &&
    (existingDomain.category !== 'context' || existingDomain.kind !== 'domain')
  )
    fail('entity.shape', `${implicitKey} 必须是领域上下文。`);
  plan.entities([
    ...(implicit && !existingDomain
      ? [
          {
            key: implicitKey,
            category: 'context' as const,
            kind: 'domain' as const,
            label: `${context.label}的基础资料`,
          },
        ]
      : []),
    ...input.domainParticipants.map((member) =>
      participantEntity(member.contextRef ?? implicitKey, member),
    ),
  ]);
  const rootsByDomain = Map.groupBy(
    input.domainParticipants.filter(
      (member) => member.kind === 'party' || !member.tracesTo.length,
    ),
    (member) => {
      const ref = member.contextRef ?? implicitKey;
      return implicit && !existingDomain && ref === implicitKey
        ? ref
        : resolveEntityInDraft(model, ref, 'domain').id;
    },
  );
  for (const [contextRef, members] of rootsByDomain) {
    const domain = findEntityByRef(model, contextRef);
    if (domain && domain.category !== 'context')
      fail('entity.shape', `${domain.key} 必须是领域上下文。`);
    plan.add(
      {
        op: 'replace_context_roots',
        contextRef,
        rootRefs: [...(domain?.rootRefs ?? []), ...members.map((m) => m.key)],
      },
      'domainParticipants',
    );
  }
  const roles = roleBatch(context.id, input.boundaryRoles);
  plan.entities(roles.entities);
  plan.relationships(roles.relationships);
  const placementOf = supportingPlacements(model, input, context.id);
  plan.entities(
    input.supportingEvidences.map((evidence) => ({
      key: evidence.key,
      name: evidence.name,
      label: evidence.label,
      category: 'evidence',
      ...placementOf(evidence),
      stage:
        evidence.stage ??
        (evidence.kind === 'fulfillment_request' ||
        evidence.kind === 'fulfillment_confirmation'
          ? 'fulfillment'
          : evidence.kind === 'other_evidence'
            ? undefined
            : evidence.kind),
      fulfillmentAction: evidence.fulfillmentAction,
      asyncAcceptance: evidence.asyncAcceptance,
      attributes: {
        upsert: evidenceAttributes(
          evidence.kind,
          evidence.attributes,
          evidence.deadlineMeaning,
        ),
      },
    })),
  );
  if (input.attributes?.length)
    plan.entities([
      { ref: anchor.id, attributes: { upsert: input.attributes } },
    ]);
  plan.relationships([
    ...referenceEdges(anchor.id, input.tracesTo),
    ...input.supportingEvidences.flatMap(({ key, tracesTo }) =>
      referenceEdges(key, tracesTo),
    ),
    ...participantEdges(input.domainParticipants),
  ]);
  if (
    input.supportingEvidences.length ||
    input.attributes?.length ||
    input.keyDataSources ||
    input.derivationRules.length
  )
    plan.add({
      op: 'trace_sources',
      anchorEvidenceRef: anchor.id,
      contextRef: context.id,
      supportingEvidences: input.supportingEvidences.map(
        ({
          key,
          anchorRef,
          sourceCardinality,
          targetCardinality,
          attributes,
          keyDataSources,
        }) => ({
          key,
          anchorRef,
          sourceCardinality,
          targetCardinality,
          attributes,
          keyDataSources,
        }),
      ),
      attributes: input.attributes,
      keyDataSources: input.keyDataSources,
      derivationRules: input.derivationRules,
    });
  input.completionRules.forEach(
    ({ requestRef, confirmationRef, ...completionRule }, i) =>
      plan.add(
        {
          op: 'complete_pair',
          requestRef,
          confirmationRef: confirmationRef ?? anchor.id,
          completionRule,
        },
        `completionRules.${i}`,
      ),
  );
}
