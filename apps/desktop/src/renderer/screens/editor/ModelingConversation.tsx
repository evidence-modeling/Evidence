import { useId, useState } from 'react';
import { CircleDot, ShieldCheck } from 'lucide-react';
import type { ThreadComponents } from '@evidence/desktop-ui-chat';
import { ModelingTimeline, ModelingActivity } from './ModelingTimeline';
import { annotatedAnswer } from './modelingParts';
import { Button, cn } from '@evidence/desktop-ui-kit';
import type { ModelingWorkbenchEvent } from '@evidence/protocol/modeling';
import { ModelingEvidence, Changes } from './ModelingEvidence';
import type { ModelingConversationState } from './useModelingConversation';

type Blocked = Extract<ModelingWorkbenchEvent, { kind: 'task.blocked' }>;
type Turn = NonNullable<ModelingConversationState['active']>;

type Recovery = 'current' | 'read';
type Notice = { text: string; recovery?: Recovery };
const recoveryByCode: Record<string, Notice> = {
  selection_conflict: {
    text: '你选的步骤和上次问的不是同一处。',
    recovery: 'current',
  },
  no_new_evidence: {
    text: '这次没查到新的依据。',
    recovery: 'read',
  },
  invalid_arguments: {
    text: '系统请求格式不符，操作中断了。',
    recovery: 'read',
  },
  repair_stalled: { text: '自动修正没能解决问题，请手动修改草稿。' },
  read_failed: { text: '没能打开这份凭证。', recovery: 'read' },
  read_denied: { text: '你没有权限查看这份凭证。' },
  incomplete: { text: '这次没查完。' },
  provider_error: { text: 'AI 服务中断了。', recovery: 'read' },
  invalid_answer: { text: '这条回答没通过核验。', recovery: 'read' },
  host_error: { text: '操作中断了。先看保存记录，别重复提交。' },
  permission: { text: '你没有权限执行这项操作。' },
  'scope.denied': { text: '这项修改超出了你能编辑的范围。' },
  'grant.revoked': { text: '这项授权已失效。' },
  'proposal.rejected': { text: '已拒绝此项修改，未保存。' },
  'proposal.expired': { text: '这次批准请求已过期。', recovery: 'current' },
  'workspace.uncertain': {
    text: '还不确定有没有保存。恢复连接后先查记录，别重复提交。',
  },
  repair_budget: { text: '自动修正次数已用完，请手动修改草稿。' },
  generation_budget: { text: '回答太长，没能写完。请分开问。' },
  turn_budget: { text: '这轮已到处理上限。接着问还没弄清的部分就行。' },
  task_budget: { text: '这段对话已到上限，请新建对话。' },
  context_budget: { text: '本轮达到 AI 的信息处理上限，暂时无法继续。' },
};
const recoveryByReason: Record<Blocked['reason'], Notice> = {
  facts: { text: '还缺信息，暂时办不了。' },
  invalid: { text: '工作稿未通过检查，请修正后再试。' },
  approval: { text: '这项修改还没批准。' },
  stale: {
    text: '版本或选中的内容变了，之前的检查和批准请求已失效。',
    recovery: 'current',
  },
  unknown: { text: '还不确定有没有保存。请先查证，别重复提交。' },
  denied: { text: '这项操作没获批准。' },
  budget: { text: '这次已到处理上限，请分开问。' },
  failed: { text: '操作中断了。' },
};

function noticeForBlock(blocked: Blocked, history: Turn['history']): Notice {
  const { code, reason, sequence } = blocked;
  if (reason === 'failed' && code === 'invalid_arguments') {
    // Timeline rows are shown in start order, not result order.
    let lastTool: Turn['history'][number] | undefined;
    for (const activity of history) {
      if (
        activity.phase === 'tool' &&
        activity.status !== 'started' &&
        activity.outcome !== 'stopped' &&
        activity.sequence < sequence &&
        (!lastTool || activity.sequence > lastTool.sequence)
      )
        lastTool = activity;
    }
    if (lastTool?.outcome === 'guide_cursor_expired')
      return {
        text: '建模指南的翻页位置已失效，需要从头查阅。',
        recovery: 'read',
      };
  }
  return (
    (reason !== 'unknown' && code && Object.hasOwn(recoveryByCode, code)
      ? recoveryByCode[code]
      : undefined) ?? recoveryByReason[reason]
  );
}

function comparableLine(text: string) {
  return text
    .normalize('NFKC')
    .replace(/\s+/g, ' ')
    .replace(/[。.!?]+$/u, '')
    .trim();
}

