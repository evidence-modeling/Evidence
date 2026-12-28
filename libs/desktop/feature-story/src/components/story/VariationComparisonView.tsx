import type { StoryReviewRequest } from '@evidence/model-session/story-review';
import {
  Button,
  Checkbox,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Empty,
  EmptyTitle,
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
  ToggleGroup,
  ToggleGroupItem,
} from '@evidence/desktop-ui-kit';
import { ChevronDown, X } from 'lucide-react';
import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  comparisonSummary,
  type BusinessComparisonRow as Row,
  type ComparisonSource,
  type VariationComparisonFilter,
  type VariationComparisonRestoreState,
  type VariationComparisonSelection,
  type VariationComparisonSide,
  type VariationComparisonVisitTarget,
} from '../../model/variationComparison';
import {
  classificationLabels,
  VariationComparisonRow,
} from './VariationComparisonRow';

const filters = ['all', 'changed', 'shared', 'single'] as const;
const allChangePoints = 'all';

type VariationKind = Extract<
  StoryReviewRequest,
  { kind: 'variation' }
>['variationKind'];
export type ComparisonAction =
  | { kind: 'variation' }
  | { kind: 'comparison'; variationKind?: VariationKind };

const draftPlans = [
  {
    label: '拆分签约前的步骤',
    description: '单独描述询价、报价等签约前的步骤。',
    variationKind: 'pre_contract',
    task: '请起草一份方案，说明如何单独描述询价、报价等签约前的步骤，并核对哪些签约与履约步骤可共用。只写方案，不修改模型。',
  },
  {
    label: '共用履约凭证',
    description: '核对不同凭证能否证明同一项履约。',
    variationKind: 'roleify_and_invert_dependency',
    task: '请起草一份方案，核对不同凭证能否证明同一项履约，并说明由谁提供凭证、由谁确认、各自依据哪些前序步骤。只写方案，不修改模型。',
  },
] as const satisfies readonly {
  label: string;
  description: string;
  variationKind: VariationKind;
  task: string;
}[];

const matchesFilter = (row: Row, filter: VariationComparisonFilter) =>
  filter === 'all' ||
  (filter === 'differences'
    ? row.hasDifferences
    : row.classification === filter);
const rowElements = (viewport: HTMLElement) =>
  Array.from(viewport.querySelectorAll<HTMLElement>('[data-variation-row]'));
const toggleKey = (keys: readonly string[], key: string, add: boolean) =>
  add ? [...keys, key] : keys.filter((item) => item !== key);

// A fork is the run between two aligned steps. Render its independent lists
// in their own columns without inventing any matches between their items.
function comparisonSections(rows: readonly Row[]) {
  const sections: (
    | { row: Row }
    | { key: string; base: Row[]; variant: Row[] }
  )[] = [];
  let fork: Row[] = [];
  const flush = () => {
    const base = fork.filter((row) => row.base);
    const variant = fork.filter((row) => row.variant);
    if (base.length && variant.length)
      sections.push({ key: fork[0].key, base, variant });
    else for (const row of fork) sections.push({ row });
    fork = [];
  };
  for (const row of rows) {
    if (row.kind === 'variation_fork') fork.push(row);
    else {
      flush();
      sections.push({ row });
    }
  }
  flush();
  return sections;
}

