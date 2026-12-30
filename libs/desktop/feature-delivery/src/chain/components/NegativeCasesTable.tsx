import {
  useState,
  type ReactNode,
  type Dispatch,
  type SetStateAction,
} from 'react';
import { ChevronRight } from 'lucide-react';
import {
  groupRouteNegativeCases,
  type RouteNegativeCase,
} from '@evidence/acceptance-compiler';
import type {
  CallReceipt,
  ChainTarget,
} from '@evidence/desktop-contracts/chainDebug';
import { describeDestination } from '../state/chainDestination';
import { failureLabel } from '../state/receiptOutcome';
import {
  Badge,
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  ToggleGroup,
  ToggleGroupItem,
} from '@evidence/desktop-ui-kit';

const filters = [
  ['all', '全部'],
  ['pending', '未运行'],
  ['failed', '仅失败'],
  ['rule_counterexample', '规则反例'],
  ['derived', '自动派生'],
] as const;

type Filter = (typeof filters)[number][0];

export interface NegativeCasesView {
  filter: Filter;
  expandedIds: readonly string[];
}

function verdict(receipt?: CallReceipt) {
  if (!receipt) return 'pending';
  if (receipt.resultUnknown) return 'unknown';
  return receipt.passed ? 'passed' : 'failed';
}

