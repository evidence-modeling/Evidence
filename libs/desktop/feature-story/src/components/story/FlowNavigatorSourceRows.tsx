import { useId, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import { cn, DisclosureContent } from '@evidence/desktop-ui-kit';
import {
  canonicalStepRef,
  type BusinessStory,
  type DomainStory,
  type FulfillmentStory,
  type StorySet,
} from '@evidence/schema';
import { businessSections } from '../../model/storySearchSources';
import {
  chevronClass,
  rowClass,
  selectionClass,
} from './flowNavigatorRailStyles';

type SourceStory = BusinessStory | DomainStory | FulfillmentStory;

export type NavigatorSources = {
  set: StorySet;
  current?: SourceStory;
  sectionId?: string;
  stepRef?: string;
  open: (id: string, sectionId?: string, stepRef?: string) => boolean;
  favoriteStep?: (id: string) => string | undefined;
};

export function FlowNavigatorSections({
  story,
  sources,
}: {
  story: SourceStory;
  sources: NavigatorSources;
}) {
  const business = story.type === 'business_story';
  const items = business ? businessSections(story) : story.steps;
  const activeKey = business
    ? (sources.sectionId ?? story.scenes[0]?.sectionId)
    : sources.stepRef;
  const selected = sources.current?.id === story.id;
  return (
    <ol
      aria-label={business ? '故事分幕' : '故事步骤'}
      className="ms-4 grid min-w-0 grid-cols-[minmax(0,1fr)] gap-0.5 border-s border-border ps-1.5"
    >
      {items.map((item, index) => {
        const section = 'sectionId' in item;
        const key = section
          ? item.sectionId
          : canonicalStepRef(story.id, item.id);
        const title = section ? item.title : item.activity;
        const active = selected && key === activeKey;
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
              onClick={() =>
                section
                  ? sources.open(story.id, key)
                  : sources.open(story.id, undefined, key)
              }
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

export type SourceControls = {
  sources: NavigatorSources;
  expandAll: boolean;
  currentExpanded: boolean;
  onToggleCurrent: () => void;
};

export function SourceRow({
  story,
  controls: { sources, expandAll, currentExpanded, onToggleCurrent },
  projection,
  projectionSelected,
  acts,
}: {
  story: SourceStory;
  controls: SourceControls;
  projection?: ReactNode;
  projectionSelected?: boolean;
  acts?: ReactNode;
}) {
  const sectionListId = useId();
  const selected = sources.current?.id === story.id;
  const expanded =
    selected || acts ? currentExpanded : expandAll && !projectionSelected;
  const current =
    selected &&
    (!expanded || (story.type !== 'business_story' && !sources.stepRef));
  return (
    <>
      <div className="flex min-w-0 items-center">
        <button
          type="button"
          className={cn(
            rowClass,
            'flex min-h-9 flex-1 items-center gap-2 border border-transparent text-[13px]',
            selected && 'font-semibold',
            (current || acts) && selectionClass,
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
        {projection}
      </div>
      <DisclosureContent id={sectionListId} open={expanded} unmount>
        {acts ?? <FlowNavigatorSections story={story} sources={sources} />}
      </DisclosureContent>
    </>
  );
}

export function FlowNavigatorSourceRows({
  stories,
  controls,
  activeJourney,
  acts,
}: {
  stories: readonly SourceStory[];
  controls: SourceControls;
  activeJourney?: string;
  acts?: ReactNode;
}) {
  if (!stories.length) return null;
  return (
    <ul>
      {stories.map((story) => (
        <li key={story.id}>
          <SourceRow
            story={story}
            controls={controls}
            acts={story.id === activeJourney ? acts : undefined}
          />
        </li>
      ))}
    </ul>
  );
}
