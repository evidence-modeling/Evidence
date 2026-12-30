import {
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type Ref,
  type RefObject,
} from 'react';
import { ListFilter, Search } from 'lucide-react';
import {
  Badge,
  Button,
  cn,
  Empty,
  EmptyTitle,
  ignoredCommandKey,
  Input,
  SelectField,
  SelectItem,
  STORY_ROLE_BADGES,
} from '@evidence/desktop-ui-kit';
import { searchStories, type StorySearchResult } from '../../model/storySearch';
import { headingClass } from './flowNavigatorRailStyles';

const filters = {
  all: '全部类型',
  business: '业务故事',
  domain: '领域故事',
  fulfillment: '履约故事',
  breach: STORY_ROLE_BADGES.breach.label,
} as const;
type Filter = keyof typeof filters;

type SearchControls = {
  inputRef: RefObject<HTMLInputElement | null>;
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
  onActivate: (id: string) => void;
  onOpenSearchResult: (result: StorySearchResult) => void;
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
  const [engineeringFilter, setFilter] = useState<Filter>('all');
  const inputRef = useRef<HTMLInputElement>(null);
  const filter = engineering ? engineeringFilter : 'all';
  const [unreadyFilter, setOnlyUnready] = useState(false);
  const onlyUnready = engineering && unreadyFilter;
  const resultsId = useId();
  const [activeResultId, setActiveResultId] = useState<string>();
  const showingResults = !!query.trim() || onlyUnready;
  const { resultGroups, orderedResults, resultIndexes } = useMemo(() => {
    const resultGroups = new Map<string, StorySearchResult[]>();
    for (const row of searchStories(searchIndex, query, filter, onlyUnready)) {
      const group = resultGroups.get(row.groupId);
      if (group) group.push(row);
      else resultGroups.set(row.groupId, [row]);
    }
    const orderedResults = [...resultGroups.values()].flat();
    const resultIndexes = new Map(
      orderedResults.map(({ id }, index) => [id, index]),
    );
    return { resultGroups, orderedResults, resultIndexes };
  }, [searchIndex, query, filter, onlyUnready]);
  const activeResultIndex = activeResultId
    ? (resultIndexes.get(activeResultId) ?? 0)
    : 0;
  const activeResult = orderedResults[activeResultIndex];
  const filtered = showingResults || filter !== 'all';
  const changeQuery = (value: string) => {
    setQuery(value);
    setActiveResultId(undefined);
  };
  const clearFilters = () => {
    changeQuery('');
    if (engineering) {
      setFilter('all');
      setOnlyUnready(false);
    }
    inputRef.current?.focus();
  };
  const openResult = (result: StorySearchResult) => {
    setActiveResultId(result.id);
    const opened = onOpenSearchResult?.(result);
    if (!engineering && opened) changeQuery('');
  };
  useLayoutEffect(() => {
    if (!activeResult) return;
    const root = listRef.current;
    const row = root?.querySelector<HTMLElement>(
      `[data-story-result-index="${activeResultIndex}"]`,
    );
    if (!root || !row) return;
    const viewport = root.getBoundingClientRect();
    const bounds = row.getBoundingClientRect();
    if (bounds.top < viewport.top) root.scrollTop += bounds.top - viewport.top;
    else if (bounds.bottom > viewport.bottom)
      root.scrollTop += bounds.bottom - viewport.bottom;
  }, [listRef, activeResult, activeResultIndex]);
  const controls: SearchControls = {
    inputRef,
    query,
    filter,
    onlyUnready,
    resultsId: showingResults ? resultsId : undefined,
    activeResultDomId: activeResult
      ? `${resultsId}-${activeResultIndex}`
      : undefined,
    onQuery: changeQuery,
    onSearchKey: (event) => {
      if (
        ignoredCommandKey(event.nativeEvent) ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey
      )
        return;
      if (event.key === 'Escape' && query) {
        event.preventDefault();
        changeQuery('');
      } else if (event.key === 'Enter' && activeResult) {
        event.preventDefault();
        if (!event.repeat) openResult(activeResult);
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
      }
    },
    onFilter: (value) => {
      setFilter(value);
      setActiveResultId(undefined);
    },
    onToggleUnready: () => {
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
    onActivate: setActiveResultId,
    onOpenSearchResult: openResult,
  };
  return {
    controls,
    searchResults,
    clearFilters,
    filtered,
    showingResults,
  };
}

export function FlowNavigatorSearchControls({
  searchRef,
  inputRef,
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
  useImperativeHandle(searchRef, () => inputRef.current!, [inputRef]);
  const label = engineering
    ? '搜索故事、角色、字段或金额…'
    : '搜索故事、角色或凭证…';
  const helpId = useId();
  const filtersId = useId();
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filtering = filter !== 'all' || onlyUnready;
  return (
    <div
      role="search"
      aria-label="故事导航"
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
            ref={inputRef}
            data-workbench-flow-search=""
            type="search"
            aria-label={label}
            aria-describedby={helpId}
            placeholder="搜索故事…"
            size="md"
            className="w-full min-w-0 border-border bg-muted/50 pl-8"
            value={query}
            aria-controls={resultsId}
            aria-activedescendant={activeResultDomId}
            onKeyDown={onSearchKey}
            onChange={(event) => onQuery(event.target.value)}
          />
          <span id={helpId} className="sr-only">
            用上下方向键选择结果，按回车键定位，按 Esc 清空搜索词。
          </span>
        </div>
        {engineering && (
          <Button
            type="button"
            size="icon"
            variant="ghost"
            aria-label="筛选故事"
            aria-expanded={filtersOpen}
            aria-controls={filtersOpen ? filtersId : undefined}
            title={
              filtering
                ? `${filters[filter]}${onlyUnready ? ' · 仅未就绪' : ''}`
                : '筛选故事'
            }
            className={cn('shrink-0', filtering && 'bg-accent text-primary')}
            onClick={() => setFiltersOpen(!filtersOpen)}
          >
            <ListFilter aria-hidden="true" size={16} />
          </Button>
        )}
      </div>
      {engineering && filtersOpen && (
        <div id={filtersId} className="grid min-w-0 grid-cols-2 gap-2">
          <SelectField
            aria-label="流程类型"
            value={filter}
            size="sm"
            className="h-[30px] border-border"
            onValueChange={(value) => onFilter(value as Filter)}
          >
            {(Object.keys(filters) as Filter[]).map((key) => (
              <SelectItem key={key} value={key}>
                {filters[key]}
              </SelectItem>
            ))}
          </SelectField>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-auto min-h-[30px] min-w-0 whitespace-normal aria-pressed:bg-accent aria-pressed:text-primary"
            aria-pressed={onlyUnready}
            onClick={onToggleUnready}
          >
            仅未就绪
          </Button>
        </div>
      )}
    </div>
  );
}

export function FlowNavigatorSearchResults({
  resultsId,
  updating,
  resultGroups,
  resultIndexes,
  activeResult,
  onActivate,
  onOpenSearchResult,
  hasFlows,
  engineering,
}: SearchResults & { hasFlows: boolean; engineering: boolean }) {
  return (
    <div
      id={resultsId}
      role="group"
      aria-label={engineering ? '流程搜索结果' : '故事搜索结果'}
    >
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
            const { detail } = row;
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
                onFocus={() => onActivate(row.id)}
                onClick={() => onOpenSearchResult(row)}
              >
                <span className="min-w-0 max-w-full tabular-nums">
                  {row.sourceField && (
                    <Badge variant="info" className="me-1.5">
                      {row.sourceField}
                    </Badge>
                  )}
                  {row.label}
                </span>
                {detail && (
                  <span className="min-w-0 max-w-full text-[11px] font-normal text-muted-foreground tabular-nums">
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
                : '没有匹配的业务故事'
              : engineering
                ? '暂无业务流'
                : '暂无业务故事'}
          </EmptyTitle>
        </Empty>
      )}
    </div>
  );
}
