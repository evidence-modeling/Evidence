import { cn } from '@evidence/desktop-ui-kit';
import {
  useId,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from 'react';

const separatorHeight = 16;
const minimumConversationRatio = 0.4;
const maximumConversationRatio = 0.8;
const keyboardStep = 24;

const clampRatio = (ratio: number) =>
  Math.min(maximumConversationRatio, Math.max(minimumConversationRatio, ratio));

function StorySplitSeparator({
  composerId,
  ratio,
  availableHeight,
  setRatio,
}: {
  composerId: string;
  ratio: number;
  availableHeight: () => number;
  setRatio: Dispatch<SetStateAction<number>>;
}) {
  const drag = useRef<{
    id: number;
    startY: number;
    ratio: number;
    height: number;
  }>(null);

  return (
    <div
      role="separator"
      tabIndex={0}
      aria-label="调整对话高度"
      aria-orientation="horizontal"
      aria-controls={composerId}
      aria-valuemin={minimumConversationRatio * 100}
      aria-valuemax={maximumConversationRatio * 100}
      aria-valuenow={Math.round(ratio * 100)}
      title="拖动或按上下方向键调整对话高度"
      className="group row-start-2 flex cursor-ns-resize touch-none items-center justify-center border-y border-border bg-background select-none focus-visible:outline-ring"
      onPointerDown={(event) => {
        if (event.button !== 0 || drag.current) return;
        const height = availableHeight();
        if (height <= 0) return;
        drag.current = {
          id: event.pointerId,
          startY: event.clientY,
          ratio,
          height,
        };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        const start = drag.current;
        if (!start || start.id !== event.pointerId) return;
        setRatio(
          clampRatio(
            start.ratio + (start.startY - event.clientY) / start.height,
          ),
        );
      }}
      onLostPointerCapture={(event) => {
        if (drag.current?.id === event.pointerId) drag.current = null;
      }}
      onKeyDown={(event) => {
        switch (event.key) {
          case 'Home':
          case 'End':
            setRatio(
              event.key === 'Home'
                ? minimumConversationRatio
                : maximumConversationRatio,
            );
            break;
          case 'ArrowUp':
          case 'ArrowDown': {
            const height = availableHeight();
            if (height > 0) {
              const delta =
                event.key === 'ArrowUp' ? keyboardStep : -keyboardStep;
              setRatio((previous) => clampRatio(previous + delta / height));
            }
            break;
          }
          default:
            return;
        }
        event.preventDefault();
      }}
    >
      <span
        aria-hidden
        className="h-1 w-10 rounded-full bg-border-strong group-hover:bg-primary group-focus-visible:bg-primary"
      />
    </div>
  );
}

export function StoryFirstStage({
  children,
  composer,
  inert,
  threadOpen,
  focused,
}: {
  children: ReactNode;
  composer: ReactNode;
  inert?: boolean;
  threadOpen: boolean;
  focused: boolean;
}) {
  const [ratio, setRatio] = useState(0.5);
  const stageRef = useRef<HTMLElement>(null);
  const composerId = useId();
  const conversationFocused = threadOpen && focused;

  return (
    <main
      id="workbench-story"
      ref={stageRef}
      inert={inert}
      data-region="story-first-stage"
      className="@container/story relative col-start-2 row-start-1 grid min-h-0 min-w-0 grid-cols-1"
      style={{
        gridTemplateRows: threadOpen
          ? `minmax(0, 1fr) ${separatorHeight}px calc((100% - ${separatorHeight}px) * ${ratio})`
          : 'minmax(0, 1fr) auto',
      }}
    >
      {/* Keep the reading pane laid out at its split size so focusing the
          conversation cannot reset its selection or clamp its scroll offset. */}
      <div
        className={cn(
          'relative row-start-1 min-h-0 min-w-0',
          conversationFocused && 'invisible',
        )}
        inert={conversationFocused}
        aria-hidden={conversationFocused || undefined}
      >
        {children}
      </div>
      {threadOpen && !conversationFocused && (
        <StorySplitSeparator
          composerId={composerId}
          ratio={ratio}
          availableHeight={() =>
            (stageRef.current?.getBoundingClientRect().height ?? 0) -
            separatorHeight
          }
          setRatio={setRatio}
        />
      )}
      <div
        id={composerId}
        className={cn(
          'z-40 flex min-h-0 min-w-0 bg-surface pt-2 pb-3',
          conversationFocused
            ? 'absolute inset-0'
            : threadOpen
              ? 'relative row-start-3'
              : 'relative row-start-2 border-t border-border',
        )}
      >
        <div
          className={cn(
            'mx-auto flex w-full max-w-story-stage-width min-w-0 px-[clamp(16px,4cqi,24px)]',
            threadOpen
              ? 'min-h-0 flex-col overflow-y-auto overscroll-contain'
              : 'min-h-11 flex-col justify-end',
          )}
        >
          {composer}
        </div>
      </div>
    </main>
  );
}
