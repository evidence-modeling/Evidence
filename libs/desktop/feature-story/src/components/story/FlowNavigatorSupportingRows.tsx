import { ChevronRight, FileSearch } from 'lucide-react';
import { cn, DisclosureContent } from '@evidence/desktop-ui-kit';
import type { AggregateStory } from '@evidence/schema';
import type { ReactNode, Ref } from 'react';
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

export function FlowNavigatorMaterials({
  engineering,
  available,
  materialsRef,
  children,
}: {
  engineering: boolean;
  available: boolean;
  materialsRef: Ref<HTMLDetailsElement>;
  children: ReactNode;
}) {
  if (engineering) return children;
  if (!available) return null;
  return (
    <details
      ref={materialsRef}
      className="group/materials mt-2 border-t border-border pt-1"
    >
      <summary
        className={cn(
          rowClass,
          'flex min-h-8 cursor-pointer list-none items-center gap-2 text-muted-foreground [&::-webkit-details-marker]:hidden',
        )}
      >
        <ChevronRight
          className={cn(chevronClass, 'group-open/materials:rotate-90')}
          aria-hidden="true"
        />
        查看全部资料
      </summary>
      <div className="mt-1 grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2">
        {children}
      </div>
    </details>
  );
}

export function FlowNavigatorSupportingRows({
  engineering,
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
  engineering: boolean;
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
  const title = engineering ? '支撑域' : '相关业务资料';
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
                  ((!engineering || disclosure?.expanded !== false) &&
                    activeDomainRef === id))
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

export function FlowNavigatorReadRows({
  visibleReads,
  activeReadStoryId,
  onOpenReadStory,
  renderReadTools,
  filtered,
}: {
  visibleReads: readonly { id: string; title: string }[];
  activeReadStoryId?: string;
  onOpenReadStory?: (id: string) => void;
  renderReadTools?: (id: string, title: string) => ReactNode;
  filtered: boolean;
}) {
  if (!visibleReads.length) return null;
  return (
    <section data-no-motion={filtered || undefined} aria-label="查阅故事">
      <h3 className={headingClass}>查阅故事</h3>
      {visibleReads.map(({ id, title }) => (
        <div key={id} className="flex min-w-0 items-center">
          <button
            type="button"
            className={cn(
              rowClass,
              'flex flex-1 items-center gap-2 aria-pressed:bg-accent',
            )}
            title={title}
            aria-pressed={activeReadStoryId === id}
            onClick={() => onOpenReadStory?.(id)}
          >
            <FileSearch
              aria-hidden="true"
              className="size-3.5 shrink-0 text-muted-foreground"
            />
            <span className="min-w-0 truncate">{title}</span>
          </button>
          {renderReadTools?.(id, title)}
        </div>
      ))}
    </section>
  );
}
