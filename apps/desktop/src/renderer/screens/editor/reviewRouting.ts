import type { CanvasAiIntent } from '@evidence/desktop-contracts/canvas';
import { uniqueMatch, type StoryProjection } from '@evidence/model-core';
import type { StoryReviewFocus } from '@evidence/desktop-contracts/agentIpc';
import type {
  ModelingWorkbenchEvent,
  ModelingWorkbenchReview,
  ModelingWorkbenchSelection,
} from '@evidence/protocol/modeling';
import type { EditorSessionState } from '../../state/useEditorSession';

export type ReviewTarget = ModelingWorkbenchReview['target'];
export type GraphReviewTarget = Extract<
  ReviewTarget,
  { kind: 'entity' | 'relationship' }
>;
export type ReviewPromptScope = {
  review?: ModelingWorkbenchReview;
  selection?: ModelingWorkbenchSelection;
  label: string;
  batchId?: string;
  readOnly?: true;
  requireCurrentSelection?: true;
  sentenceDiscussion?: true;
  intakeContext?: string;
  comparisonStories?: readonly string[];
};
export type ReviewPromptRequest = ReviewPromptScope & {
  originalText?: string;
  onResult?: (committed: boolean) => void;
  onSaved?: (revision: number) => void;
  onCommitted?: (
    receipt: Extract<ModelingWorkbenchEvent, { kind: 'model.committed' }>,
  ) => void;
};

export function reviewScopeKey(
  context?: ReviewPromptScope,
): string | undefined {
  if (!context?.review) return;
  const { revision, target } = context.review;
  const { batchId, selection } = context;
  const identity =
    target.kind === 'assumption'
      ? [target.kind, target.id]
      : target.kind === 'comments' && batchId
        ? [target.kind, batchId]
        : target;
  return JSON.stringify([
    revision,
    selection?.flowId,
    selection?.stepRef,
    identity,
    context.readOnly ?? false,
  ]);
}

export const sameReviewSelection = (
  left?: ModelingWorkbenchSelection,
  right?: ModelingWorkbenchSelection,
) => left?.flowId === right?.flowId && left?.stepRef === right?.stepRef;

export function flowSelection(
  flows: EditorSessionState['flows'],
  flowId: string | null | undefined,
  sequence?: number | null,
): ModelingWorkbenchSelection | undefined {
  const flow = flows.find((candidate) => candidate.flowId === flowId);
  if (flow?.source !== 'authored') return;
  return {
    flowId: flow.flowId,
    stepRef: flow.steps.find((step) => step.sequence === sequence)?.ref,
  };
}

export function rehearsalReviewScope(
  flows: EditorSessionState['flows'],
  revision: number,
  projection: StoryProjection | undefined,
  flowId: string,
  sequence: number,
): ReviewPromptScope {
  const selection = flowSelection(flows, flowId, sequence);
  const slot =
    projection?.flowId === flowId &&
    projection.gapSlots.find(
      (gap) => gap.stepSequence === sequence && gap.category === 'example',
    );
  return {
    label: '模拟演练单据',
    selection,
    review:
      slot && selection?.stepRef
        ? {
            revision,
            target: {
              kind: 'gap',
              id: slot.slotId,
              entityIds: [slot.entityId],
            },
          }
        : undefined,
  };
}

export function graphReviewTarget(
  focus: CanvasAiIntent['focus'] | EditorSessionState['selection'],
): GraphReviewTarget | undefined {
  switch (focus.kind) {
    case 'entities':
      return focus.nodeIds.length === 1
        ? { kind: 'entity', id: focus.nodeIds[0]! }
        : undefined;
    case 'relationship':
      return { kind: 'relationship', id: focus.edgeId };
    default:
      return undefined;
  }
}

export function commentReviewScope(
  flows: EditorSessionState['flows'],
  revision: number,
  focus: StoryReviewFocus,
  items?: readonly { stepKey?: string }[],
): ReviewPromptScope | undefined {
  const flow = flows.find(({ flowId }) => flowId === focus.flowId);
  if (flow?.source !== 'authored' || !focus.comments.length) return;
  const comments: Extract<ReviewTarget, { kind: 'comments' }>['comments'] = [];
  for (const [index, item] of focus.comments.entries()) {
    const stepKey = items?.[index]?.stepKey;
    const step = uniqueMatch(
      flow.steps.filter(
        (step) =>
          (flow.composed || step.origin === 'local') &&
          step.storyId === item.storyId &&
          step.stepId === item.stepId &&
          step.entityId === item.workObjectRef &&
          (!stepKey || step.ref === stepKey),
      ),
    );
    if (!step) return;
    comments.push({
      storyId: item.storyId,
      stepId: item.stepId,
      stepRef: step.ref,
      fieldName: item.fieldName,
      comment: item.comment,
    });
  }
  const [first] = comments;
  return {
    label: `修改意见 · ${comments.length} 条`,
    selection: {
      flowId: flow.flowId,
      stepRef: comments.every(({ stepRef }) => stepRef === first!.stepRef)
        ? first!.stepRef
        : undefined,
    },
    review: { revision, target: { kind: 'comments', comments } },
  };
}
