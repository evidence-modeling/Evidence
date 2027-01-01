import type { Ref } from 'react';
import {
  Badge,
  Button,
  cn,
  FLOW_SECTION_LABELS,
} from '@evidence/desktop-ui-kit';
import type { GlossaryOccurrence } from '@evidence/model-core';
import type { StoryOccurrence } from './glossaryProjection';

export const occurrenceKey = ({
  flowId,
  stepKey,
  entityId,
  attribute,
  reason,
}: GlossaryOccurrence) =>
  JSON.stringify([flowId, stepKey, entityId, attribute, reason]);

export const sameStoryStep = (a: GlossaryOccurrence, b: GlossaryOccurrence) =>
  a.flowId === b.flowId && a.stepKey === b.stepKey && a.entityId === b.entityId;

export function occurrenceTitle(occurrence: StoryOccurrence): string {
  const { query } = occurrence;
  return [
    occurrence.preview
      ? FLOW_SECTION_LABELS.structural
      : occurrence.read && !query && !occurrence.composed
        ? undefined
        : FLOW_SECTION_LABELS.stories,
    occurrence.flowTitle,
    occurrence.actTitle,
    occurrence.instanceLabel,
    occurrence.prerequisiteAlias &&
    occurrence.prerequisiteAlias !== occurrence.instanceLabel
      ? occurrence.prerequisiteAlias
      : undefined,
    occurrence.ordinal === undefined
      ? '关联步骤'
      : [`第 ${occurrence.ordinal} 步`, occurrence.entityLabel]
          .filter(Boolean)
          .join(' '),
    query
      ? query.operation === 'list'
        ? '读操作（列表）'
        : '读操作（详情）'
      : occurrence.read
        ? '读操作'
        : undefined,
    query?.activity,
    occurrence.preview ? '仅预览' : undefined,
  ]
    .filter(Boolean)
    .join(' · ');
}

export function storyOccurrenceCount(
  occurrences: readonly GlossaryOccurrence[],
): number {
  const steps = new Set<string>();
  for (const occurrence of occurrences) {
    if (!occurrence.composed && !occurrence.preview) {
      steps.add(
        JSON.stringify([
          occurrence.storyId ?? occurrence.flowId,
          occurrence.stepKey,
        ]),
      );
    }
  }
  return steps.size;
}

const occurrenceReasons = {
  receipt: '该步凭证',
  actor: '参与角色 · 共同出现',
  responsible: '责任角色 · 共同出现',
  context: '所属业务边界 · 共同出现',
  basedOn: '先决依据 · 共同出现',
};

export interface GlossaryStoryActions {
  onViewStory?: (occurrence: GlossaryOccurrence) => void;
  canViewContract?: (occurrence: GlossaryOccurrence) => boolean;
  onViewContract?: (occurrence: GlossaryOccurrence) => void;
  canDebug?: (occurrence: GlossaryOccurrence) => boolean;
  onChainDebug?: (occurrence: GlossaryOccurrence) => void;
}

const sampleSources = {
  authored: '故事声明',
  assertion: '故事断言',
  preview: '仅预览',
};

function StoryCard({
  occurrence,
  selected,
  onViewStory,
  canViewContract,
  onViewContract,
  canDebug,
  onChainDebug,
}: GlossaryStoryActions & {
  occurrence: GlossaryOccurrence;
  selected: boolean;
}) {
  const title = occurrenceTitle(occurrence);
  const action = occurrence.read ? '查看权限' : '查看故事';
  const bound = canViewContract?.(occurrence);
  const viewStory = !occurrence.read || bound ? onViewStory : undefined;
  const viewContract = bound ? onViewContract : undefined;
  const debug =
    onChainDebug &&
    !occurrence.preview &&
    !occurrence.read &&
    canDebug?.(occurrence)
      ? onChainDebug
      : undefined;
  const key = occurrenceKey(occurrence);
  const reason = occurrence.reason && occurrenceReasons[occurrence.reason];
  const sample = occurrence.sample && JSON.stringify(occurrence.sample.value);
  return (
    <li
      className={cn(
        'flex min-w-0 flex-col gap-1.5 rounded-md border border-border p-2.5',
        selected && 'border-primary bg-accent/40',
      )}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <h4 className="min-w-0 wrap-anywhere text-control font-medium text-foreground">
          {title}
        </h4>
        {selected ? <Badge variant="info">当前来源</Badge> : null}
      </div>
      {reason ? (
        <p className="text-control-xs text-muted-foreground">{reason}</p>
      ) : null}
      {occurrence.sample && sample !== undefined ? (
        <dl className="flex min-w-0 flex-wrap items-baseline gap-2">
          <dt className="text-muted-foreground">
            {sampleSources[occurrence.sample.source]}
          </dt>
          <dd className="min-w-0 font-mono whitespace-pre-wrap wrap-anywhere tabular-nums">
            {sample}
          </dd>
        </dl>
      ) : null}
      {viewStory || viewContract || debug ? (
        <div className="flex min-w-0 flex-wrap gap-1.5">
          {viewStory ? (
            <Button
              type="button"
              size="xs"
              aria-label={`${action} · ${title}`}
              data-glossary-focus={`story:${key}`}
              onClick={() => viewStory(occurrence)}
            >
              {action}
            </Button>
          ) : null}
          {viewContract ? (
            <Button
              type="button"
              size="xs"
              aria-label={`查看契约 · ${title}`}
              data-glossary-focus={`contract:${key}`}
              onClick={() => viewContract(occurrence)}
            >
              查看契约
            </Button>
          ) : null}
          {debug ? (
            <Button
              type="button"
              size="xs"
              aria-label={`链式联调 · ${title}`}
              data-glossary-focus={`debug:${key}`}
              onClick={() => debug(occurrence)}
            >
              链式联调
            </Button>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

export function GlossaryStories({
  occurrences,
  title,
  active,
  headingRef,
  ...actions
}: GlossaryStoryActions & {
  occurrences: readonly GlossaryOccurrence[];
  title: string;
  active?: GlossaryOccurrence;
  headingRef: Ref<HTMLHeadingElement>;
}) {
  const stories: GlossaryOccurrence[] = [];
  const previews: GlossaryOccurrence[] = [];
  for (const occurrence of occurrences)
    (occurrence.preview ? previews : stories).push(occurrence);
  const cards = (entries: readonly GlossaryOccurrence[]) => (
    <ul role="list" className="flex min-w-0 flex-col gap-2">
      {entries.map((entry) => (
        <StoryCard
          key={occurrenceKey(entry)}
          occurrence={entry}
          selected={Boolean(
            active &&
              sameStoryStep(active, entry) &&
              (!active.attribute || active.attribute === entry.attribute),
          )}
          {...actions}
        />
      ))}
    </ul>
  );
  return (
    <section className="flex min-w-0 flex-col gap-2 border-t border-border pt-3">
      <h3
        ref={headingRef}
        tabIndex={-1}
        className="text-control-md font-semibold text-foreground tabular-nums focus-visible:outline-ring"
      >
        {title}
      </h3>
      {stories.length ? cards(stories) : null}
      {previews.length ? (
        <div className="flex flex-col gap-1.5">
          {stories.length ? (
            <p className="text-control font-medium text-foreground">结构预览</p>
          ) : null}
          {cards(previews)}
        </div>
      ) : null}
    </section>
  );
}
