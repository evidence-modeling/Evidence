import { useId, useRef, useState } from 'react';
import { BusinessAnswerChoices } from '@evidence/desktop-feature-story';
import { Button, Textarea, WorkbenchDialog } from '@evidence/desktop-ui-kit';
import type { WorkbenchBusinessQuestion } from '@evidence/desktop-feature-delivery';

export function BusinessQuestionDialog({
  item,
  decision,
  initialAnswer,
  blocked,
  conflict,
  followUpUnavailable,
  onRecord,
  onDefer,
  onLocate,
  onFollowUp,
  onConfigureAi,
  onExitToConversation,
  onClose,
}: {
  item: WorkbenchBusinessQuestion;
  decision?: 'later' | 'answered';
  initialAnswer?: string;
  blocked: boolean;
  conflict: boolean;
  followUpUnavailable?: string;
  onRecord: (text: string) => boolean;
  onDefer: () => boolean;
  onLocate: () => boolean;
  onFollowUp?: (text: string) => Promise<boolean>;
  onConfigureAi?: () => void;
  onExitToConversation: () => void;
  onClose: (restore?: boolean) => void;
}) {
  const id = useId();
  const field = useRef<HTMLTextAreaElement>(null);
  const sending = useRef(false);
  const exitFocus = useRef<'conversation' | 'list'>(undefined);
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState(initialAnswer ?? '');
  const story = item.steps[0];
  const source = [
    item.contextLabel,
    story && `${story.storyTitle} · 第 ${story.sequence} 步`,
    item.entityLabel,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <WorkbenchDialog
      size="md"
      title={`业务问题 · ${item.title}`}
      description={source}
      busy={busy}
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
        onSubmit={(event) => {
          event.preventDefault();
          if (sending.current || blocked) return;
          if (!answer.trim()) {
            field.current?.setCustomValidity('请输入回答。');
            field.current?.reportValidity();
            return;
          }
          if (!onRecord(answer)) return;
          exitFocus.current = 'list';
          onClose();
        }}
      >
        <div>
          <p className="text-xs text-muted-foreground">
            {decision === 'answered'
              ? '已回答'
              : decision === 'later'
                ? '稍后讨论'
                : '待讨论'}
          </p>
          <p id={`${id}-question`} className="mt-1 font-medium wrap-anywhere">
            {item.question}
          </p>
        </div>
        {!!item.answers.length && (
          <BusinessAnswerChoices
            item={item}
            questionId={`${id}-question`}
            blocked={blocked || busy}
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
            回答仅记录在本地，不确认口径、不批准修改，也不改变模型或检查结果。
            {onFollowUp && '向 AI 核对会发送当前问题和输入内容，只读核对。'}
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
            readOnly={busy}
            onChange={(event) => {
              event.currentTarget.setCustomValidity('');
              setAnswer(event.currentTarget.value);
            }}
          />
        </div>
        {conflict && (
          <p role="status" className="text-xs text-warning">
            另一窗口已更新此问题，未覆盖现有记录。请关闭后重新打开以查看最新内容。
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" size="sm" disabled={blocked || busy}>
            记录回答
          </Button>
          {decision === undefined && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={blocked || busy}
              onClick={() => {
                if (!onDefer()) return;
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
            disabled={blocked || busy}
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
              disabled={conflict || !!followUpUnavailable || busy}
              onClick={async () => {
                if (sending.current) return;
                sending.current = true;
                setBusy(true);
                try {
                  if (await onFollowUp(answer)) {
                    exitFocus.current = 'conversation';
                    onClose(false);
                  }
                } finally {
                  sending.current = false;
                  setBusy(false);
                }
              }}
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
        {onFollowUp && followUpUnavailable && (
          <p className="text-xs text-muted-foreground">{followUpUnavailable}</p>
        )}
      </form>
    </WorkbenchDialog>
  );
}
