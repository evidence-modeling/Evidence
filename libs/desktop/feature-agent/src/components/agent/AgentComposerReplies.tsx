import { useCallback, useMemo, type ReactNode } from 'react';
import { Button } from '@evidence/desktop-ui-kit';
import type { ThreadMessageLike } from '@evidence/desktop-ui-chat';
import {
  guidedConfirmationText,
  type GuidedProposal,
} from '../../state/guidedProposal';
import type { AgentThreadOptions } from '../../state/useAgentThreadAdapter';
import type { ComponentProps } from 'react';
import type { AgentComposer } from './AgentComposer';
import {
  projectModelingProgress,
  type ModelingProgress,
} from '../../state/modelingProgress';
import type { EvidenceAgentThreadProps } from './EvidenceAgentThread';
import { InlinePatchCard, type InlinePatchCardProps } from './InlinePatchCard';
import {
  ModelingProgressView,
  type ModelingContext,
} from './ModelingProgressView';

export interface GuidedComposerActions {
  onConfirm: (prompt: string) => void;
  onDecline: (messageId: string) => void;

  proposal?: GuidedProposal;
}

// Completed turns keep their message identity while the active turn streams.
// Re-evaluate all receipts only when the document revision changes.
function useProgressByReply(
  agent: Pick<AgentThreadOptions['agent'], 'messages' | 'focusByMessageId'>,
  context?: ModelingContext,
) {
  const { revision, resolveLabel } = context ?? {};
  const project = useMemo(() => {
    if (revision === undefined) return;
    const cache = new WeakMap<
      ThreadMessageLike,
      ModelingProgress | undefined
    >();
    return (message: ThreadMessageLike) => {
      if (!cache.has(message))
        cache.set(
          message,
          projectModelingProgress(message, revision, resolveLabel),
        );
      return cache.get(message);
    };
  }, [revision, resolveLabel]);
  const { messages, focusByMessageId } = agent;
  return useMemo(() => {
    const progress = new Map<string, ModelingProgress>();
    if (!project) return progress;
    for (const message of messages) {
      if (!message.id || message.role !== 'assistant') continue;
      const focus = focusByMessageId.get(message.id + ':user');
      if (
        message.metadata?.custom?.readOnlyContextId !== undefined ||
        (focus?.kind === 'canvas' &&
          (focus.reviewDiscussion ||
            focus.reviewRequest ||
            focus.reviewExecution ||
            focus.storyQuestion))
      )
        continue;
      const result = project(message);
      if (result) progress.set(message.id, result);
    }
    return progress;
  }, [messages, focusByMessageId, project]);
}

function GuidedProposalFooter({
  reference,

  proposal,
  disabled,
  onConfirm,
  onDecline,
}: {
  reference?: ReactNode;
  proposal: GuidedProposal;
  disabled: boolean;
  onConfirm: () => void;
  onDecline: () => void;
}) {
  return (
    <div className="mt-2 flex min-w-0 flex-col gap-2 rounded-lg border border-border bg-surface p-3 text-xs wrap-anywhere">
      <p className="font-medium text-warning">需要确认 · 尚未修改</p>
      <ul className="list-disc space-y-1 ps-4 text-sm marker:text-primary">
        {proposal.changes.map((change, index) => (
          <li key={index} className="whitespace-pre-wrap">
            {change}
          </li>
        ))}
      </ul>
      <p className="whitespace-pre-wrap text-muted-foreground">
        <span className="font-medium">影响范围：</span>
        {proposal.impact}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {reference}
        <Button type="button" size="xs" disabled={disabled} onClick={onConfirm}>
          确认并更新
        </Button>
        <Button
          type="button"
          size="xs"
          variant="outline"
          disabled={disabled}
          onClick={onDecline}
        >
          保留原约定
        </Button>
      </div>
    </div>
  );
}

