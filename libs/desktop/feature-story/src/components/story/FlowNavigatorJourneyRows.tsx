import { ChevronRight, ListTree, Route } from 'lucide-react';
import {
  Button,
  cn,
  DisclosureContent,
  FLOW_SECTION_LABELS,
} from '@evidence/desktop-ui-kit';
import { storyActKeyOf, type FlowScenarioTrace } from '@evidence/model-core';
import type { ReactNode } from 'react';
import {
  rowClass,
  chevronClass,
  selectionClass,
  headingClass,
} from './flowNavigatorRailStyles';
import type { FlowNavigatorDisclosure } from './FlowNavigatorStoryTree';

export function FlowNavigatorJourneyActs({
  trace,
  storyTitles,
  activeActKey,
  activeSteps,
  onOpenAct,
}: {
  trace: FlowScenarioTrace;
  storyTitles: ReadonlyMap<string, string>;
  activeActKey?: string;
  activeSteps?: ReactNode;
  onOpenAct: (stepKey: string) => void;
}) {
  const acts = new Map<string, (typeof trace.steps)[number][]>();
  for (const step of trace.steps) {
    const actKey = storyActKeyOf(step);
    const steps = acts.get(actKey) ?? [];
    steps.push(step);
    acts.set(actKey, steps);
  }
  return (
    <ol aria-label="旅程分幕" className="mt-1 grid gap-0.5">
      {[...acts].map(([actKey, steps], index) => {
        const first = steps[0]!;
        const title = storyTitles.get(first.storyId) ?? first.storyId;
        const alias = first.prerequisiteAlias;
        return (
          <li key={actKey} className="min-w-0">
            <button
              type="button"
              aria-current={activeActKey === actKey ? 'true' : undefined}
              title={[title, alias, first.instanceLabel]
                .filter(Boolean)
                .join(' · ')}
              onClick={() => onOpenAct(first.ref)}
              className={cn(
                rowClass,
                'flex min-h-6 items-start gap-1 border border-transparent',
                activeActKey === actKey && 'bg-accent/60',
              )}
            >
              <span className="shrink-0 tabular-nums text-muted-foreground">
                {index + 1}.
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate">{title}</span>
                {(alias || first.instanceLabel) && (
                  <span className="block truncate text-[10px] text-muted-foreground">
                    {[alias, first.instanceLabel].filter(Boolean).join(' · ')}
                  </span>
                )}
              </span>
              <span
                className="shrink-0 tabular-nums text-muted-foreground"
                aria-label={steps.length + ' 步'}
              >
                {steps.length}
              </span>
            </button>
            {activeActKey === actKey && activeSteps}
          </li>
        );
      })}
    </ol>
  );
}

export function FlowNavigatorJourneyRows({
  journeys: visibleJourneys,
  selectedStoryId,
  onSelectFlow,
  disclosure,
  journeyOverrides,
  setJourneyOpen,
  filtered,
  renderActs,
}: {
  selectedStoryId: string | null;
  onSelectFlow: (flowId: string) => void;
  journeys: readonly FlowScenarioTrace[];
  disclosure?: FlowNavigatorDisclosure;
  journeyOverrides: ReadonlyMap<string, boolean>;
  setJourneyOpen: (flowId: string, open: boolean) => void;
  filtered: boolean;
  renderActs: (trace: FlowScenarioTrace) => ReactNode;
}) {
  if (!visibleJourneys.length) return null;
  return (
    <section
      data-no-motion={filtered || undefined}
      aria-label={FLOW_SECTION_LABELS.journeys}
      className="mb-2"
    >
      <h3 className={cn(headingClass, 'flex items-center gap-2')}>
        <ListTree aria-hidden="true" className="size-3" />
        <span className="flex-1">{FLOW_SECTION_LABELS.journeys}</span>
        <span className="tabular-nums">{visibleJourneys.length}</span>
      </h3>
      {visibleJourneys.map((trace) => {
        const selected = selectedStoryId === trace.flowId;
        const actCount = new Set(trace.steps.map(storyActKeyOf)).size;
        const open =
          journeyOverrides.get(trace.flowId) ??
          disclosure?.expanded ??
          selected;
        return (
          <div key={trace.flowId} className="mb-1 last:mb-0">
            <div className="flex min-w-0 items-start gap-0.5">
              <button
                type="button"
                title={trace.flowTitle}
                className={cn(
                  rowClass,
                  'flex min-h-9 items-center gap-2 border border-transparent text-[13px] tabular-nums',
                  selected && selectionClass,
                )}
                aria-pressed={selected}
                onClick={() => {
                  setJourneyOpen(trace.flowId, true);
                  onSelectFlow(trace.flowId);
                }}
              >
                <Route
                  aria-hidden="true"
                  className="size-3.5 shrink-0 text-muted-foreground"
                />
                <span className="min-w-0 flex-1 truncate">
                  {trace.flowTitle}
                </span>
                <span className="shrink-0 rounded bg-muted px-1 text-[10px] text-muted-foreground">
                  {actCount} 幕
                </span>
              </button>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={
                  trace.flowTitle + (open ? ' · 收起分幕' : ' · 展开分幕')
                }
                aria-expanded={open}
                onClick={() => setJourneyOpen(trace.flowId, !open)}
              >
                <ChevronRight
                  aria-hidden="true"
                  className={cn(chevronClass, open && 'rotate-90')}
                />
              </Button>
            </div>
            <DisclosureContent open={open} instant={filtered}>
              {renderActs(trace)}
            </DisclosureContent>
          </div>
        );
      })}
    </section>
  );
}
