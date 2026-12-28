import {
  indexStoryReview,
  projectDisputeEvidenceChain,
  type FlowStepTrace,
  type StoryIndex,
} from '@evidence/model-core';
import type {
  AuthoringPlan,
  ChangePlan,
  CommandOrigin,
} from '@evidence/model-core/change-plan';
import {
  canonicalStepRef,
  equalJsonData,
  type DisputePlayback,
  type DomainModelDocument,
} from '@evidence/schema';
import { equalExcept } from './reviewOccurrences.js';

export interface ReviewDisputeScope {
  flowId: string;
  stepRef: string;
  fieldTarget: NonNullable<DisputePlayback['fieldTarget']>;
  disputeId?: string;
}

type Proof = DisputePlayback['evidenceChain'][number];
const proofKey = ({ stepRef, proofField }: Proof) =>
  JSON.stringify([stepRef.storyId, stepRef.stepId, proofField]);

const outside = { status: 'outside_scope' } as const;
interface EvidenceUnavailable {
  status: 'evidence_unavailable';
  origin: CommandOrigin;
}

/** Only a sole EML Dispute can be promoted to an update of the host's exact record. */
export function prepareReviewDispute(
  index: StoryIndex,
  plan: AuthoringPlan,
  scope: ReviewDisputeScope,
):
  | typeof outside
  | EvidenceUnavailable
  | { status: 'challenge'; plan: AuthoringPlan }
  | { status: 'supplement'; plan: ChangePlan } {
  const [entry] = plan.commands;
  if (plan.commands.length !== 1 || entry?.command.op !== 'dispute')
    return outside;
  const { dispute } = entry.command;
  if (!equalJsonData(dispute.fieldTarget, scope.fieldTarget)) return outside;
  const { document } = index.graph;
  const previous =
    scope.disputeId &&
    document.disputes?.find(({ id }) => id === scope.disputeId);
  if (
    scope.disputeId &&
    (!previous ||
      previous.status !== 'gap_reported' ||
      previous.claim !== dispute.claim ||
      (previous.fieldTarget
        ? !equalJsonData(previous.fieldTarget, scope.fieldTarget)
        : !previous.evidenceChain.some(
            ({ stepRef, proofField }) =>
              equalJsonData(stepRef, scope.fieldTarget.targetStepRef) &&
              proofField === scope.fieldTarget.fieldName,
          )))
  )
    return outside;

  const flow = index.flows.find(
    ({ flowId, source }) => flowId === scope.flowId && source === 'authored',
  );
  if (!flow) return outside;
  const byStep = new Map<string, FlowStepTrace | null>();
  for (const step of flow.steps) {
    const ref = canonicalStepRef(step.storyId, step.stepId);
    byStep.set(ref, byStep.has(ref) ? null : step);
  }
  const review = indexStoryReview(document, index.graph);
  const occursAsAuthored = (step: FlowStepTrace, field: string) =>
    equalJsonData(
      field === 'asOf' ? step.asOf : step.values[field],
      review.sampleValue(step.storyId, step.stepId, field),
    ) && step.provenance === review.sampleProvenance(step.storyId, step.stepId);
  const { targetStepRef, fieldName } = scope.fieldTarget;
  const target = byStep.get(
    canonicalStepRef(targetStepRef.storyId, targetStepRef.stepId),
  );
  if (
    !target ||
    target.ref !== scope.stepRef ||
    !occursAsAuthored(target, fieldName)
  )
    return outside;

  const priorProofs = new Set<string>();
  const evidenceChain: Proof[] = [];
  if (previous) {
    const existing = projectDisputeEvidenceChain(review, previous);
    previous.evidenceChain.forEach((proof, index) => {
      priorProofs.add(proofKey(proof));
      if (existing[index]?.status === 'supported') evidenceChain.push(proof);
    });
  }
  const priorCount = evidenceChain.length;
  const seen = new Set<string>();
  for (const proof of dispute.evidenceChain) {
    const key = proofKey(proof);
    if (seen.has(key)) return outside;
    seen.add(key);
    if (priorProofs.has(key)) continue;
    const step = byStep.get(
      canonicalStepRef(proof.stepRef.storyId, proof.stepRef.stepId),
    );
    if (
      !step ||
      !occursAsAuthored(step, proof.proofField) ||
      (proof.proofField === 'asOf'
        ? step.asOf
        : step.values[proof.proofField]) === undefined
    )
      return { status: 'evidence_unavailable', origin: entry.origin };
    // The displayed source name comes from the receipt, not a model-proposed label.
    evidenceChain.push({ ...proof, evidenceLabel: step.entityLabel });
  }
  if (evidenceChain.length === priorCount)
    return { status: 'evidence_unavailable', origin: entry.origin };
  if (!previous)
    return {
      status: 'challenge',
      plan: {
        ...plan,
        commands: [
          {
            ...entry,
            command: { op: 'dispute', dispute: { ...dispute, evidenceChain } },
          },
        ],
      },
    };
  const updated: DisputePlayback = {
    ...previous,
    // Legacy records inherit the exact original anchor, not the new first proof.
    fieldTarget: scope.fieldTarget,
    status: 'pending_review',
    evidenceChain,
    verdict: dispute.verdict,
    ...(dispute.suggestedGapFix !== undefined && {
      suggestedGapFix: dispute.suggestedGapFix,
    }),
  };
  return {
    status: 'supplement',
    plan: {
      ...plan,
      commands: [
        {
          origin: entry.origin,
          command: { op: 'upsert_dispute_playbacks', disputes: [updated] },
        },
      ],
    },
  };
}

const disputesOnly = { disputes: true } as const;

/** Verify the prepared document, including any automatic maintenance side effects. */
export function matchesReviewDispute(
  before: DomainModelDocument,
  after: DomainModelDocument,
  { disputeId, fieldTarget }: ReviewDisputeScope,
): boolean {
  if (!equalExcept(before, after, disputesOnly)) return false;
  const original = before.disputes ?? [];
  const next = after.disputes ?? [];
  if (next.length !== original.length + (disputeId ? 0 : 1)) return false;
  for (let index = 0; index < original.length; index++) {
    const dispute = original[index]!;
    const proposed = next[index]!;
    if (dispute.id === disputeId) {
      if (
        proposed.id !== disputeId ||
        proposed.status !== 'pending_review' ||
        proposed.claim !== dispute.claim ||
        !equalJsonData(proposed.fieldTarget, fieldTarget)
      )
        return false;
    } else if (!equalJsonData(dispute, proposed)) return false;
  }
  if (disputeId) return true;
  const added = next.at(-1)!;
  return (
    added.status === 'pending_review' &&
    equalJsonData(added.fieldTarget, fieldTarget)
  );
}
