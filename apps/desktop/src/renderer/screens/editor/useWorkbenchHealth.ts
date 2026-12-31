import {
  deriveWorkbenchBusinessQuestions,
  useDeliveryFindings,
} from '@evidence/desktop-feature-delivery';
import { useMemo, useState } from 'react';
import { useBusinessDiscussions } from './useBusinessDiscussions';
import type { EditorSurfaces } from './useEditorSurfaces';
import type { EditorSessionState } from '../../state/useEditorSession';
import type { EditorModeling } from './useEditorModeling';
import type { WorkbenchDelivery } from './useWorkbenchDelivery';
import type { EditorPlayback } from './useEditorPlayback';
import type { WorkbenchChecks } from './useWorkbenchChecks';
import type { SourceStories } from './useSourceStories';

const running = { kind: 'running' } as const;

export function useWorkbenchHealth({
  sources,
  surfaces,
  state,
  modeling,
  hub,
  playback,
  checks,
}: {
  sources: SourceStories;
  surfaces: EditorSurfaces;
  state: EditorSessionState;
  modeling: EditorModeling;
  hub: WorkbenchDelivery;
  playback: EditorPlayback;
  checks: WorkbenchChecks;
}) {
  const { closeDelivery, showReview } = surfaces;
  const { delivery, currentAnalysis } = hub;
  const {
    sensors,
    diagnosticsComplete,
    regeneration,
    artifacts,
    externalConflict,
  } = checks;
  const deliverySync = regeneration?.pending
    ? running
    : (artifacts?.delivery ?? currentAnalysis?.savedDelivery);
  const acceptance = regeneration?.pending ? running : artifacts?.acceptance;
  // An applied projection can still be queued or fail to save. Until the
  // runtime acknowledges persistence keep the last checked inbox intact.
  const [saved, setSaved] = useState({
    handle: state.persistenceId,
    graph: state.graph,
  });
  const savedGraph =
    saved.handle !== state.persistenceId ||
    (!checks.pendingPersistence && !state.reloadError)
      ? state.graph
      : saved.graph;
  if (savedGraph !== saved.graph || saved.handle !== state.persistenceId)
    setSaved({ handle: state.persistenceId, graph: savedGraph });
  const businessQuestions = useMemo(
    () => deriveWorkbenchBusinessQuestions(savedGraph),
    [savedGraph],
  );
  const discussions = useBusinessDiscussions(
    businessQuestions,
    state.rootPath,
    state.document.manifest.id,
  );
  const generateScenario = (storyId: string | null) => {
    const story =
      storyId && !sources.generated.has(storyId) && sources.byId.get(storyId);
    const prompt = story
      ? `请根据故事「${story.title}」（故事 ID ${story.id}）核对异常处置和负向边界。业务违约请续写完整补偿流程；纯技术拒收由验收层派生，规则门槛反例请引用故事步骤，不要把反例写成故事步骤。`
      : '请根据当前模型的核心合同与履约对，核对端到端主流程所需的当事人、请求、确认与因果步骤。为已确认的业务流程起草故事，按发生顺序分幕，写清每一步的操作、凭证和验收条件，以便生成 HTTP / Bruno 验收用例。';
    closeDelivery();
    showReview();
    void modeling.dispatchIntent({
      focus: { kind: 'canvas' },
      prompt,
      sketch: false,
    });
  };

  const {
    findings: checksFound,
    findingsByStep,
    blockers,
    routeLabels,
    storyProgress,
  } = useDeliveryFindings({
    graph: state.graph,
    validation: state.validation,
    analysis: currentAnalysis,
    sensorIssues: sensors.issues,
    sync: deliverySync,
    acceptance,
    flows: playback.localFlows,
  });

  const findings = useMemo(() => {
    if (!discussions.history.size) return checksFound;
    const activeIds = new Set(businessQuestions.map(({ id }) => id));
    return checksFound.map((finding) => {
      const { id, story, gapKind } = finding;
      if (activeIds.has(id)) return finding;
      const previousId =
        gapKind && story?.stepRef
          ? JSON.stringify([
              'step-gap',
              story.flowId,
              story.stepRef,
              gapKind,
              story.fieldName,
            ])
          : id;
      const previous = discussions.history.get(previousId);
      if (!previous) return finding;
      return {
        ...finding,
        priorDiscussion:
          previous.decision === 'later'
            ? '此前已暂缓讨论，检查结果仍以当前模型为准。'
            : `历史回答（未核对）：${previous.text}`,
      };
    });
  }, [checksFound, discussions.history, businessQuestions]);
  const checking = sensors.loading || delivery.loading;
  const checkError =
    sensors.error ??
    (sensors.report?.unavailableSensors.length
      ? '部分检查未能完成，请重新检查。'
      : null);
  const modelChecked = diagnosticsComplete && sensors.report?.passed === true;
  const checkCurrent =
    modelChecked &&
    deliverySync?.kind !== 'running' &&
    acceptance?.kind !== 'running';
  let receiptCheckStatus = '待检查';
  if (!externalConflict && state.runtimeConnected) {
    if (sensors.loading) receiptCheckStatus = '检查中…';
    else if (sensors.error !== null) receiptCheckStatus = '检查失败';
    else if (sensors.report) {
      const blockingChecks =
        sensors.issues?.reduce(
          (count, issue) => count + Number(issue.severity === 'block'),
          0,
        ) ?? sensors.report.blockCount;
      if (blockingChecks > 0) receiptCheckStatus = `${blockingChecks} 项阻塞`;
      else if (!sensors.report.passed) receiptCheckStatus = '发现阻塞';
      else if (diagnosticsComplete) receiptCheckStatus = '未发现阻塞';
      else receiptCheckStatus = '检查未完成';
    }
  }
  const checkAgain = () => {
    if (!state.runtimeConnected || externalConflict) return;
    // After confirmation the new revision may already be projecting. Both
    // query clients coalesce in-flight requests for that revision.
    void sensors.refresh();
    delivery.refresh?.();
  };

  return {
    deliverySync,
    acceptance,
    businessQuestions,
    discussions,
    generateScenario,
    findings,
    findingsByStep,
    blockers,
    routeLabels,
    storyProgress,
    checking,
    checkError,
    checkCurrent,
    modelChecked,
    receiptCheckStatus,
    checkAgain,
  };
}

export type WorkbenchHealth = ReturnType<typeof useWorkbenchHealth>;
