import { useEffect, useLayoutEffect, useRef } from 'react';
import { useAui } from '@evidence/desktop-ui-chat';

/** Seed the runtime once, then start only if the original text is still in the composer. */
export function ImportedSketch({
  prompt,
  ready,
  autoStart,
  suspended,
  showComposer,
  start,
  materialRejected,
}: {
  prompt: string;
  ready: boolean;
  autoStart: boolean;
  suspended: boolean;
  showComposer: () => void;
  start: (prompt: string) => Promise<boolean>;
  materialRejected: boolean;
}) {
  const aui = useAui();
  const pending = useRef(true);
  const seeded = useRef(false);
  const draftGeneration = useRef(0);
  useLayoutEffect(() => {
    draftGeneration.current++;
    if (!suspended && materialRejected) pending.current = false;
  }, [suspended, materialRejected]);
  useEffect(() => {
    if (suspended || seeded.current) return;
    seeded.current = true;
    const composer = aui.composer();
    if (!composer.getState().text) composer.setText(prompt);
    else pending.current = false;
    if (!autoStart) showComposer();
  }, [aui, prompt, autoStart, suspended, showComposer]);
  useLayoutEffect(() => {
    if (suspended || !autoStart || !ready || !pending.current) return;
    // The live-model bridge subscribes in the parent editor's mount effect.
    const timer = setTimeout(async () => {
      pending.current = false;
      const composer = aui.composer();
      if (composer.getState().text !== prompt) return;
      const generation = draftGeneration.current;
      if (
        (await start(prompt)) &&
        draftGeneration.current === generation &&
        composer.getState().text === prompt
      )
        composer.setText('');
    }, 0);
    return () => clearTimeout(timer);
  }, [aui, prompt, ready, autoStart, suspended, materialRejected, start]);
  return null;
}
