import type { McpPatchInput } from '@evidence/mcp';
import {
  createDomainGraph,
  indexStoryReview,
  projectDisputeEvidenceChain,
  projectModelStories,
} from '@evidence/model-core';
import {
  canonicalStepRef,
  equalJsonData,
  type DomainModelDocument,
} from '@evidence/schema';
import { validateReviewedDecisions, type ReviewWrite } from './reviewTurn.js';

type ReviewWriteRejection = { error: string; requiredAction?: string };
type DisputeWrite = Extract<
  McpPatchInput['command'],
  { operator: 'upsert_dispute_playbacks' }
>;

function reject(error: string, requiredAction?: string): ReviewWriteRejection {
  return { error, requiredAction };
}

export function prepareMcpReviewWrite(
  command: McpPatchInput['command'],
  review: ReviewWrite | undefined,
  document: DomainModelDocument | undefined,
): DisputeWrite | ReviewWriteRejection | undefined {
  if (review?.rejected) return reject('本轮审阅已失效，请重新核对。');
  if (review?.rewrite) {
    if (
      review.applied ||
      (command.operator !== 'mutate_rules' &&
        command.operator !== 'resolve_assumptions')
    )
      return reject('本轮只能保存已预览的规则和所选决议。');
    if (command.operator === 'mutate_rules') {
      const { upsert, removeIds } = command.input;
      const approved = review.rewrite.expressions;
      if (
        removeIds?.length ||
        !upsert?.length ||
        upsert.some(
          (entry) =>
            !('ruleId' in entry) ||
            !approved.has(entry.ruleId) ||
            !equalJsonData(entry.patch, {
              expression: approved.get(entry.ruleId),
            }),
        )
      )
        return reject('规则变更超出已确认的表达式范围。');
    }
    if (
      command.operator === 'resolve_assumptions' &&
      !equalJsonData(document?.rules, review.rewrite.document.rules)
    )
      return reject('请先完整保存已预览的规则变更。');
  }
  if (
    review?.request.kind === 'dispute' &&
    command.operator !== 'upsert_dispute_playbacks'
  )
    return reject('举证核对只能记录所选争议的来源。');
  if (
    command.operator === 'review_dispute' ||
    command.operator === 'rename_ubiquitous_term'
  )
    return reject('该操作由工作台执行。');
  if (
    review?.applied &&
    ['resolve_assumptions', 'spawn_variation_story'].includes(command.operator)
  )
    return reject('本轮已记录所选业务动作。');
  if (command.operator === 'resolve_assumptions') {
    const decision = review?.request;
    if (
      decision?.kind !== 'assumption' ||
      !['select_alternative', 'override'].includes(
        decision.resolution.action,
      ) ||
      !equalJsonData(command.input.resolutions, [decision.resolution])
    )
      return reject(
        '请先在审核台选择需要改写的业务口径。',
        '请用户在审核台选择业务口径。',
      );
  }
  if (command.operator === 'spawn_variation_story') {
    const decision = review?.request;
    if (
      decision?.kind !== 'variation' ||
      command.input.sourceStoryId !== decision.storyId ||
      command.input.variationKind !== decision.variationKind
    )
      return reject(
        '请先在审核台选择第二例子的变化点。',
        '请用户在审核台选择变化点。',
      );
  }
  if (
    command.operator === 'upsert_dispute_playbacks' &&
    review?.request.kind === 'dispute'
  ) {
    return prepareDisputeWrite(
      command,
      review.request,
      review.applied,
      document,
    );
  }
  return undefined;
}

