import { useId, useState } from 'react';
import {
  ArrowRight,
  CircleCheck,
  CircleDot,
  FileText,
  FlaskConical,
  Play,
  ShieldCheck,
} from 'lucide-react';
import { Button } from '@evidence/desktop-ui-kit';
import type { ModelingWorkbenchEvent } from '@evidence/protocol/modeling';
import { formatBusinessQuantity } from '@evidence/model-core';
import type { ModelingConversationState } from './useModelingConversation';
import { JSON_VALUE_SCHEMAS, type AttributeAST } from '@evidence/schema';
type Blocked = Extract<ModelingWorkbenchEvent, { kind: 'task.blocked' }>;
const blockedText: Record<Blocked['reason'], string> = {
  facts: '还缺业务事实。请核对下面的问题后继续。',
  invalid: '未保存：请修正工作稿。',
  approval: '需要你批准本次具体修改；聊天里的“同意”不会保存。',
  stale: '模型或选区已变化。请重新核对，不会重发旧修改。',
  unknown: '写入结果未知。请查证原操作，不要重新提交。',
  denied: '本次操作未获授权或已被拒绝，未写入。',
  budget: '本次工作已暂停；请缩小问题或补充事实。',
  failed: '本次任务没有完成。',
};
const fieldText: Record<string, string> = {
  label: '名称',
  value: '值',
  values: '原件字段',
  formula: '算式',
  outcome: '判定结果',
  title: '标题',
  asOf: '业务时点',
  steps: '步骤',
  status: '响应状态',
  basedOn: '依据',
  requestTransitions: '请求状态变化',
  rejectedBy: '拒绝依据',
  'values.payable': '应付',
  'values.carry': '结转',
  'values.revenue': '实收合计',
  'values.received_amount': '实收金额',
  'values.earned': '计提金额',
  'values.offset': '抵扣金额',
};
function valueText(value: unknown, attribute?: AttributeAST) {
  if (attribute) {
    const formatted = formatBusinessQuantity(attribute, value, 'symbol');
    if (formatted !== undefined) return formatted;
  }
  if (typeof value === 'string') return value;
  if (
    value &&
    typeof value === 'object' &&
    'currency' in value &&
    value.currency === 'CNY'
  ) {
    const money = JSON_VALUE_SCHEMAS.money.safeParse(value);
    if (money.success) {
      const { minorUnits } = money.data;
      const digits = String(Math.abs(minorUnits)).padStart(3, '0');
      return `${minorUnits < 0 ? '-' : ''}${digits.slice(0, -2)}.${digits.slice(-2)} 元`;
    }
  }
  return JSON.stringify(value);
}
const fieldLabel = (field: string) => fieldText[field] ?? field;

const activityStatusText = {
  started: '进行中',
  completed: '已完成',
  failed: '需要关注',
} as const;
const activityToolLabels: Record<string, string> = {
  get_state: '读取当前模型',
  inspect: '核对业务来源',
  read_guide: '读取建模规则',
  execute: '生成模型修改草稿',
  rehearse: '回放业务流程',
};

