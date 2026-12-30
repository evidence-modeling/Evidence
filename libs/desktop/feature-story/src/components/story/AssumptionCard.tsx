import { Badge, Button, cn } from '@evidence/desktop-ui-kit';
import type { Assumption } from '@evidence/schema';
import { useId, useRef, useState } from 'react';

export type LocalAssumptionAction = 'confirm' | 'reopen';

export function AssumptionCard({
  assumption,
  disabled,
  changed,
  applying,
  onResolve,
  onDiscuss,
  onAdopt,
  onDefer,
}: {
  assumption: Assumption;
  disabled?: boolean;
  changed?: boolean;
  applying?: boolean;
  onResolve?: (action: LocalAssumptionAction) => Promise<boolean> | void;
  onDiscuss?: () => void;
  onAdopt?: (choice: string) => Promise<boolean>;
  onDefer?: () => void;
}) {
  const pending = assumption.status === 'ai_assumed';
  const titleId = useId();
  const inFlight = useRef(false);
  const [activity, setActivity] = useState<'saving' | 'applying' | 'failed'>();
  const busy = applying || activity === 'saving' || activity === 'applying';
  const run = async (
    operation: () => Promise<boolean> | void,
    applying = false,
  ) => {
    if (disabled || busy || inFlight.current) return;
    inFlight.current = true;
    setActivity(applying ? 'applying' : 'saving');
    try {
      setActivity((await operation()) === false ? 'failed' : undefined);
    } catch {
      setActivity('failed');
    } finally {
      inFlight.current = false;
    }
  };
  const current = assumption.alternatives.find(
    ({ label }) => label === assumption.currentChoice,
  );
  return (
    <article
      tabIndex={-1}
      aria-labelledby={titleId}
      data-assumption-card
      data-pending={pending}
      data-assumption-id={assumption.id}
      className={cn(
        'flex flex-col gap-2 rounded-lg border p-3',
        pending
          ? 'border-warning-border bg-warning-subtle'
          : 'border-border bg-surface',
      )}
    >
      <div className="flex flex-wrap items-baseline gap-1.5">
        <h4 id={titleId} className="min-w-0 flex-1 font-semibold">
          {assumption.summary}
        </h4>
        {pending && <Badge variant="warning">待确认（交付条件）</Badge>}
        {changed && !pending && <span className="text-success">本轮更新</span>}
      </div>
      <p>
        {pending
          ? '业务口径'
          : assumption.status === 'dismissed'
            ? '已搁置'
            : '已确认'}{' '}
        · {assumption.currentChoice}
      </p>
      {current && (
        <p className="text-xs text-muted-foreground">
          {current.businessEffect}
        </p>
      )}
      <p className="text-xs text-muted-foreground">{assumption.rationale}</p>
      {pending &&
        assumption.alternatives.some(
          ({ label }) => label !== assumption.currentChoice,
        ) && (
          <section aria-label="备选口径" className="grid gap-1.5">
            <h5 className="text-xs font-medium">备选口径</h5>
            <ul className="grid gap-1.5">
              {assumption.alternatives
                .filter(({ label }) => label !== assumption.currentChoice)
                .map(({ id, label, businessEffect }) => (
                  <li
                    key={id}
                    className="flex flex-wrap items-center justify-between gap-1.5 rounded border border-border bg-surface px-2 py-1.5"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="wrap-anywhere text-xs font-medium">
                        {label}
                      </p>
                      <p className="wrap-anywhere text-xs text-muted-foreground">
                        {businessEffect}
                      </p>
                    </div>
                    {onAdopt && (
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        className="touch-target"
                        disabled={disabled || busy}
                        onClick={() => void run(() => onAdopt(label), true)}
                      >
                        采用「{label}」
                      </Button>
                    )}
                  </li>
                ))}
            </ul>
          </section>
        )}
      <div className="flex flex-wrap gap-1.5 *:touch-target">
        <Button
          type="button"
          size="xs"
          variant="outline"
          disabled={disabled || busy || !onResolve}
          onClick={() =>
            void run(() => onResolve?.(pending ? 'confirm' : 'reopen'))
          }
        >
          {pending ? '确认业务口径' : '重新审阅'}
        </Button>
        {pending && onDiscuss && (
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={disabled || busy}
            onClick={onDiscuss}
          >
            继续讨论
          </Button>
        )}
        {pending && onDefer && (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={disabled || busy}
            onClick={onDefer}
          >
            稍后处理
          </Button>
        )}
      </div>
      <p
        role="status"
        className={cn('text-xs text-muted-foreground', !busy && 'sr-only')}
      >
        {applying || activity === 'applying'
          ? '正在修订模型，保存后才会更新口径。'
          : activity === 'saving'
            ? '正在保存…'
            : ''}
      </p>
      {activity === 'failed' && (
        <p role="alert" className="text-xs text-destructive">
          未能确认保存，请核对当前模型和 AI 对话。
        </p>
      )}
    </article>
  );
}
