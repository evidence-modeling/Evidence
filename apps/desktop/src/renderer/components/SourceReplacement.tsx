import { Button } from '@evidence/desktop-ui-kit';

export function SourceReplacement({
  title,
  text,
  disabled,
  onKeep,
  onReplace,
}: {
  title: string;
  text: string;
  disabled?: boolean;
  onKeep: () => void;
  onReplace: () => void;
}) {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2 rounded-md bg-muted p-3 text-xs">
      <p role="status" className="basis-full font-medium">
        {title}
      </p>
      <p className="max-h-28 min-w-0 basis-full overflow-auto whitespace-pre-wrap wrap-anywhere">
        {text}
      </p>
      <Button
        type="button"
        size="xs"
        variant="outline"
        disabled={disabled}
        onClick={onKeep}
      >
        保留原文
      </Button>
      <Button
        type="button"
        size="xs"
        variant="ghost"
        disabled={disabled}
        onClick={onReplace}
      >
        替换原文
      </Button>
    </div>
  );
}