export function VariationComparisonView({
  revision,
  baseStoryId,
  baseTitle,
  variantTitle,
  examples,
  variantId,
  invalidCandidate,
  rows,
  resultAvailable,
  loading,
  error,
  busy,
  evolutionUnavailable,
  engineering,
  restoreState,
  originStepRef,
  onBack,
  onSelect,
  onRetry,
  onVisit,
  onViewConcept,
  onDraft,
}: {
  revision: number;
  baseStoryId: string;
  baseTitle: string;
  variantTitle?: string;
  examples: readonly { id: string; title: string }[];
  variantId?: string;
  invalidCandidate: boolean;
  rows: readonly Row[];
  resultAvailable: boolean;
  loading: boolean;
  error?: string;
  busy: boolean;
  evolutionUnavailable: boolean;
  engineering: boolean;
  restoreState?: VariationComparisonRestoreState;
  originStepRef?: string;
  onBack: () => void;
  onSelect: (id: string) => void;
  onRetry?: () => void;
  onVisit: (target: VariationComparisonVisitTarget) => boolean;
  onViewConcept?: (
    entityId: string,
    attribute: string | undefined,
    location: { flowId: string; stepKey: string },
    restoreState: VariationComparisonRestoreState,
  ) => void;
  onDraft: (
    task: string,
    action: ComparisonAction,
    scope?: Row | string,
  ) => void;
}) {
  const back = useRef<HTMLButtonElement>(null);
  const select = useRef<HTMLButtonElement>(null);
  const retry = useRef<HTMLButtonElement>(null);
  const differenceToggle = useRef<HTMLButtonElement>(null);
  const viewport = useRef<HTMLElement>(null);
  const header = useRef<HTMLElement>(null);
  const footer = useRef<HTMLElement>(null);
  const pendingRestore = useRef(restoreState);
  const differencesId = useId();
  const focusId = useId();
  const planDescriptionId = useId();
  const scrollToChangePoint = useRef<string>(undefined);
  const [changePointKey, setChangePointKey] = useState(
    restoreState?.changePointKey,
  );
  const [filter, setFilter] = useState<VariationComparisonFilter>(
    restoreState?.filter ?? 'all',
  );
  const [localEngineering, setLocalEngineering] = useState(
    restoreState?.engineering ?? engineering,
  );
  const [expanded, setExpanded] = useState({
    variantId,
    rows: restoreState && variantId ? restoreState.expandedRowKeys : undefined,
    system: restoreState && variantId ? restoreState.expandedSystemRowKeys : [],
  });
  const [visitError, setVisitError] = useState<VariationComparisonSelection>();
  const [restoreMessage, setRestoreMessage] = useState<string>();
  const [openProposalScope, setOpenProposalScope] = useState<string>();
  if (expanded.variantId !== variantId) {
    setExpanded({ variantId, rows: undefined, system: [] });
    setVisitError(undefined);
    setRestoreMessage(undefined);
    if (changePointKey !== undefined && changePointKey !== allChangePoints)
      setChangePointKey(allChangePoints);
  }

  const sourceRow = originStepRef
    ? rows.find(({ base }) => base?.stepRef === originStepRef)
    : undefined;
  const sourceKey = sourceRow?.key;
  const firstKey = sourceKey ?? rows[0]?.key;
  const differenceOnly = filter === 'differences';
  const allSections = useMemo(() => comparisonSections(rows), [rows]);
  const { counts, differingRowKeys, changePoints } = useMemo(() => {
    const counts = { changed: 0, shared: 0, single: 0, unverified: 0 };
    const differingRowKeys: string[] = [];
    const changePoints: Row[] = [];
    for (const row of rows) {
      counts[row.classification]++;
      if (row.hasDifferences) {
        differingRowKeys.push(row.key);
        if (row.base?.target || row.variant?.target) changePoints.push(row);
      }
    }
    return { counts, differingRowKeys, changePoints };
  }, [rows]);
  const ready = !!variantId && resultAvailable && !loading && !error;
  const wantedKey =
    changePointKey ?? (sourceRow?.hasDifferences ? sourceKey : undefined);
  const changePoint = ready
    ? changePoints.find(({ key }) => key === wantedKey)
    : undefined;
  const focus =
    changePoint && matchesFilter(changePoint, filter) ? changePoint : undefined;
  if (ready && wantedKey && wantedKey !== allChangePoints && !focus)
    setChangePointKey(allChangePoints);

  const sections =
    filter === 'all'
      ? allSections
      : allSections.filter((section) =>
          matchesFilter(
            'row' in section ? section.row : section.base[0]!,
            filter,
          ),
        );
  const initial = allSections.find((section) =>
    'row' in section
      ? section.row.key === firstKey
      : section.base.some(({ key }) => key === firstKey) ||
        section.variant.some(({ key }) => key === firstKey),
  );
  const openRows =
    expanded.rows ??
    (differenceOnly
      ? differingRowKeys
      : initial && !('row' in initial)
        ? [initial.base, initial.variant].map(
            (column) =>
              (column.find(({ key }) => key === firstKey) ?? column[0]).key,
          )
        : firstKey
          ? [firstKey]
          : []);
  const variationFocus =
    focus ??
    (ready &&
    sourceRow &&
    changePointKey === undefined &&
    matchesFilter(sourceRow, filter)
      ? sourceRow
      : undefined);
  const variationScope =
    variationFocus ??
    (!ready && changePointKey === undefined ? originStepRef : undefined);
  const focusedTitle = (focus?.base ?? focus?.variant)?.scene.documentCard
    .title;
  const cannotDraft = busy || evolutionUnavailable;
  const cannotDraftComparison = cannotDraft || !ready;
  const proposalScope = cannotDraftComparison
    ? undefined
    : JSON.stringify([
        revision,
        variantId,
        focus?.key,
        focus?.base?.target?.stepRef,
        focus?.variant?.target?.stepRef,
      ]);
  const proposalMenuOpen =
    proposalScope !== undefined && openProposalScope === proposalScope;
  if (openProposalScope !== undefined && !proposalMenuOpen)
    setOpenProposalScope(undefined);
  const titles =
    baseTitle === variantTitle
      ? { base: `${baseTitle}（主例）`, variant: `${variantTitle}（对照例）` }
      : { base: baseTitle, variant: variantTitle ?? '对照例' };

  useLayoutEffect(() => {
    if (!viewport.current?.contains(document.activeElement))
      back.current?.focus({ preventScroll: true });
  }, []);

  useLayoutEffect(() => {
    const container = viewport.current;
    const top = header.current;
    const bottom = footer.current;
    if (!container || !top || !bottom) return;
    const measure = () => {
      // Only rows need clearance. Padding the whole viewport can make focus on
      // the sticky footer scroll to its normal-flow position at the very end.
      container.style.setProperty(
        '--comparison-header-height',
        getComputedStyle(top).position === 'sticky'
          ? `${top.offsetHeight}px`
          : '0px',
      );
      container.style.setProperty(
        '--comparison-footer-height',
        getComputedStyle(bottom).position === 'sticky'
          ? `${bottom.offsetHeight}px`
          : '0px',
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    observer.observe(top);
    observer.observe(bottom);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    const saved = pendingRestore.current;
    const container = viewport.current;
    if (!saved || !container) return;
    if (!variantId || variantId !== saved.variantStoryId) {
      pendingRestore.current = undefined;
      (select.current ?? back.current)?.focus({ preventScroll: true });
      return;
    }
    if (!ready) {
      if (error && document.activeElement === back.current)
        retry.current?.focus({ preventScroll: true });
      return;
    }
    pendingRestore.current = undefined;
    const elements = rowElements(container);
    const selected = elements.find(
      (element) => element.dataset['variationRow'] === saved.selected.rowKey,
    );
    const scrollRow = elements.find(
      (element) => element.dataset['variationRow'] === saved.scroll.rowKey,
    );
    const anchor = scrollRow ?? selected;
    if (anchor)
      container.scrollTop +=
        anchor.getBoundingClientRect().top -
        container.getBoundingClientRect().top -
        (scrollRow ? saved.scroll.offset : 0);
    container.scrollLeft = saved.scroll.left ?? 0;
    const actions = Array.from(
      selected?.querySelectorAll<HTMLElement>('[data-variation-side]') ?? [],
    );
    const original = actions.find(
      (item) =>
        item.dataset['variationSide'] === saved.selected.side &&
        item.dataset['variationField'] === saved.selected.fieldName &&
        item.dataset['variationAction'] === saved.selected.action &&
        item.dataset['variationSource'] === saved.selected.sourceStepRef &&
        item.dataset['variationSourceField'] === saved.selected.sourceFieldName,
    );
    const step = actions.find(
      (item) =>
        item.dataset['variationSide'] === saved.selected.side &&
        !item.dataset['variationField'] &&
        !item.dataset['variationSource'] &&
        item.dataset['variationAction'] === saved.selected.action,
    );
    if (!original) {
      setRestoreMessage(
        step
          ? saved.selected.sourceStepRef
            ? '原来源已无法定位，可查看这一步。'
            : '原字段已无法定位，可查看这一步。'
          : '原对照位置已变化，请重新选择步骤。',
      );
    }
    (
      original ??
      step ??
      selected?.querySelector<HTMLElement>('[data-variation-row-toggle]') ??
      (saved.filter === 'differences' ? differenceToggle.current : null) ??
      container.querySelector<HTMLElement>('[data-state="on"][role="radio"]') ??
      back.current
    )?.focus({ preventScroll: true });
  }, [error, ready, variantId, rows]);

  useLayoutEffect(() => {
    const key = scrollToChangePoint.current;
    scrollToChangePoint.current = undefined;
    const container = viewport.current;
    if (!container || !focus) return;
    const revealForMenu =
      proposalMenuOpen &&
      footer.current &&
      getComputedStyle(footer.current).position === 'sticky';
    if (!revealForMenu && key !== focus.key) return;
    const rowHeader = rowElements(container)
      .find((item) => item.dataset.variationRow === focus.key)
      ?.querySelector('[data-variation-row-toggle]');
    if (!rowHeader) return;
    const bounds = container.getBoundingClientRect();
    const visibleTop = Math.max(
      header.current?.getBoundingClientRect().bottom ?? bounds.top,
      bounds.top,
    );
    const visibleBottom = Math.min(
      footer.current?.getBoundingClientRect().top ?? bounds.bottom,
      bounds.bottom,
    );
    const row = rowHeader.getBoundingClientRect();
    if (row.top < visibleTop || row.bottom > visibleBottom)
      container.scrollTop = Math.max(
        0,
        container.scrollTop + row.top - visibleTop,
      );
  }, [focus, filter, proposalMenuOpen]);

  const selectFilter = (next: VariationComparisonFilter) => {
    if (variationFocus && !matchesFilter(variationFocus, next))
      setChangePointKey(allChangePoints);
    if (differenceOnly !== (next === 'differences'))
      setExpanded((state) => ({ ...state, rows: undefined }));
    setFilter(next);
  };

  const selectFocus = (key: string) => {
    if (key === allChangePoints) {
      setChangePointKey(key);
      return;
    }
    const point = changePoints.find((row) => row.key === key);
    if (!point) return;
    setChangePointKey(key);
    scrollToChangePoint.current = key;
    if (!matchesFilter(point, filter)) setFilter('differences');
    if (!openRows.includes(key))
      setExpanded((state) => ({ ...state, rows: [...openRows, key] }));
  };

  const visit = (
    row: Row,
    side: VariationComparisonSide,
    fieldName?: string,
    action?: 'glossary',
    source?: ComparisonSource,
  ) => {
    const entry = row[side];
    const target = source ?? entry?.target;
    const container = viewport.current;
    if (!target || !variantId || !container) return;
    const elements = rowElements(container);
    const viewportTop = container.getBoundingClientRect().top;
    const contentTop = Math.max(
      viewportTop,
      header.current?.getBoundingClientRect().bottom ?? viewportTop,
    );
    const anchor =
      elements.find(
        (item) => item.getBoundingClientRect().bottom > contentTop,
      ) ?? elements.find((item) => item.dataset['variationRow'] === row.key);
    const selected = {
      rowKey: row.key,
      side,
      fieldName,
      ...(action && { action }),
      ...(source && {
        sourceStepRef: source.stepRef,
        sourceFieldName: source.fieldName,
      }),
    };
    const restoreState = {
      baseStoryId,
      variantStoryId: variantId,
      filter,
      engineering: localEngineering,
      expandedRowKeys: openRows,
      expandedSystemRowKeys: expanded.system,
      changePointKey,
      selected,
      scroll: {
        rowKey: anchor?.dataset['variationRow'] ?? row.key,
        offset: anchor ? anchor.getBoundingClientRect().top - viewportTop : 0,
        ...(container.scrollLeft && { left: container.scrollLeft }),
      },
    } satisfies VariationComparisonRestoreState;
    if (action === 'glossary') {
      if (entry?.conceptEntityId)
        onViewConcept?.(
          entry.conceptEntityId,
          fieldName,
          { flowId: target.flowId, stepKey: target.stepRef },
          restoreState,
        );
      return;
    }
    if (
      !onVisit({
        flowId: target.flowId,
        stepRef: target.stepRef,
        side,
        fieldName: source ? source.fieldName : fieldName,
        variantStoryId: variantId,
        restoreState,
      })
    )
      setVisitError(selected);
  };

  const renderRow = (row: Row, independent = false) => (
    <VariationComparisonRow
      key={row.key}
      row={row}
      independent={independent}
      titles={titles}
      source={row.key === sourceKey}
      focused={row.key === focus?.key}
      engineering={localEngineering}
      differenceOnly={differenceOnly}
      expanded={openRows.includes(row.key)}
      systemExpanded={expanded.system.includes(row.key)}
      visitError={visitError?.rowKey === row.key ? visitError : undefined}
      onExpand={(open) =>
        setExpanded((state) => ({
          ...state,
          rows: toggleKey(openRows, row.key, open),
        }))
      }
      onExpandSystem={(open) =>
        setExpanded((state) => ({
          ...state,
          system: toggleKey(state.system, row.key, open),
        }))
      }
      onVisit={(side, fieldName) => visit(row, side, fieldName)}
      onLocateSource={(side, source, fieldName) =>
        visit(row, side, fieldName, undefined, source)
      }
      onViewConcept={
        onViewConcept &&
        ((side, fieldName) => visit(row, side, fieldName, 'glossary'))
      }
    />
  );

  return (
    <section
      ref={viewport}
      aria-label="双例同屏对照"
      className="@container flex h-full min-h-0 flex-col overflow-auto bg-surface text-sm"
    >
      <header
        ref={header}
        className="top-0 z-10 shrink-0 bg-surface [@media(min-height:36rem)]:sticky"
      >
        <div className="flex min-h-12 items-center justify-between gap-3 border-b border-border px-3 @min-[480px]:min-h-[52px] @min-[480px]:px-5">
          <h1 className="text-base font-semibold">双例同屏对照</h1>
          <Button
            ref={back}
            size="icon-xs"
            variant="ghost"
            aria-label="返回全景履约故事"
            title="返回全景履约故事"
            onClick={onBack}
          >
            <X aria-hidden="true" />
          </Button>
        </div>
        <div className="flex flex-col gap-2 px-3 py-2 @min-[480px]:px-5 @min-[480px]:py-3">
          <div className="grid items-center gap-2 @min-[640px]:grid-cols-2">
            <div className="flex min-w-0 items-baseline gap-2">
              <span className="shrink-0 text-xs text-muted-foreground">
                主例
              </span>
              <strong className="truncate" title={baseTitle}>
                {baseTitle}
              </strong>
            </div>
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1">
              {examples.length > 0 && (
                <div className="flex min-w-0 max-w-full items-center gap-2">
                  <span className="shrink-0 text-xs text-muted-foreground">
                    对照例
                  </span>
                  <Select
                    value={variantId ?? ''}
                    onValueChange={(id) => {
                      pendingRestore.current = undefined;
                      scrollToChangePoint.current = undefined;
                      onSelect(id);
                    }}
                  >
                    <SelectTrigger
                      ref={select}
                      aria-label="选择对照故事"
                      className="w-41 max-w-full"
                    >
                      <SelectValue placeholder="请选择第二例" />
                    </SelectTrigger>
                    <SelectContent className="max-w-[calc(100vw-1rem)]">
                      <SelectGroup>
                        {examples.map(({ id, title }) => (
                          <SelectItem
                            key={id}
                            value={id}
                            className="wrap-anywhere"
                          >
                            {title}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </div>
              )}
              {ready && (
                <label
                  htmlFor={differencesId}
                  className="flex min-h-control cursor-pointer items-center gap-2 text-xs"
                >
                  <Checkbox
                    ref={differenceToggle}
                    id={differencesId}
                    className="size-3"
                    checked={differenceOnly}
                    onCheckedChange={(checked) =>
                      selectFilter(checked === true ? 'differences' : 'all')
                    }
                  />
                  只看差异 {differingRowKeys.length}
                </label>
              )}
            </div>
          </div>
          {variantId && (
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
              {ready && (
                <ToggleGroup
                  type="single"
                  role="radiogroup"
                  aria-label="对照范围"
                  value={differenceOnly ? '' : filter}
                  className="max-w-full flex-wrap bg-transparent p-0"
                  onValueChange={(value) => {
                    if (value) selectFilter(value as (typeof filters)[number]);
                  }}
                >
                  {filters.map((id) => (
                    <ToggleGroupItem
                      key={id}
                      value={id}
                      className="h-control border border-transparent data-[state=on]:border-border data-[state=on]:shadow-none"
                    >
                      {id === 'all' ? '全部' : classificationLabels[id]}{' '}
                      {id === 'all' ? rows.length : counts[id]}
                    </ToggleGroupItem>
                  ))}
                </ToggleGroup>
              )}
              <div className="ml-auto flex max-w-full items-center justify-end gap-2">
                {ready && (
                  <>
                    <label
                      htmlFor={focusId}
                      className="shrink-0 text-xs text-muted-foreground"
                    >
                      聚焦步骤
                    </label>
                    <Select
                      value={focus?.key ?? allChangePoints}
                      disabled={changePoints.length === 0}
                      onValueChange={selectFocus}
                    >
                      <SelectTrigger id={focusId} className="w-40">
                        <SelectValue>{focusedTitle ?? '全部差异'}</SelectValue>
                      </SelectTrigger>
                      <SelectContent className="max-w-[calc(100vw-1rem)]">
                        <SelectGroup>
                          <SelectItem value={allChangePoints}>
                            全部差异
                          </SelectItem>
                          {changePoints.map(({ key, base, variant }) => {
                            const step = (base?.target ? base : variant!).scene;
                            return (
                              <SelectItem
                                key={key}
                                value={key}
                                className="wrap-anywhere"
                              >
                                {base?.target ? '主例' : '对照例'}第{' '}
                                {step.stepIndex} 步 · {step.documentCard.title}
                              </SelectItem>
                            );
                          })}
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                  </>
                )}
                <Button
                  size="sm"
                  variant="outline"
                  aria-pressed={localEngineering}
                  className="shrink-0"
                  onClick={() => {
                    pendingRestore.current = undefined;
                    setLocalEngineering(!localEngineering);
                  }}
                >
                  工程详情
                </Button>
              </div>
            </div>
          )}
          {ready && (
            <p
              role="status"
              className="text-xs text-muted-foreground wrap-anywhere"
            >
              {comparisonSummary(rows, differingRowKeys.length, focus)}
            </p>
          )}
          {invalidCandidate && (
            <p role="status" className="text-xs text-warning">
              所选第二例已不可用。
              {examples.length > 0 ? '请重新选择。' : '可以补写第二例。'}
            </p>
          )}
          {(loading || error) && (
            <div className="flex items-center gap-2">
              {loading && <p role="status">正在加载对照故事…</p>}
              {error && (
                <>
                  <p role="alert" className="text-destructive">
                    无法加载对照 · {error}
                  </p>
                  {onRetry && (
                    <Button
                      ref={retry}
                      size="xs"
                      variant="outline"
                      onClick={onRetry}
                    >
                      重试
                    </Button>
                  )}
                </>
              )}
            </div>
          )}
          {ready && differenceOnly && rows.length > differingRowKeys.length && (
            <p role="status" className="text-xs text-muted-foreground">
              已收起 {rows.length - differingRowKeys.length}{' '}
              步共同上下文，查看全部可展开。
            </p>
          )}
          {ready && counts.unverified > 0 && !differenceOnly && (
            <p className="text-xs text-muted-foreground">
              有 {counts.unverified} 步待核对，在「全部」中查看。
            </p>
          )}
          {restoreMessage && (
            <p role="status" className="text-xs">
              {restoreMessage}
            </p>
          )}
        </div>
      </header>
      <div className="flex w-full flex-1 flex-col gap-2 px-3 pb-2 @min-[480px]:px-5 [&_button]:scroll-mt-(--comparison-header-height) [&_button]:scroll-mb-(--comparison-footer-height)">
        {examples.length === 0 && (
          <Empty>
            <EmptyTitle>暂无可对照的第二例</EmptyTitle>
          </Empty>
        )}
        {ready &&
          sections.map((section) => {
            if ('row' in section) return renderRow(section.row);
            return (
              <div
                key={section.key}
                className="grid grid-cols-1 gap-2 @min-[640px]:grid-cols-2"
              >
                {[section.base, section.variant].map((column) => (
                  <div
                    key={column[0].key}
                    className="flex min-w-0 flex-col gap-2"
                  >
                    {column.map((row) => renderRow(row, true))}
                  </div>
                ))}
              </div>
            );
          })}
        {ready && sections.length === 0 && (
          <Empty>
            <EmptyTitle>
              {differenceOnly ? '两例暂无已知差异' : '此范围没有对应步骤'}
            </EmptyTitle>
            {filter !== 'all' && (
              <Button
                size="xs"
                variant="outline"
                onClick={() => selectFilter('all')}
              >
                查看全部
              </Button>
            )}
          </Empty>
        )}
      </div>
      <footer
        ref={footer}
        className="bottom-0 z-10 flex min-h-12 shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border bg-surface px-3 py-2 @min-[480px]:min-h-14 @min-[480px]:px-5 [@media(min-height:36rem)]:sticky"
      >
        {evolutionUnavailable && (
          <p className="w-full text-xs text-muted-foreground">
            违约分支不能作为新例或抽象的主例，请从原履约故事发起。
          </p>
        )}
        <Button
          size="sm"
          variant="outline"
          disabled={cannotDraft}
          onClick={() =>
            onDraft(
              '请起草可对照的第二例，说明哪些业务输入会变、哪些履约事实与主例相同。',
              { kind: 'variation' },
              variationScope,
            )
          }
        >
          补写第二例
        </Button>
        {(variantId || invalidCandidate) && (
          <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
            <span className="text-xs text-muted-foreground">
              仅讨论，不修改模型
            </span>
            <DropdownMenu
              open={proposalMenuOpen}
              onOpenChange={(open) =>
                setOpenProposalScope(open ? proposalScope : undefined)
              }
            >
              <DropdownMenuTrigger asChild>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={cannotDraftComparison}
                  className="data-[state=open]:bg-accent"
                >
                  起草方案
                  <ChevronDown aria-hidden="true" data-icon="inline-end" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                side="top"
                align="end"
                sideOffset={6}
                collisionPadding={8}
                className="w-72 max-w-[calc(100vw-1rem)]"
                onCloseAutoFocus={(event) => {
                  if (!cannotDraftComparison) return;
                  const fallback = select.current ?? back.current;
                  if (!fallback) return;
                  event.preventDefault();
                  fallback.focus({ preventScroll: true });
                }}
              >
                <DropdownMenuGroup>
                  {draftPlans.map(
                    ({ label, description, variationKind, task }) => {
                      const descriptionId = `${planDescriptionId}-${variationKind}`;
                      return (
                        <DropdownMenuItem
                          key={variationKind}
                          aria-label={label}
                          aria-describedby={descriptionId}
                          textValue={label}
                          disabled={cannotDraftComparison}
                          className="flex-col items-start gap-1 px-2.5 py-2 whitespace-normal"
                          onSelect={() =>
                            onDraft(
                              task,
                              { kind: 'comparison', variationKind },
                              focus,
                            )
                          }
                        >
                          <span className="font-semibold">{label}</span>
                          <span
                            id={descriptionId}
                            className="text-muted-foreground"
                          >
                            {description}
                          </span>
                        </DropdownMenuItem>
                      );
                    },
                  )}
                </DropdownMenuGroup>
              </DropdownMenuContent>
            </DropdownMenu>
            <Button
              size="sm"
              variant="default"
              disabled={cannotDraftComparison}
              className="min-w-[5.5rem]"
              onClick={() =>
                onDraft(
                  focus
                    ? '请只讨论聚焦步骤在两例中有何差异，说明哪些差异影响实际履约、还有哪些事实需要核对。不要修改模型。'
                    : '请只讨论两例在业务输入、履约责任、凭证和完成依据上的差异，说明哪些可以共用、哪些需要分开，以及还缺哪些事实。不要修改模型。',
                  { kind: 'comparison' },
                  focus,
                )
              }
            >
              {focus ? '讨论这一步' : '讨论差异'}
            </Button>
          </div>
        )}
      </footer>
    </section>
  );
}
