import { useLayoutEffect, useRef, type RefObject } from 'react';

export function useAgentComposerViewport({
  commandBarRef,
  threadOpen,
  scope,
  guidedMode,
  questions,
}: {
  commandBarRef: RefObject<HTMLDivElement | null>;
  threadOpen: boolean;
  scope?: string;
  guidedMode: boolean;
  questions: ReadonlyMap<string, string>;
}) {
  // Keep the viewport mounted so collapse preserves scroll and follow state.
  const offsets = useRef(
    new Map<
      string | undefined,
      { top: number; last?: string; atBottom?: boolean }
    >(),
  );
  let lastQuestion: string | undefined;
  for (const id of questions.keys()) lastQuestion = id;
  const lastQuestionRef = useRef(lastQuestion);
  useLayoutEffect(() => {
    lastQuestionRef.current = lastQuestion;
  }, [lastQuestion]);
  useLayoutEffect(() => {
    if (!threadOpen) return;
    const viewport = commandBarRef.current?.querySelector<HTMLElement>(
      '[data-slot="aui_thread-viewport"]',
    );
    if (!viewport) return;
    const scrollOffsets = offsets.current;
    const saved = scrollOffsets.get(scope);
    const last = lastQuestionRef.current;
    if (guidedMode && saved?.atBottom !== undefined)
      viewport.scrollTop = saved.atBottom ? viewport.scrollHeight : saved.top;
    else if (saved && last === saved.last) viewport.scrollTop = saved.top;
    else if (last) {
      const message = Array.from(
        viewport.querySelectorAll<HTMLElement>('[data-message-id]'),
      ).find((node) => node.dataset.messageId === last);
      if (message)
        viewport.scrollTop +=
          message.getBoundingClientRect().top -
          viewport.getBoundingClientRect().top;
    }
    return () => {
      scrollOffsets.set(scope, {
        top: viewport.scrollTop,
        last: lastQuestionRef.current,
        atBottom: guidedMode
          ? viewport.scrollHeight -
              viewport.clientHeight -
              viewport.scrollTop <=
            1
          : undefined,
      });
    };
  }, [commandBarRef, threadOpen, scope, guidedMode]);
  return () => offsets.current.clear();
}
