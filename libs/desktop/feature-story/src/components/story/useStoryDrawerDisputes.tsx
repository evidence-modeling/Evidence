import { useState, type ComponentProps } from 'react';
import { storyProjectionStepKey, type StoryScene } from '@evidence/model-core';
import type { StoryPlaybackController } from '../../state/useStoryPlayback';
import { disputeStepIn } from '../../state/disputeStepIn';
import {
  DisputePlaybackPane,
  type ProjectedDispute,
} from './DisputePlaybackPane';

type Disputes = NonNullable<StoryPlaybackController['projection']>['disputes'];

type DisputeOptions = {
  scenes: readonly StoryScene[];
  flowId?: string;
  authored: boolean;
  disputes: Disputes;
  busy: boolean;
  onReviewRequest?: (
    request: {
      kind: 'dispute';
      targetStepRef: { storyId: string; stepId: string };
      fieldName: string;
    },
    scene: StoryScene,
  ) => void | Promise<boolean>;
  onReviewDispute?: (id: string, status: ProjectedDispute['status']) => void;
  onDiscussDispute?: (
    item: { id: string; title: string },
    scene: StoryScene,
  ) => void;
  onSupplementDispute?: (id: string, scene: StoryScene, facts: string) => void;
  onConfigureAi?: () => void;
  onDisputeSource?: (
    id: string,
    scene: StoryScene,
    source: { storyId: string; stepId: string; fieldName: string },
  ) => void;
  disputeFeedback?: ComponentProps<typeof DisputePlaybackPane>['feedback'];
  disputeDrafts?: ComponentProps<typeof DisputePlaybackPane>['drafts'];
  onOpenPrerequisite?: (storyId: string, stepId: string) => void;
  jumpToScene: (sequence: number) => void;
  onInteraction: () => void;
};

export function useStoryDrawerDisputes({
  scenes,
  flowId,
  authored,
  disputes,
  busy,
  onReviewRequest,
  onReviewDispute,
  onDiscussDispute,
  onSupplementDispute,
  onConfigureAi,
  onDisputeSource,
  disputeFeedback,
  disputeDrafts,
  onOpenPrerequisite,
  jumpToScene,
  onInteraction,
}: DisputeOptions) {
  const [challenge, setChallenge] = useState<{
    flowId: string;
    stepRef: string;
    fieldName: string;
    failed: boolean;
  }>();
  const disputesByStep = new Map<number, NonNullable<Disputes>[number][]>();
  for (const dispute of disputes ?? []) {
    const target = disputeStepIn(scenes, dispute);
    if (!target) continue;
    const items = disputesByStep.get(target.stepIndex) ?? [];
    items.push(dispute);
    disputesByStep.set(target.stepIndex, items);
  }
  const onDispute =
    onReviewRequest && !busy && authored && flowId
      ? async (scene: StoryScene, fieldName: string) => {
          const request = {
            flowId,
            stepRef: storyProjectionStepKey(scene),
            fieldName,
            failed: false,
          };
          setChallenge(request);
          let result: boolean | void;
          try {
            result = await onReviewRequest(
              {
                kind: 'dispute',
                targetStepRef: { storyId: scene.storyId, stepId: scene.stepId },
                fieldName,
              },
              scene,
            );
          } catch {
            result = false;
          }
          if (result !== undefined) {
            setChallenge((current) =>
              current === request
                ? result
                  ? undefined
                  : { ...request, failed: true }
                : current,
            );
          }
        }
      : undefined;
  const renderInlineDisputes = (item: StoryScene) => {
    const records = disputesByStep.get(item.stepIndex) ?? [];
    const pending =
      challenge?.flowId === flowId &&
      challenge?.stepRef === storyProjectionStepKey(item) &&
      !records.some(
        ({ fieldTarget }) => fieldTarget?.fieldName === challenge.fieldName,
      )
        ? challenge
        : undefined;
    return (
      (records.length > 0 || pending) && (
        <section
          aria-label="本步争议"
          className="rounded-lg border border-warning-border bg-warning-subtle/50 pt-2"
        >
          <h4 className="px-2 pb-1 text-xs font-semibold text-warning">
            争议举证
          </h4>
          {pending && (
            <p
              role={pending.failed ? 'alert' : 'status'}
              className="px-2 pb-2 text-xs text-muted-foreground"
            >
              {pending.failed
                ? '未能生成质询，可从字段菜单重试。'
                : '正在核对所选字段的举证。'}
            </p>
          )}
          <DisputePlaybackPane
            disputes={records}
            disabled={busy}
            onReview={onReviewDispute}
            onConfigureAi={onConfigureAi}
            onDiscuss={
              onDiscussDispute &&
              ((dispute) => {
                onInteraction();
                onDiscussDispute(dispute, item);
              })
            }
            onSupplement={
              onSupplementDispute &&
              ((id, facts) => onSupplementDispute(id, item, facts))
            }
            feedback={disputeFeedback}
            drafts={disputeDrafts}
            onJump={(id, source) => {
              if (onDisputeSource) {
                onDisputeSource(id, item, source);
                return;
              }
              const { storyId, stepId } = source;
              const target = scenes.find(
                (item) => item.storyId === storyId && item.stepId === stepId,
              );
              if (target) jumpToScene(target.stepIndex);
              else onOpenPrerequisite?.(storyId, stepId);
            }}
          />
        </section>
      )
    );
  };
  return { disputesByStep, onDispute, renderInlineDisputes };
}
