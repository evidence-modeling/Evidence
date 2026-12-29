import { useMemo } from 'react';
import { primaryNodeIdOf } from '@evidence/model-session/view';
import type { WorkbenchBusinessQuestion } from '@evidence/desktop-feature-delivery';
import { toast } from '@evidence/desktop-ui-kit';
import { canonicalStepRef, ownerContextOf } from '@evidence/schema';
import type { StoryLocation } from '@evidence/desktop-feature-story';
import {
  isQuestionInFlow,
  recommendBusinessQuestion,
  useBusinessDiscussions,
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
import type { ReviewPromptScope } from './reviewRouting';

type QuestionIdentity = Pick<WorkbenchBusinessQuestion, 'id' | 'fingerprint'>;

export function useWorkbenchDiscussions({
  surfaces,
  state,
  modeling,
  annotations,
  playback,
  canvas,
  checks,
  stage,
  health,
}: {
  surfaces: EditorSurfaces;
  state: EditorSessionState;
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
  const discussions = useBusinessDiscussions(
    health.businessQuestions,
    state.rootPath,
    state.document.manifest.id,
  );
  const discussionBlocked =
    modelActionsBlocked ||
    pendingPersistence ||
    !!externalConflict ||
    !!state.reloadError;
  const followUpUnavailable = modeling.composerDraft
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
            activeStory.steps.flatMap(({ storyId, stepId, origin }) =>
              activeStory.journey || origin === 'local'
                ? [canonicalStepRef(storyId, stepId)]
                : [],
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
              Number(isQuestionInFlow(item, flowId, discussionStorySteps)),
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
    occurrence: focusedDiscussionStep?.ref,
    entityId: discussionEntity ?? undefined,
    stepRef:
      focusedDiscussionStep &&
      canonicalStepRef(
        focusedDiscussionStep.storyId,
        focusedDiscussionStep.stepId,
      ),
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
  const recommendedDiscussion = recommendBusinessQuestion(
    discussions.pending,
    discussionFocus,
  );
  const nextStoryDiscussion =
    discussionBlocked || activeStory?.source !== 'authored'
      ? undefined
      : recommendBusinessQuestion(discussions.pending, {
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
    if (item.gap) {
      const { flowId, stepRef, fieldName } = item.gap;
      return { flowId, stepKey: stepRef, fieldName, source: 'review' };
    }
    if (!item.steps.length) return;
    const refs = new Set(item.steps.map(({ stepRef }) => stepRef));
    let fallback: StoryLocation | undefined;
    for (const flow of [activeStory, ...playback.localFlows]) {
      if (flow?.source !== 'authored') continue;
      for (const step of flow.steps) {
        if (
          (!flow.journey && step.origin !== 'local') ||
          !refs.has(canonicalStepRef(step.storyId, step.stepId))
        )
          continue;
        const location: StoryLocation = {
          flowId: flow.flowId,
          stepKey: step.ref,
          source: 'review',
        };
        if (step.entityId === item.entityId) return location;
        fallback ??= location;
      }
    }
    return ownOnly ? undefined : fallback;
  };
  const locateBusinessQuestion = (identity: QuestionIdentity) => {
    const item = currentQuestion(identity);
    if (!item) return false;
    const location = questionLocation(item);
    if (location && playback.locate(location)) {
      showLocatedStory();
      return true;
    }
    if (item.gap || !state.graph.getEntity(item.entityId)) return false;
    showLocatedStory();
    revealOnGraph(item.entityId);
    return true;
  };
  const followUpBusinessQuestion = async (
    identity: QuestionIdentity,
    text: string,
  ) => {
    if (followUpUnavailable) return false;
    const item = currentQuestion(identity);
    if (!item) return false;
    const location = questionLocation(item, true);
    const scope: ReviewPromptScope = {
      label: `核对业务问题 · ${item.title}`,
      selection: location && {
        flowId: location.flowId,
        stepRef: location.stepKey,
      },
      review: {
        revision: state.persistenceRevision,
        target: item.gap
          ? { kind: 'gap', id: item.gap.id, entityIds: [item.entityId] }
          : { kind: 'entity', id: item.entityId },
      },
    };
    const answer = text.trim();
    const started = await modeling.dispatchIntent(
      {
        focus: { kind: 'entities', nodeIds: [item.entityId] },
        readOnly: true,
        prompt: [
          '请只读核对以下业务问题。说明已有依据、仍缺少的事实和建议核对的下一步。不要修改模型、确认口径或将回答视为凭证。',
          `业务问题：${item.question}`,
          answer && `我的回答（待核对）：${answer}`,
        ]
          .filter(Boolean)
          .join('\n'),
      },
      '',
      scope,
    );
    if (!started) toast.info('当前无法发起核对，请稍后重试。');
    return started;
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
      return !!item && discussions.start(item, answerId);
    },
    recordBusinessAnswer: (identity: QuestionIdentity, text: string) => {
      const item = currentQuestion(identity);
      return !!item && discussions.answer(item, text);
    },
    deferBusinessQuestion: (identity: QuestionIdentity) => {
      const item = currentQuestion(identity);
      return !!item && discussions.postpone(item);
    },
  };
}

export type WorkbenchDiscussions = ReturnType<typeof useWorkbenchDiscussions>;
