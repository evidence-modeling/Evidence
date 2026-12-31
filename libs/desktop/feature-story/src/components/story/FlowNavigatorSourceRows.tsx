import { useId, type KeyboardEvent } from 'react';
import { ChevronRight } from 'lucide-react';
import {
  cn,
  DisclosureContent,
  ignoredCommandKey,
} from '@evidence/desktop-ui-kit';
import { canonicalStepRef, type StorySet } from '@evidence/schema';
import type { SourceStory } from './flowNavigatorNodeModel';
import {
  chevronClass,
  rowClass,
  selectionClass,
} from './flowNavigatorRailStyles';

export type NavigatorSources = {
  set: StorySet;
  generated?: ReadonlySet<string>;
  current?: SourceStory;
  lines?: readonly {
    key: string;
    text: string;
    sectionId: string;
    operation?: { step: { activity: string } };
  }[];
  sectionId?: string;
  stepRef?: string;
  open: (id: string, sectionId?: string, stepRef?: string) => boolean;
};

type SourceIndex = ReadonlyMap<string, SourceStory>;

function moveFocus(event: KeyboardEvent<HTMLElement>) {
  const target = event.nativeEvent.composedPath()[0];
  if (
    event.defaultPrevented ||
    ignoredCommandKey(event.nativeEvent) ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey ||
    !(target instanceof HTMLButtonElement) ||
    !['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)
  )
    return;
  const rows = event.currentTarget.querySelectorAll<HTMLButtonElement>(
    'button:not([inert] *, [hidden] *, :disabled)',
  );
  const index = Array.prototype.indexOf.call(rows, target);
  if (index < 0) return;
  const next =
    event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? rows.length - 1
        : index + (event.key === 'ArrowDown' ? 1 : -1);
  const button = rows[next];
  if (!button || button === target || button.checkVisibility?.() === false)
    return;
  event.preventDefault();
  button.focus();
}

export function FlowNavigatorSections({
  story,
  sources,
  byId,
  focusedReading,
}: {
  story: SourceStory;
  sources: NavigatorSources;
  byId: SourceIndex;
  focusedReading?: boolean;
}) {
  const items: { key: string; title: string; sectionId?: string }[] = [];
  function append(
    target: SourceStory | undefined,
    id: string,
    sectionId?: string,
  ) {
    if (!target || target.type === 'business_story') return;
    for (const step of target.steps) {
      items.push({
        key: canonicalStepRef(id, step.id),
        title: step.activity,
        sectionId,
      });
    }
  }
  if (sources.lines && sources.current?.id === story.id) {
    for (const line of sources.lines)
      items.push({
        key: line.key,
        sectionId: line.sectionId,
        title: line.operation?.step.activity ?? line.text,
      });
  } else if (story.type === 'business_story') {
    for (const scene of story.scenes) {
      if (scene.kind === 'narrative' || !byId.has(scene.storyRef)) {
        items.push({
          key: scene.id,
          title: scene.kind === 'narrative' ? scene.text : scene.title,
          sectionId: scene.sectionId,
        });
      } else append(byId.get(scene.storyRef), scene.id, scene.sectionId);
    }
  } else append(story, story.id);
  const activeKey =
    sources.current?.id === story.id
      ? (sources.stepRef ??
        (sources.sectionId &&
          items.find((item) => item.sectionId === sources.sectionId)?.key))
      : undefined;
  return (
    <ol
      aria-label="故事步骤"
      onKeyDown={focusedReading ? moveFocus : undefined}
      className="ms-4 grid min-w-0 grid-cols-[minmax(0,1fr)] gap-0.5 border-s border-border ps-1.5"
    >
      {items.map(({ key, title, sectionId }, index) => {
        const active = key === activeKey;
        const number = String(index + 1).padStart(2, '0');
        return (
          <li key={key}>
            <button
              type="button"
              data-navigator-step=""
              className={cn(
                rowClass,
                'flex min-h-8 items-center gap-2 border border-transparent text-muted-foreground',
                active && selectionClass,
              )}
              aria-current={active ? 'step' : undefined}
              aria-label={`${number} ${title}`}
              title={title}
              onClick={() => sources.open(story.id, sectionId, key)}
            >
              <span className="shrink-0 text-[11px] tabular-nums">
                {number}
              </span>
              <span className="min-w-0 truncate">{title}</span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}

type SourceControls = {
  sources: NavigatorSources;
  byId: SourceIndex;
  expandAll: boolean;
  currentExpanded: boolean;
  onToggleCurrent: () => void;
};

function SourceRow({
  story,
  controls: { sources, byId, expandAll, currentExpanded, onToggleCurrent },
}: {
  story: SourceStory;
  controls: SourceControls;
}) {
  const sectionListId = useId();
  const selected = sources.current?.id === story.id;
  const expanded = selected ? currentExpanded : expandAll;
  const current =
    selected && (!expanded || (!sources.stepRef && !sources.sectionId));
  return (
    <li>
      <button
        type="button"
        className={cn(
          rowClass,
          'flex min-h-9 items-center gap-2 border border-transparent text-[13px]',
          selected && 'font-semibold',
          current && selectionClass,
        )}
        title={story.title}
        aria-current={current ? 'page' : undefined}
        aria-expanded={expanded}
        aria-controls={sectionListId}
        onClick={selected ? onToggleCurrent : () => sources.open(story.id)}
      >
        <ChevronRight
          className={cn(chevronClass, expanded && 'rotate-90')}
          aria-hidden="true"
        />
        <span className="min-w-0 truncate">{story.title}</span>
      </button>
      <DisclosureContent id={sectionListId} open={expanded} unmount>
        <FlowNavigatorSections story={story} sources={sources} byId={byId} />
      </DisclosureContent>
    </li>
  );
}

export function FlowNavigatorSourceRows({
  stories,
  controls,
}: {
  stories: readonly SourceStory[];
  controls: SourceControls;
}) {
  if (!stories.length) return null;
  return (
    <ul onKeyDown={moveFocus}>
      {stories.map((story) => (
        <SourceRow key={story.id} story={story} controls={controls} />
      ))}
    </ul>
  );
}
