import {
  useId,
  useMemo,
  useState,
  type KeyboardEvent,
  type Ref,
  type RefObject,
} from 'react';
import { ListFilter, Search } from 'lucide-react';
import {
  Button,
  cn,
  Empty,
  EmptyTitle,
  FLOW_SECTION_LABELS,
  Input,
  SelectField,
  SelectItem,
  STORY_ROLE_BADGES,
} from '@evidence/desktop-ui-kit';
import { searchStories, type StorySearchResult } from '../../model/storySearch';
import { headingClass } from './flowNavigatorRailStyles';

const filters = {
  all: '全部类型',
  journeys: STORY_ROLE_BADGES.journey.label,
  stories: FLOW_SECTION_LABELS.stories,
  breach: STORY_ROLE_BADGES.breach.label,
  reads: '查阅故事',
} as const;
type Filter = keyof typeof filters;

type SearchControls = {
  query: string;
  filter: Filter;
  onlyUnready: boolean;
  resultsId?: string;
  activeResultDomId?: string;
  onQuery: (value: string) => void;
  onSearchKey: (event: KeyboardEvent<HTMLInputElement>) => void;
  onFilter: (filter: Filter) => void;
  onToggleUnready: () => void;
};

type SearchResults = {
  resultsId: string;
  updating: boolean;
  resultGroups: ReadonlyMap<string, readonly StorySearchResult[]>;
  resultIndexes: ReadonlyMap<string, number>;
  activeResult?: StorySearchResult;
  onOpenSearchResult?: (result: StorySearchResult) => void;
};

export function useFlowNavigatorSearch({
  searchIndex,
  engineering,
  listRef,
  detailsLoading,
  onOpenSearchResult,
}: {
  searchIndex: readonly StorySearchResult[];
  engineering: boolean;
  listRef: RefObject<HTMLDivElement | null>;
  detailsLoading?: boolean;
  onOpenSearchResult?: (result: StorySearchResult) => boolean | void;
}) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [browseFilter, setBrowseFilter] = useState<Filter>('all');
  const [unreadyFilter, setOnlyUnready] = useState(false);
  const onlyUnready = engineering && unreadyFilter;
  const resultsId = useId();
  const [activeResultId, setActiveResultId] = useState<string>();
  const showingResults = !!query.trim() || onlyUnready;
  const results = useMemo(() => {
    const matches = searchStories(searchIndex, query, filter, onlyUnready);
    return engineering
      ? matches
      : matches.filter(({ destination }) =>
          destination.kind === 'flow'
            ? !destination.location.engineering
            : destination.kind !== 'read' || !destination.routeId,
        );
  }, [searchIndex, query, filter, onlyUnready, engineering]);
  const resultGroups = new Map<string, StorySearchResult[]>();
  for (const row of results) {
    const group = resultGroups.get(row.groupId) ?? [];
    group.push(row);
    resultGroups.set(row.groupId, group);
  }
  const orderedResults = [...resultGroups.values()].flat();
  const activeResult =
    orderedResults.find(({ id }) => id === activeResultId) ?? orderedResults[0];
  const resultIndexes = new Map(
    orderedResults.map(({ id }, index) => [id, index]),
  );
  const activeResultIndex = activeResult
    ? resultIndexes.get(activeResult.id)!
    : -1;
  const filtered = showingResults || filter !== 'all';
  const clearFilters = () => {
    setQuery('');
    setFilter('all');
    setBrowseFilter('all');
    setOnlyUnready(false);
    setActiveResultId(undefined);
  };
  const openResult = (result: StorySearchResult) => {
    const opened = onOpenSearchResult?.(result);
    if (!engineering && opened) clearFilters();
  };
  const revealResult = (index: number) => {
    const root = listRef.current;
    const row = root?.querySelector<HTMLElement>(
      `[data-story-result-index="${index}"]`,
    );
    if (!root || !row) return;
    const viewport = root.getBoundingClientRect();
    const bounds = row.getBoundingClientRect();
    if (bounds.top < viewport.top) root.scrollTop += bounds.top - viewport.top;
    else if (bounds.bottom > viewport.bottom)
      root.scrollTop += bounds.bottom - viewport.bottom;
  };
  const controls: SearchControls = {
    query,
    filter,
    onlyUnready,
    resultsId: showingResults ? resultsId : undefined,
    activeResultDomId: activeResult
      ? `${resultsId}-${activeResultIndex}`
      : undefined,
    onQuery: (value) => {
      setQuery(value);
      setActiveResultId(undefined);
    },
    onSearchKey: (event) => {
      if (
        event.nativeEvent.isComposing ||
        event.nativeEvent.keyCode === 229 ||
        event.repeat
      )
        return;
      if (event.key === 'Escape' && query) {
        event.preventDefault();
        setQuery('');
        if (!onlyUnready) setBrowseFilter(filter);
        setActiveResultId(undefined);
      } else if (event.key === 'Enter' && activeResult) {
        event.preventDefault();
        openResult(activeResult);
      } else if (
        activeResult &&
        (event.key === 'ArrowDown' || event.key === 'ArrowUp')
      ) {
        event.preventDefault();
        const index = Math.max(
          0,
          Math.min(
            orderedResults.length - 1,
            activeResultIndex + (event.key === 'ArrowDown' ? 1 : -1),
          ),
        );
        setActiveResultId(orderedResults[index]?.id);
        revealResult(index);
      }
    },
    onFilter: (value) => {
      setFilter(value);
      if (!showingResults) setBrowseFilter(value);
      setActiveResultId(undefined);
    },
    onToggleUnready: () => {
      if (onlyUnready && !query.trim()) setBrowseFilter(filter);
      setOnlyUnready((value) => !value);
      setActiveResultId(undefined);
    },
  };
  const searchResults: SearchResults = {
    resultsId,
    updating: !!detailsLoading && !!query.trim(),
    resultGroups,
    resultIndexes,
    activeResult,
    onOpenSearchResult: openResult,
  };
  return {
    controls,
    searchResults,
    clearFilters,
    browseFilter,
    filtered,
    showingResults,
  };
}

