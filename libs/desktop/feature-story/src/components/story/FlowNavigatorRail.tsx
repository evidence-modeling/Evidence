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
import { FlowNavigatorSupportingRows } from './FlowNavigatorSupportingRows';
import {
  FlowNavigatorSections,
  FlowNavigatorSourceRows,
  type NavigatorSources,
} from './FlowNavigatorSourceRows';
import {
  rowClass,
  chevronClass,
  headingClass,
} from './flowNavigatorRailStyles';
import { createFlowNavigatorNode } from './flowNavigatorNodeModel';

type FlowNavigatorRailProps = {
  engineering?: boolean;
  sources?: NavigatorSources;
  searchIndex?: readonly StorySearchResult[];
  detailsLoading?: boolean;
  onOpenSearchResult?: (result: StorySearchResult) => boolean | void;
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
  onOpenWhatIf?: () => void;
  onAskStep?: () => void;
  activeDomainRef?: string;
  activeDomainStoryId?: string;
  onOpenDomain?: (contextRef: string, domainStoryId?: string) => void;
  terminalWorkObjectRefs?: ReadonlySet<string>;
  triageItems?: readonly TriageItem[];
  triageControls?: React.ComponentProps<typeof TriageInboxSection>['controls'];
  discussions?: Omit<
    React.ComponentProps<typeof DiscussionInboxSection>,
    'disclosure'
  >;
  activeTriageItem?: Pick<TriageItem, 'kind' | 'id'>;
  activeStep?: number | null;
  onSelectTriageItem?: (item: TriageItem) => void;
  selectedStoryId: string | null;
  onSelectFlow: (storyId: string | null) => void;
  onPreviewStep: (sequence: number | null) => void;
};

const noResults: readonly StorySearchResult[] = [];
const navigationScrollClass =
  'min-h-0 min-w-0 max-w-full flex-1 overflow-x-hidden overflow-y-auto overscroll-contain [&_[data-motion-disclosure]]:grid-cols-[minmax(0,1fr)]';

