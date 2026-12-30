import { Button } from '@evidence/desktop-ui-kit';

import { useAiConfiguration } from '../../state/AiConfiguration';

export const AiModelStatusPill = ({
  compact = false,
  size,
}: {
  compact?: boolean;
  size?: 'xs';
}) => {
  const ai = useAiConfiguration();
  if (!ai) return null;
  const model = ai.aiConfigured
    ? (ai.status?.activeModelName ?? ai.status?.activeModelId)
    : null;
  const state = ai.readError
    ? '配置异常'
    : ai.status === null
      ? '正在检测'
      : '未配置';
  const action = `配置 AI：${model ?? state}`;
  return (
    <Button
      type="button"
      size={compact ? 'xs' : size}
      onClick={ai.openSettings}
      aria-label={action}
      title={action}
      className={
        compact
          ? 'max-w-40 rounded-full border-border bg-background px-2.5 font-medium hover:bg-muted'
          : 'max-w-48 rounded-md border-border px-2.5 font-medium hover:bg-muted'
      }
    >
      {model && (
        <span
          aria-hidden="true"
          className="size-1.5 shrink-0 rounded-full bg-info"
        />
      )}
      <span className="truncate">{model ?? `AI · ${state}`}</span>
    </Button>
  );
};
