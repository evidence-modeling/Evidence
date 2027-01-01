import { useId, useRef, useState } from 'react';
import type { BusinessQuestion } from '@evidence/model-core';
import { ArrowUpRight, ChevronRight, Sparkles } from 'lucide-react';
import {
  Button,
  DisclosureContent,
  ToggleGroup,
  ToggleGroupItem,
  cn,
} from '@evidence/desktop-ui-kit';
import type { TriageFilter, TriageItem } from '../../model/triageItems';
import type { FlowNavigatorDisclosure } from './FlowNavigatorStoryTree';

const keyOf = ({ kind, id }: Pick<TriageItem, 'kind' | 'id'>) =>
  `${kind}:${id}`;
const chevron =
  'size-3 shrink-0 motion-safe:transition-[rotate] duration-(--duration-disclosure) ease-(--ease-enter)';

function useInboxDisclosure(disclosure?: FlowNavigatorDisclosure) {
  const [override, setOverride] = useState<{
    disclosure?: FlowNavigatorDisclosure;
    open: boolean;
    more: boolean;
  }>();
  const current = override?.disclosure === disclosure ? override : undefined;
  return {
    open: current?.open ?? disclosure?.expanded ?? false,
    more: current?.more ?? false,
    change: (open: boolean, more: boolean) =>
      setOverride({ disclosure, open, more }),
  };
}

function InboxHeading({
  title,
  count,
  contentId,
  panel,
  triggerRef,
}: {
  triggerRef?: React.Ref<HTMLButtonElement>;
  title: '待确认' | '待讨论';
  count: number;
  contentId: string;
  panel: ReturnType<typeof useInboxDisclosure>;
}) {
  return (
    <h4>
      <button
        ref={triggerRef}
        type="button"
        aria-label={`${title} ${count}`}
        aria-expanded={panel.open}
        aria-controls={contentId}
        data-business-questions-trigger={title === '待讨论' ? '' : undefined}
        onClick={() => panel.change(!panel.open, panel.more)}
        className="touch-target flex min-h-8 w-full items-center gap-2 rounded px-2 text-start text-xs font-semibold hover:bg-muted focus-visible:outline-2 focus-visible:outline-inset focus-visible:outline-primary"
      >
        <ChevronRight
          aria-hidden="true"
          className={cn(chevron, panel.open && 'rotate-90')}
        />
        <span className="flex-1">{title}</span>
        <span className="rounded bg-muted px-1.5 text-[11px] font-medium text-muted-foreground tabular-nums">
          {count}
        </span>
      </button>
    </h4>
  );
}

type TriageItemsProps = {
  items: readonly TriageItem[];
  onSelect: (item: TriageItem) => void;
  activeItem?: Pick<TriageItem, 'kind' | 'id'>;
  recommendedItem?: Pick<TriageItem, 'kind' | 'id'>;
  onAskStep?: () => void;
  controls?: {
    filter: TriageFilter;
    onFilter: (filter: TriageFilter) => void;
    onList: () => void;
    onDiscuss?: () => void;
    onConfigureAi?: () => void;
    onNext?: () => void;
  };
};

export function TriageInboxSection({
  disclosure,
  ...props
}: TriageItemsProps & { disclosure?: FlowNavigatorDisclosure }) {
  const contentId = useId();
  const panel = useInboxDisclosure(disclosure);
  return (
    <section aria-label="待确认">
      <InboxHeading
        title="待确认"
        count={props.items.length}
        contentId={contentId}
        panel={panel}
      />
      <DisclosureContent
        id={contentId}
        open={panel.open}
        unmount
        className="px-1 pointer-coarse:grid-cols-1"
      >
        <TriageItems {...props} panel={panel} />
      </DisclosureContent>
    </section>
  );
}

