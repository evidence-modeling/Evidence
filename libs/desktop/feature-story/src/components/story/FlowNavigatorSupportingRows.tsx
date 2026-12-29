import { ChevronRight } from 'lucide-react';
import { cn, DisclosureContent } from '@evidence/desktop-ui-kit';
import type { AggregateStory } from '@evidence/schema';
import type { SupportingService } from '../../model/supportingStorySources';
import type { FlowNavigatorDisclosure } from './FlowNavigatorStoryTree';
import {
  rowClass,
  chevronClass,
  headingClass,
} from './flowNavigatorRailStyles';

type FlowNavigatorSupportingDomain = {
  id: string;
  label: string;
  stories: readonly AggregateStory[];
};

export function FlowNavigatorSupportingRows({
  supportingDomains,
  visibleServices,
  activeDomainRef,
  activeDomainStoryId,
  onOpenDomain,
  onOpenSupportingCredential,
  disclosure,
  contextOverrides,
  onContextToggle,
  reopened,
  onReopen,
  filtered,
}: {
  supportingDomains: readonly FlowNavigatorSupportingDomain[];
  visibleServices: readonly SupportingService[];
  activeDomainRef?: string;
  activeDomainStoryId?: string;
  onOpenDomain?: (contextRef: string, domainStoryId?: string) => void;
  onOpenSupportingCredential?: (
    serviceId: string,
    credentialId: string,
  ) => void;
  disclosure?: FlowNavigatorDisclosure;
  contextOverrides: ReadonlyMap<string, boolean>;
  onContextToggle: (id: string, expanded: boolean) => void;
  reopened?: string;
  onReopen: (id: string) => void;
  filtered: boolean;
}) {
  if ((!onOpenDomain || !supportingDomains.length) && !visibleServices.length)
    return null;
  const title = '支撑域';
  return (
    <section data-no-motion={filtered || undefined} aria-label={title}>
      <h3 className={headingClass}>{title}</h3>
      {onOpenDomain &&
        supportingDomains.map(({ id, label, stories }) => (
          <div key={id}>
            <button
              type="button"
              className={cn(rowClass, 'block truncate aria-pressed:bg-accent')}
              title={label}
              aria-pressed={activeDomainRef === id}
              onClick={() => {
                onReopen(id);
                onOpenDomain(id);
              }}
            >
              {label}
            </button>
            <DisclosureContent
              instant={filtered}
              open={
                stories.length > 0 &&
                (reopened === id ||
                  disclosure?.expanded === true ||
                  (disclosure?.expanded !== false && activeDomainRef === id))
              }
            >
              <div className="ms-2 border-s border-border ps-1">
                {stories.map((story) => (
                  <button
                    key={story.id}
                    type="button"
                    className={cn(
                      rowClass,
                      'block truncate aria-pressed:bg-accent',
                    )}
                    title={story.title}
                    aria-pressed={activeDomainStoryId === story.id}
                    onClick={() => onOpenDomain(id, story.id)}
                  >
                    {story.title}
                  </button>
                ))}
              </div>
            </DisclosureContent>
          </div>
        ))}
      {visibleServices.map(({ id, label, credentials }) => {
        const open = contextOverrides.get(id) ?? disclosure?.expanded === true;
        return (
          <div key={id}>
            <button
              type="button"
              className={cn(rowClass, 'flex items-center gap-2')}
              aria-expanded={open}
              onClick={() => onContextToggle(id, !open)}
            >
              <ChevronRight
                aria-hidden="true"
                className={cn(chevronClass, open && 'rotate-90')}
              />
              <span className="min-w-0 truncate" title={label}>
                {label}
              </span>
            </button>
            <DisclosureContent open={open} instant={filtered}>
              <div className="ms-2 border-s border-border ps-1">
                {credentials.map((credential) => (
                  <button
                    key={credential.id}
                    type="button"
                    className={cn(rowClass, 'block truncate')}
                    title={credential.label}
                    aria-haspopup="dialog"
                    onClick={() =>
                      onOpenSupportingCredential?.(id, credential.id)
                    }
                  >
                    {credential.label}
                  </button>
                ))}
              </div>
            </DisclosureContent>
          </div>
        );
      })}
    </section>
  );
}
