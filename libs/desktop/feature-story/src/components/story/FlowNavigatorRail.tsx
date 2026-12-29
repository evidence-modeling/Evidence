import type { AggregateStory } from '@evidence/schema';
import type { DeliveryStoryFlow } from '@evidence/desktop-contracts/delivery';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ContextKind, DomainStoryAST } from '@evidence/schema';
import {
  BusinessQuestionInbox,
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
  FlowNavigatorMaterials,
  FlowNavigatorReadRows,
  FlowNavigatorSupportingRows,
} from './FlowNavigatorSupportingRows';
import {
  rowClass,
  chevronClass,
  headingClass,
} from './flowNavigatorRailStyles';

type FlowNavigatorRailProps = {
  engineering?: boolean;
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
  readStories?: readonly { id: string; title: string }[];
  onOpenWhatIf?: () => void;
  onAskStep?: () => void;
  onOpenReadStory?: (id: string) => void;
  activeReadStoryId?: string;
  renderReadTools?: (id: string, title: string) => React.ReactNode;
  activeDomainRef?: string;
  activeDomainStoryId?: string;
  onOpenDomain?: (contextRef: string, domainStoryId?: string) => void;
  terminalWorkObjectRefs?: ReadonlySet<string>;
  triageItems?: readonly TriageItem[];
  decisionCount?: number;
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
const navigationScrollClass =
  'min-h-0 min-w-0 max-w-full flex-1 overflow-x-hidden overflow-y-auto overscroll-contain [&_[data-motion-disclosure]]:grid-cols-[minmax(0,1fr)]';

export function FlowNavigatorRail({
  engineering = false,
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
  activeReadStoryId,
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
  decisionCount,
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
  const materialsRef = useRef<HTMLDetailsElement>(null);
  const previouslyRevealedMaterials = useRef(false);
  const search = useFlowNavigatorSearch({
    searchIndex,
    engineering,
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
  const visibleReads = onOpenReadStory
    ? browseFilter === 'all' || browseFilter === 'reads'
      ? readStories
      : readStories.filter(({ id }) => !engineering && id === activeReadStoryId)
    : [];
  const supportingDomains = [...(contextKinds ?? [])].flatMap(([id, kind]) =>
    kind === 'domain' &&
    (browseFilter === 'all' || (!engineering && id === activeDomainRef))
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
    if (!engineering) return counts;
    for (const { storyId, steps } of coverage ?? []) {
      let bound = 0;
      for (const { routeId } of steps) if (routeId !== null) bound++;
      counts.set(storyId, { bound, total: steps.length });
    }
    return counts;
  }, [coverage, engineering]);
  const selectedStoryId = controls.selectedStoryId;
  const storiesInJourneys = useMemo(() => {
    const ids = new Set<string>();
    if (!engineering && browseFilter === 'all')
      for (const journey of journeys)
        for (const { storyId } of journey.steps) ids.add(storyId);
    return ids;
  }, [engineering, browseFilter, journeys]);
  const { byContext, referenceStories } = useMemo(() => {
    const byContext = new Map<string, FlowNavigatorTreeRow[]>();
    const referenceStories = new Map<string, FlowNavigatorTreeRow[]>();
    const addStory = (row: FlowNavigatorTreeRow) => {
      const { story } = row;
      const selected = !engineering && story.id === selectedStoryId;
      if (
        !selected &&
        (browseFilter === 'journeys' ||
          browseFilter === 'reads' ||
          (browseFilter === 'breach' && story.kind !== 'breach_branch'))
      )
        return;
      const destination =
        !engineering &&
        browseFilter === 'all' &&
        ((!selected && storiesInJourneys.has(story.id)) ||
          contextKinds?.get(story.primaryContextRef) === 'domain')
          ? referenceStories
          : byContext;
      const rows = destination.get(story.primaryContextRef);
      if (rows) rows.push(row);
      else destination.set(story.primaryContextRef, [row]);
    };
    for (const { root, branches, isOrphanDraft, lineageStatus } of groups) {
      addStory({
        story: root,
        draft: isOrphanDraft ? lineageStatus : undefined,
      });
      for (const branch of branches) addStory({ story: branch.story, branch });
    }
    return { byContext, referenceStories };
  }, [
    browseFilter,
    groups,
    engineering,
    storiesInJourneys,
    contextKinds,
    selectedStoryId,
  ]);
  const selectedContext = stories.find(
    ({ id }) => id === selectedStoryId,
  )?.primaryContextRef;
  const selectedReference =
    selectedContext !== undefined &&
    referenceStories
      .get(selectedContext)
      ?.some(({ story }) => story.id === selectedStoryId);
  useLayoutEffect(() => {
    const details = materialsRef.current;
    const reveal = !!(
      activeDomainRef ||
      activeReadStoryId ||
      selectedReference ||
      browseFilter === 'reads'
    );
    if (details && (reveal || previouslyRevealedMaterials.current))
      details.open = reveal;
    previouslyRevealedMaterials.current = reveal;
  }, [
    engineering,
    activeDomainRef,
    activeDomainStoryId,
    activeReadStoryId,
    selectedReference,
    browseFilter,
    focusedReading,
  ]);
  const selectionSource = location?.source;
  const selectionNonce = location?.nonce;
  useLayoutEffect(() => {
    if (
      engineering ||
      !selectedStoryId ||
      !selectionSource ||
      selectionSource === 'tree'
    )
      return;
    if (selectedContext)
      setContextOverrides((current) =>
        current.get(selectedContext) === true
          ? current
          : new Map(current).set(selectedContext, true),
      );
    else
      setJourneyOverrides((current) =>
        current.get(selectedStoryId) === true
          ? current
          : new Map(current).set(selectedStoryId, true),
      );
  }, [
    engineering,
    selectedStoryId,
    selectedContext,
    selectionSource,
    selectionNonce,
  ]);
  const visibleJourneys = journeys.filter(
    ({ kind, exception, flowId }) =>
      (!engineering && flowId === selectedStoryId) ||
      (browseFilter !== 'stories' &&
        browseFilter !== 'reads' &&
        (browseFilter !== 'breach' || kind === 'breach_branch' || exception)),
  );
  const visibleStructural = engineering
    ? browseFilter === 'all'
      ? structuralFlows
      : []
    : structuralFlows.filter(({ flowId }) => flowId === selectedStoryId);
  const hasFlows = !!(
    stories.length ||
    journeys.length ||
    structuralFlows.length ||
    readStories.length ||
    [...(contextKinds?.values() ?? [])].includes('domain')
  );
  const followSelection =
    !engineering ||
    !location ||
    location.source === 'initial' ||
    location.source === 'tree';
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
      aria-label={engineering ? '当前流程步骤' : '当前故事步骤'}
      className="ms-3 mt-1 mb-1 grid min-w-0 grid-cols-[minmax(0,1fr)] gap-px border-s border-border ps-1.5"
    >
      {steps.map(
        (
          { id, label, detail, businessDetail, step, unready, destination },
          index,
        ) => {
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
              title={[label, engineering ? detail : businessDetail]
                .filter(Boolean)
                .join(' · ')}
              aria-label={engineering ? undefined : label}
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
                {engineering && detail && (
                  <span className="sr-only"> · {detail}</span>
                )}
              </span>
              {engineering && unready && (
                <span
                  aria-hidden="true"
                  className="ms-auto size-1.5 shrink-0 rounded-full bg-warning"
                />
              )}
            </button>
          );
        },
      )}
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
        engineering={engineering}
        activeActKey={selected ? currentAct : undefined}
        activeSteps={selected ? selectedSteps : undefined}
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
    if (materialsRef.current) materialsRef.current.open = expanded;
    if (!expanded && engineering) setInboxCollapseCount((count) => count + 1);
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
    focusedReading,
    showingResults,
    contextOverrides,
    journeyOverrides,
  ]);
  const currentTitle = currentJourney?.flowTitle ?? steps[0]?.group;
  const Rail = engineering ? 'aside' : 'nav';
  const railLabel = engineering ? '业务流' : '业务故事';
  if (focusedReading && currentTitle) {
    return (
      <Rail
        aria-label={railLabel}
        className="flex h-full min-w-0 flex-col border-r border-border bg-surface"
      >
        <div className="flex items-center justify-between gap-1 border-b border-border p-2">
          <Button variant="ghost" size="sm" onClick={onExitFocus}>
            <ListTree aria-hidden="true" />{' '}
            {engineering ? '全部流程' : '全部故事'}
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
          {currentJourney ? renderActs(currentJourney) : selectedSteps}
        </div>
      </Rail>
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
    <Rail
      aria-label={railLabel}
      className="flex h-full w-full min-w-0 flex-col border-r border-border bg-surface"
    >
      <div className="flex h-[52px] shrink-0 items-center justify-between gap-1 px-4">
        <h2 className="min-w-0 truncate text-sm font-semibold">
          {engineering ? '流程导航' : '业务故事'}
        </h2>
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
      <FlowNavigatorSearchControls
        {...search.controls}
        searchRef={searchRef}
        engineering={engineering}
      />
      {filtered && (
        <div className="flex shrink-0 justify-end px-2 pb-1">
          <Button variant="ghost" size="xs" onClick={search.clearFilters}>
            清除筛选
          </Button>
        </div>
      )}
      <div
        ref={listRef}
        data-navigator-scrollport=""
        className={cn(navigationScrollClass, 'px-2.5 pt-2.5 pb-2')}
      >
        {!engineering && triageControls && (
          <BusinessQuestionInbox
            decisionCount={decisionCount ?? triageItems.length}
            optionalCount={discussions?.pending.length ?? 0}
            onOpen={triageControls.onList}
          />
        )}
        {engineering && onSelectTriageItem && (
          <TriageInboxSection
            items={triageItems}
            onSelect={onSelectTriageItem}
            collapseCount={inboxCollapseCount}
            activeItem={activeTriageItem ?? location?.item}
            controls={triageControls}
            onAskStep={onAskStep}
          />
        )}
        {engineering && discussions && (
          <DiscussionInboxSection
            {...discussions}
            collapseCount={inboxCollapseCount}
          />
        )}
        {showingResults && (
          <FlowNavigatorSearchResults
            {...search.searchResults}
            hasFlows={hasFlows}
            engineering={engineering}
          />
        )}
        <div hidden={showingResults}>
          {engineering && favoritesSection}
          <FlowNavigatorJourneyRows
            journeys={visibleJourneys}
            engineering={engineering}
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
            engineering={engineering}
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
              aria-label={
                engineering ? FLOW_SECTION_LABELS.structural : '预览故事'
              }
            >
              <h3 className={headingClass}>
                {engineering ? FLOW_SECTION_LABELS.structural : '预览故事'}
              </h3>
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
          <FlowNavigatorMaterials
            engineering={engineering}
            materialsRef={materialsRef}
            available={
              !!(
                referenceStories.size ||
                visibleReads.length ||
                supportingDomains.length ||
                visibleServices.length ||
                favoriteRows.length
              )
            }
          >
            {!engineering && favoritesSection}
            {!engineering && (
              <FlowNavigatorStoryTree
                byContext={referenceStories}
                engineering={false}
                heading="可单独阅读的故事"
                contextLabels={contextLabels}
                contextOverrides={contextOverrides}
                onContextToggle={onContextToggle}
                disclosure={disclosure}
                selectedStoryId={selectedStoryId}
                onSelectFlow={controls.onSelectFlow}
                selectedSteps={selectedSteps}
                coverage={countsByFlow}
                followSelection
                filterActive={false}
                filtered={filtered}
              />
            )}
            <FlowNavigatorSupportingRows
              engineering={engineering}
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
              activeReadStoryId={activeReadStoryId}
              onOpenReadStory={onOpenReadStory}
              renderReadTools={renderReadTools}
              filtered={filtered}
            />
          </FlowNavigatorMaterials>
          {!byContext.size &&
            !visibleJourneys.length &&
            !visibleStructural.length &&
            !visibleReads.length &&
            !referenceStories.size &&
            !supportingDomains.length &&
            !visibleServices.length && (
              <Empty>
                <EmptyTitle role="status">
                  {hasFlows
                    ? engineering
                      ? '没有匹配的业务流'
                      : '没有匹配的故事或资料'
                    : engineering
                      ? '暂无业务流'
                      : '暂无业务故事'}
                </EmptyTitle>
              </Empty>
            )}
        </div>
      </div>
    </Rail>
  );
}
