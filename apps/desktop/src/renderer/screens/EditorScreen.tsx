import type { GlossaryOrigin } from './editor/useToolReturn';
import { remoteProjection } from '../state/remoteProjection';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { EditorSnapshot } from '@evidence/model-session/view';
import type { ClueTarget } from '@evidence/desktop-contracts/discussions';
import { discoveryClueFingerprint } from './editor/discoveryClue';
import type {
  EvidenceProjectSummary,
  IntakeAction,
} from '@evidence/desktop-contracts/projects';
import { WorkbenchSaveStatus } from '../components/WorkbenchSaveStatus';
import { CommandPalette } from '../components/command/CommandPalette';
import {
  useStoryComparisonRetention,
  useStoryQueryScope,
  useStoryReviewComments,
  type StorySentenceFocus,
} from '@evidence/desktop-feature-story';
import { Button, Toaster, toast } from '@evidence/desktop-ui-kit';
import { useAiConfiguration } from '../state/AiConfiguration';
import { useEditorSession } from '../state/useEditorSession';
import { WorkbenchTopBar } from './editor/WorkbenchTopBar';
import { StoryFirstStage } from './editor/StoryFirstStage';
import { useSourceStories } from './editor/useSourceStories';
import { EditorAiComposer } from './editor/EditorAiComposer';
import { useEditorReview } from './editor/useEditorReview';
import { WorkbenchSplitter } from './editor/WorkbenchSplitters';
import { ProjectLoader } from './editor/ProjectLoader';
import { useEditorSurfaces } from './editor/useEditorSurfaces';
import {
  useEditorModeling,
  type RequestModelingPrompt,
} from './editor/useEditorModeling';
import { useEditorPlayback } from './editor/useEditorPlayback';
import { useFirstDraftStory } from './editor/useFirstDraftStory';
import { useWorkspaceCommands } from './editor/useWorkspaceCommands';
import { WorkbenchShortcutHelp } from './editor/WorkbenchShortcutHelp';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useWorkbenchReading } from './editor/useWorkbenchReading';
import { useWorkbenchTriage } from './editor/useWorkbenchTriage';
import { useReviewNavigation } from './editor/useReviewNavigation';
import { useWorkbenchCanvas } from './editor/useWorkbenchCanvas';
import { useWorkbenchChecks } from './editor/useWorkbenchChecks';
import { useWorkbenchStage } from './editor/useWorkbenchStage';
import {
  useWorkbenchDiscussions,
  type SavedIntakeAnswer,
} from './editor/useWorkbenchDiscussions';
import { useWorkbenchChain } from './editor/useWorkbenchChain';
import { useWorkbenchHealth } from './editor/useWorkbenchHealth';
import { useWorkbenchSearch } from './editor/useWorkbenchSearch';
import { useWorkbenchOverlay } from './editor/useWorkbenchOverlay';
import { useWorkbenchHandoff } from './editor/useWorkbenchHandoff';
import { useWorkbenchComparison } from './editor/useWorkbenchComparison';
import { useWorkbenchStep } from './editor/useWorkbenchStep';
import { useWorkbenchStoryActions } from './editor/useWorkbenchStoryActions';
import { buildWorkbenchMenu } from './editor/buildWorkbenchMenu';
import { useWorkbenchReturn } from './editor/useWorkbenchReturn';
import { createWorkbenchRepairs } from './editor/createWorkbenchRepairs';
import { useWorkbenchDelivery } from './editor/useWorkbenchDelivery';
import { EditorNavigator } from './editor/EditorNavigator';
import { EditorStoryOverlays } from './editor/EditorStoryOverlays';
import { EditorReadingStage } from './editor/EditorReadingStage';
import { EditorNextQuestion } from './editor/EditorNextQuestion';
import { EditorCompanion } from './editor/EditorCompanion';
import { intakeClue, intakePermission } from '../../businessIntake';
import type { IntakeClue } from '@evidence/desktop-contracts/discussions';
import type { ReviewPromptRequest } from './editor/reviewRouting';
import { EditorChainDrawer } from './editor/EditorChainDrawer';
import { EditorDelivery } from './editor/EditorDelivery';
import { EditorGlossary } from './editor/EditorGlossary';
import { EditorReviewDialogs } from './editor/EditorReviewDialogs';

export const EditorScreen = ({ rootPath }: { rootPath: string }) => {
  const [queryClient] = useState(() => new QueryClient());
  return (
    <QueryClientProvider client={queryClient}>
      <ProjectLoader key={rootPath} rootPath={rootPath}>
        {({
          project,
          snapshot,
          persistenceId,
          initialPrompt,
          intakeAction,
        }) => (
          <EditorWorkspace
            project={project}
            snapshot={snapshot}
            persistenceId={persistenceId}
            initialPrompt={initialPrompt}
            intakeAction={intakeAction}
          />
        )}
      </ProjectLoader>
    </QueryClientProvider>
  );
};