function TriageItems({
  items,
  onSelect,
  activeItem,
  recommendedItem,
  controls,
  onAskStep,
  panel,
}: TriageItemsProps & { panel: ReturnType<typeof useInboxDisclosure> }) {
  const moreId = useId();
  const [listState, setListState] = useState({
    observed: items,
    rows: items,
  });
  const { more } = panel;
  const liveById = new Map(items.map((item) => [keyOf(item), item]));

  if (items !== listState.observed) {
    const rows = [...items];
    listState.rows.forEach((row, index) => {
      if (!liveById.has(keyOf(row))) rows.splice(index, 0, row);
    });
    setListState({
      observed: items,
      rows,
    });
  }

  const filter = controls?.filter ?? 'all';
  const rows = listState.rows.filter(
    ({ kind }) => filter === 'all' || kind === filter,
  );
  const recommendedIndex = recommendedItem
    ? rows.findIndex((item) => keyOf(item) === keyOf(recommendedItem))
    : -1;
  if (recommendedIndex > 0) rows.unshift(...rows.splice(recommendedIndex, 1));
  let visibleCount = 0;
  let mixed = false;
  for (const item of items) {
    if (filter === 'all' || item.kind === filter) visibleCount++;
    if (item.kind !== items[0]?.kind) mixed = true;
  }
  const showFilters = mixed || filter !== 'all';
  const hasMore = visibleCount > 4;
  const clear = items.length === 0;
  const showEmpty = clear && rows.length === 0;

  const renderRow = (item: TriageItem) => {
    const key = keyOf(item);
    const active =
      liveById.has(key) &&
      activeItem?.kind === item.kind &&
      activeItem.id === item.id;
    return (
      <li key={key}>
        <DisclosureContent
          open={liveById.has(key)}
          onExited={() =>
            setListState((current) =>
              current.observed.some((live) => keyOf(live) === key)
                ? current
                : {
                    ...current,
                    rows: current.rows.filter((row) => keyOf(row) !== key),
                  },
            )
          }
        >
          <button
            type="button"
            disabled={!liveById.has(key)}
            onClick={() => {
              const live = liveById.get(key);
              if (live) onSelect(live);
            }}
            data-triage-kind={item.kind}
            data-triage-id={item.id}
            aria-current={active ? 'step' : undefined}
            className={cn(
              'group flex w-full items-center gap-1 rounded px-1 py-1 text-start text-xs transition-[background-color,color] duration-(--duration-state) ease-(--ease-state) hover:bg-background focus-visible:outline-2 focus-visible:outline-inset focus-visible:outline-primary',
              active && 'bg-accent font-semibold text-primary hover:bg-accent',
            )}
          >
            <span className="min-w-0 flex-1">
              <span className="block truncate" title={item.title}>
                {item.title}
              </span>
              <span className="flex min-w-0 items-center gap-1 text-[11px] text-muted-foreground">
                <span
                  className={cn(
                    'shrink-0 rounded px-1',
                    item.kind === 'assumption'
                      ? 'bg-warning-subtle text-warning'
                      : 'bg-info-subtle text-info',
                  )}
                >
                  {item.kind === 'assumption' ? '业务口径' : '争议'}
                </span>
                <span className="truncate" title={item.flowTitle}>
                  {item.flowTitle} · 第 {item.sequence} 步
                </span>
              </span>
            </span>
            <ArrowUpRight
              aria-hidden="true"
              className="size-3 shrink-0 motion-safe:transition-[translate] duration-(--duration-state) ease-(--ease-state) motion-safe:group-hover:translate-[1.5px_-1.5px] motion-safe:group-focus-visible:translate-[1.5px_-1.5px]"
            />
          </button>
        </DisclosureContent>
      </li>
    );
  };

  return (
    <>
      {controls && !clear && (showFilters || controls.onNext) && (
        <div className="flex flex-wrap items-center gap-1 py-1">
          {showFilters && (
            <ToggleGroup
              type="single"
              aria-label="审阅筛选"
              value={filter}
              className="pointer-coarse:max-w-full pointer-coarse:flex-wrap *:touch-target"
              onValueChange={(value) => {
                if (value) controls.onFilter(value as TriageFilter);
              }}
            >
              <ToggleGroupItem value="all">全部</ToggleGroupItem>
              <ToggleGroupItem value="assumption">待核实</ToggleGroupItem>
              <ToggleGroupItem value="dispute">争议</ToggleGroupItem>
            </ToggleGroup>
          )}
          {controls.onNext && (
            <Button size="xs" variant="ghost" onClick={controls.onNext}>
              下一项
            </Button>
          )}
        </div>
      )}
      {controls && !clear && !visibleCount && (
        <p role="status" className="px-1 text-xs text-muted-foreground">
          此类别暂无待确认项
          <Button
            size="xs"
            variant="ghost"
            className="touch-target"
            onClick={() => controls.onFilter('all')}
          >
            恢复全部
          </Button>
        </p>
      )}
      {rows.length > 0 && (
        <ul>{(hasMore ? rows.slice(0, 3) : rows).map(renderRow)}</ul>
      )}
      {hasMore && (
        <>
          <DisclosureContent id={moreId} open={more}>
            <ul>{rows.slice(3).map(renderRow)}</ul>
          </DisclosureContent>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            aria-expanded={more}
            aria-controls={moreId}
            onClick={() => panel.change(true, !more)}
          >
            {more ? '收起' : `展开其余 ${visibleCount - 3} 项`}
          </Button>
        </>
      )}
      <DisclosureContent open={showEmpty} unmount>
        <p role="status" className="px-1 py-2 text-xs text-muted-foreground">
          暂无待确认项
        </p>
        {(onAskStep || controls?.onDiscuss) && (
          <Button
            size="xs"
            variant="ghost"
            className="mb-1 px-1 text-primary"
            onClick={onAskStep ?? controls?.onDiscuss}
          >
            <Sparkles size={14} aria-hidden="true" data-icon="inline-start" />
            {onAskStep ? '向 AI 提出本步骤疑问' : '向 AI 提问'}
          </Button>
        )}
      </DisclosureContent>
      {!clear && (controls?.onDiscuss || controls?.onConfigureAi) && (
        <div className="flex flex-wrap gap-1">
          {controls.onDiscuss && (
            <Button size="xs" variant="ghost" onClick={controls.onDiscuss}>
              {visibleCount ? '和 AI 审阅' : '向 AI 提问'}
            </Button>
          )}
          {controls.onConfigureAi && (
            <Button size="xs" variant="ghost" onClick={controls.onConfigureAi}>
              配置 AI
            </Button>
          )}
        </div>
      )}
    </>
  );
}

