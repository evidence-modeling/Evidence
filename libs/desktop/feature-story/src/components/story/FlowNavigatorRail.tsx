import type { AggregateStory } from '@evidence/schema';
import type { DeliveryStoryFlow } from '@evidence/desktop-contracts/delivery';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ContextKind, DomainStoryAST } from '@evidence/schema';
import {
  DiscussionInboxSection,
  TriageInboxSection,
} from './TriageInboxSection';
import { type StorySearchResult } from '../../model/storySearch';
import type {
  StoryLocation,
  StoryLocationRequest,
} from '../../model/storyLocation';
import type { TriageItem } from '../../model/triageItems';
import type { SupportingService } from '../../model/supportingStorySources';
import {
  buildStoryFlowGroups,
  storyActKeyOf,
  type FlowScenarioTrace,
  type FlowPrefixProgress,
} from '@evidence/model-core';
import {
  ChevronRight,
  ChevronsDown,
  ChevronsUp,
  ListTree,
  Workflow,
} from 'lucide-react';
import {
  Button,
  cn,
  DisclosureContent,
  Empty,
  EmptyTitle,
  FLOW_SECTION_LABELS,
} from '@evidence/desktop-ui-kit';
import {
  FlowNavigatorSearchControls,
  FlowNavigatorSearchResults,
  useFlowNavigatorSearch,
} from './FlowNavigatorRailSearch';
import {
  FlowNavigatorStoryTree,
  type FlowNavigatorCoverage,
  type FlowNavigatorDisclosure,
  type FlowNavigatorTreeRow,
} from './FlowNavigatorStoryTree';
import {
  FlowNavigatorJourneyActs,
  FlowNavigatorJourneyRows,
} from './FlowNavigatorJourneyRows';
import {
  FlowNavigatorReadRows,
  FlowNavigatorSupportingRows,
} from './FlowNavigatorSupportingRows';
import {
  rowClass,
  chevronClass,
  headingClass,
} from './flowNavigatorRailStyles';

type FlowNavigatorRailProps = {
  searchIndex?: readonly StorySearchResult[];
  detailsLoading?: boolean;
  onOpenSearchResult?: (result: StorySearchResult) => void;
  onLocate?: (location: StoryLocation) => boolean;
  favorites?: ReadonlySet<string>;
  location?: StoryLocationRequest;
  searchRef?: React.Ref<HTMLInputElement>;
  focusedReading?: boolean;
  onExitFocus?: () => void;
  closeOverlay?: React.ReactNode;
  flowProgress?: ReadonlyMap<string, FlowPrefixProgress>;
  coverage?: readonly DeliveryStoryFlow[];
  stories: readonly DomainStoryAST[];
  structuralFlows?: readonly FlowScenarioTrace[];
  journeys?: readonly FlowScenarioTrace[];
  contextLabels?: ReadonlyMap<string, string>;
  contextKinds?: ReadonlyMap<string, ContextKind>;
  domainStories?: readonly AggregateStory[];
  supportingServices?: readonly SupportingService[];
  onOpenSupportingCredential?: (
    serviceId: string,
    credentialId: string,
  ) => void;
  readStories?: readonly { id: string; title: string }[];
  onOpenWhatIf?: () => void;
  onAskStep?: () => void;
  onOpenReadStory?: (id: string) => void;
  renderReadTools?: (id: string, title: string) => React.ReactNode;
  activeDomainRef?: string;
  activeDomainStoryId?: string;
  onOpenDomain?: (contextRef: string, domainStoryId?: string) => void;
  terminalWorkObjectRefs?: ReadonlySet<string>;
  triageItems?: readonly TriageItem[];
  triageControls?: React.ComponentProps<typeof TriageInboxSection>['controls'];
  discussions?: Omit<
    React.ComponentProps<typeof DiscussionInboxSection>,
    'collapseCount'
  >;
  activeTriageItem?: Pick<TriageItem, 'kind' | 'id'>;
  activeStep?: number | null;
  onSelectTriageItem?: (item: TriageItem) => void;
  selectedStoryId: string | null;
  onSelectFlow: (storyId: string | null) => void;
  onPreviewStep: (sequence: number | null) => void;
};

