import { useId, useState } from 'react';
import { CircleDot, ShieldCheck } from 'lucide-react';
import { useAui, type ThreadComponents } from '@evidence/desktop-ui-chat';
import { ModelingTimeline, ModelingActivity } from './ModelingTimeline';
import { annotatedAnswer } from './modelingParts';
import { Button, cn, toast } from '@evidence/desktop-ui-kit';
import type { ModelingWorkbenchEvent } from '@evidence/protocol/modeling';
import { ModelingEvidence, Changes } from './ModelingEvidence';
import type { ModelingConversationState } from './useModelingConversation';

type Blocked = Extract<ModelingWorkbenchEvent, { kind: 'task.blocked' }>;
type Turn = NonNullable<ModelingConversationState['active']>;

const staleVersion = '模型版本已变化，之前的检查和批准请求已失效。';
const recheckRequest = '请核对当前选区和原请求，确认后再发送。';
const expiredApproval = '这次批准请求已过期，不能再批准。';
const unknownResult = '还不确定有没有保存。请先查证，不要重复提交。';
const workspaceUnavailable = '暂时无法核实工作区状态';
const resultByCode: Record<string, string> = {
  selection_conflict: '当前选区和原请求指向的内容不同。',
  'selection.stale': '原选区已不可用。',
  'eml.baseline_changed': '模型版本已变化，请重新预检工作稿。',
  'review.revision_stale': staleVersion,
  'review.target_stale': '原审阅对象已不可用。请从模型重新打开需要审阅的内容。',
  'review.scope_changed': '审阅范围已变化。请从当前对象重新发起任务。',
  no_new_evidence: '这次没有找到新的依据。',
  invalid_arguments: '系统请求格式不符，操作中断了。',
  repair_stalled: '自动修正没有通过检查。',
  read_failed: '查询中断，没能读到需要的信息。',
  read_denied: '当前权限不允许读取本次查询所需的信息。',
  incomplete: '这次没有查完。',
  provider_error: 'AI 服务中断了。',
  invalid_answer: '这条回答没通过核验。',
  permission: '你没有权限执行这项操作。',
  'scope.denied': '这项操作超出了当前权限。',
  'grant.revoked': '这项授权已失效。',
  'proposal.invalid': '这次批准不适用于当前的修改请求。',
  'proposal.rejected': '已拒绝此项修改，未保存。',
  'proposal.expired': expiredApproval,
  'proposal.unavailable': expiredApproval,
  context_overflow:
    '本轮达到 AI 的信息处理上限，暂时无法继续。请缩小问题或任务范围，或分开处理。',
  output_truncated:
    '模型的输出被截断，没能完成本次请求。请缩小回答或修改的范围，或拆成几个请求。',
};
const resultByReason: Record<Blocked['reason'], string> = {
  facts: '目前无法确认这项任务所需的信息。',
  invalid: '这次修改没有通过检查。',
  approval: '这项修改尚未获得批准。',
  stale: staleVersion,
  unknown: unknownResult,
  denied: '当前权限不允许执行这项操作。',
  failed: '操作中断了。',
};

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

type FactBlock = Pick<Blocked, 'base' | 'questions' | 'candidates'>;

function canSupplementFacts(
  blocked: FactBlock,
  chat: ModelingConversationState,
  turn: Turn,
  latest: boolean,
) {
  return (
    latest &&
    chat.canContinue &&
    !chat.unavailable &&
    !turn.saved &&
    blocked.base.revision === chat.scope.revision &&
    turn.finished?.base.revision === chat.scope.revision &&
    !!(
      blocked.questions?.length ||
      blocked.candidates?.length ||
      turn.finished?.unresolved?.length
    )
  );
}

