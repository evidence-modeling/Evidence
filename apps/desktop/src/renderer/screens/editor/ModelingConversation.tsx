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
                  ? '变更已保存，但回答中断，未能给出最终结论。'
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
