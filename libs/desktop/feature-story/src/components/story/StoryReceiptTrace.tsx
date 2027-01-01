import { ChevronDown, CornerUpLeft, Waypoints } from 'lucide-react';
import {
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@evidence/desktop-ui-kit';
import {
  describeStoryExpectation,
  type StoryReceiptTraceDirection,
  type StoryReceiptTraceEntry,
  type StoryScene,
} from '@evidence/model-core';
import { ReceiptSourceLabel } from './ValueProvenancePopover';

const directions = [
  { key: 'upstream', title: '上游依据' },
  { key: 'downstream', title: '下游引用' },
] as const;

function TraceEntryLabel({
  entry,
  stepLabel,
}: {
  entry: Pick<StoryReceiptTraceEntry, 'scene' | 'source'>;
  stepLabel: (scene: StoryScene) => string;
}) {
  return (
    <>
      {entry.scene && <span>{stepLabel(entry.scene)} · </span>}
      <ReceiptSourceLabel source={entry.source} />
    </>
  );
}

export function StoryReceiptTrace({
  scene,
  scope,
  structural,
  open,
  onOpenChange,
  links,
  stepLabel,
  onFollow,
  onReturn,
}: {
  scene: StoryScene;
  scope: string;
  structural: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  links: (
    direction: StoryReceiptTraceDirection,
  ) => readonly StoryReceiptTraceEntry[];
  stepLabel: (scene: StoryScene) => string;
  onFollow: (key: string) => void;
  onReturn?: () => void;
}) {
  const { unavailableSourceCount } = scene.documentCard;
  const gaps = scene.gapSlots ?? [];
  const outstandingControl =
    scene.expectation?.isControlGap &&
    !gaps.some(({ category }) => category === 'modeling')
      ? describeStoryExpectation(scene.expectation)
      : undefined;
  const entriesByDirection = open &&
    !structural && {
      upstream: links('upstream'),
      downstream: links('downstream'),
    };
  const hasGaps =
    !!unavailableSourceCount || gaps.length > 0 || !!outstandingControl;
  return (
    <Collapsible
      open={open}
      onOpenChange={onOpenChange}
      className="border-b border-border"
    >
      <div className="flex flex-wrap items-center justify-between gap-1 px-2.5 py-1">
        <CollapsibleTrigger asChild>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            className="group touch-target text-primary"
            data-story-receipt-trace-toggle=""
          >
            <Waypoints aria-hidden="true" data-icon="inline-start" />
            业务追溯
            <ChevronDown
              aria-hidden="true"
              data-icon="inline-end"
              className="group-data-[state=open]:rotate-180"
            />
          </Button>
        </CollapsibleTrigger>
        {onReturn && (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            className="touch-target"
            data-story-receipt-trace-return=""
            onClick={onReturn}
          >
            <CornerUpLeft aria-hidden="true" data-icon="inline-start" />
            返回原单据
          </Button>
        )}
      </div>
      <CollapsibleContent className="space-y-3 border-t border-dashed border-border px-3.5 py-3 text-xs">
        {open && (
          <>
            <p className="text-muted-foreground wrap-anywhere">
              追溯范围 · {scope}
            </p>
            {structural && (
              <p className="text-muted-foreground">模型结构预览</p>
            )}
            {entriesByDirection && (
              <div className="grid gap-3 empty:hidden">
                {!entriesByDirection.upstream.length &&
                  !entriesByDirection.downstream.length &&
                  !hasGaps &&
                  !scene.expectation && (
                    <p className="text-muted-foreground">
                      当前范围内没有关联单据。
                    </p>
                  )}
                {directions.map(({ key, title }) => {
                  const entries = entriesByDirection[key];
                  const expectation =
                    key === 'downstream' && !scene.expectation?.isControlGap
                      ? scene.expectation
                      : undefined;
                  if (!entries.length && !expectation) return null;
                  return (
                    <section
                      key={key}
                      aria-label={title}
                      data-story-receipt-trace-direction={key}
                    >
                      <h5 className="font-semibold text-foreground">{title}</h5>
                      {entries.length ? (
                        <ul className="mt-1 grid gap-1.5">
                          {entries.map((entry) => (
                            <li
                              key={entry.key}
                              data-story-receipt-trace-relation={
                                entry.via.length ? 'indirect' : 'direct'
                              }
                              className="rounded-md border border-border p-2 wrap-anywhere"
                            >
                              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                                <span className="font-medium text-muted-foreground">
                                  {entry.via.length ? '间接' : '直接'}
                                </span>
                                {entry.scene ? (
                                  <Button
                                    type="button"
                                    size="xs"
                                    variant="ghost"
                                    className="touch-target h-auto min-w-0 justify-start px-1 text-start whitespace-normal text-primary"
                                    data-story-receipt-trace-step={entry.key}
                                    onClick={() => onFollow(entry.key)}
                                  >
                                    <span>
                                      <TraceEntryLabel
                                        entry={entry}
                                        stepLabel={stepLabel}
                                      />
                                    </span>
                                  </Button>
                                ) : (
                                  <span>
                                    <TraceEntryLabel
                                      entry={entry}
                                      stepLabel={stepLabel}
                                    />
                                  </span>
                                )}
                                {entry.source.highlight && (
                                  <span className="text-muted-foreground tabular-nums">
                                    {entry.source.highlight.label} ·{' '}
                                    {entry.source.highlight.value}
                                  </span>
                                )}
                              </div>
                              {entry.via.length > 0 && (
                                <p className="mt-1 text-muted-foreground">
                                  经由{' '}
                                  {entry.via.map((hop, index) => (
                                    <span key={hop.key}>
                                      {index > 0 && ' → '}
                                      <TraceEntryLabel
                                        entry={hop}
                                        stepLabel={stepLabel}
                                      />
                                    </span>
                                  ))}
                                </p>
                              )}
                            </li>
                          ))}
                        </ul>
                      ) : (
                        expectation && (
                          <p className="mt-1 text-muted-foreground">
                            模型约定 · {describeStoryExpectation(expectation)}
                          </p>
                        )
                      )}
                    </section>
                  );
                })}
              </div>
            )}
            {hasGaps && (
              <section aria-label="已知缺口" data-story-receipt-trace-gaps="">
                <h5 className="font-semibold text-foreground">已知缺口</h5>
                <ul className="mt-1 list-disc space-y-1 ps-4 text-muted-foreground">
                  {!!unavailableSourceCount && (
                    <li>
                      {unavailableSourceCount}{' '}
                      条已登记的上游依据缺少可查阅的凭证。
                    </li>
                  )}
                  {outstandingControl && <li>{outstandingControl}</li>}
                  {gaps.map(({ slotId, label }) => (
                    <li key={slotId}>{label}</li>
                  ))}
                </ul>
              </section>
            )}
          </>
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}
