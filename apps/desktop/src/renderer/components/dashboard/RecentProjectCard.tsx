import { useId } from 'react';
import type { EvidenceProjectSummary } from '@evidence/desktop-contracts/projects';
import {
  Badge,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  cn,
} from '@evidence/desktop-ui-kit';
import { ArrowRight, Folder, FolderX, MoreHorizontal } from 'lucide-react';
import { abbreviatePath } from './projectLocation';

const relativeTime = new Intl.RelativeTimeFormat('zh-CN', { numeric: 'auto' });
const clock = new Intl.DateTimeFormat('zh-CN', {
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
const formatTime = (timestamp: string, draft?: boolean) => {
  const opened = new Date(timestamp);
  if (Number.isNaN(opened.getTime())) return '';
  const now = new Date();
  if (draft) {
    const day =
      opened.toDateString() === now.toDateString()
        ? '今天'
        : opened.toLocaleDateString('zh-CN');
    return `${day} ${clock.format(opened)}`;
  }
  const minutes = Math.max(
    0,
    Math.floor((now.getTime() - opened.getTime()) / 60_000),
  );
  if (minutes === 0) return '刚刚';
  const localDay = (date: Date) =>
    Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
  const days = Math.floor((localDay(now) - localDay(opened)) / 86_400_000);
  if (days >= 7) return relativeTime.format(-Math.floor(days / 7), 'week');
  if (days > 0) return relativeTime.format(-days, 'day');
  if (minutes >= 60)
    return relativeTime.format(-Math.floor(minutes / 60), 'hour');
  return relativeTime.format(-minutes, 'minute');
};

export function RecentProjectCard({
  project,
  draftLabel,
  active,
  mostRecent,
  disabled,
  opening,
  homeDirectory,
  onFocus,
  onOpen,
  onRemove,
  onReveal,
}: {
  project: EvidenceProjectSummary;
  draftLabel?: string;
  active: boolean;
  mostRecent: boolean;
  disabled: boolean;
  opening: boolean;
  homeDirectory?: string;
  onFocus: () => void;
  onOpen: () => void;
  onRemove: () => void;
  onReveal: () => void;
}) {
  const removeHint = useId();
  const label = draftLabel ? `${project.name} · ${draftLabel}` : project.name;
  const time = (
    <time
      className="shrink-0 text-[11px] text-muted-foreground tabular-nums"
      dateTime={project.lastOpenedAt}
      title={project.lastOpenedAt}
    >
      {formatTime(project.lastOpenedAt, project.draft)}
    </time>
  );
  const missing = project.exists === false;
  const Icon = missing ? FolderX : Folder;
  const details = (
    <>
      <span className="grid size-7 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground">
        <Icon aria-hidden="true" className="size-4" />
      </span>
      <span className="min-w-0 flex-1 space-y-0.5">
        <span className="flex items-center gap-2">
          <span className="truncate text-[13px] font-semibold">
            {project.name}
          </span>
          {project.draft && (
            <Badge variant="outline" className="shrink-0">
              本机草稿
            </Badge>
          )}
          {mostRecent && (
            <span className="shrink-0 text-[11px] text-primary">上次打开</span>
          )}
          {missing && (
            <Badge variant="warning" className="shrink-0">
              找不到模型目录
            </Badge>
          )}
        </span>
        <span className="flex min-w-0 gap-2 text-[11px] text-muted-foreground">
          {draftLabel ? (
            <span title={project.rootPath} className="shrink-0 tabular-nums">
              {draftLabel} · {time}
            </span>
          ) : (
            <span title={project.rootPath} className="truncate font-mono">
              {abbreviatePath(project.rootPath, homeDirectory)}
            </span>
          )}
          {!missing && (
            <span className="shrink-0 tabular-nums">
              {project.entityCount} 对象 · {project.relationshipCount} 关系 ·{' '}
              {project.ruleCount} 规则
            </span>
          )}
        </span>
      </span>
      {!draftLabel && time}
    </>
  );
  return (
    <li
      className={cn(
        'flex min-h-[62px] items-stretch rounded-lg border border-border bg-surface transition-[border-color,box-shadow] hover:border-primary/40 hover:shadow-story-card',
        active && 'border-primary/40 bg-accent',
      )}
    >
      {missing ? (
        <div className="flex min-w-0 flex-1 items-center gap-3 px-3.5">
          {details}
        </div>
      ) : (
        <button
          type="button"
          data-recent-open
          aria-label={(opening ? '正在打开：' : '打开工作台：') + label}
          disabled={disabled}
          onClick={onOpen}
          onFocus={onFocus}
          className="group flex min-w-0 flex-1 items-center gap-3 rounded-l-lg px-3.5 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring disabled:cursor-wait"
        >
          {details}
          <span
            aria-hidden="true"
            className={cn(
              'flex min-w-12 items-center justify-end gap-1 text-xs text-primary opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100',
              (active || opening) && 'opacity-100',
            )}
          >
            {opening ? (
              '打开中…'
            ) : (
              <>
                打开 <ArrowRight className="size-3.5" />
              </>
            )}
          </span>
        </button>
      )}
      <div className="flex shrink-0 items-center gap-1.5 pr-2 pl-1">
        {missing ? (
          <>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={disabled}
              onClick={onRemove}
              aria-label={'从最近项目中移除：' + label}
              aria-describedby={removeHint}
            >
              从最近项目中移除
            </Button>
            <span id={removeHint} className="text-xs text-muted-foreground">
              不会删除文件。
            </span>
          </>
        ) : (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={disabled}
                className="px-1.5 text-muted-foreground"
                aria-label={'项目操作：' + label}
              >
                <MoreHorizontal aria-hidden="true" className="size-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={onReveal}>
                {window.evidenceAPI.system.platform === 'darwin'
                  ? '在 Finder 中显示'
                  : '在文件管理器中显示'}
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={onRemove}
                aria-describedby={removeHint}
              >
                从最近项目中移除
              </DropdownMenuItem>
              <p
                id={removeHint}
                className="px-2 pb-1 text-xs text-muted-foreground"
              >
                不会删除文件。
              </p>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
    </li>
  );
}
