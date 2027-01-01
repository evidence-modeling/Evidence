import type { ReactNode, Ref } from 'react';
import type { StoryReadingItem } from '@evidence/model-core';

export function SceneHeading({
  item,
  engineering,
}: {
  item: Extract<StoryReadingItem, { kind: 'section' }>;
  engineering?: boolean;
}) {
  const Heading = item.number ? 'h2' : 'h3';
  return (
    <Heading className="flex gap-2 pt-1 text-sm font-semibold text-primary wrap-anywhere">
      {item.number !== undefined && (
        <span className="tabular-nums">
          {String(item.number).padStart(2, '0')}
        </span>
      )}
      {item.title}
      {item.alias && (engineering || !item.instanceLabel)
        ? ' [' + item.alias + ']'
        : ''}
      {item.instanceLabel ? ' · ' + item.instanceLabel : ''}
    </Heading>
  );
}
export function NarrativeRow({
  item,
  current,
  buttonRef,
  onSelect,
  actions,
}: {
  item: Extract<StoryReadingItem, { kind: 'narrative' }>;
  current: boolean;
  buttonRef?: Ref<HTMLButtonElement>;
  onSelect: () => void;
  actions?: ReactNode;
}) {
  return (
    <div
      data-story-activity={item.key}
      className="ms-[14px] grid gap-1 border-s-2 border-border ps-6 text-sm leading-6"
    >
      <button
        type="button"
        data-story-activity={item.key}
        ref={buttonRef}
        aria-current={current ? 'step' : undefined}
        className="rounded py-1 text-start wrap-anywhere hover:bg-accent focus-visible:outline-2 focus-visible:outline-primary aria-current:bg-accent"
        onClick={onSelect}
      >
        {item.text}
        {item.annotation && (
          <span className="block text-xs text-muted-foreground">
            {item.annotation}
          </span>
        )}
      </button>
      {actions && <div className="flex flex-wrap gap-1">{actions}</div>}
    </div>
  );
}
