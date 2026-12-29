import {
  ChevronLeft,
  ChevronRight,
  Pause,
  Play,
  RotateCcw,
} from 'lucide-react';
import { Button } from '@evidence/desktop-ui-kit';
import type { StoryPlaybackController } from '../../state/useStoryPlayback';

export function StoryDrawerRehearsalControls({
  playback,
  transport,
}: {
  playback: Pick<
    StoryPlaybackController,
    'stepCount' | 'stepNumber' | 'canPrevious' | 'canNext' | 'previous' | 'next'
  >;
  transport: {
    playing: boolean;
    ready: boolean;
    start: () => void;
    stop: () => void;
  };
}) {
  const atEnd =
    playback.stepCount > 0 && playback.stepNumber === playback.stepCount;
  const PlayIcon = transport.playing ? Pause : atEnd ? RotateCcw : Play;
  const playLabel = transport.playing
    ? '暂停演练'
    : atEnd
      ? '重新演练'
      : '开始演练';
  const description = '按顺序查看故事步骤，不发送 HTTP 请求。';
  return (
    <div
      role="group"
      aria-label="故事演练"
      aria-description={description}
      data-story-transport=""
      className="flex shrink-0 items-center gap-1"
    >
      <Button
        size="sm"
        variant="ghost"
        className="bg-accent text-primary"
        aria-label={playLabel}
        title={description}
        disabled={!transport.ready || playback.stepCount < 2}
        onClick={transport.playing ? transport.stop : transport.start}
      >
        <PlayIcon aria-hidden="true" className="size-3.5" />
        <span className="hidden @min-[440px]/stage:inline">{playLabel}</span>
      </Button>
      <Button
        size="icon-xs"
        variant="ghost"
        aria-label="上一步"
        disabled={!transport.ready || !playback.canPrevious}
        onClick={() => {
          transport.stop();
          playback.previous();
        }}
      >
        <ChevronLeft aria-hidden="true" className="size-3.5" />
      </Button>
      <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
        {String(playback.stepNumber).padStart(2, '0')} /{' '}
        {String(playback.stepCount).padStart(2, '0')}
      </span>
      <Button
        size="icon-xs"
        variant="ghost"
        aria-label="下一步"
        disabled={!transport.ready || !playback.canNext}
        onClick={() => {
          transport.stop();
          playback.next();
        }}
      >
        <ChevronRight aria-hidden="true" className="size-3.5" />
      </Button>
    </div>
  );
}
