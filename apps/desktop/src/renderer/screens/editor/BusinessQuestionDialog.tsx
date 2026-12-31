import { useId, useRef, useState } from 'react';
import { BusinessAnswerChoices } from '@evidence/desktop-feature-story';
import {
  Button,
  SelectField,
  SelectItem,
  Textarea,
  WorkbenchDialog,
} from '@evidence/desktop-ui-kit';
import type { DiscussionItem } from './useBusinessDiscussions';
import type { DiscussionDecision } from '@evidence/desktop-contracts/discussions';
import { answerMeaning, permitsRevision } from './discussionAnswer';

const meanings = {
  investigate: '待查',
  undecided: '尚未决定',
  conflict: '双方说法冲突',
  instance: '仅这笔例外',
  proposal: '提出做法',
} as const;

export function BusinessQuestionDialog({
  item,
  decision,
  initialAnswer,
  initialMeaning,
  previous,
  history,
  blocked,
  conflict,
  followUpUnavailable,
  onRecord,
  onDefer,
  onLocate,
  onFollowUp,
  canRevise,
  onConfigureAi,
  onExitToConversation,
  onClose,
}: {
  item: DiscussionItem;
  history: readonly DiscussionDecision[];
  decision?: 'later' | 'answered';
  initialAnswer?: string;
  initialMeaning?: DiscussionDecision['meaning'];
  previous?: { decision: 'later' | 'answered'; text?: string };
  blocked: boolean;
  conflict: boolean;
  followUpUnavailable?: string;
  onRecord: (
    text: string,
    meaning?: DiscussionDecision['meaning'],
  ) => Promise<boolean>;
  onDefer: () => Promise<boolean>;
  onLocate: () => boolean;
  onFollowUp?: (
    text: string,
    mode: 'R' | 'W',
    meaning?: DiscussionDecision['meaning'],
  ) => Promise<boolean>;
  canRevise?: boolean;
  onConfigureAi?: () => void;
  onExitToConversation: () => void;
  onClose: (restore?: boolean) => void;
}) {
  const id = useId();
  const field = useRef<HTMLTextAreaElement>(null);
  const sending = useRef(false);
  const exitFocus = useRef<'conversation' | 'list'>(undefined);
  const [answer, setAnswer] = useState(initialAnswer ?? '');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [meaning, setMeaning] = useState(initialMeaning);
  const clue = item.kind === 'clue' ? item : undefined;
  const inferredMeaning = answerMeaning(answer);
  const recordedMeaning = meaning ?? inferredMeaning;
  const isolated =
    item.kind === 'derived' && !!item.source && !item.source.ruleId;
  const mayRevise =
    canRevise &&
    permitsRevision(inferredMeaning, isolated) &&
    permitsRevision(recordedMeaning, isolated);
  const followUp = async (mode: 'R' | 'W') => {
    if (
      sending.current ||
      blocked ||
      followUpUnavailable ||
      !onFollowUp ||
      (mode === 'W' && !mayRevise)
    )
      return;
    sending.current = true;
    setSaving(true);
    if (!(await onFollowUp(answer, mode, recordedMeaning))) {
      sending.current = false;
      setSaving(false);
      setError(
        mode === 'W'
          ? '未能发起修订。请核对本地记录、当前选区和 AI 任务后重试。'
          : '未能发起核对。请处理当前 AI 任务后重试。',
      );
      return;
    }
    sending.current = true;
    exitFocus.current = 'conversation';
    onClose(false);
  };
  const story = item.kind === 'derived' ? item.steps[0] : undefined;
  const source = [
    item.kind === 'derived' ? item.contextLabel : item.material?.name,
    story && `${story.storyTitle} · 第 ${story.sequence} 步`,
    item.entityLabel,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <WorkbenchDialog
      size="md"
      busy={saving}
      title={`业务问题 · ${item.title}`}
      description={source}
      onClose={() => onClose()}
      onExited={() => {
        if (exitFocus.current === 'conversation') onExitToConversation();
        else if (
          exitFocus.current === 'list' &&
          document.activeElement === document.body
        )
          document
            .querySelector<HTMLElement>('[data-business-questions-trigger]')
            ?.focus();
      }}
    >
      <form
        aria-labelledby={`${id}-question`}
        className="min-h-0 space-y-3 overflow-y-auto overscroll-contain text-sm"
        onSubmit={async (event) => {
          event.preventDefault();
          if (sending.current || blocked) return;
          if (!answer.trim()) {
            field.current?.setCustomValidity('请输入回答。');
            field.current?.reportValidity();
            return;
          }
          if (
            (event.nativeEvent as SubmitEvent).submitter?.getAttribute(
              'value',
            ) === 'revise'
          ) {
            void followUp('W');
            return;
          }
          sending.current = true;
          setSaving(true);
          const recorded = await onRecord(answer, recordedMeaning);
          sending.current = false;
          setSaving(false);
          if (!recorded) {
            setError('未能记录回答，请检查本地存储后重试。');
            return;
          }
          exitFocus.current = 'list';
          onClose();
        }}
      >
        <div>
          <p className="text-xs text-muted-foreground">
            {decision === 'answered'
              ? clue
                ? '已回答 · 尚未核对'
                : `已回答 · ${recordedMeaning ? meanings[recordedMeaning] : item.kind === 'derived' && item.source ? '尚未核对' : '异常仍待处理'}`
              : decision === 'later'
                ? '稍后讨论'
                : previous
                  ? '条件已变化 · 需要重新核对'
                  : '待讨论'}
          </p>
          <p id={`${id}-question`} className="mt-1 font-medium wrap-anywhere">
            {item.question}
          </p>
        </div>
        {clue && (
          <div className="space-y-1 text-xs text-muted-foreground">
            <blockquote className="whitespace-pre-wrap wrap-anywhere">
              {clue.quote}
            </blockquote>
            <p>{clue.impact}</p>
            {clue.unavailable ? (
              <p>原对象已不存在，历史记录仍保留。</p>
            ) : (
              clue.result && (
                <p>已关联保存的故事 · 第 {clue.result.revision} 版</p>
              )
            )}
          </div>
        )}
        {item.kind === 'derived' && (item.unavailable || item.historical) && (
          <p role="status" className="text-xs text-muted-foreground">
            {item.unavailable
              ? '原对象已不存在或已失效，历史回答仍保留。'
              : '原问题不在当前检查结果中。历史回答不等于复核通过。'}
          </p>
        )}
        {history.some(({ text }) => text) && (
          <details className="text-xs text-muted-foreground">
            <summary>回答历史</summary>
            <ul className="mt-1 space-y-1">
              {history.map(
                (entry, index) =>
                  entry.text && (
                    <li key={index} className="wrap-anywhere">
                      {entry.at && new Date(entry.at).toLocaleString()}{' '}
                      {entry.speaker} {entry.meaning && meanings[entry.meaning]}
                      ：{entry.text}
                    </li>
                  ),
              )}
            </ul>
          </details>
        )}
        {previous && (
          <p className="text-xs text-muted-foreground wrap-anywhere">
            {previous.decision === 'later'
              ? '此前已暂缓讨论。'
              : `历史回答（未核对）：${previous.text}`}
          </p>
        )}
        {!!item.answers.length && (
          <BusinessAnswerChoices
            item={item}
            questionId={`${id}-question`}
            blocked={blocked}
            onChoose={(_, answerId) => {
              const choice = item.answers.find(({ id }) => id === answerId);
              if (!choice) return;
              field.current?.setCustomValidity('');
              setAnswer(choice.label);
              field.current?.focus();
            }}
          />
        )}
        <div className="space-y-1">
          <label htmlFor={`${id}-answer`} className="text-xs font-medium">
            回答（记录时必填）
          </label>
          <p id={`${id}-hint`} className="text-xs text-muted-foreground">
            记录回答只保存在本地，不改模型。
            {onFollowUp && ' 向 AI 核对只读。'}
            {onFollowUp &&
              canRevise &&
              ' 按此修订会先记录回答，再在指定范围内发起编辑。受保护的修改仍需批准。'}
          </p>
          <Textarea
            ref={field}
            id={`${id}-answer`}
            name="answer"
            aria-describedby={`${id}-hint`}
            className="min-h-24 resize-y"
            data-dialog-autofocus=""
            value={answer}
            maxLength={4000}
            required
            onChange={(event) => {
              event.currentTarget.setCustomValidity('');
              setError('');
              setAnswer(event.currentTarget.value);
            }}
          />
        </div>
        <div className="flex items-center gap-2 text-xs">
          <label htmlFor={`${id}-meaning`}>回答性质</label>
          <SelectField
            id={`${id}-meaning`}
            value={recordedMeaning ?? 'unclassified'}
            onValueChange={(value) =>
              setMeaning(
                value === 'unclassified'
                  ? undefined
                  : (value as keyof typeof meanings),
              )
            }
          >
            <SelectItem value="unclassified">未分类</SelectItem>
            {Object.entries(meanings).map(([value, label]) => (
              <SelectItem key={value} value={value}>
                {label}
              </SelectItem>
            ))}
          </SelectField>
        </div>
        {conflict && (
          <p role="status" className="text-xs text-warning">
            另一窗口已更新此问题，未覆盖现有记录。请关闭后重新打开以查看最新内容。
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" size="sm" disabled={blocked || saving}>
            记录回答
          </Button>
          {onFollowUp && canRevise && (
            <Button
              type="submit"
              value="revise"
              size="sm"
              variant="outline"
              disabled={blocked || !!followUpUnavailable || !mayRevise}
            >
              {clue?.target.kind === 'project' ? '起草首稿' : '按此修订'}
            </Button>
          )}
          {(decision === undefined || (clue && decision === 'answered')) && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={blocked || saving}
              onClick={async () => {
                if (sending.current) return;
                sending.current = true;
                setSaving(true);
                const deferred = await onDefer();
                sending.current = false;
                setSaving(false);
                if (!deferred) return;
                exitFocus.current = 'list';
                onClose();
              }}
            >
              稍后讨论
            </Button>
          )}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={blocked || saving}
            hidden={
              clue?.target.kind === 'project' ||
              item.unavailable ||
              (item.kind === 'derived' && item.historical)
            }
            onClick={() => {
              if (onLocate()) onClose(false);
            }}
          >
            定位依据
          </Button>
          {onFollowUp && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={blocked || !!followUpUnavailable}
              onClick={() => void followUp('R')}
            >
              向 AI 核对
            </Button>
          )}
          {onConfigureAi && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={onConfigureAi}
            >
              配置 AI
            </Button>
          )}
        </div>
        {error && !conflict && (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}
        {onFollowUp && followUpUnavailable && (
          <p className="text-xs text-muted-foreground">{followUpUnavailable}</p>
        )}
      </form>
    </WorkbenchDialog>
  );
}