function FactQuestions({
  blocked,
  chat,
  turn,
  latest,
}: {
  blocked: FactBlock;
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
  const emlDraft =
    latest && (chat.action === 'eml' || chat.action === 'repair');
  const awaitingFacts =
    !emlDraft && canSupplementFacts(blocked, chat, turn, latest);
  const hasFacts = pending.length > 0 || candidates.length > 0;
  const versionChanged =
    blocked.base.revision !== chat.scope.revision ||
    turn.finished?.base.revision !== chat.scope.revision;
  const scopeChanged =
    latest &&
    hasFacts &&
    !!turn.finished &&
    !turn.saved &&
    !chat.unknown &&
    (!chat.canContinue || versionChanged);
  const restore =
    scopeChanged &&
    versionChanged &&
    !turn.blocked &&
    chat.recovery === 'restore';
  return (
    <>
      {emlDraft && (
        <>
          <h3 className="font-semibold">工作稿需要补充事实</h3>
          <p>请补齐工作稿中的业务依据，再重新预检。</p>
        </>
      )}
      {questions.length === 0 ? (
        !pending.length &&
        !answer &&
        !candidates.length && <p>{resultByReason.facts}</p>
      ) : questions.length === 1 ? (
        <p>{questions[0]}</p>
      ) : (
        <ul className="list-disc space-y-1 pl-5">
          {questions.map((question) => (
            <li key={question}>{question}</li>
          ))}
        </ul>
      )}
      {awaitingFacts ? (
        <>
          <p role="status" className="sr-only">
            需要补充信息才能继续。
          </p>
          <div className="flex flex-wrap gap-1.5">
            {candidates.map((candidate) => (
              <Button
                key={candidate}
                size="xs"
                variant="outline"
                className="h-auto min-h-6 max-w-full whitespace-normal"
                onClick={() => chat.supplement(candidate)}
              >
                {candidate}
              </Button>
            ))}
            <Button
              size="xs"
              variant="outline"
              onClick={() => chat.supplement()}
            >
              自己填写
            </Button>
          </div>
          {candidates.length > 0 ? (
            <p className="text-xs text-muted-foreground">
              选好后可以改，点「发送」才会发出。
            </p>
          ) : null}
        </>
      ) : candidates.length > 0 ? (
        <p className="text-xs text-muted-foreground">
          {emlDraft ? '可核对的选项：' : '当时的选项：'}
          {candidates.join('、')}
        </p>
      ) : null}
      {scopeChanged && (
        <p className="text-xs text-muted-foreground">
          补充问题的范围已变化。请核对原请求和当前选区，重新发起任务。
        </p>
      )}
      {restore && (
        <Button size="sm" variant="outline" onClick={chat.recover}>
          取回原请求
        </Button>
      )}
    </>
  );
}

function LocalRepair({ chat }: { chat: ModelingConversationState }) {
  const [repair, setRepair] = useState({ find: '', replace: '' });
  const fieldId = useId();
  const intent = chat.repairIntent;
  if (!intent) return null;
  const preview = intent === 'preview';
  return (
    <details>
      <summary className="min-h-6 cursor-pointer">局部修正原工作稿</summary>
      <div className="mt-2 space-y-2">
        <label htmlFor={`${fieldId}-find`} className="block">
          原文（精确查找）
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
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p id={`${fieldId}-effect`} className="text-xs text-muted-foreground">
            {preview ? '不会写入模型' : '提交后可能需要批准。'}
          </p>
          <Button
            size="sm"
            type="button"
            aria-describedby={`${fieldId}-effect`}
            disabled={chat.unavailable || !repair.find}
            onClick={() =>
              chat.begin({ kind: 'repair', intent, edits: [repair] })
            }
          >
            {preview ? '修正并重新预检' : '修正并申请提交'}
          </Button>
        </div>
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
  const { proposal, code, diagnostics, reason, operationRef } = blocked;
  const editableDraft = chat.action === 'eml' || chat.action === 'repair';
  const workspaceUnknown =
    !operationRef &&
    (reason === 'unknown' ||
      code === 'workspace.uncertain' ||
      code === 'workspace.unknown');
  const unknown = !!operationRef || workspaceUnknown;
  const liveProposal =
    latest && !!proposal && proposal === chat.proposal && !chat.unknown;
  const currentFacts =
    reason === 'facts' &&
    !unknown &&
    !editableDraft &&
    canSupplementFacts(blocked, chat, turn, latest);
  const canRepair =
    latest &&
    engineering &&
    !chat.unavailable &&
    !turn.saved &&
    blocked === turn.blocked &&
    !!chat.repairIntent;
  const recovery =
    latest && !unknown && blocked === turn.blocked ? chat.recovery : undefined;
  let notice = resultByReason[reason];
  if (operationRef) notice = unknownResult;
  else if (proposal && latest && chat.deciding)
    notice = '正在确认本次决定的结果。';
  else if (proposal && latest && chat.proposalStale) notice = staleVersion;
  else if (proposal && latest && chat.proposalExpired) notice = expiredApproval;
  else if (code && Object.hasOwn(resultByCode, code))
    notice = resultByCode[code];
  else if (reason === 'invalid' && latest && editableDraft)
    notice =
      chat.repairIntent === 'preview'
        ? 'EML 工作稿预检未通过。'
        : 'EML 工作稿未通过检查。';

  return (
    <section
      aria-label={liveProposal || currentFacts ? '待处理' : '任务结果'}
      className={cn(
        'space-y-2 rounded-lg border p-3',
        liveProposal
          ? 'border-warning-border bg-warning-subtle'
          : 'border-border',
      )}
    >
      {proposal && (liveProposal || !latest) ? (
        <>
          <h3 className="flex items-center gap-2 font-semibold">
            <ShieldCheck aria-hidden className="size-4 shrink-0 text-warning" />
            {liveProposal
              ? proposal.facts
                ? '确认经办人'
                : '待批准 · 尚未保存'
              : proposal.facts
                ? '曾请求确认经办人'
                : '曾请求批准'}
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
          {liveProposal && (
            <>
              {!chat.approvalScopeCurrent ? (
                <p>
                  {editableDraft
                    ? '工作稿的范围已变化。请拒绝本次修改，再重新预检。'
                    : '范围或权限已变化，请拒绝这项修改后重新发起请求。'}
                </p>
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
                  disabled={!chat.approvalCurrent}
                  onClick={() => void chat.decide(true)}
                >
                  {proposal.facts ? '确认经办授权事实' : '批准本次修改'}
                </Button>
              </div>
            </>
          )}
        </>
      ) : workspaceUnknown ? (
        <>
          <h3 className="font-semibold">{workspaceUnavailable}</h3>
          <p role={latest && chat.unknown ? 'status' : undefined}>
            {latest && chat.unknown
              ? '没有可查证的操作号。请重新打开项目，核对当前版本和原修改，不要直接重交。'
              : '请重新打开项目，核对当前版本。'}
          </p>
        </>
      ) : !unknown && reason === 'facts' ? (
        <FactQuestions
          blocked={blocked}
          chat={chat}
          turn={turn}
          latest={latest}
        />
      ) : (
        <p role={latest && operationRef ? 'status' : undefined}>
          {notice}
          {recovery === 'restore' && recheckRequest}
        </p>
      )}
      {latest && operationRef ? (
        <Button
          size="sm"
          variant="outline"
          disabled={!chat.scope.connected || chat.busy || chat.deciding}
          onClick={() => void chat.verify(blocked)}
        >
          查证原操作
        </Button>
      ) : recovery ? (
        <Button size="sm" variant="outline" onClick={chat.recover}>
          {recovery === 'read' ? '重新查询' : '取回原请求'}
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

export function TaskStartFailure({
  chat,
}: {
  chat: ModelingConversationState;
}) {
  const failure = chat.startFailure;
  if (!failure) return null;
  const rejected = failure.kind === 'rejected';
  const restore = rejected && chat.recovery === 'restore';
  return (
    <section className="space-y-2 rounded-lg border border-border bg-surface p-3 text-xs">
      <div role="alert" className="space-y-1">
        <h3 className="text-sm font-semibold">
          {rejected
            ? 'AI 未接受请求'
            : failure.kind === 'interrupted'
              ? '任务已启动，结果尚未确认'
              : '无法确认 AI 是否已启动'}
        </h3>
        <p className="text-muted-foreground">
          {restore
            ? '请求未启动。取回后可修改并重新发送。'
            : rejected
              ? '请求未启动。请核对选区和模型版本。'
              : failure.mayWrite
                ? '可能已写入模型。请先核对任务和模型，不要直接重发。'
                : '尚未收到任务结果。请先核对任务记录。'}
        </p>
      </div>
      {restore && (
        <Button size="sm" variant="outline" onClick={chat.recover}>
          取回请求
        </Button>
      )}
      <details>
        <summary className="cursor-pointer text-muted-foreground">
          查看详情
        </summary>
        <div className="mt-1 space-y-1 wrap-anywhere select-text">
          {!rejected && failure.mayWrite && (
            <p>没有可查证的操作号。请重新打开项目，核对当前版本和原修改。</p>
          )}
          <p>任务：{chat.task?.id}</p>
          <p>请求：{chat.latest}</p>
          <pre className="whitespace-pre-wrap">{failure.detail}</pre>
        </div>
      </details>
    </section>
  );
}

export function BusinessEditSuggestion({
  chat,
  focusLabel,
  disabled,
}: {
  chat: ModelingConversationState;
  focusLabel?: string;
  disabled: boolean;
}) {
  const aui = useAui();
  const id = useId();
  const [reviewed, setReviewed] = useState(false);
  const edit = chat.businessEdit;
  if (!edit) return null;
  return (
    <section
      aria-label="故事修改建议"
      className="mx-2 my-2 rounded-lg border border-primary/30 bg-accent/30 p-2 text-sm"
    >
      <Button
        type="button"
        size="xs"
        variant="outline"
        aria-controls={id}
        aria-expanded={reviewed}
        disabled={disabled}
        onClick={() => setReviewed(!reviewed)}
      >
        按这条修改故事
      </Button>
      {reviewed && (
        <div id={id} className="mt-2 space-y-2 text-xs">
          <p className="text-muted-foreground">请核对原话和范围。</p>
          <blockquote className="whitespace-pre-wrap wrap-anywhere border-s-2 border-border ps-2">
            {edit.text}
          </blockquote>
          <p className="text-muted-foreground">
            范围：{focusLabel ?? '当前故事'} · 版本 {edit.revision}
          </p>
          <div className="flex flex-wrap gap-1.5">
            <Button
              type="button"
              size="xs"
              disabled={disabled}
              onClick={() => {
                if (aui.composer().getState().text) {
                  toast.error('请先处理未发送草稿。');
                  return;
                }
                if (!chat.confirmBusinessEdit(edit))
                  toast.error('建议已失效，请重新发送。');
              }}
            >
              确认修改
            </Button>
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={chat.discardBusinessEdit}
            >
              取消修改
            </Button>
          </div>
        </div>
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
        <ModelingTimeline rows={turn.history} presentation={turn.presentation}>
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
      const { presentation, finished, saved } = turn;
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
          return presentation.stage ? (
            <p className="my-1 flex items-start gap-2 text-sm text-primary">
              <CircleDot aria-hidden className="mt-0.5 size-4 shrink-0" />
              {presentation.stage}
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
        case 'recovery': {
          const blocked = turn.blockers[index];
          return (
            <div className="mt-2 min-w-0 text-sm [overflow-wrap:anywhere]">
              {blocked ? (
                <BlockedNotice
                  engineering={engineering}
                  chat={chat}
                  turn={turn}
                  blocked={blocked}
                  latest={
                    latest &&
                    (blocked === turn.blocked || !!blocked.operationRef)
                  }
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
        }
        case 'outcome': {
          const unknown = turn.blockers.some(
            (block) =>
              !!block.operationRef ||
              (latest &&
                chat.unknown &&
                (block.reason === 'unknown' ||
                  block.code === 'workspace.uncertain' ||
                  block.code === 'workspace.unknown')),
          );
          const restore =
            latest && !turn.blocked && chat.recovery === 'restore';
          return (
            <div className="mt-2 space-y-2">
              <p
                className={cn(
                  'text-sm',
                  finished?.status === 'failed'
                    ? 'text-warning'
                    : 'text-muted-foreground',
                )}
              >
                {turn.presentation.task === 'cancelled'
                  ? saved
                    ? '操作已停止，已保存的变更会保留。'
                    : unknown
                      ? '任务已停止，保存结果仍需查证。'
                      : '操作已停止，没有新的保存。'
                  : saved
                    ? '变更已保存，但回答中断了。'
                    : resultByReason.failed}
                {restore && recheckRequest}
              </p>
              {restore && (
                <Button size="sm" variant="outline" onClick={chat.recover}>
                  取回原请求
                </Button>
              )}
            </div>
          );
        }
        case 'edit-draft':
          return latest &&
            onEditDraft &&
            !chat.unavailable &&
            turn.presentation.task !== 'cancelled' &&
            (!turn.blocked ||
              turn.blocked.reason === 'invalid' ||
              turn.blocked.reason === 'stale' ||
              (turn.blocked.reason === 'facts' &&
                chat.canContinue &&
                turn.blocked.base.revision === chat.scope.revision)) ? (
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <Button variant="outline" size="xs" onClick={onEditDraft}>
                继续编辑工作稿
              </Button>
              {chat.emlPrechecked && !!turn.preview?.diff.length && (
                <>
                  <Button size="xs" onClick={chat.submitPrecheckedEml}>
                    提交变更
                  </Button>
                  <p className="text-xs text-muted-foreground">
                    提交后才会写入模型。
                  </p>
                </>
              )}
            </div>
          ) : null;
        default:
          return null;
      }
    },
  };
}