export function FlowNavigatorRail({
  engineering = false,
  sources,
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
  const currentSource =
    engineering || sources?.current?.type === 'business_story'
      ? sources?.current
      : undefined;
  const selectedStoryId = currentSource ? null : controls.selectedStoryId;
  const sourcePosition = currentSource && {
    id: currentSource.id,
    key:
      currentSource.type === 'business_story'
        ? sources?.sectionId
        : sources?.stepRef,
  };
  const [collapsedSource, setCollapsedSource] =
    useState<typeof sourcePosition>();
  // A fold applies only to the reading position where it was requested.
  if (
    collapsedSource &&
    (collapsedSource.id !== sourcePosition?.id ||
      collapsedSource.key !== sourcePosition?.key)
  )
    setCollapsedSource(undefined);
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
    engineering,
    listRef,
    detailsLoading,
    onOpenSearchResult,
  });
  const { filtered, showingResults } = search;
  const { filter: browseFilter } = search.controls;
  const steps = useMemo(
    () =>
      selectedStoryId === null
        ? noResults
        : searchIndex.filter(
            ({ step, destination }) =>
              step &&
              destination.kind === 'flow' &&
              destination.location.flowId === selectedStoryId &&
              !destination.location.fieldName &&
              !destination.location.engineering &&
              !destination.location.item,
          ),
    [searchIndex, selectedStoryId],
  );
  const favoriteRows = searchIndex.filter(
    ({ destination, type, breach }) =>
      destination.kind === 'flow' &&
      !destination.location.stepKey &&
      favorites?.has(destination.location.flowId) &&
      (browseFilter === 'all' ||
        (browseFilter === 'breach' ? breach : type === browseFilter)),
  );
  const showAll = engineering && browseFilter === 'all';
  const business =
    browseFilter === 'all' || browseFilter === 'business'
      ? (sources?.set.businessStories ?? [])
      : [];
  const domains =
    showAll || browseFilter === 'domain'
      ? (sources?.set.domainStories ?? [])
      : [];
  const fulfillments =
    showAll || browseFilter === 'fulfillment'
      ? (sources?.set.fulfillmentStories ?? [])
      : browseFilter === 'breach'
        ? (sources?.set.fulfillmentStories.filter(
            (story) => story.kind === 'breach_branch',
          ) ?? [])
        : [];
  const projectedJourneyNodes = useMemo(
    () =>
      [...journeys, ...structuralFlows].map((trace) =>
        createFlowNavigatorNode(
          trace.journey ? 'journey' : 'flow',
          trace.flowId,
          trace.flowTitle,
          { engineeringOnly: true, sourceId: trace.flowId },
        ),
      ),
    [journeys, structuralFlows],
  );
  const projectedJourneyIds = useMemo(
    () =>
      new Set(
        projectedJourneyNodes
          .map(({ sourceId }) => sourceId)
          .filter((id): id is string => !!id),
      ),
    [projectedJourneyNodes],
  );
  const sourceFulfillments = fulfillments.filter(
    ({ id, title }) =>
      !projectedJourneyIds.has(
        createFlowNavigatorNode('fulfillment-source', id, title).sourceId ?? id,
      ),
  );
  const supportingDomains = [...(contextKinds ?? [])].flatMap(([id, kind]) =>
    kind === 'domain' && showAll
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
    showAll && onOpenSupportingCredential ? supportingServices : [];
  const groups = useMemo(
    () => (engineering ? buildStoryFlowGroups(stories) : []),
    [engineering, stories],
  );
  const countsByFlow = useMemo(() => {
    const counts = new Map<string, FlowNavigatorCoverage>();
    if (!engineering) return counts;
    for (const { storyId, steps } of coverage ?? []) {
      let bound = 0;
      for (const { routeId } of steps) if (routeId !== null) bound++;
      counts.set(storyId, { bound, total: steps.length });
    }
    return counts;
  }, [coverage, engineering]);
  const byContext = useMemo(() => {
    const byContext = new Map<string, FlowNavigatorTreeRow[]>();
    if (browseFilter === 'business' || browseFilter === 'domain')
      return byContext;
    const addStory = (row: FlowNavigatorTreeRow) => {
      const { story } = row;
      if (browseFilter === 'breach' && story.kind !== 'breach_branch') return;
      const rows = byContext.get(story.primaryContextRef);
      if (rows) rows.push(row);
      else byContext.set(story.primaryContextRef, [row]);
    };
    for (const { root, branches, isOrphanDraft, lineageStatus } of groups) {
      addStory({
        story: root,
        draft: isOrphanDraft ? lineageStatus : undefined,
      });
      for (const branch of branches) addStory({ story: branch.story, branch });
    }
    return byContext;
  }, [browseFilter, groups]);
  const visibleJourneys = engineering
    ? journeys.filter(
        ({ kind, exception }) =>
          showAll ||
          browseFilter === 'fulfillment' ||
          (browseFilter === 'breach' &&
            (kind === 'breach_branch' || exception)),
      )
    : [];
  const visibleStructural = showAll ? structuralFlows : [];
  const hasFlows = !!(
    sources?.set.businessStories.length ||
    (engineering &&
      (stories.length ||
        journeys.length ||
        structuralFlows.length ||
        sources?.set.domainStories.length ||
        sources?.set.fulfillmentStories.length ||
        supportingServices.length ||
        [...(contextKinds?.values() ?? [])].includes('domain')))
  );
  const followSelection =
    !location || location.source === 'initial' || location.source === 'tree';
  const currentJourney = journeys.find(
    ({ flowId }) => flowId === selectedStoryId,
  );
  const currentStep =
    activeStep == null
      ? currentJourney?.steps[0]
      : currentJourney?.steps.find(({ sequence }) => sequence === activeStep);
  const currentAct = currentStep && storyActKeyOf(currentStep);
  const selectedSteps = engineering && steps.length > 0 && (
    <section
      aria-label="当前流程步骤"
      className="ms-3 mt-1 mb-1 grid min-w-0 grid-cols-[minmax(0,1fr)] gap-px border-s border-border ps-1.5"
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
            data-navigator-step=""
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
          className="w-fit max-w-full whitespace-normal"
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
        activeSteps={selected ? selectedSteps : undefined}
        onOpenAct={(stepKey) =>
          onLocate?.({ flowId: trace.flowId, stepKey, source: 'act' })
        }
      />
    );
  };
  const renderSteps = (id: string) =>
    selectedStoryId === id &&
    (disclosure?.expanded !== false || reopened === id)
      ? selectedSteps
      : null;
  const toggleAll = () => {
    const expanded = disclosure?.expanded === false;
    setDisclosure({ expanded });
    setCollapsedSource(expanded ? undefined : sourcePosition);
    setContextOverrides(new Map());
    setJourneyOverrides(new Map());
    setReopened(undefined);
    setFavoritesClosed(!expanded);
    controls.onPreviewStep(null);
  };
  const onContextToggle = (id: string, expanded: boolean) => {
    setContextOverrides((current) => new Map(current).set(id, expanded));
  };
  useLayoutEffect(() => {
    if (showingResults && !focusedReading) return;
    const list = listRef.current;
    const current = list?.querySelector<HTMLElement>(
      '[data-navigator-step][aria-current="step"]:not([inert] *)',
    );
    if (!list || !current || !current.getClientRects().length) return;
    const viewport = list.getBoundingClientRect();
    const row = current.getBoundingClientRect();
    if (row.top < viewport.top) list.scrollTop += row.top - viewport.top;
    else if (row.bottom > viewport.bottom)
      list.scrollTop += row.bottom - viewport.bottom;
  }, [
    activeStep,
    selectedStoryId,
    currentSource?.id,
    sources?.sectionId,
    sources?.stepRef,
    collapsedSource,
    focusedReading,
    showingResults,
    contextOverrides,
    journeyOverrides,
  ]);
  const currentTitle =
    currentSource?.title ??
    (engineering ? (currentJourney?.flowTitle ?? steps[0]?.group) : undefined);
  const railRole = engineering ? 'complementary' : 'navigation';
  const railLabel = engineering ? '业务流' : '业务故事';
  if (focusedReading && currentTitle) {
    return (
      <div
        role={railRole}
        aria-label={railLabel}
        className="flex h-full min-w-0 flex-col border-r border-border bg-surface"
      >
        <div className="flex items-center justify-between gap-1 border-b border-border p-2">
          <Button variant="ghost" size="sm" onClick={onExitFocus}>
            <ListTree aria-hidden="true" />{' '}
            {engineering ? '全部工程故事' : '全部故事'}
          </Button>
          {closeOverlay}
        </div>
        <div
          ref={listRef}
          data-navigator-scrollport=""
          className={cn(navigationScrollClass, 'p-2')}
        >
          <h2 className="px-2 py-3 text-sm font-semibold wrap-anywhere">
            {currentTitle}
          </h2>
          {sources && currentSource ? (
            <FlowNavigatorSections story={currentSource} sources={sources} />
          ) : currentJourney ? (
            renderActs(currentJourney)
          ) : (
            selectedSteps
          )}
        </div>
      </div>
    );
  }
  const favoritesSection = favoriteRows.length > 0 && (
    <section aria-label="收藏" className={engineering ? 'mb-2' : undefined}>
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
                className={cn(
                  rowClass,
                  'block truncate aria-pressed:bg-accent',
                )}
                title={label}
                aria-pressed={destination.location.flowId === selectedStoryId}
                onClick={() =>
                  onLocate?.({ ...destination.location, source: 'favorite' })
                }
              >
                {label}
              </button>
            ),
        )}
      </DisclosureContent>
    </section>
  );
  return (
    <div
      role={railRole}
      aria-label={railLabel}
      className="flex h-full w-full min-w-0 flex-col border-r border-border bg-surface"
    >
      <div className="flex h-[52px] shrink-0 items-center justify-between gap-1 px-4">
        <h2 className="min-w-0 truncate text-sm font-semibold">故事导航</h2>
        <div className="flex shrink-0 items-center gap-1">
          {filtered && (
            <Button variant="ghost" size="xs" onClick={search.clearFilters}>
              清除筛选
            </Button>
          )}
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
      <FlowNavigatorSearchControls
        {...search.controls}
        searchRef={searchRef}
        engineering={engineering}
      />
      <div
        ref={listRef}
        data-navigator-scrollport=""
        className={cn(navigationScrollClass, 'px-2.5 pt-2.5 pb-2')}
      >
        {(onSelectTriageItem || discussions || triageControls) && (
          <section
            aria-label="收件箱"
            className="mb-2 rounded-lg border border-border px-1 py-1.5"
          >
            <div className="flex min-h-6 items-center justify-between ps-2">
              <h3 className="text-[11px] font-semibold text-muted-foreground">
                收件箱
              </h3>
              {triageControls && (
                <Button
                  size="xs"
                  variant="ghost"
                  aria-haspopup="dialog"
                  onClick={triageControls.onList}
                >
                  完整清单
                </Button>
              )}
            </div>
            {onSelectTriageItem && (
              <TriageInboxSection
                items={triageItems}
                onSelect={onSelectTriageItem}
                disclosure={disclosure}
                activeItem={activeTriageItem ?? location?.item}
                controls={triageControls}
                onAskStep={onAskStep}
              />
            )}
            {discussions && (
              <DiscussionInboxSection
                {...discussions}
                disclosure={disclosure}
              />
            )}
          </section>
        )}
        {showingResults && (
          <FlowNavigatorSearchResults
            {...search.searchResults}
            hasFlows={hasFlows}
            engineering={engineering}
          />
        )}
        <div hidden={showingResults}>
          {sources && (
            <FlowNavigatorSourceRows
              sources={sources}
              business={business}
              domains={domains}
              fulfillments={sourceFulfillments}
              engineering={engineering}
              expandAll={disclosure?.expanded === true}
              currentExpanded={!collapsedSource}
              onToggleCurrent={() =>
                setCollapsedSource(collapsedSource ? undefined : sourcePosition)
              }
            />
          )}
          {engineering && favoritesSection}
          {(visibleJourneys.length > 0 || byContext.size > 0) && (
            <section aria-label="履约详情导航">
              <h3 className={headingClass}>工程流程</h3>
              <FlowNavigatorJourneyRows
                journeys={visibleJourneys}
                selectedStoryId={selectedStoryId}
                onSelectFlow={(id) => {
                  setReopened(id);
                  controls.onSelectFlow(id);
                }}
                disclosure={disclosure}
                journeyOverrides={journeyOverrides}
                setJourneyOpen={(id, open) =>
                  setJourneyOverrides((current) =>
                    new Map(current).set(id, open),
                  )
                }
                filtered={filtered}
                renderActs={renderActs}
              />
              <FlowNavigatorStoryTree
                key={browseFilter === 'breach' ? 'branches' : 'stories'}
                byContext={byContext}
                contextLabels={contextLabels}
                contextKinds={contextKinds}
                contextOverrides={contextOverrides}
                onContextToggle={onContextToggle}
                disclosure={disclosure}
                selectedStoryId={selectedStoryId}
                onSelectFlow={controls.onSelectFlow}
                selectedSteps={selectedSteps}
                coverage={countsByFlow}
                flowProgress={flowProgress}
                terminalWorkObjectRefs={terminalWorkObjectRefs}
                followSelection={followSelection}
                filterActive={browseFilter !== 'all'}
                filtered={filtered}
              />
            </section>
          )}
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
                    aria-pressed={selectedStoryId === trace.flowId}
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
          {!business.length &&
            !domains.length &&
            !sourceFulfillments.length &&
            !byContext.size &&
            !visibleJourneys.length &&
            !visibleStructural.length &&
            !supportingDomains.length &&
            !visibleServices.length && (
              <Empty>
                <EmptyTitle role="status">
                  {hasFlows
                    ? engineering
                      ? '没有匹配的业务流'
                      : '没有匹配的业务故事'
                    : engineering
                      ? '暂无业务流'
                      : '暂无业务故事'}
                </EmptyTitle>
              </Empty>
            )}
        </div>
      </div>
    </div>
  );
}