type Question = Pick<
  BusinessQuestion,
  'id' | 'fingerprint' | 'title' | 'question' | 'entityLabel' | 'answers'
> & {
  kind?: 'derived' | 'clue';
  unavailable?: boolean;
  historical?: boolean;
  source?: object;
  contextLabel?: string;
  steps?: BusinessQuestion['steps'];
  target?: { kind: string };
};

export function BusinessAnswerChoices({
  item,
  questionId,
  blocked,
  onChoose,
}: {
  item: Question;
  questionId: string;
  blocked?: boolean;
  onChoose: (item: Question, answerId: string) => void;
}) {
  if (!item.answers.length) return null;
  return (
    <div
      role="group"
      aria-labelledby={questionId}
      className="flex flex-wrap gap-1"
    >
      {item.answers.map(({ id, label, recommended }) => (
        <Button
          key={id}
          type="button"
          size="xs"
          variant={recommended ? 'secondary' : 'outline'}
          className="touch-target h-auto min-h-6 whitespace-normal text-start"
          disabled={blocked}
          onClick={() => onChoose(item, id)}
        >
          {label}
          {recommended && <span className="text-muted-foreground">建议</span>}
        </Button>
      ))}
    </div>
  );
}

export function DiscussionInboxSection({
  pending,
  later,
  answered,
  activeId,
  recommendedId,
  disclosure,
  onDiscuss,
  onLater,
  onLocate,
  blocked,
}: {
  pending: readonly Question[];
  later: readonly Question[];
  answered: readonly Question[];
  activeId?: string;
  recommendedId?: string;
  disclosure?: FlowNavigatorDisclosure;
  onDiscuss: (item: Question, answerId?: string) => void;
  onLater: (item: Question) => void;
  onLocate: (item: Question) => void;
  blocked?: boolean;
}) {
  const contentId = useId();
  const moreId = useId();
  const heading = useRef<HTMLButtonElement>(null);
  const [tab, setTab] = useState<'pending' | 'later' | 'answered'>('pending');
  if (
    (tab === 'later' && !later.length) ||
    (tab === 'answered' && !answered.length)
  )
    setTab('pending');
  const panel = useInboxDisclosure(disclosure);
  const { open, more } = panel;
  const recommendedIndex =
    tab === 'pending' && recommendedId
      ? pending.findIndex(({ id }) => id === recommendedId)
      : -1;
  const rows =
    recommendedIndex > 0
      ? [
          pending[recommendedIndex]!,
          ...pending.slice(0, recommendedIndex),
          ...pending.slice(recommendedIndex + 1),
        ]
      : { pending, later, answered }[tab];
  const remaining = Math.max(0, rows.length - 4);
  const renderRow = (item: Question) => {
    const step = item.steps?.[0];
    const location = [
      item.contextLabel,
      step && `${step.storyTitle} · 第 ${step.sequence} 步`,
      item.entityLabel,
      item.unavailable
        ? '原对象已不存在'
        : tab === 'answered' &&
            item.kind !== 'clue' &&
            !item.source &&
            !item.historical
          ? '异常仍待处理'
          : null,
    ]
      .filter(Boolean)
      .join(' · ');
    const action = { pending: '回答', later: '继续回答', answered: '查看回答' }[
      tab
    ];
    const showAnswers =
      tab === 'pending' && item.id === recommendedId && item.answers.length > 0;
    const questionId = `${contentId}-${encodeURIComponent(item.id)}`;
    return (
      <li
        key={item.id}
        className="min-w-0 rounded border border-border/60 px-2 py-1.5"
      >
        <p
          id={questionId}
          className={cn(
            'text-xs wrap-anywhere',
            activeId === item.id && 'font-semibold text-primary',
          )}
        >
          {item.question}
        </p>
        {location && (
          <p className="mt-0.5 text-[11px] text-muted-foreground wrap-anywhere">
            {location}
          </p>
        )}
        {showAnswers && (
          <div className="mt-1">
            <BusinessAnswerChoices
              item={item}
              questionId={questionId}
              blocked={blocked}
              onChoose={onDiscuss}
            />
          </div>
        )}
        <div className="mt-1 flex flex-wrap items-center gap-1">
          <Button
            size="xs"
            variant="outline"
            className="touch-target"
            aria-label={`${action} ${item.title} · ${item.entityLabel}`}
            disabled={blocked}
            onClick={() => onDiscuss(item)}
          >
            {action}
          </Button>
          {tab === 'pending' && (
            <Button
              size="xs"
              variant="ghost"
              className="touch-target"
              aria-label={`稍后讨论 ${item.title} · ${item.entityLabel}`}
              disabled={blocked}
              onClick={() => {
                heading.current?.focus();
                onLater(item);
              }}
            >
              稍后讨论
            </Button>
          )}
          {item.target?.kind !== 'project' &&
            !item.unavailable &&
            !item.historical && (
              <Button
                size="xs"
                variant="ghost"
                className="touch-target"
                aria-label={`定位 ${item.title} · ${item.entityLabel}`}
                disabled={blocked}
                onClick={() => onLocate(item)}
              >
                <ArrowUpRight aria-hidden="true" data-icon="inline-start" />
                定位
              </Button>
            )}
        </div>
      </li>
    );
  };
  return (
    <section aria-label="待讨论">
      <InboxHeading
        title="待讨论"
        triggerRef={heading}
        count={pending.length}
        contentId={contentId}
        panel={panel}
      />
      <DisclosureContent id={contentId} open={open} unmount className="px-1">
        {(later.length > 0 || answered.length > 0) && (
          <ToggleGroup
            type="single"
            aria-label="讨论状态"
            value={tab}
            className="my-1 flex w-full flex-wrap justify-start *:touch-target *:grow *:px-1"
            onValueChange={(value) => {
              if (
                value !== 'pending' &&
                value !== 'later' &&
                value !== 'answered'
              )
                return;
              setTab(value);
              panel.change(true, false);
            }}
          >
            <ToggleGroupItem value="pending">待讨论</ToggleGroupItem>
            {later.length > 0 && (
              <ToggleGroupItem value="later">
                稍后讨论 {later.length}
              </ToggleGroupItem>
            )}
            {answered.length > 0 && (
              <ToggleGroupItem value="answered">
                已回答 {answered.length}
              </ToggleGroupItem>
            )}
          </ToggleGroup>
        )}
        {rows.length ? (
          <ul role="list" className="space-y-1 py-1">
            {rows.slice(0, 4).map(renderRow)}
          </ul>
        ) : (
          <p role="status" className="px-1 py-2 text-xs text-muted-foreground">
            暂无待讨论问题
          </p>
        )}
        {remaining > 0 && (
          <>
            <DisclosureContent id={moreId} open={more}>
              <ul role="list" className="space-y-1 py-1">
                {rows.slice(4).map(renderRow)}
              </ul>
            </DisclosureContent>
            <Button
              size="xs"
              variant="ghost"
              aria-expanded={more}
              aria-controls={moreId}
              onClick={() => panel.change(true, !more)}
            >
              {more ? '收起' : `展开其余 ${remaining} 项`}
            </Button>
          </>
        )}
      </DisclosureContent>
    </section>
  );
}
