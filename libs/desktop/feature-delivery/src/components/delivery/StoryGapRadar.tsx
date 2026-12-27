import { indexDeliveryOccurrences } from '@evidence/acceptance-compiler';
import { useLayoutEffect, useMemo, useRef, type ReactNode } from 'react';
import type { EditorClient } from '@evidence/model-session/view';
import type { ChainStepOpenIntent } from '@evidence/desktop-contracts/chainDebug';
import type {
  DocumentationOperation,
  LiveDeliveryPreview,
} from '@evidence/desktop-contracts/delivery';
import { buildFlowReviewTree } from '../../model/buildFlowReviewTree';
import type {
  ContractBrowseMode,
  ContractBrowseView,
  DeliveryOpenTarget,
} from '../../model/contractBrowser';
import type { DeliveryConceptLookup } from '../../model/conceptNavigation';
import type { AcceptanceReceipts } from '../../model/acceptanceReceipts';
import type { DeliveryHubController } from '../../state/useDeliveryHub';
import { useStoryGapBrowser } from './useStoryGapBrowser';
import { resolveStoryGapContractTarget } from './storyGapContractTarget';
import {
  StoryGapBrowseFilters,
  StoryGapContractList,
} from './StoryGapBrowsePanels';
import { StoryGapCoverage, StoryGapStoryManagement } from './StoryGapCoverage';
import { StoryGapContractDetails } from './StoryGapContractDetails';

type Props = {
  analysis: LiveDeliveryPreview;
  session?: EditorClient;
  implementationContext?: DeliveryHubController['implementationContext'];
  mode: ContractBrowseMode;
  onMode: (mode: ContractBrowseMode) => void;
  view: ContractBrowseView;
  onView: (view: ContractBrowseView) => void;
  onNavigate: (mode: ContractBrowseMode, target: DeliveryOpenTarget) => void;
  listPositions: Partial<Record<ContractBrowseMode, number>>;
  stale: boolean;
  disabled: boolean;
  onOpenAcceptance: (storyId: string, target?: DeliveryOpenTarget) => void;
  onDebugStep?: (flowId: string, intent: ChainStepOpenIntent) => void;
  acceptanceReceipts?: AcceptanceReceipts | null;
  onLocateStory?: (
    flowId: string,
    stepRef?: string,
    fieldName?: string,
  ) => void;
  onFocusEntity?: (ref: string) => void;
  onViewConcept?: (
    focusKey: string,
    ...args: Parameters<DeliveryConceptLookup>
  ) => void;
  onGenerate?: (ref: string, capability: string) => void;
  openDocumentation?: (target: DocumentationOperation) => Promise<void>;
  actions?: ReactNode;
};

export function StoryGapRadar({
  analysis,
  session,
  implementationContext,
  mode,
  onMode,
  view,
  onView,
  onNavigate,
  listPositions,
  stale,
  disabled,
  onOpenAcceptance,
  onDebugStep,
  acceptanceReceipts,
  onLocateStory,
  onFocusEntity,
  onViewConcept,
  onGenerate,
  openDocumentation,
  actions,
}: Props) {
  const document = session?.getDocument();
  const tree = useMemo(() => buildFlowReviewTree(analysis), [analysis]);
  const occurrences = indexDeliveryOccurrences(analysis);
  const { groups, names, visible, filter, select, selection } =
    useStoryGapBrowser({
      analysis,
      document,
      occurrences,
      mode,
      view,
      stale,
      onView,
    });
  const target = resolveStoryGapContractTarget({
    document,
    mode,
    target: view.selection,
    exampleLabel: view.exampleLabel,
    selection,
    occurrences,
    tree,
    stale,
  });
  const { current, concept, invalid } = selection;
  const { conceptUnavailable } = target;
  const selected = view.selection;
  const list = useRef<HTMLDivElement>(null);
  const detail = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = listPositions[mode] ?? 0;
  }, [mode, listPositions]);
  useLayoutEffect(() => {
    if (!view.focus || !selected) return;
    if (concept && stale) return;
    if (!concept && !current) return;
    const destination = concept
      ? invalid || conceptUnavailable
        ? searchRef.current
        : detail.current?.querySelector<HTMLElement>('[data-concept-target]')
      : list.current?.querySelector<HTMLButtonElement>(
          'button[aria-pressed=true]',
        );
    destination?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    destination?.focus({ preventScroll: true });
    onView({ ...view, focus: false });
  }, [
    concept,
    conceptUnavailable,
    current,
    invalid,
    selected,
    onView,
    stale,
    view,
  ]);
  const byStory = mode === 'stories';
  const search = (
    <input
      ref={searchRef}
      data-concept-fallback=""
      type="search"
      aria-label="搜索契约"
      placeholder="搜索凭证、角色、路径或字段"
      value={view.query ?? ''}
      onChange={(event) => filter({ query: event.currentTarget.value })}
      className="h-control w-full min-w-32 flex-[1_1_11rem] rounded-control border border-input bg-surface px-2 text-control outline-none focus-visible:ring-2 focus-visible:ring-ring"
    />
  );
  return (
    <section
      aria-label="故事与接口"
      className="space-y-2 border-t border-border px-3 pb-3 text-xs @min-[44rem]/delivery-main:px-5"
    >
      <StoryGapBrowseFilters
        mode={mode}
        onMode={onMode}
        contexts={analysis.preview.contexts}
        names={names}
        view={view}
        filter={filter}
        search={byStory ? undefined : search}
        actions={actions}
      />
      <div
        className={
          byStory
            ? 'grid min-w-0 items-start gap-3.5 @min-[44rem]/delivery-main:grid-cols-[minmax(14rem,30%)_minmax(0,1fr)]'
            : 'grid min-w-0 items-start gap-2.5 @min-[44rem]/delivery-main:grid-cols-[minmax(12rem,23%)_minmax(0,1fr)]'
        }
      >
        <aside className="min-w-0 space-y-2.5">
          {byStory && <div className="max-w-56">{search}</div>}
          <StoryGapContractList
            mode={mode}
            storyId={view.storyId}
            visible={visible}
            current={current}
            select={select}
            listRef={list}
            onListScroll={(position) => {
              listPositions[mode] = position;
            }}
          />
          <StoryGapCoverage
            uncoveredCapabilities={analysis.uncoveredCapabilities}
            reviewRoutes={analysis.reviewRoutes}
            document={document}
            context={view.context}
            disabled={disabled}
            onGenerate={onGenerate}
          />
          <StoryGapStoryManagement
            groups={groups}
            storyId={view.storyId}
            analysis={analysis}
            document={document}
            session={session}
            disabled={disabled}
            onNavigate={onNavigate}
          />
        </aside>
        <StoryGapContractDetails
          analysis={analysis}
          document={document}
          session={session}
          implementationContext={implementationContext}
          mode={mode}
          view={view}
          onView={onView}
          select={select}
          onNavigate={onNavigate}
          detailRef={detail}
          selection={selection}
          target={target}
          tree={tree}
          occurrences={occurrences}
          acceptanceReceipts={acceptanceReceipts}
          names={names}
          stale={stale}
          disabled={disabled}
          onOpenAcceptance={onOpenAcceptance}
          onDebugStep={onDebugStep}
          onLocateStory={onLocateStory}
          onFocusEntity={onFocusEntity}
          onViewConcept={onViewConcept}
          openDocumentation={openDocumentation}
        />
      </div>
    </section>
  );
}
