import {
  useCallback,
  useLayoutEffect,
  useState,
  type KeyboardEvent,
} from 'react';
import type { StoryReadingItem } from '@evidence/model-core';
import type { StoryReadingHost } from './StoryScriptView';

const sentenceButtons = '[data-story-step-toggle], button[data-story-activity]';

function adjacentSentence(event: KeyboardEvent<HTMLDivElement>) {
  const { key, target } = event;
  if (
    event.defaultPrevented ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey ||
    event.nativeEvent.isComposing ||
    !(target instanceof HTMLElement) ||
    (key !== 'ArrowDown' &&
      key !== 'ArrowUp' &&
      key !== 'Home' &&
      key !== 'End')
  )
    return;
  const current = target.hasAttribute('data-story-step')
    ? target.querySelector('[data-story-step-toggle]')
    : target;
  if (!current?.matches(sentenceButtons)) return;
  const buttons =
    event.currentTarget.querySelectorAll<HTMLButtonElement>(sentenceButtons);
  const index = Array.prototype.indexOf.call(buttons, current);
  if (index < 0) return;
  if (key === 'Home') return buttons[0];
  if (key === 'End') return buttons[buttons.length - 1];
  return buttons[index + (key === 'ArrowDown' ? 1 : -1)];
}

type Entry = Exclude<StoryReadingItem, { kind: 'section' }>;
export function useStoryReading(
  items: readonly StoryReadingItem[],
  authored: StoryReadingHost | undefined,
  step: number | undefined,
  onActiveStep: ((sequence: number) => boolean | void) | undefined,
  focusVersion?: number,
  location?: number,
  fieldRequest?: number,
) {
  const [collapsed, setCollapsed] = useState<string>();
  const [activity, setActivity] = useState<string>();
  const expandStep = useCallback(() => setCollapsed(undefined), []);
  const selected = items.find(
    (item): item is Extract<Entry, { kind: 'operation' }> =>
      item.kind === 'operation' &&
      (authored ? item.key === authored.current?.key : item.sequence === step),
  );
  const selectedKey = authored?.current?.key ?? selected?.key;
  const opened = selected && collapsed !== selected.key ? selected : undefined;
  const focused = items.find(
    (item): item is Extract<Entry, { kind: 'narrative' }> =>
      item.kind === 'narrative' &&
      item.key === (authored ? authored.current?.key : activity),
  );
  useLayoutEffect(() => {
    setActivity(undefined);
    setCollapsed(undefined);
  }, [
    selectedKey,
    focusVersion,
    authored?.focusVersion,
    location,
    fieldRequest,
  ]);
  function activate(item: Entry, toggle: boolean, reset: () => void) {
    if (item.kind === 'narrative') {
      if (authored && item.line) authored.choose(item.line);
      else setActivity(item.key);
      return true;
    }
    if (
      toggle &&
      item === opened &&
      (!authored || authored.focusedKey === item.key)
    ) {
      setCollapsed(item.key);
      authored?.closePanel();
    } else {
      if (authored && item.line) authored.choose(item.line);
      else if (
        item.sequence !== step &&
        onActiveStep?.(item.sequence) === false
      )
        return false;
      expandStep();
    }
    reset();
    setActivity(undefined);
    return true;
  }
  function navigate(event: KeyboardEvent<HTMLDivElement>, reset: () => void) {
    const next = adjacentSentence(event);
    if (!next || next === event.target) return;
    const key =
      next.dataset.storyActivity ??
      next.closest<HTMLElement>('[data-story-step-key]')?.dataset.storyStepKey;
    const item = items.find((entry) => entry.key === key);
    if (!item || item.kind === 'section' || !activate(item, false, reset))
      return;
    event.preventDefault();
    next.focus();
  }
  return {
    selected,
    opened,
    focused,
    expandStep,
    activate,
    navigate,
    clearActivity: () => setActivity(undefined),
  };
}
