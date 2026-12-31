import { useEffect, useMemo, useState } from 'react';
import { inspectModelHealth, uniqueMatch } from '@evidence/model-core';
import { primaryNodeIdOf } from '@evidence/model-session/view';
import type { WorkbenchBusinessQuestion } from '@evidence/desktop-feature-delivery';
import { toast } from '@evidence/desktop-ui-kit';
import { ownerContextOf } from '@evidence/schema';
import type { StoryLocation } from '@evidence/desktop-feature-story';
import {
  isQuestionInFlow,
  recommendBusinessQuestion,
} from './useBusinessDiscussions';
import type { EditorSurfaces } from './useEditorSurfaces';
import type { EditorSessionState } from '../../state/useEditorSession';
import type { EditorModeling } from './useEditorModeling';
import type { WorkbenchReading } from './useWorkbenchReading';
import type { EditorPlayback } from './useEditorPlayback';
import type { WorkbenchCanvas } from './useWorkbenchCanvas';
import type { WorkbenchChecks } from './useWorkbenchChecks';
import type { WorkbenchStage } from './useWorkbenchStage';
import type { WorkbenchHealth } from './useWorkbenchHealth';
import type { ReviewPromptRequest } from './reviewRouting';
import type { SourceStories } from './useSourceStories';
import type { DiscussionDecision } from '@evidence/desktop-contracts/discussions';

type QuestionIdentity = Pick<WorkbenchBusinessQuestion, 'id' | 'fingerprint'>;

