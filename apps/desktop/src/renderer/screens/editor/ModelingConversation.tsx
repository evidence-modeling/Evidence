import { useId, useState } from 'react';
import { CircleDot, ShieldCheck } from 'lucide-react';
import {
  ToolCardShell,
  ToolGroupRoot,
  ToolGroupTrigger,
  ToolGroupContent,
  type ToolCardStatus,
} from '@evidence/desktop-ui-chat';
import { Button, cn } from '@evidence/desktop-ui-kit';
import type { ModelingWorkbenchEvent } from '@evidence/protocol/modeling';
import { ModelingEvidence, Changes } from './ModelingEvidence';
import type { ModelingConversationState } from './useModelingConversation';

type Blocked = Extract<ModelingWorkbenchEvent, { kind: 'task.blocked' }>;
type Turn = NonNullable<ModelingConversationState['active']>;
type Activity = Turn['activities'][number];

type Recovery = 'current' | 'read';
type Notice = { text: string; recovery?: Recovery };
const recoveryByCode: Record<string, Notice> = {
  selection_conflict: {
    text: '本次问题与所选业务范围不一致。请切换到相关故事或步骤，再重新核对。',
    recovery: 'current',
  },
  no_new_evidence: {
    text: '重复核对没有取得新结果，本轮已停止。可以换一份原件或缩小核对范围。',
    recovery: 'read',
  },
  invalid_arguments: {
    text: '本次核对请求的格式不正确，未能完成核对。可切换到工程视角查看原因。',
    recovery: 'read',
  },
  repair_stalled: {
    text: '自动修正未能解决工作稿中的问题。请先核对差异，再逐项修正相关规则或字段。',
  },
  read_failed: {
    text: '未能读取所需的原件。请确认原件仍在当前模型中，再重新核对。',
    recovery: 'read',
  },
  read_denied: {
    text: '当前没有权限读取所需的原件。请选择有权查看的原件，或请有权限的经办人核对。',
  },
  incomplete: {
    text: '这次核对未能得出完整结论。请先选定一个步骤或一份凭证，再核对其中一个问题。',
  },
  provider_error: {
    text: '模型服务中断，未能完成核对。请确认模型服务可用后再继续。',
    recovery: 'read',
  },
  invalid_answer: {
    text: '生成的回答未通过核验，不能作为结论。请指定要核对的原件或字段，再尝试。',
    recovery: 'read',
  },
  host_error: {
    text: '工作台未能完成本次操作。请先确认模型连接和下方已有记录，不要重复提交。',
  },
  permission: {
    text: '本次操作不在当前权限内。可以先仅讨论，或请有权限的经办人处理。',
  },
  'scope.denied': {
    text: '本次修改超出了允许的业务范围。请选择有权限的故事或步骤后再提出修改。',
  },
  'grant.revoked': {
    text: '本次操作的权限已失效。请重新核对经办权限后再继续。',
  },
  'proposal.rejected': {
    text: '已拒绝此项修改，不会保存这项提案。',
  },
  'proposal.expired': {
    text: '批准请求已过期。请核对当前模型并重新预检，不要直接重发旧修改。',
    recovery: 'current',
  },
  'workspace.uncertain': {
    text: '暂时无法确认模型状态。请先恢复连接并查看已有变更回执，不要重复提交。',
  },
  repair_budget: {
    text: '本次自动修正已到上限。请查看预检差异，先修正一处再重新预检。',
  },
  generation_budget: {
    text: '本次回答超出了生成长度，草稿不能作为结论。请拆成更短的问题再问。',
  },
  turn_budget: {
    text: '本轮已达到输入量、输出量或模型调用次数上限。请只追问尚未确认的部分。',
  },
  task_budget: {
    text: '本次会话已达到累计输入量、输出量或模型调用次数上限。请新建对话，只核对尚未确认的部分。',
  },
  context_budget: {
    text: '这次问题涉及的内容太多。请缩小选区，只提供与问题相关的事实和原件。',
  },
};
const recoveryByReason: Record<Blocked['reason'], Notice> = {
  facts: { text: '还缺业务事实，请补充原件、角色或适用条件后再继续。' },
  invalid: { text: '工作稿未通过检查。请先修正诊断中的问题，再重新预检。' },
  approval: { text: '需要批准本次具体修改；聊天里的“同意”不会保存。' },
  stale: {
    text: '模型版本或选区已变化，旧预检和批准请求已失效。请重新核对，不会重发旧修改。',
    recovery: 'current',
  },
  unknown: { text: '暂时无法确认是否写入。请查证原操作，不要重复提交。' },
  denied: {
    text: '本次操作未获授权或已被拒绝。请核对经办权限，不要重新提交旧修改。',
  },
  budget: { text: '本次核对已到上限。请缩小到一个业务问题后再继续。' },
  failed: {
    text: '本次操作中断。请先查看已有来源和变更记录，再决定如何继续。',
  },
};