export function NegativeCasesTable({
  cases,
  target,
  contextLabel,
  initialCaseId,
  view,
  onViewChange,
  receipts,
  busy,
  onRun,
  renderReceipt,
}: {
  cases: readonly RouteNegativeCase[];
  target: ChainTarget;
  contextLabel: (ref: string) => string;
  initialCaseId?: string;
  view?: NegativeCasesView;
  onViewChange?: Dispatch<SetStateAction<NegativeCasesView>>;
  receipts?: Readonly<Record<string, CallReceipt>>;
  busy: boolean;
  onRun: (
    ids: readonly string[],
    onResult: (id: string, receipt: CallReceipt) => void,
  ) => void;
  renderReceipt: (receipt: CallReceipt, item: RouteNegativeCase) => ReactNode;
}) {
  const [localView, setLocalView] = useState<NegativeCasesView>(() => ({
    filter: 'all',
    expandedIds: initialCaseId ? [initialCaseId] : [],
  }));
  const { filter, expandedIds } = view ?? localView;
  const setView = onViewChange ?? setLocalView;
  const counts = { passed: 0, failed: 0, pending: 0, unknown: 0 };
  const ordered = groupRouteNegativeCases(cases).flatMap(({ items }) => items);
  const visible = ordered.filter((item) => {
    const status = verdict(receipts?.[item.id]);
    counts[status] += 1;
    return filter === 'all' || filter === status || filter === item.origin;
  });
  const blocked = busy || counts.unknown > 0;
  const scopes = visible.map(({ occurrence, contextRef, reusedSteps }) => ({
    destination:
      occurrence &&
      describeDestination(target, contextLabel, { ...occurrence, contextRef }),
    prefix: reusedSteps.length
      ? `独立重放前置 ${reusedSteps.length} 步：${reusedSteps
          .map((step) => describeDestination(target, contextLabel, step))
          .join(' · ')}`
      : '无前置步骤',
  }));
  const first = scopes[0];
  const commonTarget =
    first && scopes.every((scope) => scope.destination === first.destination);
  const commonPrefix =
    first && scopes.every((scope) => scope.prefix === first.prefix);
  const expand = (id: string, open: boolean) =>
    setView((previous) => ({
      ...previous,
      expandedIds: open
        ? [...new Set([...previous.expandedIds, id])]
        : previous.expandedIds.filter((item) => item !== id),
    }));
  function run(ids: readonly string[]) {
    if (blocked || !ids.length) return;
    let revealed = false;
    onRun(ids, (id, receipt) => {
      if (receipt.passed || (revealed && !receipt.resultUnknown)) return;
      revealed = true;
      expand(id, true);
      // Never broaden a pending-only batch to include completed writes.
      if (receipt.resultUnknown)
        setView((previous) => ({ ...previous, filter: 'all' }));
    });
  }
  return (
    <>
      {first && (
        <div className="grid gap-1 wrap-anywhere">
          <p className="font-medium">
            实际目标 {commonTarget ? first.destination : '按用例分别列出'}
          </p>
          <p className="text-muted-foreground">
            {commonPrefix
              ? `每条用例${first.prefix}`
              : '各用例独立重放，前置范围见下方列表。'}
          </p>
        </div>
      )}
      <div className="sticky top-0 z-10 flex min-w-0 flex-col gap-1.5 border-b border-border bg-canvas-dev-bg pb-2">
        <div className="flex min-w-0 items-center justify-between gap-1">
          <div
            role="status"
            aria-label="负向用例统计"
            className="flex flex-wrap gap-1"
          >
            <Badge variant="success">通过 {counts.passed}</Badge>
            <Badge variant={counts.failed ? 'destructive' : 'outline'}>
              失败 {counts.failed}
            </Badge>
            {counts.unknown > 0 && (
              <Badge variant="warning">结果未知 {counts.unknown}</Badge>
            )}
            <Badge variant="outline">未运行 {counts.pending}</Badge>
          </div>
          <Button
            type="button"
            size="xs"
            disabled={blocked || visible.length === 0}
            onClick={() => run(visible.map(({ id }) => id))}
          >
            运行筛选结果 ({visible.length})
          </Button>
        </div>
        <ToggleGroup
          type="single"
          aria-label="筛选负向用例"
          value={filter}
          className="max-w-full flex-wrap"
          onValueChange={(value) => {
            if (value)
              setView((previous) => ({ ...previous, filter: value as Filter }));
          }}
        >
          {filters.map(([value, label]) => (
            <ToggleGroupItem key={value} value={value}>
              {label}
              {value === 'pending' && ` (${counts.pending})`}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>
      {visible.length === 0 ? (
        <p className="text-muted-foreground">
          {cases.length ? '没有匹配的负向用例。' : '此步骤没有负向用例。'}
        </p>
      ) : (
        <ul aria-label="负向用例列表" className="flex min-w-0 flex-col gap-1">
          {visible.map((item, index) => {
            const scope = scopes[index]!;
            const receipt = receipts?.[item.id];
            const prerequisite =
              receipt?.name !== item.occurrence?.occurrenceId;
            const open = expandedIds.includes(item.id);
            return (
              <Collapsible
                asChild
                key={item.id}
                open={open}
                onOpenChange={(value) => expand(item.id, value)}
              >
                <li className="min-w-0 rounded-md border border-border bg-surface">
                  <div className="flex min-w-0 items-center gap-1 p-1">
                    <CollapsibleTrigger asChild>
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        className="min-w-0 flex-1 shrink justify-start text-foreground"
                        title={item.title}
                      >
                        <ChevronRight
                          aria-hidden="true"
                          className="size-3 in-data-[state=open]:rotate-90"
                        />
                        <span className="min-w-0 flex-1 truncate text-left">
                          {item.title}
                        </span>
                        <Badge
                          variant={
                            item.origin === 'derived' ? 'outline' : 'warning'
                          }
                        >
                          {item.origin === 'derived' ? '自动派生' : '规则反例'}
                        </Badge>
                        <Badge
                          variant={
                            !receipt
                              ? 'outline'
                              : receipt.resultUnknown
                                ? 'warning'
                                : receipt.passed
                                  ? 'success'
                                  : 'destructive'
                          }
                        >
                          {!receipt
                            ? '未运行'
                            : receipt.passed
                              ? '通过'
                              : failureLabel(receipt, prerequisite)}
                        </Badge>
                      </Button>
                    </CollapsibleTrigger>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      aria-label={`${receipt ? '重跑' : '运行'}：${item.title}`}
                      disabled={blocked}
                      onClick={() => run([item.id])}
                    >
                      {receipt ? '↻ 重跑' : '▶ 运行'}
                    </Button>
                  </div>
                  <div className="grid gap-1 px-2 pb-1.5 wrap-anywhere text-muted-foreground">
                    <p>
                      用例身份：{item.actingRoleLabel} · 预期 HTTP {item.status}
                    </p>
                    {!commonTarget && <p>实际目标 {scope.destination}</p>}
                    {!commonPrefix && <p>{scope.prefix}</p>}
                  </div>
                  <CollapsibleContent className="min-w-0 border-t border-border">
                    <p className="px-2 py-1.5 wrap-anywhere">
                      {item.title} · 预期 HTTP {item.status}{' '}
                      {item.responseBody.code}
                    </p>
                    {open && receipt && renderReceipt(receipt, item)}
                  </CollapsibleContent>
                </li>
              </Collapsible>
            );
          })}
        </ul>
      )}
    </>
  );
}