type Turn = NonNullable<ModelingConversationState['active']>;
function ActivityTimeline({ turn }: { turn: Turn }) {
  const activities = new Map<string, (typeof turn.activities)[number]>();
  for (const activity of turn.activities)
    activities.set(activity.activityId, activity);
  const rows = [...activities.values()];
  if (!rows.length && !turn.draft) return null;
  return (
    <section
      className="my-2 space-y-2 rounded-xl border border-border bg-background p-3 text-sm"
      aria-label="建模进展"
    >
      {rows.length > 0 && (
        <>
          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            核对过程
          </p>
          <ol className="space-y-3">
            {rows.map((activity) => {
              const active = activity.status === 'started';
              const failed = activity.status === 'failed';
              const Icon = active ? CircleDot : CircleCheck;
              const color = failed
                ? 'text-destructive'
                : active
                  ? 'text-primary'
                  : 'text-emerald-600';
              return (
                <li
                  key={activity.activityId}
                  className="flex items-start gap-2"
                >
                  <Icon
                    aria-hidden
                    className={`mt-0.5 size-4 shrink-0 ${color}`}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium">
                        {activityToolLabels[activity.toolName ?? ''] ??
                          activity.label}
                      </span>
                      <span className={`shrink-0 text-xs ${color}`}>
                        {activityStatusText[activity.status]}
                      </span>
                    </div>
                    {activity.detail && (
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        {activity.detail}
                      </p>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
        </>
      )}
      {turn.draft && !turn.finished?.answer && (
        <div className="rounded-lg border border-border bg-muted/30 px-3 py-2">
          <div className="mb-1 flex items-center justify-between gap-2">
            <span className="text-xs font-semibold">回答草稿</span>
            <span className="font-mono text-[10px] text-amber-700">
              尚未核验
            </span>
          </div>
          <p className="text-xs text-muted-foreground">
            模型正在整理回答；来源和当前版本核验完成后才会成为正式结论。
          </p>
        </div>
      )}
    </section>
  );
}

function Sources({
  chat,
  turn,
  latest,
}: {
  chat: ModelingConversationState;
  turn: Turn;
  latest: boolean;
}) {
  const {
    scope: {
      revision,
      connected,
      steps,
      storyFiltered,
      onSourceFilter,
      selection,
    },
    locate,
  } = chat;
  const [expanded, setExpanded] = useState(false);
  const [sourcesOnly, setSourcesOnly] = useState(false);
  const sourcesId = useId();
  const sourceRows = turn.sources;
  if (!sourceRows.length) return null;
  const linked = sourceRows.filter(({ source }) => source.jump);
  const shownSources = expanded
    ? sourcesOnly
      ? linked
      : sourceRows
    : linked.slice(0, 2);
  const relatedSteps = new Set(
    sourceRows.flatMap(({ event, source }) =>
      source.location?.kind === 'step' &&
      source.location.flowId === selection?.flowId &&
      event.base.revision === revision
        ? [source.location.stepRef]
        : [],
    ),
  );

  return (
    <section className="mt-2 min-w-0 space-y-2 text-xs" aria-label="来源">
      <div className="flex flex-wrap items-center gap-1">
        {shownSources.map(({ event, source }, index) => {
          const attribute =
            source.location && event.base.revision === revision
              ? chat.scope.sourceAttribute(source.location, source.field)
              : undefined;
          return (
            <div
              key={`${event.sequence}:${index}`}
              className="flex min-w-0 max-w-full flex-wrap items-center gap-1 [overflow-wrap:anywhere]"
            >
              {source.jump ? (
                <Button
                  size="xs"
                  variant="outline"
                  className="h-auto max-w-full min-w-0 justify-start gap-1 py-1 text-left whitespace-normal text-primary"
                  disabled={!connected || event.base.revision !== revision}
                  onClick={() => void locate(event, source.ref, source.field)}
                >
                  <FileText aria-hidden />
                  <span>
                    {source.title} ·{' '}
                    {attribute?.label ?? fieldLabel(source.field)}
                  </span>
                </Button>
              ) : (
                <strong>{source.title}</strong>
              )}
              {expanded && (
                <span className="text-muted-foreground">
                  {valueText(source.value, attribute)}
                </span>
              )}
            </div>
          );
        })}
        <Button
          size="xs"
          variant="ghost"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? '收起来源' : `全部来源（${sourceRows.length}）`}
        </Button>
      </div>
      {expanded && (
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-1" htmlFor={sourcesId}>
            <input
              id={sourcesId}
              type="checkbox"
              checked={sourcesOnly}
              onChange={(e) => setSourcesOnly(e.target.checked)}
            />
            只看可定位原件（{linked.length}/{sourceRows.length} 项）
          </label>
          {latest && (storyFiltered || relatedSteps.size > 0) && (
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                onSourceFilter(storyFiltered ? undefined : relatedSteps)
              }
            >
              {storyFiltered
                ? '查看全流程'
                : `在故事中仅看相关原件（${relatedSteps.size}/${steps.length} 步）`}
            </Button>
          )}
        </div>
      )}
    </section>
  );
}

function Changes({
  diff,
  impact,
}: Pick<NonNullable<Turn['preview']>, 'diff' | 'impact'>) {
  return (
    <>
      <ul className="space-y-1 break-words pl-3">
        {diff.map((change, index) => (
          <li key={index}>
            {fieldLabel(change.field)}：
            {'before' in change ? valueText(change.before) : '（新增）'} →{' '}
            {'after' in change ? valueText(change.after) : '（移除）'}
          </li>
        ))}
      </ul>
      {impact.map(({ summary }, index) => (
        <p key={index}>影响：{summary}</p>
      ))}
    </>
  );
}

function Rehearsal({
  chat,
  rehearsal,
  latest,
}: {
  chat: ModelingConversationState;
  rehearsal: NonNullable<Turn['rehearsal']>;
  latest: boolean;
}) {
  const {
    scope: { revision },
    begin,
    unavailable,
    sameSelection,
  } = chat;
  const ruleChanges = rehearsal.differences?.filter(({ field }) =>
    field.startsWith('rules.'),
  );
  const Icon = rehearsal.mode === 'what_if' ? FlaskConical : Play;
  return (
    <section
      className="my-2 space-y-2 rounded-xl border border-border p-3 text-sm"
      aria-label="演练结果"
    >
      <p className="font-medium text-primary">
        <Icon aria-hidden className="mr-1 inline size-4" />
        {rehearsal.mode === 'what_if'
          ? '假设推演 · 不写回模型'
          : '正式回放'} ·{' '}
        {rehearsal.base.revision !== revision
          ? '模型有新版本，待重新核算'
          : rehearsal.passed
            ? '通过'
            : '存在缺口'}{' '}
        · {rehearsal.compiledCount}/{rehearsal.totalCount} 步
      </p>
      {rehearsal.gaps.map(({ message }, index) => (
        <p key={index}>{message}</p>
      ))}

      {rehearsal.differences?.map((change, index) => {
        if (change.field.startsWith('rules.')) return null;
        const location =
          change.ref.kind === 'step' && rehearsal.base.revision === revision
            ? rehearsal.stepLocations?.[change.ref.id]
            : undefined;
        const attribute =
          location && chat.scope.sourceAttribute(location, change.field);
        return change.field === 'evidence' ? (
          <p key={index} className="text-xs text-muted-foreground">
            移除输入凭证
          </p>
        ) : (
          <div
            key={index}
            className="flex flex-wrap items-center gap-x-2 text-xs tabular-nums"
          >
            <span className="mr-auto">
              {change.field.startsWith('input.') ? '输入 · ' : ''}
              {attribute?.label ?? fieldLabel(change.field)}
            </span>
            <span className="text-muted-foreground">
              {'before' in change
                ? valueText(change.before, attribute)
                : '（无）'}
            </span>
            <ArrowRight aria-label="变为" className="size-3" />
            <strong className="text-primary">
              {'after' in change
                ? valueText(change.after, attribute)
                : '（无）'}
            </strong>
          </div>
        );
      })}
      {!!ruleChanges?.length && (
        <details>
          <summary>规则求值变化（{ruleChanges.length} 项）</summary>
          <ul>
            {ruleChanges.map((change, index) => (
              <li key={index}>
                {fieldLabel(change.field.slice(6))}：
                {'before' in change ? valueText(change.before) : '（新增）'} →{' '}
                {'after' in change ? valueText(change.after) : '（移除）'}
              </li>
            ))}
          </ul>
        </details>
      )}
      {latest && rehearsal.mode === 'what_if' && (
        <Button
          size="xs"
          variant="outline"
          disabled={unavailable || !sameSelection}
          onClick={() => begin({ kind: 'replay' })}
        >
          退出推演，查看正式模型
        </Button>
      )}
    </section>
  );
}

export function ModelingConversation({
  chat,
  id,
  onEditDraft,
}: {
  chat: ModelingConversationState;
  id: string;
  onEditDraft?: () => void;
}) {
  const [repair, setRepair] = useState({ find: '', replace: '' });
  const fieldId = useId();
  const turn = chat.turns.get(id);
  if (!turn) return null;
  const { finished, preview, commit, rehearsal } = turn;
  const latest = id === chat.latest;
  const blocked = latest ? turn.blocked : undefined;
  const proposal = blocked?.proposal;
  const {
    scope: { connected, revision },
    begin,
    decide,
    unavailable,
    deciding,
    busy,
  } = chat;
  return (
    <div className="min-w-0 space-y-2 text-sm [overflow-wrap:anywhere]">
      {!!finished?.unresolved?.length && (
        <ul className="list-disc pl-5 text-sm">
          {finished.unresolved.map((line, index) => (
            <li key={index}>{line}</li>
          ))}
        </ul>
      )}
      <ActivityTimeline turn={turn} />
      {blocked && (
        <section
          aria-label="待处理"
          className="my-2 space-y-2 rounded-xl border border-border p-3 text-sm"
        >
          {proposal && (
            <h4 className="flex items-center gap-2 font-semibold">
              <ShieldCheck aria-hidden className="size-4 text-primary" />
              {proposal.facts ? '确认经办人' : '审核模型变更'}
            </h4>
          )}
          {proposal?.facts ? (
            <>
              <p>先核对经办授权。确认事实不会保存修改，还需单独批准变更。</p>
              <ul>
                {proposal.facts.map((fact, index) => (
                  <li key={index}>{fact}</li>
                ))}
              </ul>
            </>
          ) : (
            <p>{blockedText[blocked.reason]}</p>
          )}
          {!!blocked.questions?.length && (
            <ul className="list-disc pl-5">
              {blocked.questions.map((question, index) => (
                <li key={index}>{question}</li>
              ))}
            </ul>
          )}
          {!!blocked.candidates?.length && (
            <ul className="list-disc pl-5">
              {blocked.candidates.map((candidate, index) => (
                <li key={index}>{candidate}</li>
              ))}
            </ul>
          )}

          {blocked.operationRef && (
            <Button
              size="sm"
              variant="outline"
              disabled={!connected || busy}
              onClick={chat.verify}
            >
              查证原操作
            </Button>
          )}
          {proposal && !proposal.facts && (
            <Changes diff={proposal.diff} impact={proposal.impact} />
          )}
          {(blocked.code || blocked.diagnostics?.length) && (
            <details>
              <summary>技术详情</summary>
              {blocked.code && <p>{blocked.code}</p>}
              {blocked.diagnostics?.map((diagnostic, index) => (
                <p key={index}>
                  {diagnostic.code} · {diagnostic.line}:{diagnostic.column} ·{' '}
                  {diagnostic.message}
                </p>
              ))}
            </details>
          )}
          {chat.sameSelection &&
            chat.mode === 'W' &&
            (chat.action === 'eml' || chat.action === 'repair') &&
            ['facts', 'invalid'].includes(blocked.reason) && (
              <details>
                <summary>局部修正原工作稿</summary>
                <label htmlFor={`${fieldId}-find`} className="block">
                  精确查找
                </label>
                <textarea
                  id={`${fieldId}-find`}
                  rows={2}
                  className="block w-full border border-border bg-background"
                  value={repair.find}
                  onChange={(event) =>
                    setRepair({ ...repair, find: event.target.value })
                  }
                />

                <label htmlFor={`${fieldId}-replace`} className="block">
                  替换为
                </label>
                <textarea
                  id={`${fieldId}-replace`}
                  rows={2}
                  className="block w-full border border-border bg-background"
                  value={repair.replace}
                  onChange={(event) =>
                    setRepair({ ...repair, replace: event.target.value })
                  }
                />

                <Button
                  size="sm"
                  disabled={
                    unavailable ||
                    !repair.find ||
                    blocked.base.revision !== revision
                  }
                  onClick={() => begin({ kind: 'repair', edits: [repair] })}
                >
                  应用局部修正
                </Button>
              </details>
            )}
          {proposal && (
            <div className="flex flex-wrap justify-end gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={!connected || deciding}
                onClick={() => void decide(false)}
              >
                {proposal.facts ? '否认授权并放弃修改' : '拒绝本次修改'}
              </Button>
              <Button
                size="sm"
                disabled={
                  !connected || deciding || proposal.base.revision !== revision
                }
                onClick={() => void decide(true)}
              >
                {proposal.facts ? '确认经办授权事实' : '批准本次修改'}
              </Button>
              {proposal.base.revision !== revision && (
                <p>版本已变；旧提案不能再保存。取消后可重新读取。</p>
              )}
            </div>
          )}
        </section>
      )}
      {preview && !proposal && (
        <details className="my-3 text-sm">
          <summary>{commit ? '已保存变更' : '预检差异 · 未保存'}</summary>
          <Changes diff={preview.diff} impact={preview.impact} />
          {preview.requiredApprovals.length > 0 && (
            <p>
              需重新核对：
              {preview.requiredApprovals
                .map(({ summary }) => summary)
                .join('；')}
            </p>
          )}
          {preview.gaps.map(({ message }, index) => (
            <p key={index}>缺口：{message}</p>
          ))}
        </details>
      )}
      {latest &&
        chat.action === 'eml' &&
        onEditDraft &&
        !commit &&
        !proposal &&
        (preview || blocked) && (
          <Button
            variant="outline"
            size="xs"
            disabled={unavailable}
            onClick={onEditDraft}
          >
            继续编辑工作稿
          </Button>
        )}
      {commit && (
        <div className="my-2 space-y-1 text-sm">
          <p>
            已保存版本 {commit.base.revision}，涉及 {commit.changes.length} 项。
          </p>
          {latest &&
            chat.sameSelection &&
            chat.mode === chat.task?.mode &&
            commit.checkpoint.kind === 'checkpoint' &&
            commit.base.revision === revision && (
              <Button
                size="sm"
                variant="outline"
                disabled={unavailable}
                onClick={() => {
                  if (commit.checkpoint.kind === 'checkpoint')
                    begin({
                      kind: 'undo',
                      base: commit.base,
                      checkpoint: {
                        kind: 'checkpoint',
                        id: commit.checkpoint.id,
                      },
                    });
                }}
              >
                撤销本次修改
              </Button>
            )}
        </div>
      )}

      {rehearsal && (
        <Rehearsal chat={chat} rehearsal={rehearsal} latest={latest} />
      )}
      <Sources chat={chat} turn={turn} latest={latest} />
      {finished && (
        <p
          role={latest ? 'status' : undefined}
          className="text-xs text-muted-foreground"
        >
          {
            {
              completed: '本轮已结束',
              blocked: '本轮暂停',
              cancelled: '本轮已取消',
              failed: '本轮失败',
            }[finished.status]
          }{' '}
          · {finished.saved ? '已保存' : '无新保存'}
          {!rehearsal && finished.saved ? ' · 尚未正式回放' : ''}
        </p>
      )}
    </div>
  );
}
