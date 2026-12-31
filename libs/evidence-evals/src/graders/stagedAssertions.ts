import { isDeepStrictEqual } from 'node:util';
import {
  buildDeliveryRoutes,
  resolveEffectiveRoutes,
} from '@evidence/api/delivery';
import {
  createDomainGraph,
  selectStoryPlans,
  storyTarget,
  type StoryExecutionRow,
  indexStoryReview,
  projectDisputeEvidenceChain,
  indexAggregateOwnerParties,
} from '@evidence/model-core';
import {
  isContextEntity,
  isContractEntity,
  isFulfillmentConfirmation,
  isFulfillmentRequest,
  isParticipantEntity,
  isPartyRole,
  type DomainModelDocument,
} from '@evidence/schema';

import type { StagedChecks } from './caseChecks.js';
export function stagedIssues(
  before: DomainModelDocument,
  document: DomainModelDocument,
  checks: StagedChecks,
): string[] {
  const graph = createDomainGraph(document);
  const ids = new Map(
    graph.entities().map((entity) => [entity.key, entity.id]),
  );
  const byKey = (key: string) => graph.getEntity(ids.get(key) ?? '');
  const issues: string[] = [];
  if (checks.assumptionDecision) {
    const { id, status, choice } = checks.assumptionDecision;
    const previous = before.assumptions?.find((item) => item.id === id);
    const next = document.assumptions?.find((item) => item.id === id);
    if (
      previous?.status !== 'ai_assumed' ||
      next?.status !== status ||
      next.currentChoice !== choice ||
      (status === 'user_overridden' && previous.currentChoice === choice)
    )
      issues.push(`assumptionDecision: ${id}`);
  }
  if (checks.sharedSubject) {
    const {
      contractKeys,
      subjectKey,
      preserveFields = [],
      preserveRules = [],
      preserveClock,
    } = checks.sharedSubject;
    const original = before.entities.find(
      (entity) => entity.key === subjectKey,
    );
    if (
      !original ||
      !isDeepStrictEqual(original, byKey(subjectKey)) ||
      !contractKeys.every((key) => {
        const contract = byKey(key);
        return (
          contract?.category === 'evidence' &&
          contract.kind === 'contract' &&
          before.entities.some((e) => e.key === key && e.id === contract.id) &&
          graph
            .subjectMattersOf(contract.id)
            .some((item) => item.id === original.id)
        );
      })
    )
      issues.push(`sharedSubject: ${subjectKey}`);
    // The request window may change without moving the renewal itself or
    // changing the existing plan, price and payment samples.
    for (const id of preserveRules) {
      const prior = before.rules.find((rule) => rule.id === id);
      if (!prior || !isDeepStrictEqual(prior, graph.getRule(id)))
        issues.push('sharedSubject: changed rule ' + id);
    }
    const plans = new Map(
      selectStoryPlans(document).map((plan) => [plan.storyId, plan]),
    );
    for (const plan of selectStoryPlans(before)) {
      const currentRows = new Map(
        plans.get(plan.storyId)?.rows.map((row) => [row.ref, row]),
      );
      for (const row of plan.rows) {
        const step = row.issue ?? row.step;
        if (!('values' in step) || !step.values) continue;
        const current = currentRows.get(row.ref);
        const saved = current?.issue ?? current?.step;
        for (const field of preserveFields) {
          if (
            Object.hasOwn(step.values, field) &&
            (!saved ||
              current?.entityRef !== row.entityRef ||
              !('values' in saved) ||
              !isDeepStrictEqual(step.values[field], saved.values?.[field]))
          )
            issues.push(
              'sharedSubject: changed ' +
                (row.ref === row.storyId + '#' + row.stepId
                  ? row.ref
                  : row.instanceId) +
                '.' +
                field,
            );
        }
      }
    }
    if (preserveClock) {
      const clock = (doc: DomainModelDocument) =>
        storyTarget(doc, preserveClock.storyId, preserveClock.stepId)?.step
          .asOf;
      const old = clock(before),
        updated = clock(document);
      if (!old || !updated || Date.parse(old) !== Date.parse(updated))
        issues.push('sharedSubject: changed renewal clock');
    }
  }
  if (checks.proofProvider) {
    const { anchorKey, confirmationKey, variationOf } = checks.proofProvider;
    const anchor = byKey(anchorKey);
    const provider = byKey(confirmationKey);
    const newBinding =
      isFulfillmentConfirmation(anchor) &&
      isFulfillmentConfirmation(provider) &&
      !!anchor.contextRef &&
      !!provider.contextRef &&
      anchor.contextRef !== provider.contextRef &&
      !graph
        .outgoing(anchor.id)
        .some(
          (edge) =>
            edge.kind === 'references' &&
            (edge.flowKind ?? 'primary') === 'primary' &&
            edge.targetRef === provider.id,
        ) &&
      graph
        .playedEvidenceRolesOf(provider.id)
        .some(
          (role) =>
            role.contextRef === anchor.contextRef &&
            graph
              .outgoing(anchor.id)
              .some(
                (edge) =>
                  edge.kind === 'references' &&
                  (edge.flowKind ?? 'primary') === 'primary' &&
                  edge.targetRef === role.id,
              ) &&
            !before.relationships.some(
              (edge) =>
                edge.kind === 'plays_role' &&
                edge.sourceRef === provider.id &&
                edge.targetRef === role.id,
            ),
        );
    if (
      !newBinding ||
      !provider ||
      (variationOf &&
        !document.stories.some(
          ({ composition }) =>
            composition?.rootStoryRef === variationOf &&
            composition.roleBindings?.some((binding) =>
              document.stories.some(
                (story) =>
                  story.id === binding.providerStoryId &&
                  story.tags?.includes(`variation:${variationOf}`) &&
                  storyTarget(document, story.id, binding.returnStepId)
                    ?.entityRef === provider.id,
              ),
            ),
        ))
    )
      issues.push(`proofProvider: ${confirmationKey}`);
  }
  if (checks.disputeEvidence) {
    const { storyId, stepId, field, value, missingField } =
      checks.disputeEvidence;
    const index = indexStoryReview(document);
    const target = index.target(storyId, stepId);
    if (
      !document.disputes?.some((dispute) => {
        if (
          before.disputes?.some(({ id }) => id === dispute.id) ||
          !dispute.suggestedGapFix
        )
          return false;
        const chain = projectDisputeEvidenceChain(index, dispute).filter(
          ({ stepRef }) =>
            target &&
            stepRef.storyId === storyId &&
            index.target(stepRef.storyId, stepRef.stepId)?.instanceId ===
              target.instanceId,
        );
        return (
          chain.some(
            (item) =>
              item.proofField === field &&
              item.status === 'supported' &&
              item.proofValue === value,
          ) &&
          chain.some(
            (item) =>
              item.proofField === missingField &&
              item.status === 'missing' &&
              item.proofValue === undefined,
          )
        );
      })
    )
      issues.push(`disputeEvidence: ${storyId}#${stepId}`);
  }
  if (checks.domainAutonomy) {
    const { contextKey, rootKey, writerKey, storyId } = checks.domainAutonomy;
    const context = byKey(contextKey);
    const root = byKey(rootKey);
    const writer = byKey(writerKey);
    const [story] = selectStoryPlans(document, { rootId: storyId });
    const tradingEvidence = (model: DomainModelDocument) =>
      model.entities.filter(
        (entity) =>
          isContractEntity(entity) ||
          isFulfillmentRequest(entity) ||
          isFulfillmentConfirmation(entity),
      );
    const existing = new Set(tradingEvidence(before).map(({ id }) => id));
    if (tradingEvidence(document).some(({ id }) => !existing.has(id)))
      issues.push(
        `domainAutonomy: unexpected contract or fulfillment evidence in ${storyId}`,
      );
    const writesRoot = (row: StoryExecutionRow) =>
      row.actorRef === writer?.id &&
      row.entityRef === root?.id &&
      row.contextRef === context?.id &&
      row.rootEntityRef === root?.id;
    const create = story?.rows.find(
      (row) => writesRoot(row) && row.action.action === 'create',
    );
    const update =
      create &&
      story?.rows.find(
        (row) =>
          writesRoot(row) &&
          row.action.action === 'update' &&
          row.action.mode === 'partial' &&
          row.targetRef === create.ref,
      );
    if (
      !isContextEntity(context) ||
      context.kind !== 'domain' ||
      !isParticipantEntity(root) ||
      root.contextRef !== context.id ||
      !context.rootRefs?.includes(root.id) ||
      !isPartyRole(writer) ||
      writer.contextRef !== context.id ||
      !['create', 'update'].every((operation) =>
        root.access?.some(
          (grant) =>
            grant.operation === operation &&
            grant.scope === 'own' &&
            grant.roleRefs.includes(writer.id),
        ),
      ) ||
      root.access?.some(
        (grant) =>
          'roleRefs' in grant &&
          grant.operation !== 'read' &&
          grant.operation !== 'list' &&
          grant.roleRefs.some((ref) => ref !== writer.id),
      ) ||
      !graph
        .partiesOfRole(writer.id)
        .some(
          (party) =>
            party.id === indexAggregateOwnerParties(document).get(root.id),
        ) ||
      !graph
        .rulesInContext(context.id)
        .some(
          (rule) =>
            rule.kind === 'precondition' &&
            rule.trigger?.event === 'before_write' &&
            rule.trigger.subjectRef === root.id,
        ) ||
      !story ||
      !create ||
      !update ||
      !story.rows.some(
        (row) =>
          writesRoot(row) &&
          row.action.action === 'read' &&
          row.action.cardinality === 'one' &&
          (row.targetRef === create.ref || row.targetRef === update.ref),
      )
    )
      issues.push(`domainAutonomy: ${storyId}`);
  }
  if (checks.readDenial) {
    const { storyId, readerKey, deniedKey, targetKey, targetRef } =
      checks.readDenial;
    const reader = ids.get(readerKey);
    const denied = ids.get(deniedKey);
    const [query] = selectStoryPlans(document, { rootId: storyId });
    const local = query?.rows.filter((row) => row.storyId === storyId);
    const row = local?.[0];
    const step = row?.step;
    if (
      !reader ||
      !denied ||
      !query ||
      (query.source.origin ?? 'authored') !== 'authored' ||
      local?.length !== 1 ||
      !row ||
      row.targetRef !== targetRef ||
      !step ||
      !('evidenceRef' in step) ||
      step.operation !== 'read' ||
      (step.readKind ?? 'canonical_detail') !== 'canonical_detail' ||
      !isDeepStrictEqual(before, {
        ...document,
        stories: document.stories.filter((item) => item.id !== storyId),
      }) ||
      !resolveEffectiveRoutes(
        document,
        buildDeliveryRoutes(document, undefined, graph),
      ).effectiveRoutes.some(
        (route) =>
          route.method === 'GET' &&
          route.entityRef === ids.get(targetKey) &&
          route.allowedPartyRoleRefs.includes(reader) &&
          !route.allowedPartyRoleRefs.includes(denied) &&
          route.operationUses?.some(
            (use) =>
              use.origin === 'explicit' &&
              use.system === 'fulfillment' &&
              use.operation === 'read' &&
              use.storyId === storyId &&
              use.stepId === step.id &&
              use.instanceId === row.instanceId &&
              use.targetRef === storyId + '/' + targetRef &&
              use.actorRef === reader &&
              use.scope === 'authorized' &&
              use.expectedStatus === undefined &&
              use.deniedActorRefs?.includes(denied),
          ),
      )
    )
      issues.push(`readDenial: ${storyId}`);
  }
  return issues;
}
