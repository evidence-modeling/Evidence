import { useId, useState, type ReactNode, type Ref } from 'react';
import { ArrowUpRight, ChevronDown, Sparkles } from 'lucide-react';
import type { acceptanceCasesOf } from '../../model/acceptanceCases';
import { Badge, Button, DisclosureContent, cn } from '@evidence/desktop-ui-kit';
import type {
  HealthAction,
  HealthFinding,
} from '../../model/modelHealthFindings';

export type DeliveryGeneration =
  | { kind: 'failed'; run?: () => void; error?: string }
  | { kind: 'running' | 'conflict' | 'unsaved' | 'updated' | 'contract' };

export type PreflightService = ReturnType<typeof acceptanceCasesOf>['cases'];

function ServiceStatus({ cases }: { cases?: PreflightService | null }) {
  if (cases === null) return <Badge>待核对当前版本</Badge>;
  let passed = 0;
  let failed = 0;
  let unknown = 0;
  for (const { receipt, receiptSource } of cases ?? []) {
    if (!receipt || receipt.skipped || receiptSource !== 'backend') continue;
    if (receipt.resultUnknown || receipt.status === undefined) unknown++;
    else if (receipt.passed) passed++;
    else failed++;
  }
  if (!passed && !failed && !unknown) return <Badge>尚未实测</Badge>;
  return (
    <>
      本次联调
      {passed > 0 && <Badge variant="success">{passed} 项通过</Badge>}
      {failed > 0 && <Badge variant="destructive">{failed} 项未通过</Badge>}
      {unknown > 0 && <Badge variant="warning">{unknown} 项结果未知</Badge>}
    </>
  );
}

export interface PreflightFinding {
  id: string;
  label: string;
  blocking: boolean;
  story?: { sequence: number; flowId?: string };
  category?: HealthFinding['category'];
  sensor?: HealthFinding['sensor'];
  detail?: string;
  priorDiscussion?: string;
  routeIds?: readonly string[];
  repair?: HealthFinding['repair'];
}

export interface PreflightStoryProgress {
  id: string;
  title: string;
  total: number;
  exampleReady?: number;
  routeCount: number;
  compiled?: number;
  blocked: boolean;
}

const repairLabels = {
  example: '预填补全示例单据的请求',
  rule: '预填修复规则的请求',
  inquiry: '预填澄清请求',
  simulate: '在画布中推演',
};

