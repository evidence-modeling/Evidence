import { readStoryTools } from './storyToolGroups';
import {
  StoryToolsMenu,
  FlowNavigatorRail,
} from '@evidence/desktop-feature-story';
import type { EditorSurfaces } from './useEditorSurfaces';
import type { EditorSessionState } from '../../state/useEditorSession';
import type { WorkbenchReading } from './useWorkbenchReading';
import type { WorkbenchTriage } from './useWorkbenchTriage';
import type { WorkbenchSearch } from './useWorkbenchSearch';
import type { WorkbenchDelivery } from './useWorkbenchDelivery';
import type { EditorPlayback } from './useEditorPlayback';
import type { ReviewNavigation } from './useReviewNavigation';
import type { WorkbenchStage } from './useWorkbenchStage';
import type { WorkbenchDiscussions } from './useWorkbenchDiscussions';
import type { WorkbenchChain } from './useWorkbenchChain';
import type { WorkbenchOverlay } from './useWorkbenchOverlay';
import type { WorkbenchStoryActions } from './useWorkbenchStoryActions';

export function EditorNavigator({
  surfaces,
  state,
  annotations,
  triage,
  search,
  hub,
  playback,
  reviews,
  stage,
  inquiries,
  debug,
  overlay,
  storyActions,
}: {
  surfaces: EditorSurfaces;
  state: EditorSessionState;
  annotations: WorkbenchReading;
  triage: WorkbenchTriage;
  search: WorkbenchSearch;
  hub: WorkbenchDelivery;
  playback: EditorPlayback;
  reviews: ReviewNavigation;
  stage: WorkbenchStage;
  inquiries: WorkbenchDiscussions;
  debug: WorkbenchChain;
  overlay: WorkbenchOverlay;
  storyActions: WorkbenchStoryActions;
}) {
  const { selectedFlowId, layout, storyLocation } = surfaces;
  const { story } = playback;
  return (
    <div
      id="flow-navigator"
      data-workbench-pane=""
      data-state={layout.sidebarOpen ? 'open' : 'closed'}
      inert={!layout.sidebarOpen || layout.companionOverlay}
      aria-hidden={!layout.sidebarOpen || layout.companionOverlay || undefined}
      className={
        layout.sidebarOverlay
          ? 'pointer-events-none absolute inset-y-0 left-0 z-50 w-full'
          : 'col-start-1 row-start-1 min-h-0 min-w-0 overflow-clip'
      }
    >
      <div
        ref={layout.navigatorPane.ref}
        className="pointer-events-auto h-full"
      >
        <FlowNavigatorRail
          engineering={surfaces.canvasLens === 'engineering'}
          searchRef={overlay.searchRef}
          focusedReading={layout.focusedReading}
          onExitFocus={layout.toggleFocusedReading}
          closeOverlay={
            layout.sidebarOverlay && overlay.closeOverlayButton('关闭临时导航')
          }
          flowProgress={debug.flowProgress}
          terminalWorkObjectRefs={triage.terminalWorkObjectRefs}
          coverage={hub.currentAnalysis?.storyFlows}
          stories={state.document.stories}
          journeys={triage.journeys}
          contextLabels={triage.contextLabels}
          contextKinds={triage.contextKinds}
          domainStories={state.document.domainStories}
          supportingServices={search.supportingServices}
          onOpenSupportingCredential={(serviceId, credentialId) =>
            search.setSupportSource({ serviceId, credentialId })
          }
          readStories={state.document.readStories}
          activeReadStoryId={
            surfaces.deliveryOpen
              ? hub.deliveryTarget?.storyId
              : search.readStory?.id
          }
          onOpenReadStory={search.openReadStory}
          renderReadTools={(id, title) => (
            <StoryToolsMenu
              compact
              ownerKey={id}
              flowTitle={title}
              groups={readStoryTools(() => search.setReadStoryId(id))}
              open={search.readToolsId === id}
              disabled={false}
              onOpenChange={(open) => {
                search.setReadToolsId(open ? id : undefined);
                if (open) annotations.interruptRehearsal();
              }}
              restoreFocus={storyActions.focusCommandTrigger}
            />
          )}
          onOpenWhatIf={storyActions.openWhatIf}
          searchIndex={search.storySearchIndex}
          detailsLoading={hub.delivery.loading || hub.delivery.stale}
          onOpenSearchResult={(result) =>
            search.openSearchResult(result, 'search')
          }
          onLocate={(location) => {
            const located = playback.locate(location);
            if (located) annotations.showLocatedStory();
            return located;
          }}
          favorites={playback.favorites}
          location={storyLocation}
          activeDomainRef={stage.domain?.contextRef}
          activeDomainStoryId={stage.domain?.domainStoryId}
          onOpenDomain={(contextRef, storyId) => {
            story.resetSceneTrial();
            surfaces.openDomain(contextRef, storyId);
            annotations.showLocatedStory();
          }}
          structuralFlows={triage.structuralFlows}
          triageItems={triage.inbox}
          decisionCount={triage.decisionCount}
          discussions={{
            pending: inquiries.discussions.pending,
            later: inquiries.discussions.later,
            answered: inquiries.discussions.answered,
            activeId: inquiries.discussions.active?.id,
            recommendedId: inquiries.recommendedDiscussion?.id,
            blocked: inquiries.discussionBlocked,
            onDiscuss: inquiries.openBusinessQuestion,
            onLater: inquiries.deferBusinessQuestion,
            onLocate: inquiries.locateBusinessQuestion,
          }}
          activeTriageItem={triage.reviewItem}
          triageControls={{
            filter: triage.triageFilter,
            onFilter: triage.setTriageFilter,
            onList: triage.openTriageInbox,
            onDiscuss: reviews.discussTriage,
            onNext: reviews.openNextTriage,
          }}
          activeStep={surfaces.activeFlowStep}
          onAskStep={
            stage.activeStory?.source === 'authored'
              ? reviews.openStepDiscussion
              : undefined
          }
          onSelectTriageItem={reviews.openTriageItem}
          selectedStoryId={selectedFlowId}
          onSelectFlow={playback.selectFlow}
          onPreviewStep={surfaces.setPreviewFlowStep}
        />
      </div>
    </div>
  );
}