function prepareDisputeWrite(
  command: DisputeWrite,
  decision: Extract<ReviewWrite['request'], { kind: 'dispute' }>,
  applied: boolean | undefined,
  before: DomainModelDocument | undefined,
): DisputeWrite | ReviewWriteRejection | undefined {
  const { disputeId, targetStepRef, fieldName } = decision;
  const [item] = command.input.disputes;
  if (applied || command.input.disputes.length !== 1 || !item || !before)
    return reject('本轮只核对所选争议。');
  const previous = before.disputes?.find(({ id }) => id === item.id);
  const graph = createDomainGraph(before);
  const index = indexStoryReview(before, graph);
  if (disputeId) {
    if (item.id !== disputeId || !previous)
      return reject('本轮只核对所选争议。');
    const { evidenceChain } = item;
    if (
      !equalJsonData(
        { ...previous, evidenceChain, status: item.status },
        item,
      ) ||
      !equalJsonData(
        previous.evidenceChain,
        evidenceChain.slice(0, previous.evidenceChain.length),
      )
    )
      return reject('补证必须保留原主张、原来源与引用值。');
    const allowedSteps = new Set([
      ...previous.evidenceChain.map(({ stepRef }) =>
        canonicalStepRef(stepRef.storyId, stepRef.stepId),
      ),
      ...(previous.fieldTarget
        ? [
            canonicalStepRef(
              previous.fieldTarget.targetStepRef.storyId,
              previous.fieldTarget.targetStepRef.stepId,
            ),
          ]
        : []),
    ]);
    const existing = new Set(
      previous.evidenceChain.map(({ stepRef, proofField }) =>
        JSON.stringify([stepRef.storyId, stepRef.stepId, proofField]),
      ),
    );
    for (const source of projectDisputeEvidenceChain(index, item).slice(
      previous.evidenceChain.length,
    )) {
      const { stepRef, proofField, proofValue, status } = source;
      const key = JSON.stringify([stepRef.storyId, stepRef.stepId, proofField]);
      if (
        !allowedSteps.has(canonicalStepRef(stepRef.storyId, stepRef.stepId)) ||
        existing.has(key) ||
        proofValue === undefined ||
        status !== 'supported'
      )
        return reject('新增举证须来自同一事项中可核对的真实凭证。');
      existing.add(key);
    }
  } else if (targetStepRef && fieldName) {
    if (
      previous ||
      (item.fieldTarget &&
        !equalJsonData(item.fieldTarget, { targetStepRef, fieldName })) ||
      !item.evidenceChain.every(
        ({ stepRef, proofField }) =>
          stepRef.storyId === targetStepRef.storyId &&
          stepRef.stepId === targetStepRef.stepId &&
          proofField === fieldName,
      ) ||
      item.evidenceChain.length !== 1 ||
      projectDisputeEvidenceChain(index, item).some(
        ({ status, proofValue }) =>
          proofValue !== undefined && status !== 'supported',
      )
    )
      return reject('新争议须指向尚未质询的真实字段及对应的证据。');
    return {
      operator: 'upsert_dispute_playbacks',
      input: {
        disputes: [{ ...item, fieldTarget: { targetStepRef, fieldName } }],
      },
    };
  } else {
    return reject('请选择要质询的步骤字段。');
  }
  return undefined;
}

export function validateMcpReviewedChanges(
  before: DomainModelDocument,
  after: DomainModelDocument,
  command: McpPatchInput['command'],
  review: ReviewWrite | undefined,
  confirmedChanges: string | undefined,
) {
  return validateReviewedDecisions(
    before,
    after,
    confirmedChanges,
    review?.rewrite,
    command.operator === 'resolve_assumptions' &&
      review?.request.kind === 'assumption'
      ? review.request.resolution.id
      : undefined,
  );
}

export function markMcpReviewApplied(
  review: ReviewWrite,
  command: McpPatchInput['command'],
  document: DomainModelDocument | undefined,
) {
  if (
    ['resolve_assumptions', 'spawn_variation_story'].includes(command.operator)
  )
    review.applied = true;
  if (
    review.request.kind === 'variation' &&
    command.operator === 'upsert_stories' &&
    command.input.journeys?.length
  ) {
    const decision = review.request;
    const comparison = document?.journeys.find(
      ({ id }) => id === decision.comparisonFlowId,
    );
    const comparedStories =
      comparison && document
        ? projectModelStories(document, {
            targetFlowId: comparison.id,
          }).flows[0]?.steps.map(({ storyId }) => storyId)
        : [decision.comparisonFlowId];
    if (
      decision.comparisonFlowId &&
      command.input.journeys.some((journey) => {
        if (journey.rootStoryId !== decision.storyId) return false;
        const providers =
          decision.variationKind === 'pre_contract'
            ? [
                ...(journey.prerequisites ?? []),
                ...(journey.prerequisiteBindings ?? []).map(
                  ({ providerStoryId }) => providerStoryId,
                ),
              ]
            : (journey.roleBindings ?? []).map(
                ({ providerStoryId }) => providerStoryId,
              );
        return providers.some(
          (id) =>
            id && id !== decision.storyId && comparedStories?.includes(id),
        );
      })
    )
      review.applied = true;
  }
  if (
    review.request.kind === 'dispute' &&
    command.operator === 'upsert_dispute_playbacks'
  )
    review.applied = true;
}