export function DeliveryPreflightBar<Finding extends PreflightFinding>({
  findings,
  checking,
  ready,
  expanded,
  onExpandedChange,
  triggerRef,
  onAcceptance,
  stories,
  error,
  context,
  busy,
  onCheck,
  generation,
  service,
  showRetry,
  publication,
  onReviewAssumption,
  reviewDisabled,
  onRepairBlockers,
  onAction,
  canLocate,
  canDebug,
  canRestore,
}: {
  findings: readonly Finding[];
  checking: boolean;
  ready: boolean;
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
  triggerRef: Ref<HTMLButtonElement>;
  onAcceptance?: (storyId: string) => void;
  stories?: readonly PreflightStoryProgress[];
  error?: string | null;
  context?: ReactNode;
  busy?: boolean;
  onCheck: () => void;
  generation?: DeliveryGeneration;
  service?: PreflightService | null;
  showRetry: boolean;
  onReviewAssumption?: (finding: Finding) => void;
  reviewDisabled?: boolean;
  publication?: PreflightFinding;
  onRepairBlockers?: () => void;
  onAction?: (action: HealthAction, finding: Finding) => void;
  canLocate?: (finding: Finding) => boolean;
  canDebug?: (finding: Finding) => boolean;
  canRestore?: boolean;
}) {
  const listId = useId();
  const [showSuggestions, setShowSuggestions] = useState(false);
  const blockers = findings.filter(
    (item) => item.blocking && item !== publication,
  );
  const retry = generation?.kind === 'failed' ? generation : undefined;
  const generating = generation?.kind === 'running';
  const generationMessage =
    generation?.kind === 'conflict'
      ? '项目文件已在其他窗口更改。请先处理冲突。'
      : generation?.kind === 'unsaved'
        ? '请先保存当前模型。'
        : generating
          ? '正在为已保存的版本生成交付产物。'
          : publication?.detail;
  const suggestions = findings.filter(({ blocking }) => !blocking);
  const checkedStories =
    stories?.filter(({ exampleReady }) => exampleReady !== undefined) ?? [];
  const completeExamples = checkedStories.filter(
    ({ total, exampleReady }) => total > 0 && exampleReady === total,
  ).length;
  const warnings = suggestions.filter(
    ({ sensor }) => sensor?.severity === 'warn',
  ).length;
  const summary = checking
    ? '正在检查模型…'
    : error
      ? '模型检查未完成'
      : blockers.length
        ? null
        : ready
          ? '模型检查通过'
          : '模型待检查';
  const assumptionCount = blockers.filter(
    ({ category }) => category === 'assumption',
  ).length;
  const exampleCount = new Set(
    blockers
      .filter(({ category }) => category === 'example')
      .map(({ story, id }) =>
        story?.flowId ? `${story.flowId}#${story.sequence}` : id,
      ),
  ).size;
  const ruleCount = blockers.filter(
    ({ category }) => category === 'rule',
  ).length;
  const generationStatus = generating ? (
    <Badge variant="info">正在生成</Badge>
  ) : generation?.kind === 'conflict' ? (
    <Badge variant="warning">文件冲突</Badge>
  ) : generation?.kind === 'unsaved' ? (
    <Badge variant="warning">未保存</Badge>
  ) : publication ? (
    <Badge variant="destructive">{publication.label}</Badge>
  ) : generation?.kind === 'updated' ? (
    <Badge variant="success">交付产物已更新</Badge>
  ) : generation?.kind === 'contract' ? (
    <Badge>契约已生成，验收产物待核对</Badge>
  ) : (
    <Badge>尚未生成</Badge>
  );
  return (
    <section
      aria-label="交付前检查"
      className="border-b border-border px-3 pt-1.5 pb-3 text-xs @lg/delivery-main:px-5"
    >
      <div className="rounded-lg border border-border bg-surface px-3">
        <div className="flex min-h-11 flex-wrap items-center gap-x-2 gap-y-1 py-2">
          <Button
            ref={triggerRef}
            data-delivery-check-trigger=""
            size="xs"
            variant="ghost"
            aria-expanded={expanded}
            aria-controls={listId}
            onClick={() => onExpandedChange(!expanded)}
          >
            交付前检查
            <ChevronDown
              aria-hidden="true"
              className={cn(
                'motion-safe:transition-[rotate] duration-(--duration-disclosure) ease-(--ease-enter)',
                expanded && 'rotate-180',
              )}
            />
          </Button>
          <Button
            className="ml-auto"
            size="xs"
            variant="outline"
            onClick={onCheck}
            loading={checking && !generating}
            disabled={generating || generation?.kind === 'conflict'}
          >
            重新检查
          </Button>
          {(showRetry || generating || retry) && (
            <Button
              type="button"
              size="xs"
              variant="default"
              loading={generating}
              disabled={!retry?.run || checking}
              onClick={retry?.run}
            >
              {generating ? '正在生成…' : '重新生成交付产物'}
            </Button>
          )}
        </div>
        <div
          role="status"
          className="flex flex-col gap-1.5 pb-2 tabular-nums @2xl/delivery-main:flex-row @2xl/delivery-main:gap-x-6"
        >
          <div className="flex flex-wrap items-center gap-1.5">
            全项目
            {summary && (
              <Badge
                variant={ready && !error && !checking ? 'success' : 'secondary'}
              >
                {summary}
              </Badge>
            )}
            {blockers.length > 0 && (
              <Badge variant="destructive">{blockers.length} 项阻断</Badge>
            )}
            {warnings > 0 && <Badge variant="warning">{warnings} 项警告</Badge>}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            交付产物
            {generationStatus}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            服务实测
            <ServiceStatus cases={service} />
          </div>
        </div>
        <p className="pb-2 text-muted-foreground">
          警告不阻断交付。生成产物不代表服务通过实测。
        </p>
        {generationMessage && (
          <p className="pb-2 wrap-anywhere text-secondary-foreground">
            {generationMessage}
          </p>
        )}
        {retry?.error && (
          <p role="alert" className="pb-2 wrap-anywhere text-destructive">
            未能确认生成请求，请核对交付状态。{retry.error}
          </p>
        )}
        {error && (
          <p role="alert" className="pb-2 text-destructive">
            {error}
          </p>
        )}
        <DisclosureContent id={listId} open={expanded}>
          {context}
          <div className="pb-2 text-muted-foreground">
            <strong className="font-medium text-foreground">示例数据</strong>
            {' · '}
            {ready && checkedStories.length
              ? `${completeExamples}/${checkedStories.length} 个已核对流程的示例数据齐备`
              : '示例待核对'}
            {'。示例数据齐备不代表规则通过。'}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 text-muted-foreground">
            <span>
              {assumptionCount} 条待确认的业务口径 · {exampleCount} 项示例缺口 ·{' '}
              {ruleCount} 项规则问题
            </span>
            {suggestions.length > 0 && (
              <Button
                size="xs"
                variant="ghost"
                className="text-primary"
                aria-expanded={showSuggestions}
                onClick={() => setShowSuggestions(!showSuggestions)}
              >
                警告和建议 · {suggestions.length}
                <ChevronDown
                  aria-hidden="true"
                  className={cn(showSuggestions && 'rotate-180')}
                />
              </Button>
            )}
            {blockers.length > 0 && onRepairBlockers && (
              <Button
                size="xs"
                variant="outline"
                onClick={onRepairBlockers}
                disabled={busy}
              >
                <Sparkles aria-hidden="true" /> 预填全部阻断的修复请求
              </Button>
            )}
          </div>
          {(onRepairBlockers ||
            findings.some(
              (item) =>
                item.routeIds?.length ||
                (item.repair && item.repair !== 'simulate'),
            )) && (
            <p className="pb-2 text-muted-foreground">
              预填只填入输入框，不发送，也不修改模型。
            </p>
          )}
          {stories && stories.length > 0 && (
            <ul className="divide-y divide-border border-t border-border">
              {stories.map(
                ({
                  id,
                  title,
                  total,
                  exampleReady,
                  routeCount,
                  compiled,
                  blocked,
                }) => (
                  <li
                    key={id}
                    className="flex min-h-10 flex-wrap items-center gap-x-2 gap-y-1 py-1 tabular-nums"
                  >
                    <span className="text-[13px] font-semibold wrap-anywhere">
                      {title}
                    </span>
                    <span className="flex flex-wrap gap-x-2 text-muted-foreground">
                      <span>
                        {exampleReady === undefined
                          ? '示例待检查'
                          : `示例数据齐备 ${exampleReady} / ${total} 步`}
                      </span>
                      <span>
                        HTTP 绑定 {routeCount} / {total} 步
                      </span>
                      {compiled !== undefined && (
                        <span>
                          已编译前缀 {compiled} / {total} 步
                        </span>
                      )}
                      {blocked && (
                        <span className="font-medium text-warning">
                          有待处理项
                        </span>
                      )}
                    </span>
                    {onAcceptance && (
                      <Button
                        className="ml-auto text-primary"
                        variant="ghost"
                        size="xs"
                        onClick={() => onAcceptance(id)}
                        aria-label={`查看验收 · ${title}`}
                      >
                        查看验收 <ArrowUpRight aria-hidden="true" />
                      </Button>
                    )}
                  </li>
                ),
              )}
            </ul>
          )}
          {[
            { title: '阻断交付', items: blockers },
            { title: '警告和建议', items: showSuggestions ? suggestions : [] },
          ].map(
            ({ title, items }) =>
              items.length > 0 && (
                <section
                  key={title}
                  aria-label={title}
                  className="mt-2 rounded-md border border-border"
                >
                  <h3 className="border-b border-border px-2 py-1.5 font-semibold">
                    {title} · {items.length}
                  </h3>
                  <ul className="divide-y divide-border">
                    {items.map((item) => (
                      <li
                        key={item.id}
                        className="flex flex-wrap items-center justify-between gap-2 px-2 py-1.5"
                      >
                        <p className="min-w-0 flex-1 wrap-anywhere">
                          {item.sensor?.severity === 'warn' && (
                            <Badge variant="warning" className="mr-1.5">
                              警告
                            </Badge>
                          )}
                          {item.category === 'assumption' && (
                            <Badge variant="warning" className="mr-1.5">
                              待确认的业务口径
                            </Badge>
                          )}
                          {item.label}
                          {item.detail && (
                            <span className="block text-muted-foreground">
                              {item.detail}
                            </span>
                          )}
                          {item.priorDiscussion && (
                            <span className="block text-muted-foreground">
                              {item.priorDiscussion}
                            </span>
                          )}
                          {item.category === 'assumption' &&
                            canLocate &&
                            !canLocate(item) && (
                              <span className="block text-muted-foreground">
                                尚未关联步骤
                              </span>
                            )}
                        </p>
                        {item.category === 'assumption' &&
                          onReviewAssumption && (
                            <Button
                              size="xs"
                              variant="default"
                              disabled={reviewDisabled}
                              onClick={() => onReviewAssumption(item)}
                            >
                              查看并确认业务口径
                            </Button>
                          )}
                        {onAction && (
                          <div className="flex flex-wrap gap-1">
                            {item.category !== 'assumption' &&
                              canLocate?.(item) && (
                                <Button
                                  size="xs"
                                  variant="outline"
                                  onClick={() => onAction('locate', item)}
                                >
                                  {item.story
                                    ? `定位第 ${item.story.sequence} 步`
                                    : '在工程视角定位'}{' '}
                                  <ArrowUpRight aria-hidden="true" />
                                </Button>
                              )}
                            {canDebug?.(item) && (
                              <Button
                                size="xs"
                                variant="outline"
                                onClick={() => onAction('debug', item)}
                              >
                                联调此步
                              </Button>
                            )}
                            {!!item.routeIds?.length && (
                              <Button
                                size="xs"
                                variant="outline"
                                disabled={!canRestore || busy}
                                onClick={() => onAction('restore', item)}
                              >
                                预填恢复上游路由的请求
                              </Button>
                            )}
                            {item.repair && (
                              <Button
                                size="xs"
                                variant="outline"
                                disabled={busy}
                                onClick={() => onAction('repair', item)}
                              >
                                {repairLabels[item.repair]}
                              </Button>
                            )}
                          </div>
                        )}
                      </li>
                    ))}
                  </ul>
                </section>
              ),
          )}
        </DisclosureContent>
      </div>
    </section>
  );
}