export function useWorkbenchDiscussions({
  surfaces,
  sources,
  state,
  refreshProjection,
  modeling,
  annotations,
  playback,
  canvas,
  checks,
  stage,
  health,
}: {
  surfaces: EditorSurfaces;
  sources: SourceStories;
  state: EditorSessionState;
  refreshProjection: () => Promise<void>;
  modeling: EditorModeling;
  annotations: WorkbenchReading;
  playback: EditorPlayback;
  canvas: WorkbenchCanvas;
  checks: WorkbenchChecks;
  stage: WorkbenchStage;
  health: WorkbenchHealth;
}) {
  const { modelActionsBlocked } = modeling;
  const { showLocatedStory } = annotations;
  const { revealOnGraph } = canvas;
  const { pendingPersistence, externalConflict } = checks;
  const { domain, activeStory } = stage;
  const { discussions } = health;
  const [receipt, setReceipt] = useState<{
    handle: string;
    revision: number;
    entityId: string;
    id: string;
  }>();
  useEffect(() => {
    if (
      !receipt ||
      receipt.handle !== state.persistenceId ||
      pendingPersistence ||
      state.reloadError ||
      state.persistenceRevision < receipt.revision
    )
      return;
    setReceipt(undefined);
    const remaining = inspectModelHealth(state.graph).issues.filter(
      (issue) => issue.targetNodeId === receipt.entityId && issue.exception,
    );
    if (
      state.persistenceRevision !== receipt.revision ||
      !state.graph.getEntity(receipt.entityId) ||
      !state.validation.valid
    )
      toast.info('修订已保存。请在交付前检查中核对模型变更。');
    else if (remaining.some(({ id }) => id === receipt.id))
      toast.info('修订已保存。复检后，这项异常仍需处理，请返回收件箱核对。');
    else if (remaining.length)
      toast.info(
        `修订已保存。复检后，这项请求还有 ${remaining.length} 项异常需要核对。`,
      );
    else toast.success('修订已保存。复检未发现这项请求有未处理的异常。');
  }, [
    receipt,
    state.persistenceId,
    state.persistenceRevision,
    state.graph,
    state.validation.valid,
    pendingPersistence,
    state.reloadError,
  ]);
  const discussionBlocked =
    modelActionsBlocked ||
    pendingPersistence ||
    !!externalConflict ||
    !!state.reloadError;
  const followUpUnavailable =
    modeling.composerDraft || modeling.draftOffer
      ? '请先处理 AI 指令中的草稿。'
      : !state.runtimeConnected || modeling.ai?.aiConfigured === false
        ? '连接运行时并配置 AI 后可发起核对。'
        : discussionBlocked
          ? '模型正在更新，请稍后核对。'
          : undefined;
  const discussionStep = activeStory?.steps.find(
    ({ sequence }) => sequence === surfaces.activeFlowStep,
  );
  const discussionStorySteps = useMemo(
    () =>
      activeStory?.source === 'authored'
        ? new Set(
            activeStory.steps.flatMap(({ ref, origin }) =>
              activeStory.composed || origin === 'local' ? [ref] : [],
            ),
          )
        : undefined,
    [activeStory],
  );
  const flowId = activeStory?.flowId;
  const storyQuestionCount = useMemo(
    () =>
      flowId && discussionStorySteps
        ? health.businessQuestions.reduce(
            (count, item) =>
              count +
              Number(isQuestionInFlow(item, discussionStorySteps, flowId)),
            0,
          )
        : 0,
    [health.businessQuestions, flowId, discussionStorySteps],
  );
  const discussionEntity = primaryNodeIdOf(state.selection);
  const focusedDiscussionStep =
    !discussionEntity || discussionEntity === discussionStep?.entityId
      ? discussionStep
      : undefined;
  const discussionFocus = {
    flowId: activeStory?.flowId,
    entityId: discussionEntity ?? undefined,
    stepRef: focusedDiscussionStep?.ref,
    storySteps: discussionStorySteps,
    contextRef:
      domain?.contextRef ??
      surfaces.selectedScope ??
      ownerContextOf(
        discussionEntity ? state.graph.getEntity(discussionEntity) : undefined,
      ) ??
      discussionStep?.contextRef ??
      activeStory?.primaryContextRef,
  };
  const derivedPending = discussions.pending.filter(
    (item) => item.kind === 'derived',
  );
  const recommendedDiscussion = recommendBusinessQuestion(
    derivedPending,
    discussionFocus,
  );
  const nextStoryDiscussion =
    discussionBlocked || activeStory?.source !== 'authored'
      ? undefined
      : recommendBusinessQuestion(derivedPending, {
          ...discussionFocus,
          storyOnly: true,
        });
  const currentQuestion = (identity: QuestionIdentity) => {
    if (
      discussionBlocked ||
      state.session.revision() !== state.persistenceRevision
    ) {
      toast.info('模型正在更新，请重新核对业务问题。');
      return;
    }
    const item = discussions.findCurrent(identity);
    if (!item) toast.info('业务问题已变化，请重新选择。');
    return item;
  };
  const questionLocation = (
    item: WorkbenchBusinessQuestion,
    ownOnly = false,
  ): StoryLocation | undefined => {
    if (!item.steps.length) return;
    const refs = new Set(
      item.steps.map(({ storyId, stepRef }) => storyId + '/' + stepRef),
    );
    if (
      activeStory?.source === 'authored' &&
      focusedDiscussionStep?.entityId === item.entityId &&
      discussionFocus.stepRef &&
      refs.has(activeStory.flowId + '/' + discussionFocus.stepRef)
    )
      return {
        flowId: activeStory.flowId,
        stepKey: focusedDiscussionStep.ref,
        source: 'review',
      };
    const candidates: StoryLocation[] = [];
    const fallback: StoryLocation[] = [];
    for (const flow of playback.localFlows) {
      if (flow?.source !== 'authored') continue;
      for (const step of flow.steps) {
        if (
          (!flow.composed && step.origin !== 'local') ||
          !refs.has(flow.flowId + '/' + step.ref)
        )
          continue;
        const location: StoryLocation = {
          flowId: flow.flowId,
          stepKey: step.ref,
          source: 'review',
        };
        if (step.entityId === item.entityId) candidates.push(location);
        else if (!ownOnly) fallback.push(location);
      }
    }
    const locations = candidates.length ? candidates : fallback;
    return (
      uniqueMatch(
        locations.filter(({ flowId }) => flowId === activeStory?.flowId),
      ) ?? uniqueMatch(locations)
    );
  };
  const locateBusinessQuestion = (
    identity: QuestionIdentity,
    onLocated?: (location?: StoryLocation) => void,
  ) => {
    const item = currentQuestion(identity);
    if (!item) return false;
    if (item.kind === 'clue') {
      if (item.unavailable) return false;
      if (item.target.kind === 'call') {
        const location: StoryLocation = {
          flowId: item.target.storyId,
          stepKey: item.target.stepRef,
          source: 'review',
        };
        if (
          !sources.open(location.flowId, undefined, location.stepKey) &&
          !playback.locate(location)
        )
          return false;
        onLocated?.(location);
      } else if (item.target.kind === 'object') {
        showLocatedStory();
        revealOnGraph(item.target.id);
        onLocated?.();
      } else return false;
      return true;
    }
    const location = questionLocation(item);
    if (location && playback.locate(location)) {
      showLocatedStory();
      onLocated?.(location);
      return true;
    }
    if (!state.graph.getEntity(item.entityId)) return false;
    showLocatedStory();
    revealOnGraph(item.entityId);
    onLocated?.();
    return true;
  };
  const followUpBusinessQuestion = async (
    identity: QuestionIdentity,
    text: string,
    mode: 'R' | 'W',
  ) => {
    if (followUpUnavailable || discussions.activeConflict) return false;
    const item = currentQuestion(identity);
    if (!item || item.kind !== 'derived') return false;
    const revision = state.persistenceRevision;
    const answer = text.trim();
    const revise = mode === 'W';
    if (
      revise &&
      (!(await discussions.answer(item, answer)) ||
        state.session.revision() !== revision)
    )
      return false;
    const location = questionLocation(item, true);
    const { entityId, id } = item;
    const scope: ReviewPromptRequest = {
      label: `${revise ? '修订' : '核对'} · ${item.question}`,
      readOnly: true,
      selection: location && {
        flowId: location.flowId,
        stepRef: location.stepKey,
      },
      review: {
        revision: state.persistenceRevision,
        target: { kind: 'gap', id, entityIds: [entityId] },
      },
      onSaved: revise
        ? async (revision) => {
            await refreshProjection();
            setReceipt({ handle: state.persistenceId, revision, entityId, id });
          }
        : undefined,
    };
    const prompt = [
      revise
        ? '请按下方业务做法修订本次审阅的请求和异常条件。先读 eml/breach，核对所属合同、触发规则和影响，实际修改需要的期限、判定、处置和相关模拟故事，不改其他请求或真实凭证。用 requireRehearsal:true 提交，遵守宿主审批，核对正常和异常回放。依据不足时先问，不把回答当原件、批准或已解决。'
        : '请只读核对以下业务问题。说明已有依据、仍缺少的事实和建议核对的下一步。不要修改模型、确认口径或将回答视为凭证。',
      `业务问题：${item.question}`,
      answer &&
        `${revise ? '业务做法' : '我的回答（待核对）'}：${JSON.stringify(answer)}`,
    ]
      .filter(Boolean)
      .join('\n');
    return modeling.startReviewPrompt(prompt, mode, scope);
  };

  return {
    discussions,
    storyQuestionCount,
    discussionBlocked,
    followUpUnavailable,
    recommendedDiscussion,
    nextStoryDiscussion,
    locateBusinessQuestion,
    followUpBusinessQuestion,
    openBusinessQuestion: (identity: QuestionIdentity, answerId?: string) => {
      const item = currentQuestion(identity);
      if (!item || !discussions.start(item, answerId)) return false;
      if (item.kind === 'clue') return true;
      const location = questionLocation(item, true);
      if (
        location &&
        !sources.open(location.flowId, undefined, location.stepKey)
      )
        playback.locate(location);
      return true;
    },
    recordBusinessAnswer: async (
      identity: QuestionIdentity,
      text: string,
      meaning?: DiscussionDecision['meaning'],
    ) => {
      const item = currentQuestion(identity);
      return !!item && discussions.answer(item, text, meaning);
    },
    deferBusinessQuestion: async (identity: QuestionIdentity) => {
      const item = currentQuestion(identity);
      return !!item && discussions.postpone(item);
    },
  };
}

export type WorkbenchDiscussions = ReturnType<typeof useWorkbenchDiscussions>;