interface EditorWorkspaceProps {
  project: EvidenceProjectSummary;
  persistenceId: string;
  snapshot: EditorSnapshot;
  initialPrompt?: string;
  intakeAction?: IntakeAction;
}

const EditorWorkspace = ({
  project,
  snapshot,
  persistenceId,
  initialPrompt,
  intakeAction,
}: EditorWorkspaceProps) => {
  const [projection] = useState(() => {
    return remoteProjection(
      persistenceId,
      snapshot,
      window.evidenceAPI.projects,
    );
  });
  const ai = useAiConfiguration();
  const setSettingsWorkspace = ai?.setWorkspace;
  useLayoutEffect(() => {
    setSettingsWorkspace?.({ rootPath: project.rootPath, name: project.name });
    return () => setSettingsWorkspace?.(null);
  }, [setSettingsWorkspace, project.rootPath, project.name]);
  const surfaces = useEditorSurfaces(projection, window.evidenceAPI.settings);
  const {
    selectedFlowId,
    closeDelivery,
    showDelivery,
    workspaceRef,
    layout,
    tool,
  } = surfaces;
  const session = useEditorSession(
    project,
    projection,
    surfaces.collapsedContextIds,
  );
  const { state, flush, reloadFromDisk } = session;
  const [sourceFilter, setSourceFilter] = useState<{
    flowId: string;
    revision: number;
    refs: ReadonlySet<string>;
  }>();
  const sources = useSourceStories(state, surfaces, sourceFilter);
  const source = sources.current;
  const storyHandle =
    state.runtimeConnected && state.persistence.kind !== 'conflict'
      ? state.persistenceId
      : undefined;
  useStoryQueryScope(storyHandle, project.rootPath, state.persistenceRevision);
  const reviewComments = useStoryReviewComments(state.persistenceId);
  const sendRef = useRef<RequestModelingPrompt | null>(null);
  const requestModelingPrompt = useCallback<RequestModelingPrompt>(
    (text, mode, context) => sendRef.current?.(text, mode, context) ?? false,
    [],
  );
  const modeling = useEditorModeling(
    state,
    surfaces,
    reviewComments,
    requestModelingPrompt,
    sources.selection,
    sources.field?.name,
  );
  const { modelActionsBlocked } = modeling;
  const [conversationFocused, setConversationFocused] = useState(false);
  if (!modeling.threadOpen && conversationFocused)
    setConversationFocused(false);
  const review = useEditorReview(state, surfaces, modeling);
  const annotations = useWorkbenchReading({ surfaces });
  let comparisonReturn:
    | Extract<GlossaryOrigin, { kind: 'comparison' }>
    | undefined;
  for (let visit = tool.visit; visit; visit = visit.previous) {
    const { target } = visit;
    if (target.kind === 'glossary' && target.origin.kind === 'comparison') {
      comparisonReturn = target.origin;
      break;
    }
  }
  useStoryComparisonRetention(
    storyHandle,
    state.rootPath,
    state.persistenceRevision,
    comparisonReturn?.stage.baseStoryId,
    comparisonReturn?.state?.variantStoryId ??
      comparisonReturn?.stage.variantStoryId,
  );
  const triage = useWorkbenchTriage({ surfaces, state, review });
  const hub = useWorkbenchDelivery({
    projection,
    ai,
    surfaces,
    state,
    modeling,
  });
  const playback = useEditorPlayback(
    state,
    surfaces,
    sources,
    triage.contextKinds,
    triage.terminalWorkObjectRefs,
    !storyHandle
      ? { kind: 'unknown' }
      : hub.delivery.error !== null
        ? {
            kind: 'error',
            message: hub.delivery.error,
            retry: hub.delivery.refresh,
          }
        : hub.delivery.loading
          ? { kind: 'pending' }
          : hub.currentAnalysis?.storyAnalysis
            ? { kind: 'ready', flows: hub.currentAnalysis.storyAnalysis }
            : { kind: 'unknown' },
  );
  const { story } = playback;
  const graphReading =
    !sources.empty &&
    (!source ||
      (source.id === selectedFlowId &&
        (!sources.focused ||
          (!!sources.executionRef &&
            sources.executionRef === story.step?.ref))));
  const reviews = useReviewNavigation({
    surfaces,
    state,
    modeling,
    review,
    annotations,
    triage,
    playback,
  });
  const canvas = useWorkbenchCanvas({
    sources,
    projection,
    surfaces,
    state,
    modeling,
    annotations,
    playback,
  });
  const checks = useWorkbenchChecks({
    ai,
    surfaces,
    state,
    modeling,
    hub,
    canvas,
  });
  const modelingConnected =
    state.runtimeConnected && !checks.externalConflict && !state.reloadError;
  const [sourceText, setSourceText] = useState('');
  const stage = useWorkbenchStage({
    surfaces,
    state,
    storyHandle,
    playback,
    sources,
  });
  const debug = useWorkbenchChain({
    surfaces,
    state,
    modeling,
    stage,
    hub,
    playback,
    canvas,
    checks,
  });
  const health = useWorkbenchHealth({
    sources,
    surfaces,
    state,
    modeling,
    hub,
    playback,
    checks,
  });
  const { discussions } = health;
  const clue = discussions.selectedClue;
  const firstDraftClues = useRef(new Map<string, string>());
  const [association, setAssociation] = useState<{
    id: string;
    storyId: string;
    checkpointId: string;
    revision: number;
  }>();
  const associate = async (pending: NonNullable<typeof association>) => {
    if (
      await discussions.associate(pending.id, {
        storyId: pending.storyId,
        checkpointId: pending.checkpointId,
        revision: pending.revision,
      })
    )
      setAssociation(undefined);
    else setAssociation(pending);
  };
  const matchingSource = async (text: string) => {
    const stored = await window.evidenceAPI.projects.readSource(state.rootPath);
    return stored.text.trim() === text.trim() ? stored.provenance : undefined;
  };
  const retainSource = async (text: string) => {
    try {
      const provenance = await matchingSource(text);
      return await discussions.retain(
        intakeClue(text, provenance?.origin, provenance?.material),
      );
    } catch {
      toast.error('无法读取本机原文，输入仍保留。请重试。');
      return undefined;
    }
  };
  const sourceProvenance = (
    source?: Pick<IntakeClue, 'origin' | 'material'>,
  ) => {
    const parts: string[] = [];
    if (source?.origin === 'example') parts.push('这是示例，不是经历或原件。');
    if (source?.material)
      parts.push(`资料名称（不是原件依据）：${source.material.name}`);
    return parts;
  };
  const prepareIntake = async (
    text: string,
    requested: 'R' | 'W',
    saved?: SavedIntakeAnswer,
    keepSource = requested === 'W',
  ): Promise<
    { text: string; mode: 'R' | 'W'; context?: ReviewPromptRequest } | undefined
  > => {
    if (!text.trim() && !clue) {
      toast.info('请先写下原话或添加资料。');
      return;
    }
    const input = text.trim();
    const selected =
      saved?.clue ??
      (clue && (!input || clue.quote.trim() === input)
        ? clue
        : keepSource
          ? await retainSource(text)
          : undefined);
    if (!selected) {
      if (keepSource || !input) return;
      try {
        const source = await matchingSource(text);
        const intakeContext = sourceProvenance(source).join('\n\n');
        return {
          text: input,
          mode: 'R',
          ...(intakeContext && {
            context: { label: '先讨论', originalText: input, intakeContext },
          }),
        };
      } catch {
        toast.error('无法读取本机原文，输入仍保留。请重试。');
        return;
      }
    }
    const history = discussions.decisionsFor(selected.id);
    const answers = history.filter(({ text }) => text !== undefined);
    const latestAnswer = answers.at(-1);
    if (
      saved &&
      (latestAnswer?.fingerprint !== selected.fingerprint ||
        latestAnswer.text !== saved.text ||
        latestAnswer.meaning !== saved.meaning)
    )
      answers.push({
        id: selected.id,
        fingerprint: selected.fingerprint,
        decision: 'answered',
        text: saved.text,
        meaning: saved.meaning,
      });
    const current = history.findLast(
      ({ fingerprint }) => fingerprint === selected.fingerprint,
    );
    const mode = intakePermission(
      input || selected.quote,
      requested,
      answers.some(({ meaning }) => !meaning || meaning === 'proposal'),
    );
    const excerpts = answers.map(({ text, meaning }) =>
      JSON.stringify({ text, meaning }),
    );
    if (excerpts.join('\n').length > 14_000) {
      toast.error(
        '本机回答过长，未发送。请选取必要的原话和依据后从输入框发送。',
      );
      return;
    }
    const originalText = input || selected.quote;
    const question = selected.followUp ?? selected.question;
    const detail = [
      ...sourceProvenance(selected),
      excerpts.length > 0 &&
        `用户保留的回答（未核对）：\n${excerpts.join('\n')}`,
      mode === 'R' &&
        (current?.meaning === 'investigate' || current?.decision === 'later'
          ? '不要再次追问该问题；只简短提示可核对的材料，不编造事实。'
          : `只讨论，不修改模型。若需要追问，只问这一件：` + question),
      mode === 'W' &&
        '请求起草首稿。保留原文的否定和例外；区分原话、口述、尚未决定和模拟。没有依据的口径留作问题，不填任意比例；演练标记 simulation。补录历史必须核对原件和真实时点。',
    ].filter(Boolean);
    return {
      text: originalText,
      mode,
      context: {
        label: mode === 'W' ? '生成第一版故事' : '先讨论',
        originalText,
        intakeContext: detail.join('\n\n'),
        onCommitted:
          mode === 'W'
            ? (receipt) => {
                firstDraftClues.current.set(receipt.checkpoint.id, selected.id);
              }
            : undefined,
      },
    };
  };
  const onModelCommitted = useFirstDraftStory({
    enabled:
      snapshot.document.stories.length === 0 &&
      (project.draft === true || !!clue),
    issuance: sources.issuance,
    initialRevision: snapshot.revision,
    initialHandle: persistenceId,
    handle: state.persistenceId,
    connected: modelingConnected,
    canOpenStory:
      surfaces.stageView.kind === 'story' &&
      !surfaces.sourceCursor &&
      !surfaces.glossaryOpen &&
      !surfaces.deliveryOpen,
    snapshot: projection.state(),
    flows: playback.localFlows,
    contextKinds: triage.contextKinds,
    onVerified: (receipt, storyId) => {
      const id = firstDraftClues.current.get(receipt.checkpoint.id);
      firstDraftClues.current.delete(receipt.checkpoint.id);
      if (id)
        void associate({
          id,
          storyId,
          checkpointId: receipt.checkpoint.id,
          revision: receipt.base.revision,
        });
    },
    locate: (location) =>
      playback.localFlows.some(
        (flow) => flow.flowId === location.flowId && flow.source === 'authored',
      )
        ? playback.locate(location)
        : sources.open(location.flowId, undefined, location.stepKey) ||
          sources.open(location.flowId),
  });
  const inquiries = useWorkbenchDiscussions({
    surfaces,
    sources,
    state,
    refreshProjection: session.refreshProjection,
    modeling,
    annotations,
    playback,
    canvas,
    checks,
    stage,
    health,
    triage,
    prepareIntake,
  });
  const search = useWorkbenchSearch({
    sources,
    clearSourceFilter: () => setSourceFilter(undefined),
    surfaces,
    state,
    hub,
    annotations,
    triage,
    playback,
    canvas,
    stage,
    debug,
    health,
  });
  const overlay = useWorkbenchOverlay({ surfaces, annotations });
  const glossaryNav = useWorkbenchHandoff({
    surfaces,
    state,
    modeling,
    hub,
    playback,
    canvas,
    checks,
    stage,
    debug,
  });
  const comparisonNav = useWorkbenchComparison({
    sources,
    surfaces,
    state,
    playback,
    checks,
    stage,
    overlay,
    glossaryNav,
  });
  const stepInfo = useWorkbenchStep({
    surfaces,
    hub,
    playback,
    canvas,
    checks,
    stage,
    debug,
    health,
    comparisonNav,
  });
  const storyActions = useWorkbenchStoryActions({
    surfaces,
    annotations,
    playback,
    stage,
    overlay,
    comparisonNav,
    stepInfo,
  });
  const { stepRouteId } = stepInfo;
  const { openNextTriage } = reviews;
  const { step } = story;
  const [sentenceFocus, setSentenceFocus] = useState<StorySentenceFocus>();
  const [sourceReturn, setSourceReturn] = useState<{
    flowId: string;
    stepKey?: string;
    fieldName?: string;
    origin?: { cursor: typeof sources.cursor };
  }>();
  const readingId = sources.empty ? null : (source?.id ?? selectedFlowId);
  const sourceStepRefs =
    sourceFilter?.flowId === readingId &&
    sourceFilter.revision === state.persistenceRevision
      ? sourceFilter.refs
      : undefined;
  const currentFlow = sources.empty
    ? undefined
    : playback.localFlows.find((flow) => flow.flowId === selectedFlowId);
  const workbenchSelection = sources.selection
    ? sources.selection
    : currentFlow?.source === 'authored'
      ? {
          flowId: currentFlow.flowId,
          stepRef: currentFlow.steps.find(
            (entry) => entry.sequence === surfaces.activeFlowStep,
          )?.ref,
        }
      : undefined;
  const target = workbenchSelection?.stepRef;
  const commandsUI = useWorkspaceCommands(
    session,
    surfaces,
    modeling,
    canvas.navigation.requestZoom,
    playback,
    {
      graphReading,
      checkAgain: health.checkAgain,
      checking: health.checking,
      sourceSteps: source
        ? {
            lines: sources.lines,
            current: sources.focused,
            focus: sources.focusLine,
            filter: sourceStepRefs,
          }
        : undefined,
      openDeliveryArtifact: hub.openDeliveryArtifact,
      openGlossary: glossaryNav.glossary.openDefault,
      closeGlossary: glossaryNav.glossary.close,
      closeDelivery: () => {
        if (tool.visit?.target.kind === 'delivery') returnPath.returnToTool();
        else closeDelivery();
      },
      openDelivery: () => {
        stepInfo.setDiagnosticFocus(undefined);
        showDelivery();
      },
      actions: {
        'triage.inbox': triage.openTriageInbox,
        'story.comments': graphReading ? storyActions.openComments : undefined,
        'story.what-if':
          !source && graphReading ? storyActions.openWhatIf : undefined,
        'triage.next': openNextTriage
          ? () => {
              void openNextTriage();
            }
          : undefined,
        'chain.debug': checks.externalConflict
          ? undefined
          : graphReading &&
              comparisonNav.readingStory &&
              step &&
              selectedFlowId &&
              stepRouteId &&
              checks.deliveryDebugAnalysis
            ? () => {
                debug.openStepDebug(selectedFlowId, {
                  mode: 'positive',
                  stepRef: step.ref,
                  sequence: step.sequence,
                  routeId: stepRouteId,
                });
              }
            : debug.openChainDebug,
        'view.search-flows': () => {
          layout.openSidebar();
          overlay.setSearchRequest((request) => request + 1);
        },
        'view.compare': graphReading ? comparisonNav.openComparison : undefined,
        'view.lifecycle': graphReading
          ? comparisonNav.openLifecycle
          : undefined,
        'story.review-step':
          graphReading && stepInfo.liveStoryProjection
            ? reviews.openStepDiscussion
            : undefined,
        'story.review-history': () =>
          triage.setReviewList({ flowId: readingId ?? undefined }),
        'story.review-fields':
          graphReading &&
          stepInfo.liveStoryProjection &&
          story.scene &&
          (story.scene.documentCard.submittedFields.length ||
            story.scene.documentCard.systemFields.length ||
            story.scene.timing.rawIso)
            ? () => annotations.requestFieldReview((count) => count + 1)
            : undefined,
        'story.diagnostics': graphReading
          ? stepInfo.openStepDiagnostics
          : undefined,
      },
    },
  );
  const {
    commands,
    commandTargets,
    paletteOpen,
    setPaletteOpen,
    shortcutsOpen,
    setShortcutsOpen,
  } = commandsUI;
  const menu = buildWorkbenchMenu({
    surfaces,
    reviewComments,
    annotations,
    triage,
    hub,
    playback,
    checks,
    stage,
    health,
    stepInfo,
    storyActions,
    commandsUI,
  });
  const returnPath = useWorkbenchReturn({
    surfaces,
    state,
    modeling,
    health,
    annotations,
    triage,
    playback,
    stage,
    debug,
    glossaryNav,
    comparisonNav,
    commandsUI,
  });
  const repairs = createWorkbenchRepairs({
    surfaces,
    state,
    modeling,
    triage,
    hub,
    playback,
    reviews,
    canvas,
    checks,
    stage,
    glossaryNav,
    debug,
    health,
    stepInfo,
  });
  return (
    <div
      ref={workspaceRef}
      tabIndex={-1}
      data-workbench-lens={surfaces.canvasLens}
      className="@container/workspace flex h-full min-w-0 flex-col overflow-hidden bg-background focus:outline-none"
    >
      <WorkbenchTopBar
        discussionReady={discussions.ready}
        onExportDiscussions={
          discussions.ready ? () => void discussions.exportArchive() : undefined
        }
        state={state}
        surfaces={surfaces}
        healthBlocks={health.blockers.length}
        deliveryReady={
          !!hub.currentAnalysis &&
          health.checkCurrent &&
          !checks.pendingPersistence &&
          !checks.externalConflict
        }
        pendingAssumptionCount={triage.pendingAssumptionCount}
        onNextAssumption={
          triage.nextAssumption &&
          (() => reviews.openTriageItem(triage.nextAssumption))
        }
        saveStatus={
          <WorkbenchSaveStatus
            persistence={checks.persistence}
            draft={state.project.draft}
            runtimeConnected={state.runtimeConnected}
            reloadError={state.reloadError}
            onRetrySync={
              state.syncFailed ? session.refreshProjection : undefined
            }
            key={state.persistenceId}
            workspace={state}
            onReload={reloadFromDisk}
            onRetryPersistence={flush}
          />
        }
        deliveryProgress={menu.deliveryProgress}
        checking={health.checking}
        modelActionsBlocked={modelActionsBlocked}
        commands={commands}
      />
      <div
        data-region="workspace-stage"
        className="relative isolate grid min-h-0 flex-1 grid-rows-[minmax(0,1fr)]"
        style={{
          gridTemplateColumns: `${layout.navigatorPane.track} minmax(0, 1fr) ${layout.companionPane.track}`,
        }}
      >
        <EditorNavigator
          sources={sources}
          surfaces={surfaces}
          annotations={annotations}
          triage={triage}
          search={search}
          hub={hub}
          playback={playback}
          reviews={reviews}
          stage={stage}
          inquiries={inquiries}
          debug={debug}
          overlay={overlay}
          storyActions={storyActions}
        />
        {layout.sidebarDocked && !layout.companionExpanded && (
          <WorkbenchSplitter
            side="navigator"
            width={layout.navigatorWidth}
            onResize={layout.setNavigatorWidth}
            onReset={() => layout.setNavigatorWidth(undefined)}
          />
        )}
        <EditorAiComposer
          focused={conversationFocused}
          setFocused={setConversationFocused}
          key={state.persistenceId}
          state={state}
          surfaces={surfaces}
          modeling={modeling}
          review={review}
          retainQuestion={async (question, selection, field) => {
            const flow = playback.localFlows.find(
              ({ flowId }) => flowId === selection?.flowId,
            );
            const step = flow?.steps.find(
              ({ ref }) => ref === selection?.stepRef,
            );
            const fieldKey = field?.replace(/^(?:values|input)\./, '');
            if (
              (selection?.flowId && !flow) ||
              (selection?.stepRef && !step) ||
              (fieldKey &&
                (!step || !state.graph.attribute(step.entityId, fieldKey)))
            )
              return false;
            const target: ClueTarget = flow
              ? {
                  kind: 'call',
                  storyId: flow.flowId,
                  stepRef: step?.ref,
                  entityId: step?.entityId,
                  fieldKey,
                }
              : { kind: 'project' };
            const fingerprint = discoveryClueFingerprint(
              target,
              state.graph,
              playback.localFlows,
            );
            if (!fingerprint) return false;
            return !!(await discussions.retain({
              origin: 'statement',
              quote: question,
              question,
              impact: '对话中保留的待核对问题，不是正式模型或交付要求。',
              fingerprint,
              target,
            }));
          }}
          sentenceFocus={
            source
              ? sources.sentenceFocus
              : sentenceFocus &&
                  sentenceFocus.flowId === workbenchSelection?.flowId &&
                  surfaces.stageView.kind === 'story' &&
                  !sourceStepRefs &&
                  !story.loading &&
                  !story.stale
                ? sentenceFocus
                : undefined
          }
          scope={{
            handle: state.persistenceId,
            revision: state.persistenceRevision,
            connected: modelingConnected,
            selection: workbenchSelection,
            sourceTitle: source?.title,
            sourceGraphBacked: sources.graphBacked,
            sourceScopedSelection:
              sources.executionRef &&
              workbenchSelection?.stepRef === sources.executionRef &&
              currentFlow?.source === 'authored' &&
              workbenchSelection.flowId === currentFlow.flowId &&
              currentFlow.steps.some(
                ({ ref, entityId, origin }) =>
                  ref === sources.executionRef &&
                  entityId === sources.selected?.operation?.entityId &&
                  (currentFlow.composed || origin === 'local'),
              )
                ? workbenchSelection
                : undefined,
            onModelCommitted,
            stepNumber: source
              ? sources.selected?.operation?.sequence
              : playback.story.step?.ref === target
                ? playback.story.stepNumber
                : undefined,
            stepAttribute: (entityId, name) =>
              state.graph.attribute(entityId, name),
            sourceAttribute: (location, field) => {
              if (!field.startsWith('values.') && !field.startsWith('input.'))
                return undefined;
              const name = field.slice(field.indexOf('.') + 1);
              const entityId =
                location.kind === 'step'
                  ? ((location.flowId === source?.id
                      ? sources.steps.find(
                          (step) => step.row.ref === location.stepRef,
                        )?.entityId
                      : undefined) ??
                    playback.localFlows
                      .find((flow) => flow.flowId === location.flowId)
                      ?.steps.find((step) => step.ref === location.stepRef)
                      ?.entityId)
                  : 'entityId' in location
                    ? location.entityId
                    : undefined;
              return entityId
                ? state.graph.attribute(entityId, name)
                : undefined;
            },
            steps: source
              ? sources.steps.map(({ row, sequence, label }) => ({
                  ref: row.ref,
                  sequence,
                  label,
                }))
              : (currentFlow?.steps.map(
                  ({ ref, sequence, entityId, entityLabel }) => ({
                    ref,
                    sequence,
                    label: entityLabel,
                  }),
                ) ?? []),
            projects: window.evidenceAPI.projects,
            storyFiltered: !!sourceStepRefs,
            onSourceFilter: (refs) => {
              if (refs?.size && readingId)
                setSourceFilter({
                  flowId: readingId,
                  revision: state.persistenceRevision,
                  refs,
                });
              else setSourceFilter(undefined);
            },
            onLocate: (location, field) => {
              if (workbenchSelection)
                setSourceReturn(
                  (previous) =>
                    previous ?? {
                      flowId: workbenchSelection.flowId,
                      stepKey: source
                        ? sources.focused?.key
                        : workbenchSelection.stepRef,
                      fieldName: source
                        ? sources.field?.name
                        : annotations.activeField,
                      origin: source ? { cursor: sources.cursor } : undefined,
                    },
                );
              if (location.kind === 'step' || location.kind === 'flow') {
                const stepKey =
                  location.kind === 'step' ? location.stepRef : undefined;
                const fieldName = field.replace(/^(?:values|input)\./, '');
                if (
                  sources.open(
                    location.flowId,
                    undefined,
                    stepKey,
                    false,
                    fieldName,
                  )
                )
                  return;
                playback.locate({
                  flowId: location.flowId,
                  stepKey,
                  fieldName,
                  source: 'receipt',
                });
              } else if (
                location.kind === 'entity' ||
                location.kind === 'fixture'
              )
                glossaryNav.glossary.view(location.entityId);
              else {
                const rule = state.session
                  .getDocument()
                  .rules.find((item) => item.id === location.ruleId);
                if (rule) glossaryNav.glossary.view(rule.contextRef);
              }
            },
            onReturn:
              sourceReturn &&
              (() => {
                const { origin, flowId, stepKey, fieldName } = sourceReturn;
                if (origin) {
                  if (
                    !sources.restore(origin.cursor, flowId, stepKey, fieldName)
                  )
                    stage.setAnnouncement('原选区已变化，请重新选择故事。');
                } else
                  playback.locate({
                    flowId,
                    stepKey,
                    fieldName,
                    source: 'receipt',
                  });
                setSourceReturn(undefined);
              }),
          }}
          sendRef={sendRef}
          initialPrompt={initialPrompt}
          intakeAction={intakeAction}
          intakeReady={discussions.ready}
          selectedSource={clue?.quote}
          prepareIntake={(text, mode, keepSource) =>
            prepareIntake(text, mode, undefined, keepSource)
          }
          onSourceText={setSourceText}
          renderStage={({ composer }) => (
            <StoryFirstStage
              inert={overlay.activeOverlay !== null || layout.companionExpanded}
              threadOpen={modeling.threadOpen}
              focused={conversationFocused}
              composer={
                <>
                  {returnPath.target?.kind === 'story' &&
                    returnPath.target.assumptionId &&
                    returnPath.toolReturnButton && (
                      <div className="mb-2 flex justify-end">
                        {returnPath.toolReturnButton}
                      </div>
                    )}
                  {returnPath.repairNotice}
                  {(discussions.error ||
                    discussions.migrationConflict ||
                    association) && (
                    <div
                      role="status"
                      className="flex flex-wrap items-center gap-2 px-3 text-xs text-muted-foreground"
                    >
                      {discussions.error && (
                        <>
                          {discussions.error}
                          <Button
                            size="xs"
                            variant="outline"
                            onClick={() => void discussions.retry()}
                          >
                            重试读取讨论
                          </Button>
                        </>
                      )}
                      {discussions.migrationConflict &&
                        '升级时发现不一致的旧记录。两份均已保留，请查看回答历史。'}
                      {association && (
                        <Button
                          size="xs"
                          variant="outline"
                          onClick={() => void associate(association)}
                        >
                          重试关联已保存的故事
                        </Button>
                      )}
                    </div>
                  )}
                  {composer}
                </>
              }
            >
              <EditorStoryOverlays
                surfaces={surfaces}
                state={state}
                modeling={modeling}
                review={review}
                triage={triage}
                hub={hub}
                playback={playback}
                checks={checks}
                stage={stage}
                debug={debug}
                glossaryNav={glossaryNav}
                comparisonNav={comparisonNav}
                health={health}
              />
              {sources.empty ||
              (surfaces.stageView.kind === 'story' &&
                state.document.stories.length === 0 &&
                state.flows.length === 0 &&
                !sourceFilter) ? (
                <section
                  aria-label="业务故事"
                  data-workbench-story-reading=""
                  tabIndex={-1}
                  inert={surfaces.deliveryOpen || surfaces.glossaryOpen}
                  className="mx-auto grid min-h-full max-w-xl content-center gap-3 px-6 py-4"
                >
                  <h1 className="text-lg font-semibold">
                    {sources.error ? '故事来源需要核对' : '还没有故事'}
                  </h1>
                  {sources.error ? (
                    <p className="text-sm text-muted-foreground">
                      {sources.error}
                    </p>
                  ) : clue ? (
                    <>
                      <p className="text-xs text-muted-foreground">
                        {clue.origin === 'example'
                          ? '示例 · 不是业务事实'
                          : clue.origin === 'material'
                            ? `资料 · ` + clue.material?.name
                            : '用户原话 · 未核对'}
                      </p>
                      <blockquote className="line-clamp-6 whitespace-pre-wrap wrap-anywhere border-l-2 border-border pl-3 text-sm">
                        {clue.quote}
                      </blockquote>
                      <p className="text-sm font-medium">
                        {discussions.pending.some(({ id }) => id === clue.id)
                          ? (clue.followUp ?? clue.question)
                          : discussions.later.some(({ id }) => id === clue.id)
                            ? '已暂缓 · 可在收件箱继续'
                            : '已回答 · 回答不等于核对结果'}
                      </p>
                      <div className="flex flex-wrap gap-2">
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => inquiries.openBusinessQuestion(clue)}
                        >
                          查看或回答问题
                        </Button>
                        {discussions.pending.some(
                          ({ id }) => id === clue.id,
                        ) && (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() =>
                              void inquiries.deferBusinessQuestion(clue)
                            }
                          >
                            稍后讨论
                          </Button>
                        )}
                      </div>
                    </>
                  ) : (
                    <>
                      <p className="text-sm text-muted-foreground">
                        说说你遇到的差异、想核对的问题，或希望发生什么。
                      </p>
                      {sourceText.trim() && (
                        <Button
                          size="sm"
                          variant="outline"
                          className="justify-self-start"
                          disabled={!discussions.ready}
                          onClick={() => void retainSource(sourceText)}
                        >
                          保留原文为线索
                        </Button>
                      )}
                    </>
                  )}
                </section>
              ) : (
                <EditorReadingStage
                  sources={sources}
                  onSentenceFocus={setSentenceFocus}
                  nextQuestion={
                    (!source ||
                      source.id === currentFlow?.flowId ||
                      sources.plan?.rows.some(
                        (row) => row.storyId === currentFlow?.flowId,
                      )) && (
                      <EditorNextQuestion
                        surfaces={surfaces}
                        stage={stage}
                        triage={triage}
                        reviews={reviews}
                        inquiries={inquiries}
                      />
                    )
                  }
                  storyQuestionCount={inquiries.storyQuestionCount}
                  projection={projection}
                  ai={ai}
                  surfaces={surfaces}
                  state={state}
                  storyHandle={storyHandle}
                  sourceStepRefs={sourceStepRefs}
                  reviewComments={reviewComments}
                  modeling={modeling}
                  review={review}
                  annotations={annotations}
                  hub={hub}
                  stage={stage}
                  triage={triage}
                  search={search}
                  reviews={reviews}
                  playback={playback}
                  canvas={canvas}
                  checks={checks}
                  debug={debug}
                  health={health}
                  glossaryNav={glossaryNav}
                  comparisonNav={comparisonNav}
                  stepInfo={stepInfo}
                  storyActions={storyActions}
                  returnPath={returnPath}
                  repairs={repairs}
                />
              )}
            </StoryFirstStage>
          )}
        />
        {layout.companionDocked && !layout.companionExpanded && (
          <WorkbenchSplitter
            side="companion"
            width={layout.companionWidth}
            onResize={layout.setCompanionWidth}
            onReset={() => layout.setCompanionWidth(undefined)}
          />
        )}
        <EditorCompanion
          surfaces={surfaces}
          state={state}
          session={session}
          modeling={modeling}
          annotations={annotations}
          hub={hub}
          playback={playback}
          canvas={canvas}
          checks={checks}
          stage={stage}
          debug={debug}
          health={health}
          overlay={overlay}
          glossaryNav={glossaryNav}
          stepInfo={stepInfo}
          returnPath={returnPath}
          repairs={repairs}
        />
        {overlay.activeOverlay && (
          <button
            type="button"
            tabIndex={-1}
            aria-label="关闭临时侧栏"
            onClick={layout.closeOverlay}
            className="absolute inset-0 z-45 bg-foreground/25"
          />
        )}
      </div>
      <EditorChainDrawer
        surfaces={surfaces}
        state={state}
        modeling={modeling}
        stage={stage}
        hub={hub}
        playback={playback}
        checks={checks}
        debug={debug}
        health={health}
        glossaryNav={glossaryNav}
        stepInfo={stepInfo}
        returnPath={returnPath}
        repairs={repairs}
      />
      <EditorDelivery
        sources={sources}
        surfaces={surfaces}
        state={state}
        modeling={modeling}
        hub={hub}
        triage={triage}
        playback={playback}
        canvas={canvas}
        checks={checks}
        glossaryNav={glossaryNav}
        debug={debug}
        health={health}
        stepInfo={stepInfo}
        returnPath={returnPath}
        repairs={repairs}
      />{' '}
      <EditorGlossary
        plans={sources.plans}
        projection={projection}
        surfaces={surfaces}
        state={state}
        modeling={modeling}
        canvas={canvas}
        checks={checks}
        stage={stage}
        glossaryNav={glossaryNav}
        returnPath={returnPath}
      />
      <CommandPalette
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
        commands={[
          ...commands.filter(
            ({ category, id, disabled }) =>
              category && (id !== 'ai-settings' || !disabled),
          ),
          ...menu.contextualCommands,
        ]}
        targets={commandTargets}
        storyIndex={search.storySearchIndex}
        onOpenStory={(result) => search.openSearchResult(result, 'command')}
        onFocusTarget={(id) => {
          const target = state.semantics.nodeById.get(id);
          if (!target) return;
          canvas.revealOnGraph(id);
          stage.setAnnouncement(`已定位「${target.entity.label}」`);
        }}
        restoreFocus={storyActions.focusCommandTrigger}
      />
      {shortcutsOpen && (
        <WorkbenchShortcutHelp
          commands={commands}
          onClose={() => setShortcutsOpen(false)}
        />
      )}
      <span role="status" className="sr-only">
        {stage.announcement}
      </span>
      <Toaster />
      <EditorReviewDialogs
        inquiries={inquiries}
        surfaces={surfaces}
        state={state}
        modeling={modeling}
        review={review}
        annotations={annotations}
        triage={triage}
        search={search}
        playback={playback}
        reviews={reviews}
      />
    </div>
  );
};
