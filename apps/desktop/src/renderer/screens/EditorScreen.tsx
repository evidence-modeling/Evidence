import type { GlossaryOrigin } from './editor/useToolReturn';
import { remoteProjection } from '../state/remoteProjection';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { EditorSnapshot } from '@evidence/model-session/view';
import { isEvidenceEntity } from '@evidence/schema';
import type { EvidenceProjectSummary } from '@evidence/desktop-contracts/projects';
import { WorkbenchSaveStatus } from '../components/WorkbenchSaveStatus';
import { CommandPalette } from '../components/command/CommandPalette';
import {
  useStoryComparisonRetention,
  useStoryQueryScope,
  useStoryReviewComments,
  type StorySentenceFocus,
} from '@evidence/desktop-feature-story';
import { Toaster } from '@evidence/desktop-ui-kit';
import { useAiConfiguration } from '../state/AiConfiguration';
import { useEditorSession } from '../state/useEditorSession';
import { WorkbenchTopBar } from './editor/WorkbenchTopBar';
import { StoryFirstStage } from './editor/StoryFirstStage';
import { useSourceStories } from './editor/useSourceStories';
import { SourceStoryStage } from './editor/SourceStoryStage';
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
import { useWorkbenchDiscussions } from './editor/useWorkbenchDiscussions';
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
          startAiDraft,
        }) => (
          <EditorWorkspace
            project={project}
            snapshot={snapshot}
            persistenceId={persistenceId}
            initialPrompt={initialPrompt}
            startAiDraft={startAiDraft}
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
  startAiDraft?: boolean;
}

const EditorWorkspace = ({
  project,
  snapshot,
  persistenceId,
  initialPrompt,
  startAiDraft,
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
  const graphReading = !source && !sources.empty;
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
  const onModelCommitted = useFirstDraftStory({
    enabled:
      project.draft === true &&
      !snapshot.document.businessStories?.length &&
      snapshot.document.stories.length === 0 &&
      snapshot.document.journeys.length === 0,
    initialRevision: snapshot.revision,
    initialHandle: persistenceId,
    handle: state.persistenceId,
    connected: modelingConnected,
    canOpenStory:
      surfaces.stageView.kind === 'story' &&
      !surfaces.glossaryOpen &&
      !surfaces.deliveryOpen,
    snapshot: projection.state(),
    flows: playback.localFlows,
    contextKinds: triage.contextKinds,
    locate: playback.locate,
  });
  const stage = useWorkbenchStage({ surfaces, state, storyHandle, playback });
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
    surfaces,
    state,
    modeling,
    hub,
    playback,
    checks,
  });
  const inquiries = useWorkbenchDiscussions({
    surfaces,
    state,
    modeling,
    annotations,
    playback,
    canvas,
    checks,
    stage,
    health,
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
  const dependencies = target ? new Set([target]) : undefined;
  if (!source && dependencies && currentFlow) {
    // Story steps are ordered; only the selected evidence and its causes can be omitted.
    for (let i = currentFlow.steps.length - 1; i >= 0; i--) {
      const step = currentFlow.steps[i]!;
      if (dependencies.has(step.ref))
        for (const parent of step.basedOn) dependencies.add(parent);
    }
  }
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
      interruptRehearsal: annotations.interruptRehearsal,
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
        'story.what-if': graphReading ? storyActions.openWhatIf : undefined,
        'story.tools': graphReading ? storyActions.openStoryTools : undefined,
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
    storyActions,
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
          state={state}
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
        {layout.sidebarDocked && !layout.focusedReading && (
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
                          (step) => step.ref === location.stepRef,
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
              ? sources.rehearsalSteps
              : (currentFlow?.steps.map(
                  ({ ref, sequence, entityId, entityLabel }) => ({
                    ref,
                    sequence,
                    label: entityLabel,
                    canOmit:
                      (!dependencies || dependencies.has(ref)) &&
                      isEvidenceEntity(state.graph.getEntity(entityId)),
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
          startAiDraft={startAiDraft}
          renderStage={({ composer, storyMenuItems, storyToolEditor }) => (
            <StoryFirstStage
              inert={overlay.activeOverlay !== null}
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
              />
              {sources.empty ? (
                <section
                  aria-label="业务故事"
                  data-workbench-story-reading=""
                  tabIndex={-1}
                  inert={surfaces.deliveryOpen || surfaces.glossaryOpen}
                  className="mx-auto grid h-full max-w-xl content-center gap-2 px-6 text-center"
                >
                  <h1 className="text-lg font-semibold">
                    {sources.error ? '故事来源需要核对' : '还没有业务故事'}
                  </h1>
                  <p className="text-sm text-muted-foreground">
                    {sources.error ??
                      '从一次具体的经历讲起。谁遇到了什么事，后来发生了什么？'}
                  </p>
                  <button
                    type="button"
                    onClick={surfaces.showEngineering}
                    className="justify-self-center rounded px-3 py-2 text-sm text-primary hover:bg-accent"
                  >
                    在工程视角查看操作
                  </button>
                </section>
              ) : source ? (
                <SourceStoryStage
                  key={JSON.stringify([source.id, state.persistenceRevision])}
                  sources={sources}
                  surfaces={surfaces}
                  state={state}
                  hub={hub}
                  modeling={modeling}
                  onViewConcept={glossaryNav.glossary.view}
                  onGraph={(id) =>
                    playback.locate({ flowId: id, source: 'tree' })
                  }
                  sourceStepRefs={sourceStepRefs}
                  storyMenuItems={storyMenuItems}
                  storyToolEditor={storyToolEditor}
                  nextQuestion={
                    source.type === 'business_story' &&
                    source.scenes.some(
                      (scene) =>
                        scene.kind !== 'narrative' &&
                        scene.storyRef === currentFlow?.flowId,
                    ) && (
                      <EditorNextQuestion
                        surfaces={surfaces}
                        stage={stage}
                        triage={triage}
                        reviews={reviews}
                        inquiries={inquiries}
                      />
                    )
                  }
                />
              ) : (
                <EditorReadingStage
                  onSentenceFocus={setSentenceFocus}
                  storyMenuItems={storyMenuItems}
                  storyToolEditor={storyToolEditor}
                  nextQuestion={
                    <EditorNextQuestion
                      surfaces={surfaces}
                      stage={stage}
                      triage={triage}
                      reviews={reviews}
                      inquiries={inquiries}
                    />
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
                  overlay={overlay}
                  glossaryNav={glossaryNav}
                  comparisonNav={comparisonNav}
                  stepInfo={stepInfo}
                  storyActions={storyActions}
                  commandsUI={commandsUI}
                  menu={menu}
                  returnPath={returnPath}
                  repairs={repairs}
                />
              )}
            </StoryFirstStage>
          )}
        />
        {layout.companionDocked && (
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
        storySet={sources.set}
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