export function FlowNavigatorSearchControls({
  searchRef,
  engineering,
  query,
  filter,
  onlyUnready,
  resultsId,
  activeResultDomId,
  onQuery,
  onSearchKey,
  onFilter,
  onToggleUnready,
}: SearchControls & {
  searchRef?: Ref<HTMLInputElement>;
  engineering: boolean;
}) {
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filterId = useId();
  return (
    <div
      data-no-motion=""
      className="grid min-w-0 shrink-0 grid-cols-[minmax(0,1fr)] gap-2 border-b border-border px-4 pb-3"
    >
      <div className="flex min-w-0 items-center gap-1.5">
        <div className="relative min-w-0 flex-1">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 left-2.5 my-auto size-3.5 text-muted-foreground"
          />
          <Input
            ref={searchRef}
            data-workbench-flow-search=""
            type="search"
            aria-label={engineering ? '搜索流程或步骤' : '搜索故事、人物或凭证'}
            placeholder={
              engineering
                ? '搜索流程、角色、字段或金额…'
                : '搜索故事、人物或凭证…'
            }
            size="md"
            className="w-full min-w-0 border-border bg-muted/50 pl-8"
            value={query}
            aria-controls={resultsId}
            aria-activedescendant={activeResultDomId}
            onKeyDown={onSearchKey}
            onChange={(event) => onQuery(event.target.value)}
          />
        </div>
        {!engineering && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="筛选故事"
            title="筛选故事"
            aria-expanded={filtersOpen}
            aria-controls={filterId}
            className={cn(
              'shrink-0',
              filter !== 'all' && 'bg-accent text-primary',
            )}
            onClick={() => setFiltersOpen((open) => !open)}
          >
            <ListFilter size={14} aria-hidden="true" />
          </Button>
        )}
      </div>
      <div id={filterId} hidden={!engineering && !filtersOpen}>
        <div
          className={cn(
            'grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2',
            engineering && 'grid-cols-2',
          )}
        >
          <SelectField
            aria-label="流程类型"
            value={filter}
            size="sm"
            className="h-[30px] border-border"
            onValueChange={(value) => onFilter(value as Filter)}
          >
            {(Object.keys(filters) as Filter[]).map((key) => (
              <SelectItem key={key} value={key}>
                {!engineering && key === 'stories' ? '业务故事' : filters[key]}
              </SelectItem>
            ))}
          </SelectField>
          {engineering && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-auto min-h-[30px] min-w-0 whitespace-normal aria-pressed:bg-accent aria-pressed:text-primary"
              aria-pressed={onlyUnready}
              onClick={onToggleUnready}
            >
              <ListFilter size={14} aria-hidden="true" />
              仅未就绪
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

export function FlowNavigatorSearchResults({
  resultsId,
  updating,
  resultGroups,
  resultIndexes,
  activeResult,
  onOpenSearchResult,
  hasFlows,
  engineering,
}: SearchResults & { hasFlows: boolean; engineering: boolean }) {
  return (
    <div id={resultsId} aria-label="流程搜索结果">
      {updating && (
        <p role="status" className={headingClass}>
          {engineering ? '正在更新字段与路由索引' : '正在更新搜索结果'}
        </p>
      )}
      {[...resultGroups].map(([groupId, rows]) => (
        <section key={groupId} aria-label={rows[0]?.group} className="mb-2">
          <h3 className={headingClass}>{rows[0]?.group}</h3>
          {rows.map((row) => {
            const index = resultIndexes.get(row.id)!;
            const detail = engineering ? row.detail : row.businessDetail;
            return (
              <Button
                key={row.id}
                id={`${resultsId}-${index}`}
                data-story-result-index={index}
                variant="ghost"
                size="xs"
                className={cn(
                  'h-auto w-full min-w-0 flex-col items-start gap-0 whitespace-normal py-1 text-start wrap-anywhere',
                  row === activeResult && 'bg-accent text-primary',
                )}
                onClick={() => onOpenSearchResult?.(row)}
              >
                <span className="min-w-0 max-w-full">{row.label}</span>
                {detail && (
                  <span className="min-w-0 max-w-full text-[10px] font-normal text-muted-foreground">
                    {detail}
                  </span>
                )}
              </Button>
            );
          })}
        </section>
      ))}
      {!resultGroups.size && (
        <Empty>
          <EmptyTitle role={updating ? undefined : 'status'}>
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
  );
}
