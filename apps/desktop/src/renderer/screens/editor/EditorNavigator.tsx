import { FlowNavigatorRail } from '@evidence/desktop-feature-story';
import type { SourceStories } from './useSourceStories';
import type { EditorSurfaces } from './useEditorSurfaces';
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
  sources,
  surfaces,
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
  sources: SourceStories;
  surfaces: EditorSurfaces;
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
      inert={
        !layout.sidebarOpen ||
        layout.companionOverlay ||
        layout.companionExpanded
      }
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
          sources={{
            plans: sources.plans,
            current: sources.current,
            lines: sources.lines,
            sectionId: sources.sectionId,
            stepRef: sources.focused?.key,
            open: search.openSource,
          }}
          searchRef={overlay.searchRef}
          closeOverlay={
            layout.sidebarOverlay && overlay.closeOverlayButton('关闭临时导航')
          }
          flowProgress={debug.flowProgress}
          terminalWorkObjectRefs={triage.terminalWorkObjectRefs}
          coverage={hub.currentAnalysis?.storyFlows}
          stories={sources.issuance}
          composedFlows={triage.composedFlows}
          contextLabels={triage.contextLabels}
          contextKinds={triage.contextKinds}
          lifecycles={sources.lifecycles}
          supportingServices={search.supportingServices}
          onOpenSupportingCredential={(serviceId, credentialId) =>
            search.setSupportSource({ serviceId, credentialId })
          }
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
          location={storyLocation}
          activeDomainRef={stage.domain?.contextRef}
          activeLifecycleId={stage.domain?.lifecycleId}
          onOpenDomain={(contextRef, storyId) => {
            story.resetSceneTrial();
            surfaces.openDomain(contextRef, storyId);
            annotations.showLocatedStory();
          }}
          structuralFlows={triage.structuralFlows}
          triageItems={triage.inbox}
          discussions={{
            pending: inquiries.discussions.pending,
            later: inquiries.discussions.later,
            answered: inquiries.discussions.answered,
            activeId: inquiries.discussions.active?.id,
            recommendedId:
              inquiries.next?.kind === 'discussion'
                ? inquiries.next.item.id
                : undefined,
            blocked: inquiries.discussionBlocked,
            onDiscuss: inquiries.openBusinessQuestion,
            onLater: inquiries.deferBusinessQuestion,
            onLocate: inquiries.locateBusinessQuestion,
          }}
          activeTriageItem={triage.reviewItem}
          recommendedTriageItem={
            inquiries.next?.kind === 'review' ? inquiries.next.item : undefined
          }
          triageControls={{
            filter: triage.triageFilter,
            onFilter: triage.setTriageFilter,
            onList: triage.openTriageInbox,
            onDiscuss: reviews.discussTriage,
            onConfigureAi: reviews.configureAi,
            onNext: reviews.openNextTriage,
          }}
          activeStep={surfaces.activeFlowStep}
          onAskStep={
            stage.activeStory?.source === 'authored'
              ? reviews.openStepDiscussion
              : undefined
          }
          onSelectTriageItem={reviews.openTriageItem}
          selectedStoryId={sources.current ? null : selectedFlowId}
          onSelectFlow={(id) => {
            if (playback.selectFlow(id)) annotations.showLocatedStory();
          }}
          onPreviewStep={surfaces.setPreviewFlowStep}
        />
      </div>
    </div>
  );
}
