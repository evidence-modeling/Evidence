import { useState } from 'react';
import { ArrowRight } from 'lucide-react';
import {
  Badge,
  Button,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  ToggleGroup,
  ToggleGroupItem,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  cn,
} from '@evidence/desktop-ui-kit';
import type { CallReceipt } from '@evidence/desktop-contracts/chainDebug';
import {
  ChainCopy,
  ChainJson,
  ChainVariables,
  displayValue,
} from './ChainRailContent';

import type { ChainRunReport, ChainRunRow } from '../state/useChainSession';
import { failureLabel } from '../state/receiptOutcome';

const filters = [
  ['all', '全部'],
  ['blocked', '阻断'],
  ['passed', '通过'],
  ['pending', '未运行'],
] as const;
type Filter = (typeof filters)[number][0];

function rowStatus(
  row: ChainRunRow,
  stop?: ChainRunReport['stop'],
): Exclude<Filter, 'all'> {
  if (stop?.stepRef === row.ref || row.receipt?.passed === false)
    return 'blocked';
  return row.receipt?.passed ? 'passed' : 'pending';
}

function RunReceipts({
  report,
  onLocate,
  onRetry,
  onDiagnostics,
}: {
  report: ChainRunReport;
  onLocate?: (ref: string, entityId: string) => void;
  onRetry?: () => void;
  onDiagnostics?: (ref: string) => void;
}) {
  const [filter, setFilter] = useState<Filter>(report.stop ? 'blocked' : 'all');
  const counts = { all: report.rows.length, blocked: 0, passed: 0, pending: 0 };
  const visible = report.rows.filter((row) => {
    const status = rowStatus(row, report.stop);
    counts[status]++;
    return filter === 'all' || filter === status;
  });
  const target = report.rows.find(({ ref }) => ref === report.targetRef);
  const blocked = report.stop;
  const stoppedReceipt = report.rows.find(
    ({ ref }) => ref === blocked?.stepRef,
  )?.receipt;
  return (
    <div className="grid gap-1.5">
      <p className="wrap-anywhere text-muted-foreground">
        原目标 {target ? `${target.method} ${target.path}` : report.targetRef} ·
        投影版本 {report.revision}
      </p>
      {blocked && (
        <div role="status" className="flex flex-wrap items-center gap-1.5">
          <p className="wrap-anywhere text-destructive">
            {blocked.resultUnknown
              ? '结果未知'
              : blocked.kind === 'preflight' || !stoppedReceipt
                ? '预检阻断'
                : failureLabel(
                    stoppedReceipt,
                    blocked.stepRef !== report.targetRef,
                  )}{' '}
            · {blocked.message}
          </p>
          {onDiagnostics && (
            <Button
              size="xs"
              variant="outline"
              onClick={() => onDiagnostics(blocked.stepRef)}
            >
              定位诊断
            </Button>
          )}
          {onRetry && (
            <Button size="xs" onClick={onRetry}>
              重跑原目标
            </Button>
          )}
        </div>
      )}
      <ToggleGroup
        type="single"
        value={filter}
        aria-label="筛选步骤回执"
        className="flex-wrap pointer-coarse:max-w-full *:touch-target"
        onValueChange={(next) => {
          if (next) setFilter(next as Filter);
        }}
      >
        {filters.map(([value, label]) => (
          <ToggleGroupItem key={value} value={value}>
            {label} {counts[value]}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      {visible.length ? (
        <Table aria-label="步骤回执">
          <TableHeader>
            <TableRow>
              <TableHead scope="col">步骤</TableHead>
              <TableHead scope="col">结果</TableHead>
              <TableHead scope="col">HTTP / 耗时</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {visible.map((row) => {
              const status = rowStatus(row, blocked);
              return (
                <TableRow key={row.ref}>
                  <TableCell>
                    <button
                      type="button"
                      className="text-left text-primary underline underline-offset-2"
                      disabled={!onLocate}
                      onClick={() => onLocate?.(row.ref, row.entityId)}
                    >
                      {row.method} {row.path}
                    </button>
                  </TableCell>
                  <TableCell>
                    {blocked?.stepRef === row.ref && blocked.resultUnknown
                      ? '结果未知'
                      : row.receipt?.passed === false
                        ? failureLabel(
                            row.receipt,
                            row.ref !== report.targetRef,
                          )
                        : filters.find(([id]) => id === status)?.[1]}
                    {row.reused && ' · 沿用回执'}
                    {row.receipt?.roleLabel && ` · ${row.receipt.roleLabel}`}
                  </TableCell>
                  <TableCell>
                    {row.receipt &&
                      `${row.receipt.status ?? '未收到响应'} · ${row.receipt.durationMs} ms`}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      ) : (
        <p className="text-muted-foreground">没有匹配的步骤。</p>
      )}
    </div>
  );
}

const pane = 'min-h-0 min-w-0 flex-1 overflow-y-auto p-2.5';

export function ChainResponseDock({
  receipt,
  prerequisite = false,
  executionRole,
  previousRole = false,
  busy = false,
  localSimulation,
  onViewSample,
  fill = true,
  report,
  onLocate,
  onRetry,
  onDiagnostics,
  onCapture,
  capturePaths,
  selectedTab,
  onTabChange,
}: {
  receipt?: CallReceipt;
  prerequisite?: boolean;
  executionRole?: string;
  previousRole?: boolean;
  busy?: boolean;
  localSimulation?: boolean;
  onViewSample?: () => void;
  fill?: boolean;
  report?: ChainRunReport;
  onLocate?: (ref: string, entityId: string) => void;
  onRetry?: () => void;
  onDiagnostics?: (ref: string) => void;
  onCapture?: () => void;
  capturePaths?: Readonly<Record<string, string>>;
  selectedTab?: string;
  onTabChange?: (tab: string) => void;
}) {
  const stopId = report?.stop?.reveal ? report.id : undefined;
  const [selection, setSelection] = useState({
    stopId,
    tab: stopId ? 'receipts' : 'body',
  });
  const assertions = receipt?.assertions ?? [];
  const failures = assertions.filter(({ passed }) => !passed).length;
  const drift = receipt?.driftIssues ?? [];
  const schema = assertions.find(({ path }) => path.endsWith('schema'));
  const captures = Object.entries(receipt?.captures ?? {});
  const hasDiagnostics = !!(
    assertions.length ||
    drift.length ||
    (receipt?.failureDetails && receipt.body !== undefined)
  );
  const reportOnly = !fill && !receipt && !!report;
  const selected =
    reportOnly || (!selectedTab && stopId && selection.stopId !== stopId)
      ? 'receipts'
      : (selectedTab ?? selection.tab);
  const tab =
    (selected === 'assertions' && !hasDiagnostics) ||
    (selected === 'captures' && !captures.length) ||
    (selected === 'receipts' && !report)
      ? 'body'
      : selected;
  return (
    <Tabs
      value={tab}
      onValueChange={onTabChange ?? ((tab) => setSelection({ stopId, tab }))}
      className={cn('flex min-w-0 flex-col bg-surface', fill && 'h-full')}
    >
      {!reportOnly && (
        <div className="flex min-w-0 shrink-0 items-center min-h-[34px] flex-wrap justify-between gap-x-2.5 border-b border-border px-2.5 py-1">
          <div
            role="status"
            aria-live={receipt && !receipt.passed ? 'polite' : 'off'}
            className="flex min-w-0 flex-wrap items-center gap-1"
          >
            {receipt ? (
              <>
                <Badge variant="outline">
                  {receipt.status ?? '未收到响应'} · {receipt.durationMs} ms
                </Badge>
                <Badge
                  variant={
                    receipt.resultUnknown
                      ? 'warning'
                      : receipt.passed
                        ? 'success'
                        : 'destructive'
                  }
                >
                  {receipt.passed
                    ? localSimulation === true
                      ? '模拟通过'
                      : localSimulation === false
                        ? '验收通过'
                        : '断言通过'
                    : failureLabel(receipt, prerequisite)}
                </Badge>
                {executionRole && (
                  <Badge
                    variant={previousRole ? 'warning' : 'outline'}
                    className="max-w-full wrap-anywhere whitespace-normal"
                  >
                    {previousRole && '上次回执 · '}执行身份：{executionRole}
                  </Badge>
                )}
                {drift.length || schema || receipt.status !== undefined ? (
                  <Badge
                    variant={
                      drift.length
                        ? 'warning'
                        : !schema
                          ? 'outline'
                          : schema.passed
                            ? 'success'
                            : 'destructive'
                    }
                  >
                    OpenAPI 3.1 ·{' '}
                    {drift.length
                      ? `${drift.length} 项漂移`
                      : !schema
                        ? '未完成校验'
                        : schema.passed
                          ? '通过'
                          : '未通过'}
                  </Badge>
                ) : null}
              </>
            ) : (
              <span className="text-muted-foreground">
                {report?.stop?.resultUnknown
                  ? '结果待核对'
                  : busy
                    ? '正在运行…'
                    : '尚未运行'}
              </span>
            )}
          </div>
          {localSimulation !== undefined && (
            <span className="ml-auto text-muted-foreground">
              {localSimulation ? '本地模拟 · 内置 Stub' : '服务实测 · 测试后端'}
            </span>
          )}
        </div>
      )}
      <div className="flex min-w-0 shrink-0 items-center justify-between gap-1 border-b border-border bg-background px-2.5">
        <TabsList
          variant="underline"
          aria-label="响应"
          className="min-w-0 shrink gap-2 overflow-x-auto border-0 [&>[role=tab]]:h-[35px] [&>[role=tab]]:shrink-0 [&>[role=tab]]:px-1 [&>[role=tab]]:text-xs [&>[data-state=active]]:font-semibold"
        >
          {!reportOnly && <TabsTrigger value="body">响应体</TabsTrigger>}
          {hasDiagnostics && (
            <TabsTrigger value="assertions">
              {assertions.length || drift.length ? '断言与漂移' : '失败详情'}
              {assertions.length > 0 && (
                <Badge variant={failures ? 'destructive' : 'outline'}>
                  {assertions.length - failures}/{assertions.length}
                </Badge>
              )}
            </TabsTrigger>
          )}
          {captures.length > 0 && (
            <TabsTrigger value="captures">
              捕获变量 ({captures.length})
            </TabsTrigger>
          )}
          {report && <TabsTrigger value="receipts">步骤回执</TabsTrigger>}
        </TabsList>
        {tab === 'body' && receipt && (
          <ChainCopy label="复制响应体" value={receipt.body} />
        )}
      </div>
      <TabsContent
        value="body"
        className={pane}
        data-concept-scroll={fill ? 'chain-response-body' : undefined}
      >
        {receipt?.body !== undefined ? (
          <ChainJson value={receipt.body} label="响应体 JSON" />
        ) : receipt ? (
          <p
            className={cn(
              'px-2 py-4 text-center wrap-anywhere',
              receipt.failureDetails
                ? 'text-destructive'
                : 'text-muted-foreground',
            )}
          >
            {receipt.failureDetails || '没有响应体。'}
          </p>
        ) : !busy && onViewSample ? (
          <div className="flex justify-center py-4">
            <Button
              size="xs"
              variant="ghost"
              className="font-semibold text-primary"
              onClick={onViewSample}
            >
              查看契约示例 <ArrowRight aria-hidden="true" />
            </Button>
          </div>
        ) : !busy ? (
          <p className="py-4 text-center text-muted-foreground">
            运行后可查看响应。
          </p>
        ) : null}
      </TabsContent>
      {hasDiagnostics && (
        <TabsContent
          value="assertions"
          className={pane}
          data-concept-scroll={fill ? 'chain-response-assertions' : undefined}
        >
          {receipt?.body !== undefined && receipt.failureDetails && (
            <p className="mb-2 wrap-anywhere text-destructive">
              {receipt.failureDetails}
            </p>
          )}
          {drift.length > 0 && (
            <ul
              aria-label="OpenAPI 漂移"
              className="mb-2 flex flex-col gap-1 wrap-anywhere text-warning"
            >
              {drift.map(({ path, message }, index) => (
                <li key={index}>
                  {path} {message}
                </li>
              ))}
            </ul>
          )}
          {assertions.length > 0 && (
            <ul aria-label="断言结果" className="flex flex-col gap-1">
              {assertions.map(({ path, expected, actual, passed }, index) => (
                <li
                  key={index}
                  className="flex items-start gap-2 border-b border-border py-1"
                >
                  <Badge variant={passed ? 'success' : 'destructive'}>
                    {passed ? '通过' : '失败'}
                  </Badge>
                  <span className="min-w-0 wrap-anywhere">
                    {path}：预期 {displayValue(expected)}，实际{' '}
                    {displayValue(actual)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </TabsContent>
      )}
      {captures.length > 0 && (
        <TabsContent
          value="captures"
          className={pane}
          data-concept-scroll={fill ? 'chain-response-captures' : undefined}
        >
          <ChainVariables
            label="已捕获变量"
            source={!!onCapture}
            rows={captures.map(([name, value]) => ({
              name,
              value,
              source: onCapture && (
                <>
                  {capturePaths?.[name] && <code>{capturePaths[name]}</code>}
                  <Button size="xs" variant="ghost" onClick={onCapture}>
                    定位捕获步骤
                  </Button>
                </>
              ),
            }))}
          />
        </TabsContent>
      )}
      {report && (
        <TabsContent
          value="receipts"
          className={pane}
          data-concept-scroll={fill ? 'chain-response-receipts' : undefined}
        >
          <RunReceipts
            key={`${report.id}:${report.stop?.stepRef ?? ''}`}
            report={report}
            onLocate={onLocate}
            onRetry={onRetry}
            onDiagnostics={onDiagnostics}
          />
        </TabsContent>
      )}
    </Tabs>
  );
}