function uniqueLines(lines: readonly string[], seen = new Set<string>()) {
  return lines.flatMap((line) => {
    const value = line.trim();
    const key = comparableLine(value);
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
  const answer = turn.answer && comparableLine(turn.answer);
  const questions = answer
    ? pending.filter((question) => !answer.includes(comparableLine(question)))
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
    chat.canContinue;
  return (
    <>
      {questions.length === 0 ? (
        !pending.length &&
        !answer &&
        !candidates.length && <p>{recoveryByReason.facts.text}</p>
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
                onClick={() => chat.supplement(candidate)}
              >
                {candidate}
              </Button>
            ))}
            <Button
              size="xs"
              variant="outline"
              disabled={!canSupplement}
              onClick={() => chat.supplement()}
            >
              自己填写
            </Button>
          </div>
          {!currentScope ? (
            <p className="text-xs text-muted-foreground">
              选中的内容或版本变了，请重新核对。
            </p>
          ) : chat.mode !== chat.task?.mode ? (
            <p className="text-xs text-muted-foreground">
              请切回原来的对话模式再回答。
            </p>
          ) : candidates.length > 0 ? (
            <p className="text-xs text-muted-foreground">
              选好后可以改，点「发送」才会发出。
            </p>
          ) : null}
        </>
      ) : candidates.length > 0 ? (
        <p className="text-xs text-muted-foreground">
          当时的选项：{candidates.join('、')}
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
  const notice = noticeForBlock(blocked, turn.history);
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
    chat.canContinue &&
    blocked.base.revision === chat.scope.revision &&
    chat.task?.mode === 'R' &&
    chat.action === 'prompt';
  const readPrompt = canRetryRead
    ? chat.messages.find(({ id }) => id === `user:${blocked.turnId}`)?.content
    : undefined;
  const canRecheckSelection =
    latest && notice.recovery === 'current' && !!chat.scope.selection;
  const canApprove = latest && chat.approvalCurrent;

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
              <p>这里只确认谁有权经办。保存还要另行批准。</p>
              <ul className="list-disc pl-5">
                {proposal.facts.map((fact, index) => (
                  <li key={index}>{fact}</li>
                ))}
              </ul>
            </>
          ) : (
            <Changes
              diff={proposal.diff}
              impact={proposal.impact}
              stepAttribute={
                proposal.base.revision === chat.scope.revision
                  ? chat.scope.stepAttribute
                  : undefined
              }
            />
          )}
          {latest && (
            <>
              {proposal.base.revision !== chat.scope.revision ? (
                <p>版本变了，这份修改不能再保存。</p>
              ) : !chat.canContinue ? (
                <p>请回到原来的审阅范围，或拒绝这项修改。</p>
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
          onClick={() => chat.retryQuestion(readPrompt)}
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

export function modelingRenderers(
  chat: ModelingConversationState,
  engineering: boolean,
  onEditDraft?: () => void,
): ThreadComponents {
  return {
    preprocessAnswer: (id, text) => annotatedAnswer(chat.turns.get(id), text),
    renderActivityGroup(id, children) {
      const turn = chat.turns.get(id);
      return turn ? (
        <ModelingTimeline
          rows={turn.history}
          sources={turn.sources}
          running={turn.running}
          cancelled={turn.finished?.status === 'cancelled'}
        >
          {children}
        </ModelingTimeline>
      ) : null;
    },
    renderToolPart(id, part) {
      const turn = chat.turns.get(id);
      const activity = turn?.calls.get(part.toolCallId);
      return turn && activity ? (
        <ModelingActivity
          activity={activity}
          running={turn.running}
          engineering={engineering}
        />
      ) : null;
    },
    renderDataPart(id, name, index) {
      const turn = chat.turns.get(id);
      if (!turn || typeof index !== 'number') return null;
      const latest = id === chat.latest;
      const { current, blocked, finished, saved } = turn;
      switch (name) {
        case 'activity': {
          const activity = turn.history[index];
          return activity ? (
            <ModelingActivity
              key={activity.activityId}
              activity={activity}
              running={turn.running}
              engineering={engineering}
            />
          ) : null;
        }
        case 'progress':
          return current ? (
            <p className="my-1 flex items-start gap-2 text-sm text-primary">
              <CircleDot aria-hidden className="mt-0.5 size-4 shrink-0" />
              {current.label.startsWith('正在')
                ? current.label
                : `正在${current.label}`}
            </p>
          ) : null;
        case 'draft':
          return latest && chat.draft ? (
            <div className="my-2 border-l-2 border-warning-border pl-3 text-sm text-muted-foreground">
              <p className="mb-1 text-xs">
                <strong>回答草稿</strong>
                <span className="text-warning"> · 尚未核验</span>
              </p>
              <p className="whitespace-pre-wrap">{chat.draft}</p>
            </div>
          ) : null;
        case 'save':
        case 'precheck':
        case 'replay':
        case 'sources': {
          const receipt = turn.receipts[index];
          return receipt?.kind === name ? (
            <div
              key={receipt.sequence}
              className="mt-2 min-w-0 text-sm [overflow-wrap:anywhere]"
            >
              <ModelingEvidence
                chat={chat}
                turn={turn}
                latest={latest}
                receipt={receipt}
              />
            </div>
          ) : null;
        }
        case 'approval':
        case 'questions':
        case 'recovery':
          return (
            <div className="mt-2 min-w-0 text-sm [overflow-wrap:anywhere]">
              {blocked ? (
                <BlockedNotice
                  engineering={engineering}
                  chat={chat}
                  turn={turn}
                  blocked={blocked}
                  latest={latest}
                />
              ) : (
                finished && (
                  <FactQuestions
                    chat={chat}
                    turn={turn}
                    latest={latest}
                    blocked={finished}
                  />
                )
              )}
            </div>
          );
        case 'outcome':
          return (
            <p
              className={cn(
                'mt-2 text-sm',
                finished?.status === 'failed'
                  ? 'text-warning'
                  : 'text-muted-foreground',
              )}
            >
              {finished?.status === 'cancelled'
                ? saved
                  ? '操作已停止，已保存的变更会保留。'
                  : '操作已停止，没有新的保存。'
                : saved
                  ? '变更已保存，但回答中断了。'
                  : recoveryByReason.failed.text}
            </p>
          );
        case 'edit-draft':
          return onEditDraft ? (
            <Button
              className="mt-2"
              variant="outline"
              size="xs"
              disabled={chat.unavailable}
              onClick={onEditDraft}
            >
              继续编辑工作稿
            </Button>
          ) : null;
        default:
          return null;
      }
    },
  };
}