const activityOutcomes: Record<
  string,
  [label: string, tone: 'success' | 'warning' | 'error' | 'neutral']
> = {
  ok: ['已核对', 'success'],
  answered: ['已核验', 'success'],
  passed: ['检查通过', 'success'],
  previewed: ['预检通过，未保存', 'success'],
  committed: ['已保存', 'success'],
  unchanged: ['没有需要保存的变更', 'neutral'],
  needs_facts: ['缺少业务事实', 'warning'],
  needs_approval: ['等待批准', 'warning'],
  gaps: ['存在缺口', 'warning'],
  invalid: ['未通过检查', 'error'],
  invalid_arguments: ['调用参数不符合要求', 'error'],
  duplicate_read: ['没有新增依据', 'neutral'],
  denied: ['未获授权', 'warning'],
  stale: ['版本已变化', 'warning'],
  unknown: ['写入结果待查证', 'warning'],
  failed: ['执行未成功', 'error'],
  stopped: ['未执行', 'neutral'],
  cancelled: ['已停止', 'neutral'],
};

function toolStatus(activity: Activity, running: boolean): ToolCardStatus {
  if (activity.status === 'started') return running ? 'running' : 'cancelled';
  if (activity.outcome === 'cancelled' || activity.outcome === 'stopped')
    return 'cancelled';
  const tone =
    activity.outcome && Object.hasOwn(activityOutcomes, activity.outcome)
      ? activityOutcomes[activity.outcome]?.[1]
      : undefined;
  if (tone === 'warning') return 'warn';
  return activity.status === 'failed' || tone === 'error' ? 'error' : 'ok';
}
function activityTitle(a: Activity, running: boolean) {
  if (a.status === 'started')
    return running ? `正在${a.label}…` : `${a.label} · 未返回结果`;
  const detail =
    a.detail ??
    (a.outcome && Object.hasOwn(activityOutcomes, a.outcome)
      ? activityOutcomes[a.outcome]?.[0]
      : undefined) ??
    (a.status === 'failed' ? '执行未成功' : '已完成');
  return `${a.label} · ${detail}`;
}
function groupTitle(rows: Activity[], running: boolean, attention: number) {
  const current = running && rows.findLast((row) => row.status === 'started');
  if (current) return activityTitle(current, true);
  const [only] = rows;
  if (
    only &&
    rows.length === 1 &&
    !only.items?.some((item) => item.category === 'write')
  )
    return activityTitle(only, running);
  const counts = { read: 0, write: 0, check: 0, delivery: 0 };
  for (const row of rows) {
    if (row.toolName === 'execute') {
      const reads = row.items?.filter((i) => i.category === 'read').length ?? 0;
      counts.read += reads;
      if (row.outcome === 'committed')
        counts.write += (row.items?.length ?? 0) - reads || 1;
      else if (row.outcome === 'previewed') counts.check++;
    } else if (toolStatus(row, running) === 'ok' || row.outcome === 'gaps')
      counts[row.category ?? 'read']++;
  }
  const summary = [
    counts.write && `完成 ${counts.write} 项建模调整`,
    counts.read && `查阅 ${counts.read} 项上下文`,
    counts.check &&
      (counts.check === 1 ? '完成业务检查' : `完成 ${counts.check} 项业务检查`),
    counts.delivery &&
      (counts.delivery === 1
        ? '完成交付核验'
        : `完成 ${counts.delivery} 项交付核验`),
  ]
    .filter(Boolean)
    .join('，');
  return (
    [summary, attention ? `${attention} 项需关注` : '']
      .filter(Boolean)
      .join(' · ') || '核对过程'
  );
}
function ActivityGroup({
  rows,
  running,
  engineering,
  cancelled,
}: {
  rows: Activity[];
  running: boolean;
  engineering: boolean;
  cancelled: boolean;
}) {
  const attention = rows.filter((row) =>
    ['warn', 'error'].includes(toolStatus(row, running)),
  ).length;
  const current = running
    ? rows.findLast((a) => a.status === 'started')
    : undefined;
  const active = !!current;
  // A live expansion is transient. Keep explicit choices, but reveal new issues.
  const [choice, choose] = useState<{ open: boolean; attention: number }>();
  const open =
    choice && choice.attention >= attention
      ? choice.open
      : active || attention > 0;
  return (
    <ToolGroupRoot
      variant="ghost"
      open={open}
      onOpenChange={(open) => choose({ open, attention })}
    >
      <ToolGroupTrigger
        className="max-w-full"
        label={
          cancelled ? '建模过程 · 已停止' : groupTitle(rows, running, attention)
        }
        active={active}
      />
      <ToolGroupContent unmount>
        {rows.map((a) => {
          if (a === current) return null;
          const status = toolStatus(a, running);
          const details = engineering ? (
            <p className="font-mono tabular-nums">
              {[
                a.toolName,
                a.view,
                a.outcome,
                a.durationMs === undefined ? undefined : `${a.durationMs} ms`,
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
          ) : null;
          const commands = a.toolName === 'execute' && a.items?.length;
          const location = a.view === 'sources' && a.items?.[0]?.label;
          const shared =
            location &&
            a.items?.every((item) => item.label === location && item.detail);
          return (
            <div key={a.activityId} className="min-w-0 space-y-1">
              <ToolCardShell title={activityTitle(a, running)} status={status}>
                {!commands && a.items?.length ? (
                  <>
                    {shared && <p className="font-medium">{location}</p>}
                    <ul className="space-y-1">
                      {a.items.map((item, i) => (
                        <li key={i}>
                          {shared
                            ? item.detail
                            : [item.label, item.detail]
                                .filter(Boolean)
                                .join(' · ')}
                        </li>
                      ))}
                    </ul>
                    {details}
                  </>
                ) : (
                  details
                )}
              </ToolCardShell>
              {commands ? (
                <div className="ml-3 space-y-1 border-l border-border pl-2">
                  {a.items?.map((item, i) => (
                    <ToolCardShell
                      key={i}
                      title={`${item.category === 'write' && a.outcome !== 'committed' ? '拟' : ''}${item.label}${item.detail ? ` · ${item.detail}` : ''}`}
                      status={item.category === 'read' ? 'ok' : status}
                    />
                  ))}
                </div>
              ) : null}
            </div>
          );
        })}
      </ToolGroupContent>
    </ToolGroupRoot>
  );
}

export function ModelingProgress({
  chat,
  id,
  engineering,
}: {
  chat: ModelingConversationState;
  id: string;
  engineering: boolean;
}) {
  const turn = chat.turns.get(id);
  if (!turn) return null;
  const running = id === chat.latest && chat.busy;
  const current =
    running &&
    !turn.activities.some((a) => a.phase === 'tool' && a.status === 'started')
      ? chat.activity
      : undefined;
  const draft = running ? chat.draft : undefined;
  const history = turn.activities.filter(
    (a) => a.phase === 'tool' || a.status === 'failed',
  );
  if (!history.length && !current && !draft) return null;
  return (
    <div className="mb-2 min-w-0 space-y-2 [overflow-wrap:anywhere]">
      {history.length > 0 && (
        <ActivityGroup
          rows={history}
          running={running}
          engineering={engineering}
          cancelled={turn.finished?.status === 'cancelled'}
        />
      )}
      {current && (
        <p className="flex items-start gap-2 rounded-md border border-primary/20 bg-primary/5 px-3 py-2 text-sm font-medium text-primary">
          <CircleDot aria-hidden className="mt-0.5 size-4 shrink-0" />
          <span>{current.startsWith('正在') ? current : `正在${current}`}</span>
        </p>
      )}
      {draft && (
        <div className="rounded-md border border-warning-border bg-warning-subtle px-3 py-2">
          <p className="mb-1 flex flex-wrap items-center gap-1 text-xs">
            <strong>回答草稿</strong>
            <span className="text-warning"> · 尚未核验</span>
          </p>
          <p className="text-sm whitespace-pre-wrap">{draft}</p>
        </div>
      )}
    </div>
  );
}

function uniqueLines(lines: readonly string[], seen = new Set<string>()) {
  return lines.flatMap((line) => {
    const value = line.trim();
    const key = value
      .normalize('NFKC')
      .replace(/\s+/g, ' ')
      .replace(/[。.!?]+$/u, '')
      .trim();
    if (!key || seen.has(key)) return [];
    seen.add(key);
    return [value];
  });
}

function FactQuestions({
  blocked,
  chat,
  turn,
  latest,
}: {
  blocked: Pick<Blocked, 'base' | 'questions' | 'candidates'>;
  chat: ModelingConversationState;
  turn: Turn;
  latest: boolean;
}) {
  const seen = new Set<string>();
  const pending = uniqueLines(
    [...(blocked.questions ?? []), ...(turn.finished?.unresolved ?? [])],
    seen,
  );
  const answer = turn.answer?.normalize('NFKC').replace(/\s+/g, ' ');
  const questions = answer
    ? pending.filter(
        (question) =>
          !answer.includes(question.normalize('NFKC').replace(/\s+/g, ' ')),
      )
    : pending;
  const candidates = uniqueLines(blocked.candidates ?? [], seen);
  const currentScope =
    chat.sameSelection &&
    blocked.base.revision === chat.scope.revision &&
    (!turn.finished || turn.finished.base.revision === chat.scope.revision);
  const canSupplement =
    latest &&
    currentScope &&
    !!turn.finished &&
    !chat.unavailable &&
    chat.mode === chat.task?.mode;
  return (
    <>
      {questions.length === 0 ? (
        !pending.length && <p>{recoveryByReason.facts.text}</p>
      ) : questions.length === 1 ? (
        <p>{questions[0]}</p>
      ) : (
        <ul className="list-disc space-y-1 pl-5">
          {questions.map((question) => (
            <li key={question}>{question}</li>
          ))}
        </ul>
      )}
      {latest ? (
        <>
          <div className="flex flex-wrap gap-1.5">
            {candidates.map((candidate) => (
              <Button
                key={candidate}
                size="xs"
                variant="outline"
                className="h-auto min-h-6 max-w-full whitespace-normal"
                disabled={!canSupplement}
                onClick={() => chat.supplement(`补充业务事实：${candidate}`)}
              >
                {candidate}
              </Button>
            ))}
            <Button
              size="xs"
              variant="outline"
              disabled={!canSupplement}
              onClick={() => chat.supplement('补充业务事实：')}
            >
              补充业务事实
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            {!currentScope
              ? '选区或版本已变化，请先重新核对。'
              : chat.mode !== chat.task?.mode
                ? '请切回本轮对话模式后补充。'
                : '选择后填入输入框，可修改后再发送。补充事实不代表授权。'}
          </p>
        </>
      ) : candidates.length > 0 ? (
        <p className="text-xs text-muted-foreground">
          候选事实：{candidates.join('、')}
        </p>
      ) : null}
    </>
  );
}

function LocalRepair({ chat }: { chat: ModelingConversationState }) {
  const [repair, setRepair] = useState({ find: '', replace: '' });
  const fieldId = useId();
  return (
    <details>
      <summary className="min-h-6 cursor-pointer">局部修正原工作稿</summary>
      <div className="mt-2 space-y-2">
        <label htmlFor={`${fieldId}-find`} className="block">
          精确查找
        </label>
        <textarea
          id={`${fieldId}-find`}
          rows={2}
          maxLength={65536}
          className="block w-full rounded-md border border-input bg-background p-2"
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
          maxLength={65536}
          className="block w-full rounded-md border border-input bg-background p-2"
          value={repair.replace}
          onChange={(event) =>
            setRepair({ ...repair, replace: event.target.value })
          }
        />
        <Button
          size="sm"
          disabled={chat.unavailable || !repair.find}
          onClick={() => chat.begin({ kind: 'repair', edits: [repair] })}
        >
          应用局部修正
        </Button>
      </div>
    </details>
  );
}

function BlockedNotice({
  engineering,
  chat,
  turn,
  blocked,
  latest,
}: {
  chat: ModelingConversationState;
  turn: Turn;
  blocked: Blocked;
  engineering: boolean;
  latest: boolean;
}) {
  const { proposal, code, diagnostics, reason } = blocked;
  const notice =
    (reason !== 'unknown' && code && Object.hasOwn(recoveryByCode, code)
      ? recoveryByCode[code]
      : undefined) ?? recoveryByReason[reason];
  const needsFacts = reason === 'facts' && (!code || code === 'needs_facts');
  const canRepair =
    latest &&
    !proposal &&
    chat.sameSelection &&
    chat.mode === 'W' &&
    blocked.base.revision === chat.scope.revision &&
    (chat.action === 'eml' || chat.action === 'repair') &&
    (needsFacts || reason === 'invalid' || code === 'repair_budget');
  const canRetryRead =
    latest &&
    notice.recovery === 'read' &&
    chat.sameSelection &&
    blocked.base.revision === chat.scope.revision &&
    chat.task?.mode === 'R' &&
    chat.action === 'prompt';
  const readPrompt = canRetryRead
    ? chat.messages.find(({ id }) => id === `user:${blocked.turnId}`)?.content
    : undefined;
  const canRecheckSelection =
    latest && notice.recovery === 'current' && !!chat.scope.selection;
  const canApprove =
    latest &&
    chat.scope.connected &&
    chat.sameSelection &&
    !chat.busy &&
    !chat.deciding &&
    proposal?.base.revision === chat.scope.revision;

  return (
    <section
      aria-label={latest ? '待处理' : undefined}
      className={cn(
        'space-y-2 rounded-lg border p-3',
        proposal ? 'border-warning-border bg-warning-subtle' : 'border-border',
      )}
    >
      {proposal ? (
        <>
          <h3 className="flex items-center gap-2 font-semibold">
            <ShieldCheck aria-hidden className="size-4 shrink-0 text-warning" />
            {proposal.facts ? '确认经办人' : '待批准 · 尚未保存'}
          </h3>
          {proposal.facts ? (
            <>
              <p>先核对经办授权。确认事实不会保存修改，还需单独批准变更。</p>
              <ul className="list-disc pl-5">
                {proposal.facts.map((fact, index) => (
                  <li key={index}>{fact}</li>
                ))}
              </ul>
            </>
          ) : (
            <>
              <p>{notice.text}</p>
              <Changes
                diff={proposal.diff}
                impact={proposal.impact}
                stepAttribute={
                  proposal.base.revision === chat.scope.revision
                    ? chat.scope.stepAttribute
                    : undefined
                }
              />
            </>
          )}
          {latest && (
            <>
              {proposal.base.revision !== chat.scope.revision ? (
                <p>版本已变；旧提案不能再保存。取消后可重新读取。</p>
              ) : !chat.sameSelection ? (
                <p>选区已变化。请返回原选区后审阅，或拒绝这项修改。</p>
              ) : null}
              <div className="flex flex-wrap justify-end gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!chat.scope.connected || chat.busy || chat.deciding}
                  onClick={() => void chat.decide(false)}
                >
                  {proposal.facts ? '否认授权并放弃修改' : '拒绝本次修改'}
                </Button>
                <Button
                  size="sm"
                  disabled={!canApprove}
                  onClick={() => void chat.decide(true)}
                >
                  {proposal.facts ? '确认经办授权事实' : '批准本次修改'}
                </Button>
              </div>
            </>
          )}
        </>
      ) : needsFacts ? (
        <FactQuestions
          blocked={blocked}
          chat={chat}
          turn={turn}
          latest={latest}
        />
      ) : (
        <p>{notice.text}</p>
      )}
      {latest && blocked.operationRef ? (
        <Button
          size="sm"
          variant="outline"
          disabled={!chat.scope.connected || chat.busy || chat.deciding}
          onClick={chat.verify}
        >
          查证原操作
        </Button>
      ) : canRecheckSelection ? (
        <Button
          size="sm"
          variant="outline"
          disabled={chat.unavailable}
          onClick={() => chat.begin({ kind: 'replay' }, 'R')}
        >
          {code === 'selection_conflict'
            ? '重新核对当前选区'
            : '重新核对当前版本'}
        </Button>
      ) : typeof readPrompt === 'string' ? (
        <Button
          size="sm"
          variant="outline"
          disabled={chat.unavailable}
          onClick={() => chat.begin({ kind: 'prompt', text: readPrompt }, 'R')}
        >
          重新核对
        </Button>
      ) : null}
      {canRepair && <LocalRepair key={blocked.sequence} chat={chat} />}
      {engineering && (code || !!diagnostics?.length) && (
        <details className="text-xs text-muted-foreground">
          <summary className="min-h-6 cursor-pointer py-1">技术详情</summary>
          {code && <p>{code}</p>}
          {diagnostics?.map((diagnostic, index) => (
            <p key={index}>
              {diagnostic.code} · {diagnostic.line}:{diagnostic.column} ·{' '}
              {diagnostic.message}
            </p>
          ))}
        </details>
      )}
    </section>
  );
}

export function ModelingConversation({
  chat,
  id,
  engineering,
  onEditDraft,
}: {
  chat: ModelingConversationState;
  engineering: boolean;
  id: string;
  onEditDraft?: () => void;
}) {
  const turn = chat.turns.get(id);
  if (!turn) return null;
  const latest = id === chat.latest;
  const { blocked, finished, commits, previews } = turn;
  const saved = commits.length > 0 || finished?.saved;
  return (
    <div className="min-w-0 space-y-2 text-sm [overflow-wrap:anywhere]">
      {blocked && (
        <BlockedNotice
          engineering={engineering}
          chat={chat}
          turn={turn}
          blocked={blocked}
          latest={latest}
        />
      )}
      {!blocked &&
        finished?.status === 'completed' &&
        !!finished.unresolved?.length && (
          <div className="space-y-2 text-muted-foreground">
            <FactQuestions
              chat={chat}
              turn={turn}
              latest={latest}
              blocked={finished}
            />
          </div>
        )}
      <ModelingEvidence chat={chat} turn={turn} latest={latest} />
      {finished?.status === 'cancelled' && (
        <p className="text-muted-foreground">
          {saved
            ? '操作已停止，已保存的变更会保留。'
            : '操作已停止，没有新的保存。'}
        </p>
      )}
      {!blocked && !saved && finished?.status === 'failed' && (
        <p className="text-muted-foreground">{recoveryByReason.failed.text}</p>
      )}
      {latest &&
        chat.action === 'eml' &&
        onEditDraft &&
        !saved &&
        !blocked?.proposal &&
        (previews.length > 0 || blocked) && (
          <Button
            variant="outline"
            size="xs"
            disabled={chat.unavailable}
            onClick={onEditDraft}
          >
            继续编辑工作稿
          </Button>
        )}
    </div>
  );
}