const noResults: readonly StorySearchResult[] = [];

export function FlowNavigatorRail({
  searchIndex = noResults,
  detailsLoading,
  onOpenSearchResult,
  onLocate,
  favorites,
  location,
  searchRef,
  focusedReading,
  onExitFocus,
  closeOverlay,
  stories,
  coverage,
  flowProgress,
  structuralFlows = [],
  journeys = [],
  contextLabels,
  contextKinds,
  domainStories = [],
  readStories = [],
  onOpenReadStory,
  renderReadTools,
  onOpenWhatIf,
  onAskStep,
  activeDomainRef,
  activeDomainStoryId,
  onOpenDomain,
  supportingServices = [],
  onOpenSupportingCredential,
  terminalWorkObjectRefs,
  triageItems = [],
  triageControls,
  discussions,
  activeTriageItem,
  activeStep,
  onSelectTriageItem,
  ...controls
}: FlowNavigatorRailProps) {
  const [disclosure, setDisclosure] = useState<FlowNavigatorDisclosure>();
  const [inboxCollapseCount, setInboxCollapseCount] = useState(0);
  const [contextOverrides, setContextOverrides] = useState(
    new Map<string, boolean>(),
  );
  const [reopened, setReopened] = useState<string>();
  const [journeyOverrides, setJourneyOverrides] = useState(
    new Map<string, boolean>(),
  );
  const storyTitles = useMemo(
    () => new Map(stories.map(({ id, title }) => [id, title])),
    [stories],
  );
  const [favoritesClosed, setFavoritesClosed] = useState(false);
  const previousFavorites = useRef(favorites);
  useLayoutEffect(() => {
    if (
      favorites &&
      [...favorites].some((id) => !previousFavorites.current?.has(id))
    )
      setFavoritesClosed(false);
    previousFavorites.current = favorites;
  }, [favorites]);
  const listRef = useRef<HTMLDivElement>(null);
  const search = useFlowNavigatorSearch({
    searchIndex,
    listRef,
    detailsLoading,
    onOpenSearchResult,
  });
  const { browseFilter, filtered, showingResults } = search;
  const steps = useMemo(
    () =>
      searchIndex.filter(
        ({ step, destination }) =>
          step &&
          destination.kind === 'flow' &&
          destination.location.flowId === controls.selectedStoryId &&
          !destination.location.fieldName &&
          !destination.location.engineering &&
          !destination.location.item,
      ),
    [searchIndex, controls.selectedStoryId],
  );
  const favoriteRows = searchIndex.filter(
    ({ destination, type, breach }) =>
      destination.kind === 'flow' &&
      !destination.location.stepKey &&
      favorites?.has(destination.location.flowId) &&
      (browseFilter === 'all' ||
        (browseFilter === 'breach' ? breach : type === browseFilter)),
  );
  const visibleReads =
    (browseFilter === 'all' || browseFilter === 'reads') && onOpenReadStory
      ? readStories
      : [];
  const supportingDomains = [...(contextKinds ?? [])].flatMap(([id, kind]) =>
    kind === 'domain' && browseFilter === 'all'
      ? [
          {
            id,
            label: contextLabels?.get(id) ?? id,
            stories: domainStories.filter((story) => story.contextRef === id),
          },
        ]
      : [],
  );
  const visibleServices =
    browseFilter === 'all' && onOpenSupportingCredential
      ? supportingServices
      : [];
  const groups = useMemo(() => buildStoryFlowGroups(stories), [stories]);
  const countsByFlow = useMemo(() => {
    const counts = new Map<string, FlowNavigatorCoverage>();
    for (const { storyId, steps, journey } of coverage ?? []) {
      const local = journey
        ? steps
        : steps.filter(({ origin }) => origin === 'local');
      counts.set(storyId, {
        bound: local.filter(({ routeId }) => routeId !== null).length,
        total: local.length,
      });
    }
    return counts;
  }, [coverage]);
  const byContext = useMemo(() => {
    const byContext = new Map<string, FlowNavigatorTreeRow[]>();
    const addStory = (row: FlowNavigatorTreeRow) => {
      const { story } = row;
      if (browseFilter === 'breach' && story.kind !== 'breach_branch') return;
      const rows = byContext.get(story.primaryContextRef) ?? [];
      rows.push(row);
      byContext.set(story.primaryContextRef, rows);
    };
    if (browseFilter !== 'journeys' && browseFilter !== 'reads') {
      for (const { root, branches, isOrphanDraft, lineageStatus } of groups) {
        addStory({
          story: root,
          draft: isOrphanDraft ? lineageStatus : undefined,
        });
        for (const branch of branches)
          addStory({ story: branch.story, branch });
      }
    }
    return byContext;
  }, [browseFilter, groups]);
  const visibleJourneys =
    browseFilter === 'stories' || browseFilter === 'reads'
      ? []
      : journeys.filter(
          ({ kind, exception }) =>
            browseFilter !== 'breach' || kind === 'breach_branch' || exception,
        );
  const visibleStructural = browseFilter === 'all' ? structuralFlows : [];
  const hasFlows = !!(
    stories.length ||
    journeys.length ||
    structuralFlows.length ||
    readStories.length ||
    [...(contextKinds?.values() ?? [])].includes('domain')
  );
  const followSelection =
    !location || location.source === 'initial' || location.source === 'tree';
  const currentJourney = journeys.find(
    ({ flowId }) => flowId === controls.selectedStoryId,
  );
  const currentStep =
    activeStep == null
      ? currentJourney?.steps[0]
      : currentJourney?.steps.find(({ sequence }) => sequence === activeStep);
  const currentAct = currentStep && storyActKeyOf(currentStep);
  const selectedSteps = steps.length > 0 && (
    <section
      aria-label="当前流程步骤"
      className="ms-3 mt-1 mb-1 grid gap-px border-s border-border ps-1.5"
    >
      {steps.map(({ id, label, detail, step, unready, destination }, index) => {
        if (
          !step ||
          destination.kind !== 'flow' ||
          (currentAct && storyActKeyOf({ ref: step.key }) !== currentAct)
        )
          return null;
        return (
          <button
            key={id}
            type="button"
            className={cn(
              rowClass,
              'flex min-h-7 min-w-0 items-center gap-2 py-1 text-muted-foreground aria-[current=step]:bg-primary/8 aria-[current=step]:font-semibold aria-[current=step]:text-primary',
            )}
            aria-current={step.sequence === activeStep ? 'step' : undefined}
            title={[label, detail].filter(Boolean).join(' · ')}
            onClick={() =>
              onLocate?.({ ...destination.location, source: 'tree' })
            }
          >
            <span
              aria-hidden="true"
              className="shrink-0 text-[10px] font-normal tabular-nums"
            >
              {String(index + 1).padStart(2, '0')}
            </span>
            <span className="min-w-0 truncate">
              {step.entityLabel ?? label}
              {detail && <span className="sr-only"> · {detail}</span>}
            </span>
            {unready && (
              <span
                aria-hidden="true"
                className="ms-auto size-1.5 shrink-0 rounded-full bg-warning"
              />
            )}
          </button>
        );
      })}
      {onOpenWhatIf && activeStep != null && (
        <Button
          variant="ghost"
          size="xs"
          className="w-fit"
          onClick={onOpenWhatIf}
        >
          如果违约或超时
        </Button>
      )}
    </section>
  );
  const renderActs = (trace: FlowScenarioTrace) => {
    const selected = currentJourney === trace;
    return (
      <FlowNavigatorJourneyActs
        trace={trace}
        storyTitles={storyTitles}
        activeActKey={selected ? currentAct : undefined}
        activeSteps={selected && selectedSteps}
        onOpenAct={(stepKey) =>
          onLocate?.({ flowId: trace.flowId, stepKey, source: 'act' })
        }
      />
    );
  };
  const renderSteps = (id: string) =>
    controls.selectedStoryId === id &&
    (disclosure?.expanded !== false || reopened === id)
      ? selectedSteps
      : null;
  const toggleAll = () => {
    const expanded = disclosure?.expanded === false;
    setDisclosure({ expanded });
    setContextOverrides(new Map());
    setJourneyOverrides(new Map());
    setReopened(undefined);
    setFavoritesClosed(!expanded);
    if (!expanded) setInboxCollapseCount((count) => count + 1);
    controls.onPreviewStep(null);
  };
  const onContextToggle = (id: string, expanded: boolean) => {
    setContextOverrides((current) => new Map(current).set(id, expanded));
  };
  useLayoutEffect(() => {
    if (showingResults && !focusedReading) return;
    const current = listRef.current?.querySelector<HTMLElement>(
      '[aria-current="step"]',
    );
    current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [activeStep, controls.selectedStoryId, focusedReading, showingResults]);
  const currentTitle = currentJourney?.flowTitle ?? steps[0]?.group;
  if (focusedReading && currentTitle) {
    return (
      <aside
        aria-label="业务流"
        className="flex h-full min-w-0 flex-col border-r border-border bg-surface"
      >
        <div className="flex items-center justify-between gap-1 border-b border-border p-2">
          <Button variant="ghost" size="sm" onClick={onExitFocus}>
            <ListTree aria-hidden="true" /> 全部流程
          </Button>
          {closeOverlay}
        </div>
        <div
          ref={listRef}
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2"
        >
          <h2 className="px-2 py-3 text-sm font-semibold wrap-anywhere">
            {currentTitle}
          </h2>
          {currentJourney ? renderActs(currentJourney) : selectedSteps}
        </div>
      </aside>
    );
  }
  return (
    <aside
      aria-label="业务流"
      className="flex h-full w-full min-w-0 flex-col border-r border-border bg-surface"
    >
      <div className="flex h-[52px] shrink-0 items-center justify-between gap-1 px-4">
        <h2 className="min-w-0 truncate text-sm font-semibold">流程导航</h2>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={
              disclosure?.expanded === false ? '展开全部' : '折叠全部'
            }
            title={disclosure?.expanded === false ? '展开全部' : '折叠全部'}
            disabled={showingResults}
            onClick={toggleAll}
          >
            {disclosure?.expanded === false ? (
              <ChevronsDown size={14} aria-hidden="true" />
            ) : (
              <ChevronsUp size={14} aria-hidden="true" />
            )}
          </Button>
          {closeOverlay}
        </div>
      </div>
      <FlowNavigatorSearchControls {...search.controls} searchRef={searchRef} />
      {filtered && (
        <div className="flex shrink-0 justify-end px-2 pb-1">
          <Button variant="ghost" size="xs" onClick={search.clearFilters}>
            清除筛选
          </Button>
        </div>
      )}
      <div
        ref={listRef}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2.5 pt-2.5 pb-2"
      >
        {onSelectTriageItem && (
          <TriageInboxSection
            items={triageItems}
            onSelect={onSelectTriageItem}
            collapseCount={inboxCollapseCount}
            activeItem={activeTriageItem ?? location?.item}
            controls={triageControls}
            onAskStep={onAskStep}
          />
        )}
        {discussions && (
          <DiscussionInboxSection
            {...discussions}
            collapseCount={inboxCollapseCount}
          />
        )}
        {showingResults && (
          <FlowNavigatorSearchResults
            {...search.searchResults}
            hasFlows={hasFlows}
          />
        )}
        <div hidden={showingResults}>
          {favoriteRows.length > 0 && (
            <section aria-label="收藏" className="mb-2">
              <Button
                variant="ghost"
                size="xs"
                aria-expanded={!favoritesClosed}
                onClick={() => setFavoritesClosed((closed) => !closed)}
              >
                <ChevronRight
                  className={cn(chevronClass, !favoritesClosed && 'rotate-90')}
                  aria-hidden="true"
                />
                收藏
              </Button>
              <DisclosureContent open={!favoritesClosed}>
                {favoriteRows.map(
                  ({ id, label, destination }) =>
                    destination.kind === 'flow' && (
                      <button
                        key={id}
                        type="button"
                        className={cn(rowClass, 'aria-pressed:bg-accent')}
                        aria-pressed={
                          destination.location.flowId ===
                          controls.selectedStoryId
                        }
                        onClick={() =>
                          onLocate?.({
                            ...destination.location,
                            source: 'favorite',
                          })
                        }
                      >
                        {label}
                      </button>
                    ),
                )}
              </DisclosureContent>
            </section>
          )}
          <FlowNavigatorJourneyRows
            journeys={visibleJourneys}
            selectedStoryId={controls.selectedStoryId}
            onSelectFlow={(id) => {
              setReopened(id);
              controls.onSelectFlow(id);
            }}
            disclosure={disclosure}
            journeyOverrides={journeyOverrides}
            setJourneyOpen={(id, open) =>
              setJourneyOverrides((current) => new Map(current).set(id, open))
            }
            filtered={filtered}
            renderActs={renderActs}
          />
          <FlowNavigatorStoryTree
            byContext={byContext}
            contextLabels={contextLabels}
            contextKinds={contextKinds}
            contextOverrides={contextOverrides}
            onContextToggle={onContextToggle}
            disclosure={disclosure}
            selectedStoryId={controls.selectedStoryId}
            onSelectFlow={controls.onSelectFlow}
            selectedSteps={selectedSteps}
            coverage={countsByFlow}
            flowProgress={flowProgress}
            terminalWorkObjectRefs={terminalWorkObjectRefs}
            followSelection={followSelection}
            filterActive={search.controls.filter !== 'all'}
            filtered={filtered}
          />
          {visibleStructural.length > 0 && (
            <section
              data-no-motion={filtered || undefined}
              aria-label={FLOW_SECTION_LABELS.structural}
            >
              <h3 className={headingClass}>{FLOW_SECTION_LABELS.structural}</h3>
              {visibleStructural.map((trace) => (
                <div key={trace.flowId}>
                  <button
                    type="button"
                    className={cn(
                      rowClass,
                      'flex items-center gap-2 aria-pressed:bg-accent',
                    )}
                    title={trace.flowTitle}
                    aria-pressed={controls.selectedStoryId === trace.flowId}
                    onClick={() => {
                      setReopened(trace.flowId);
                      controls.onSelectFlow(trace.flowId);
                    }}
                  >
                    <Workflow
                      aria-hidden="true"
                      className="size-3.5 shrink-0 text-muted-foreground"
                    />
                    <span className="min-w-0 truncate">{trace.flowTitle}</span>
                  </button>
                  {renderSteps(trace.flowId)}
                </div>
              ))}
            </section>
          )}
          <FlowNavigatorSupportingRows
            supportingDomains={supportingDomains}
            visibleServices={visibleServices}
            activeDomainRef={activeDomainRef}
            activeDomainStoryId={activeDomainStoryId}
            onOpenDomain={onOpenDomain}
            onOpenSupportingCredential={onOpenSupportingCredential}
            disclosure={disclosure}
            contextOverrides={contextOverrides}
            onContextToggle={onContextToggle}
            reopened={reopened}
            onReopen={setReopened}
            filtered={filtered}
          />
          <FlowNavigatorReadRows
            visibleReads={visibleReads}
            onOpenReadStory={onOpenReadStory}
            renderReadTools={renderReadTools}
            filtered={filtered}
          />
          {!byContext.size &&
            !visibleJourneys.length &&
            !visibleStructural.length &&
            !visibleReads.length &&
            !supportingDomains.length &&
            !visibleServices.length && (
              <Empty>
                <EmptyTitle role="status">
                  {hasFlows ? '没有匹配的业务流' : '暂无业务流'}
                </EmptyTitle>
              </Empty>
            )}
        </div>
      </div>
    </aside>
  );
}
