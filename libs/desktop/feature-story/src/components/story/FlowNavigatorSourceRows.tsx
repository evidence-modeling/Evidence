import { useId } from 'react';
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
  headingClass,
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

function SourceRow({
  story,
  sources,
  expanded,
  onToggleCurrent,
}: {
  story: SourceStory;
  sources: NavigatorSources;
  expanded: boolean;
  onToggleCurrent: () => void;
}) {
  const sectionListId = useId();
  const selected = sources.current?.id === story.id;
  const current =
    selected &&
    (!expanded || (story.type !== 'business_story' && !sources.stepRef));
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
        <FlowNavigatorSections story={story} sources={sources} />
      </DisclosureContent>
    </li>
  );
}

export function FlowNavigatorSourceRows({
  sources,
  business,
  domains,
  fulfillments,
  engineering,
  expandAll,
  currentExpanded,
  onToggleCurrent,
}: {
  sources: NavigatorSources;
  business: readonly BusinessStory[];
  domains: readonly DomainStory[];
  fulfillments: readonly FulfillmentStory[];
  engineering: boolean;
  expandAll: boolean;
  currentExpanded: boolean;
  onToggleCurrent: () => void;
}) {
  const group = (
    heading: string,
    stories: readonly SourceStory[],
    label = heading,
  ) =>
    stories.length > 0 && (
      <section aria-label={label}>
        {engineering && <h3 className={headingClass}>{heading}</h3>}
        <ul>
          {stories.map((story) => (
            <SourceRow
              key={story.id}
              story={story}
              sources={sources}
              expanded={
                sources.current?.id === story.id ? currentExpanded : expandAll
              }
              onToggleCurrent={onToggleCurrent}
            />
          ))}
        </ul>
      </section>
    );
  return (
    <>
      {group('业务故事', business, '业务故事导航')}
      {group('领域故事', domains)}
      {group('履约故事', fulfillments)}
    </>
  );
}