export function useAgentComposerReplies({
  agent,
  checkpoints,
  receiptDetails,
  modelingContext,
  error,
  glossaryMode,
  modelActionsBlocked,
  onOpenStory,
  guided,
  proposalDisabled,
  canConfirmProposal,
  focusComposer,
  previewHandlers,
  onSelectFocus,
  renderFooter,
}: Pick<EvidenceAgentThreadProps, 'previewHandlers' | 'onSelectFocus'> & {
  agent: Pick<
    AgentThreadOptions['agent'],
    'messages' | 'focusByMessageId' | 'running'
  >;
  checkpoints: ComponentProps<typeof AgentComposer>['checkpoints'];
  receiptDetails?: InlinePatchCardProps['receipt'];
  modelingContext?: ModelingContext;
  error: string | null;
  glossaryMode: boolean;
  modelActionsBlocked: boolean;
  onOpenStory: (flowId: string) => void;
  guided?: GuidedComposerActions;
  proposalDisabled: boolean;
  canConfirmProposal: () => boolean;
  focusComposer: () => void;
  renderFooter?: EvidenceAgentThreadProps['renderAssistantMessageFooter'];
}) {
  const patch = checkpoints.latest;
  const ownedPatch = useMemo(
    () =>
      patch &&
      agent.messages.some(
        (message) =>
          message.id === patch.turnId && message.role === 'assistant',
      ),
    [agent.messages, patch],
  );
  const receipt = patch && !glossaryMode && (
    <div className="my-1 rounded-lg border border-border bg-background px-3 py-2">
      <InlinePatchCard
        checkpoint={patch}
        receipt={receiptDetails}
        history={checkpoints.history}
        busy={modelActionsBlocked}
        canRevert={checkpoints.canRevert}
        onOpenStory={onOpenStory}
        onRevert={checkpoints.revert}
        onRestore={checkpoints.restore}
      />
    </div>
  );
  const latestResponse = agent.messages.findLast(
    ({ role }) => role === 'assistant',
  );
  const status = latestResponse?.status;
  const progressByReply = useProgressByReply(agent, modelingContext);
  const latestProgress = latestResponse?.id
    ? progressByReply.get(latestResponse.id)
    : undefined;
  const activity = agent.running
    ? (latestProgress?.activity ?? '正在等待 AI 回复…')
    : latestProgress?.summary;
  const compactToolGroup = useCallback(
    (messageId: string, count: number) =>
      progressByReply.has(messageId)
        ? '技术详情 · ' + count + ' 次工具调用'
        : undefined,
    [progressByReply],
  );
  const submissionError =
    status?.type === 'incomplete' &&
    status.reason === 'error' &&
    status.error === error
      ? null
      : error;
  const renderAssistantMessageFooter = (id: string) => {
    const progress = progressByReply.get(id);
    const proposal = guided?.proposal;
    const reference =
      proposal?.messageId === id
        ? agent.focusByMessageId.get(id + ':user')
        : undefined;
    return (
      <>
        {progress && modelingContext && (
          <ModelingProgressView
            hasReceipt={patch?.turnId === id && !!receiptDetails}
            progress={progress}
            context={modelingContext}
          />
        )}
        {patch?.turnId === id && receipt}
        {guided &&
          proposal?.messageId === id &&
          agent.messages.at(-1)?.id === id &&
          status?.type === 'complete' && (
            <GuidedProposalFooter
              proposal={proposal}
              reference={
                onSelectFocus &&
                (reference?.kind === 'entities' ||
                  reference?.kind === 'relationship') && (
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    {...previewHandlers?.(reference)}
                    onClick={() => onSelectFocus?.(reference)}
                  >
                    在图中查看依据
                  </Button>
                )
              }
              onDecline={() => {
                guided.onDecline(id);
                focusComposer();
              }}
              disabled={proposalDisabled}
              onConfirm={() => {
                if (!canConfirmProposal()) return;
                focusComposer();
                guided.onConfirm(guidedConfirmationText(proposal));
              }}
            />
          )}
        {renderFooter?.(id)}
      </>
    );
  };
  return {
    patch,
    ownedPatch,
    receipt,
    activity,
    latestProgress,
    compactToolGroup,
    submissionError,
    renderAssistantMessageFooter,
  };
}
