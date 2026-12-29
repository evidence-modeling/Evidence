import { useId, useState } from 'react';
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
import type { FlowNavigatorDisclosure } from './FlowNavigatorStoryTree';

export type NavigatorSources = {
  set: StorySet;
  current?: BusinessStory | DomainStory | FulfillmentStory;
  sectionId?: string;
  stepRef?: string;
  open: (id: string, sectionId?: string, stepRef?: string) => boolean;
};

export function FlowNavigatorSections({
  story,
  sources,
}: {
  story: BusinessStory | DomainStory | FulfillmentStory;
  sources: NavigatorSources;
}) {
  const business = story.type === 'business_story';
  const items = business
    ? businessSections(story)
    : story.steps.map((step) => ({
        sectionId: canonicalStepRef(story.id, step.id),
        title: step.activity,
      }));
  const selected = sources.current?.id === story.id;
  const activeSection = selected
    ? business
      ? (sources.sectionId ?? items[0]?.sectionId)
      : sources.stepRef
    : undefined;
  return (
    <ol
      aria-label={business ? '故事分幕' : '故事步骤'}
      className="ms-4 grid min-w-0 grid-cols-[minmax(0,1fr)] gap-0.5 border-s border-border ps-1.5"
    >
      {items.map(({ sectionId, title }, index) => {
        const active = sectionId === activeSection;
        const number = String(index + 1).padStart(2, '0');
        return (
          <li key={sectionId}>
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
                business
                  ? sources.open(story.id, sectionId)
                  : sources.open(story.id, undefined, sectionId)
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

function BusinessRow({
  story,
  sources,
  disclosure,
}: {
  story: BusinessStory;
  sources: NavigatorSources;
  disclosure?: FlowNavigatorDisclosure;
}) {
  const sectionListId = useId();
  const selected = sources.current?.id === story.id;
  const [toggle, setToggle] = useState<{
    disclosure?: FlowNavigatorDisclosure;
    open: boolean;
    sectionId?: string;
  }>();
  const expanded =
    selected &&
    toggle &&
    toggle.disclosure === disclosure &&
    toggle.sectionId === sources.sectionId
      ? toggle.open
      : (disclosure?.expanded ?? selected);
  return (
    <li>
      <button
        type="button"
        className={cn(
          rowClass,
          'flex min-h-9 items-center gap-2 text-[13px]',
          selected && 'font-semibold',
        )}
        title={story.title}
        aria-expanded={expanded}
        aria-controls={sectionListId}
        onClick={() => {
          if (selected)
            setToggle({
              disclosure,
              sectionId: sources.sectionId,
              open: !expanded,
            });
          else if (sources.open(story.id))
            setToggle({ disclosure, open: true });
        }}
      >
        <ChevronRight
          className={cn(chevronClass, expanded && 'rotate-90')}
          aria-hidden="true"
        />
        <span className="min-w-0 truncate">{story.title}</span>
      </button>
      <DisclosureContent id={sectionListId} open={expanded}>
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
  disclosure,
}: {
  sources: NavigatorSources;
  business: readonly BusinessStory[];
  domains: readonly DomainStory[];
  fulfillments: readonly FulfillmentStory[];
  engineering: boolean;
  disclosure?: FlowNavigatorDisclosure;
}) {
  const systems = (
    heading: string,
    stories: readonly (DomainStory | FulfillmentStory)[],
  ) =>
    stories.length > 0 && (
      <section aria-label={heading}>
        <h3 className={headingClass}>{heading}</h3>
        <ul>
          {stories.map(({ id, title }) => {
            const selected = sources.current?.id === id;
            return (
              <li key={id}>
                <button
                  type="button"
                  className={cn(
                    rowClass,
                    'block min-h-8 truncate border border-transparent',
                    selected && selectionClass,
                  )}
                  title={title}
                  aria-current={selected ? 'page' : undefined}
                  onClick={() => sources.open(id)}
                >
                  {title}
                </button>
              </li>
            );
          })}
        </ul>
      </section>
    );
  return (
    <>
      {business.length > 0 && (
        <section aria-label="业务故事导航">
          {engineering && <h3 className={headingClass}>业务故事</h3>}
          <ul>
            {business.map((story) => (
              <BusinessRow
                key={story.id}
                story={story}
                sources={sources}
                disclosure={disclosure}
              />
            ))}
          </ul>
        </section>
      )}
      {systems('领域故事', domains)}
      {systems('履约故事', fulfillments)}
    </>
  );
}
