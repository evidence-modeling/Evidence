import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { answerMeaning, permitsRevision } from './discussionAnswer';
import {
  inspectModelHealth,
  coveredFulfillmentException,
  type ModelHealthIssue,
  selectDiscovery,
  uniqueMatch,
  type DiscoveryCandidate,
} from '@evidence/model-core';
import { primaryNodeIdOf } from '@evidence/model-session/view';
import type { WorkbenchBusinessQuestion } from '@evidence/desktop-feature-delivery';
import { toast } from '@evidence/desktop-ui-kit';
import {
  digestCanonicalJson,
  equalJsonData,
  ownerContextOf,
} from '@evidence/schema';
import type { TriageItem } from '@evidence/desktop-feature-story';
import type { ReviewDecision, WorkbenchTriage } from './useWorkbenchTriage';
import type { StoryLocation } from '@evidence/desktop-feature-story';
import {
  isQuestionInFlow,
  type DiscussionItem,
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
import type {
  DiscussionDecision,
  IntakeClue,
} from '@evidence/desktop-contracts/discussions';

type QuestionIdentity = Pick<WorkbenchBusinessQuestion, 'id' | 'fingerprint'>;
type NextTarget =
  | { kind: 'discussion'; item: DiscussionItem }
  | { kind: 'review'; item: TriageItem; decision: ReviewDecision };

export interface SavedIntakeAnswer {
  clue: IntakeClue;
  text: string;
  meaning?: DiscussionDecision['meaning'];
}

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
  triage,
  prepareIntake,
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
  triage: WorkbenchTriage;
  prepareIntake: (
    text: string,
    mode: 'R' | 'W',
    saved?: SavedIntakeAnswer,
  ) => Promise<
    { text: string; mode: 'R' | 'W'; context?: ReviewPromptRequest } | undefined
  >;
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
    item: WorkbenchBusinessQuestion;
    exception?: ModelHealthIssue['exception'];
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
    const { item } = receipt;
    if (
      item.source &&
      !health.analysisCurrent &&
      state.persistenceRevision === receipt.revision
    )
      return;
    setReceipt(undefined);
    const remaining = item.source
      ? []
      : inspectModelHealth(state.graph).issues.filter(
          (issue) => issue.targetNodeId === item.entityId && issue.exception,
        );
    if (
      state.persistenceRevision !== receipt.revision ||
      !state.graph.getEntity(item.entityId) ||
      !state.validation.valid
    )
      toast.info('修订已保存。请在交付前检查中核对模型变更。');
    else if (item.source) {
      const { source } = item;
      const [original] = item.steps;
      const flow = playback.localFlows.find(
        ({ flowId }) => flowId === original?.storyId,
      );
      const step = flow?.steps.find(
        ({ ref, objectRef: entityId }) =>
          ref === original?.stepRef && entityId === item.entityId,
      );
      if (
        !step ||
        health.findings.some(
          ({ story, entityId, gapKind }) =>
            story?.flowId === original?.storyId &&
            story?.stepRef === original?.stepRef &&
            story?.fieldName === source.field &&
            entityId === item.entityId &&
            gapKind === source.gapKind,
        ) ||
        (source.gapKind === 'rule_failure' &&
          (!source.field ||
            source.expected === undefined ||
            !equalJsonData(
              step.derivedAssertions?.[source.field],
              source.expected,
            ) ||
            !equalJsonData(step.values[source.field], source.expected))) ||
        (source.gapKind === 'missing_causal_dependency' &&
          (!step.basedOn.length ||
            step.basedOn.some(
              (ref) =>
                !flow?.steps.some((origin) => origin.ref === ref) &&
                !flow?.fixtures.some((origin) => origin.ref === ref),
            ))) ||
        (source.gapKind === 'unresolvable_derivation' &&
          (!source.field ||
            step.receiptFields?.[source.field]?.kind !== 'derivation')) ||
        (source.field &&
          (!state.graph.attribute(item.entityId, source.field) ||
            !Object.hasOwn(step.values, source.field))) ||
        (source.ruleId && !state.graph.getRule(source.ruleId))
      )
        toast.info('修订已保存。这一笔的原问题仍需核对。');
      else toast.success('修订已保存。已按原步骤和字段复检。');
    } else if (remaining.some(({ id }) => id === item.id))
      toast.info('修订已保存。复检后，这项异常仍需处理，请返回收件箱核对。');
    else if (
      receipt.exception &&
      coveredFulfillmentException(state.graph, item.entityId, receipt.exception)
    ) {
      if (remaining.length)
        toast.info(
          `修订已保存。原异常已有对应处置；本请求还有 ${remaining.length} 项异常需要核对。`,
        );
      else toast.success('修订已保存。原异常已有对应处置。');
    } else
      toast.info('修订已保存。尚不能确认原异常已有处置，请返回收件箱核对。');
  }, [
    receipt,
    state.persistenceId,
    state.persistenceRevision,
    state.graph,
    state.validation.valid,
    pendingPersistence,
    state.reloadError,
    health.analysisCurrent,
    health.findings,
    playback.localFlows,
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
    !discussionEntity || discussionEntity === discussionStep?.objectRef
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
  const candidates: DiscoveryCandidate<NextTarget>[] = [];
  if (!discussionBlocked && discussions.ready) {
    for (const item of discussions.pending) {
      if (item.kind === 'clue' && (item.unavailable || item.result)) continue;
      const locations =
        item.kind === 'derived'
          ? item.steps.map((step) => ({ ...step, field: item.source?.field }))
          : item.target.kind === 'call'
            ? [{ ...item.target, field: item.target.fieldKey }]
            : undefined;
      candidates.push({
        id: item.id,
        fingerprint: item.fingerprint,
        action: 'ask',
        impact: item.kind === 'derived' ? 'located' : 'explore',
        reason: item.kind === 'derived' ? item.question : item.impact,
        locations,
        contextRef: item.kind === 'derived' ? item.contextRef : undefined,
        subjectRefs:
          item.kind === 'derived'
            ? [item.entityId, ...item.relatedEntityIds]
            : item.target.kind === 'object'
              ? [item.target.id]
              : undefined,
        evidenceRefs:
          item.kind === 'derived'
            ? [item.entityId, ...item.relatedEntityIds]
            : [],
        target: { kind: 'discussion', item },
      });
    }
    for (const item of activeStory
      ? (triage.storyTriage ?? [])
      : triage.inbox) {
      if (item.processed) continue;
      const decision = triage.decisionFor(item);
      if (!decision) continue;
      candidates.push({
        id: item.id,
        fingerprint: digestCanonicalJson(decision),
        action: 'review',
        impact:
          decision.type === 'dispute_playback' || decision.impact === 'high'
            ? 'high'
            : decision.impact === 'medium'
              ? 'located'
              : 'explore',
        reason: item.title,
        locations: [
          {
            storyId: item.flowId,
            stepRef: item.stepKey,
            field:
              decision.type === 'dispute_playback'
                ? decision.fieldTarget?.fieldName
                : undefined,
          },
        ],
        evidenceRefs: [item.stepKey],
        handled: !triage.canReview(item, decision),
        target: { kind: 'review', item, decision },
      });
    }
  }
  const next = selectDiscovery(candidates, {
    location: flowId
      ? {
          storyId: flowId,
          stepRef: discussionFocus.stepRef,
          field: surfaces.sourceCursor?.fieldName,
        }
      : undefined,
    contextRef: discussionFocus.contextRef,
    subjectRef: discussionFocus.entityId,
  })?.target;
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
      focusedDiscussionStep?.objectRef === item.entityId &&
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
        if (step.objectRef === item.entityId) candidates.push(location);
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
    if (
      !item ||
      item.unavailable ||
      (item.kind === 'derived' && item.historical)
    )
      return false;
    if (item.kind === 'clue') {
      if (item.target.kind === 'call') {
        const location: StoryLocation = {
          flowId: item.target.storyId,
          stepKey: item.target.stepRef,
          fieldName: item.target.fieldKey,
          source: 'review',
        };
        if (
          !sources.open(
            location.flowId,
            undefined,
            location.stepKey,
            false,
            location.fieldName,
          ) &&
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
    if (
      location &&
      playback.locate({ ...location, fieldName: item.source?.field })
    ) {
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
  const discussionBoundary = JSON.stringify([
    state.persistenceId,
    state.persistenceRevision,
    flowId,
    discussionStep?.ref,
    discussionEntity,
    surfaces.sourceCursor,
    surfaces.canvasLens,
    followUpUnavailable,
  ]);
  const latest = useRef(discussionBoundary);
  const windowEpoch = useRef(0);
  useEffect(() => {
    const invalidate = () => {
      windowEpoch.current++;
    };
    window.addEventListener('blur', invalidate);
    return () => window.removeEventListener('blur', invalidate);
  }, []);
  useLayoutEffect(() => {
    latest.current = discussionBoundary;
    return () => {
      latest.current = '';
    };
  }, [discussionBoundary]);

  const canReviseQuestion = (item: DiscussionItem) => {
    if (item.kind === 'clue')
      return (
        !item.unavailable &&
        item.target.kind === 'project' &&
        !state.document.stories.length
      );
    if (item.unavailable || item.historical) return false;
    if (!item.source) return true;
    const [anchor] = item.steps;
    const step = playback.localFlows
      .find(({ flowId }) => flowId === anchor?.storyId)
      ?.steps.find(({ ref }) => ref === anchor?.stepRef);
    return (
      !!step &&
      (item.source.ruleId
        ? !!item.source.field &&
          state.graph.derivationRule(item.entityId, item.source.field)?.id ===
            item.source.ruleId
        : step.provenance === 'simulation' && !!item.source.field)
    );
  };
  const followUpBusinessQuestion = async (
    identity: QuestionIdentity,
    text: string,
    mode: 'R' | 'W',
    meaning?: DiscussionDecision['meaning'],
  ) => {
    if (followUpUnavailable || discussions.activeConflict) return false;
    const item = currentQuestion(identity);
    if (
      !item ||
      item.unavailable ||
      (item.kind === 'derived' && item.historical)
    )
      return false;
    const revision = state.persistenceRevision;
    const epoch = windowEpoch.current;
    const answer = text.trim();
    const revise = mode === 'W';
    const inferred = answerMeaning(answer);
    const answerKind = meaning ?? inferred;
    const isolated =
      item.kind === 'derived' && !!item.source && !item.source.ruleId;
    const stillBound = () =>
      latest.current === discussionBoundary &&
      windowEpoch.current === epoch &&
      state.session.revision() === revision;
    if (
      revise &&
      (!canReviseQuestion(item) ||
        !permitsRevision(inferred, isolated) ||
        !permitsRevision(meaning, isolated))
    )
      return false;
    if (item.kind === 'clue' && item.target.kind === 'project' && revise) {
      if (
        !(await discussions.answer(item, answer, meaning ?? inferred)) ||
        !stillBound()
      )
        return false;
      const request = await prepareIntake(item.quote, 'W', {
        clue: item,
        text: answer,
        meaning: meaning ?? inferred,
      });
      return (
        !!request?.context &&
        request.mode === 'W' &&
        stillBound() &&
        modeling.startReviewPrompt(request.text, request.mode, request.context)
      );
    }
    let target:
      | NonNullable<ReviewPromptRequest['review']>['target']
      | undefined;
    let selection: ReviewPromptRequest['selection'];
    if (item.kind === 'derived') {
      const location = questionLocation(item, true);
      selection = location && {
        flowId: location.flowId,
        stepRef: location.stepKey,
      };
      if (item.source) {
        if (!selection?.stepRef) return false;
        target = item.source.field
          ? {
              kind: 'field',
              entityId: item.entityId,
              fieldName: item.source.field,
              ...(revise &&
                item.source.ruleId && { engineering: 'edit_derivation' }),
            }
          : { kind: 'entity', id: item.entityId };
      } else {
        if (revise && item.steps.length && !selection) return false;
        target = { kind: 'gap', id: item.id, entityIds: [item.entityId] };
      }
    } else if (item.target.kind === 'call') {
      const { storyId, stepRef, fieldKey } = item.target;
      selection = { flowId: storyId, stepRef };
      const step = playback.localFlows
        .find(({ flowId }) => flowId === storyId)
        ?.steps.find(({ ref }) => ref === stepRef);
      if (fieldKey && step)
        target = {
          kind: 'field',
          entityId: step.objectRef,
          fieldName: fieldKey,
        };
    } else if (item.target.kind === 'object') {
      target = item.target.fieldKey
        ? {
            kind: 'field',
            entityId: item.target.id,
            fieldName: item.target.fieldKey,
          }
        : { kind: 'entity', id: item.target.id };
    }
    if (
      revise &&
      (!(await discussions.answer(item, answer, meaning ?? inferred)) ||
        !stillBound())
    )
      return false;
    const exception =
      revise && item.kind === 'derived' && !item.source
        ? inspectModelHealth(state.graph).issues.find(
            ({ id }) => id === item.id,
          )?.exception
        : undefined;
    const scope: ReviewPromptRequest = {
      label: `${revise ? '修订' : '核对'} · ${item.question}`,
      readOnly: true,
      ...(revise && selection && { requireCurrentSelection: true }),
      selection,
      review: target && { revision, target },
      onSaved:
        revise && item.kind === 'derived'
          ? (revision) => {
              setReceipt({
                handle: state.persistenceId,
                revision,
                item,
                exception,
              });
              void refreshProjection();
            }
          : undefined,
    };
    const instruction = !revise
      ? '只读核对下方业务问题和本次回答，不沿用前一轮口述。先用已提供的来源；它们足以说明已核对的内容和缺什么时，直接用 citation 回答。若仍需查，使用实际返回的 ref；用 sources 列出该对象已有字段，不能猜字段名或可用视图。有游标才逐页继续，不遍历整条故事。区分声明、计算输入、原件、模拟与口述。不确认口径，不追问（unresolved 留空）。'
      : item.kind === 'derived' && item.source
        ? item.source.ruleId
          ? '只修订指定派生规则。先核对影响到的故事和案例预期；不把仅这笔的例外传播到共享规则，不外推未提及的业务，不改历史凭证。'
          : '只调整当前实例的指定模拟字段。先核对依据和共享来源；不能隔离则停止，不改公共模板或真实凭证。'
        : '按下方做法修订指定请求的原异常。先读 eml/breach 并核对原截止、完成条件和已有规则。若已确认到期仍履行原请求、不启动其他处置，按指南为该请求登记独立的到期规则，而不是延长原期限、修改完成条件或添加处置凭证。只改本次明确要求的条件；不改其他请求或真实凭证。用 requireRehearsal:true 提交，遵守宿主审批并核对回放。依据不足时先问，不把回答当原件、批准或已解决。';
    const prompt = [
      instruction,
      `业务问题：${item.question}`,
      item.kind === 'clue' &&
        `保留的原话（未核对）：${JSON.stringify(item.quote)}`,
      answer &&
        `${revise ? '业务做法' : '我的回答（待核对）'}：${JSON.stringify(answer)}`,
      !revise &&
        answerKind &&
        {
          investigate: '尚无已核实的答案；不必重复询问。',
          undecided:
            '用户报告尚未决定；已查材料没有记载，不代表实际业务没有规定。',
          conflict: '逐方归属未核对的说法，不裁决，也不把它们当作原件。',
          instance:
            '只核对所选这一笔；用户报告的例外不能用于其他实例或共享规则。',
          proposal: '这是提出的做法，不是已经确认的约定。',
        }[answerKind],
    ]
      .filter(Boolean)
      .join('\n');
    return stillBound() && modeling.startReviewPrompt(prompt, mode, scope);
  };

  return {
    discussions,
    storyQuestionCount,
    discussionBlocked,
    followUpUnavailable,
    next,
    locateBusinessQuestion,
    followUpBusinessQuestion,
    canReviseQuestion,
    openBusinessQuestion: (identity: QuestionIdentity, answerId?: string) => {
      const item = currentQuestion(identity);
      if (!item || !discussions.start(item, answerId)) return false;
      if (item.kind === 'clue' || item.historical || item.unavailable)
        return true;
      const location = questionLocation(item, true);
      if (
        location &&
        !sources.open(
          location.flowId,
          undefined,
          location.stepKey,
          false,
          item.source?.field,
        )
      )
        playback.locate({ ...location, fieldName: item.source?.field });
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
