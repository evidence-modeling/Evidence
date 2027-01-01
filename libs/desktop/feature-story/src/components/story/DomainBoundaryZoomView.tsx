import type { ChainStepOpenIntent } from '@evidence/desktop-contracts/chainDebug';
import type {
  DeliveryReviewRoute,
  LiveDeliveryPreview,
} from '@evidence/desktop-contracts/delivery';
import { StepEngineeringXRay } from './StepEngineeringXRay';
import { StorySourceList, type LifecycleSource } from './StorySourceList';
import type { BoundaryIndependence, DomainGraph } from '@evidence/model-core';
import type { ResourceProgram, ResourceOperation } from '@evidence/schema';
import { canonicalStepRef } from '@evidence/schema';
import {
  Badge,
  Button,
  Card,
  cn,
  CATEGORY_TOKENS,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@evidence/desktop-ui-kit';
import { ArrowLeft, ArrowRight, ShieldCheck } from 'lucide-react';
import { useLayoutEffect, useRef } from 'react';

const operations = {
  create: { label: '创建', method: 'POST' },
  read: { label: '读取', method: 'GET', responseShape: 'item' },
  list: { label: '读取集合', method: 'GET', responseShape: 'collection' },
  update: { label: '更新', method: 'PATCH' },
  replace: { label: '替换', method: 'PUT' },
  delete: { label: '删除', method: 'DELETE' },
} satisfies Record<
  ResourceOperation['operation'],
  {
    label: string;
    method: DeliveryReviewRoute['method'];
    responseShape?: DeliveryReviewRoute['responseShape'];
  }
>;

export function DomainBoundaryZoomView({
  title,
  contextRef,
  parentTitle,
  boundary,
  stories,
  activeStoryId,
  activeRef,
  label,
  onBack,
  onSelectStory,
  onSelectStep,
  engineering,
  graph,
  routes,
  resolveChainDebug,
  onOpenChainDebug,
  revision,
  exportedRoutes,
  onOpenRelated,
  onGoBack,
  onGoForward,
  sources,
  onOpenSource,
}: {
  title: string;
  contextRef: string;
  parentTitle?: string;
  boundary: BoundaryIndependence;
  stories: readonly ResourceProgram[];
  activeStoryId?: string;
  activeRef?: string;
  label: (ref: string) => string;
  onBack: () => void;
  onSelectStory: (story: ResourceProgram) => void;
  onSelectStep: (story: ResourceProgram, step: ResourceOperation) => void;
  engineering: boolean;
  graph: DomainGraph;
  routes?: LiveDeliveryPreview['candidateRoutes'];
  resolveChainDebug?: (
    flowId: string,
    intent: ChainStepOpenIntent,
  ) => { intent: ChainStepOpenIntent } | undefined;
  onOpenChainDebug?: (flowId: string, intent: ChainStepOpenIntent) => void;
  revision?: number;
  exportedRoutes?: LiveDeliveryPreview['reviewRoutes'];
  onOpenRelated: (contextRef: string) => void;
  onGoBack?: () => void;
  onGoForward?: () => void;
  sources: readonly LifecycleSource[];
  onOpenSource: (source: LifecycleSource) => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, [contextRef]);
  const story = stories.find(({ id }) => id === activeStoryId) ?? stories[0];
  const renderEngineering = (
    story: ResourceProgram,
    step: ResourceOperation,
    sequence: number,
  ) => {
    const operation = operations[step.operation];
    const matchesOperation = (route: DeliveryReviewRoute) =>
      route.entityRef === step.entityRef &&
      route.method === operation.method &&
      (!('responseShape' in operation) ||
        route.responseShape === operation.responseShape);
    const matchingRoutes =
      routes?.filter(
        (route) =>
          matchesOperation(route) &&
          route.activatedByStories.includes(story.id),
      ) ?? [];
    const stepRef = canonicalStepRef(story.id, step.id);
    const exactRoutes = matchingRoutes.filter(({ examples }) =>
      examples.some(
        ({ flowId, occurrenceId }) =>
          flowId === story.id && occurrenceId === stepRef,
      ),
    );
    const route =
      matchingRoutes.length === 1
        ? matchingRoutes[0]
        : exactRoutes.length === 1
          ? exactRoutes[0]
          : undefined;
    return (
      <StepEngineeringXRay
        scene={{
          storyId: story.id,
          stepId: step.id,
          stepIndex: sequence,
          activity: { workObject: { entityId: step.entityRef } },
        }}
        graph={graph}
        revision={revision}
        operation={step.operation}
        readOnly
        binding={
          route && {
            route,
            selectedForExport: !!exportedRoutes?.some(
              (exported) =>
                exported.id === route.id && matchesOperation(exported),
            ),
          }
        }
        resolveDebug={
          resolveChainDebug &&
          ((intent) => resolveChainDebug(story.id, intent)?.intent)
        }
        onOpenDebug={
          onOpenChainDebug && ((intent) => onOpenChainDebug(story.id, intent))
        }
      />
    );
  };
  return (
    <section
      aria-label="领域生命周期"
      className="h-full overflow-auto bg-surface"
    >
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-3 px-4 pt-4 pb-4 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" size="xs" variant="ghost" onClick={onBack}>
            <ArrowLeft aria-hidden="true" className="size-3.5" /> 返回故事全景
            {parentTitle && ` · ${parentTitle}`}
          </Button>
          {(onGoBack || onGoForward) && (
            <div className="ml-auto flex gap-1">
              {onGoBack && (
                <Button size="xs" variant="ghost" onClick={onGoBack}>
                  上一个边界
                </Button>
              )}
              {onGoForward && (
                <Button size="xs" variant="ghost" onClick={onGoForward}>
                  下一个边界
                </Button>
              )}
            </div>
          )}
        </div>
        <h1 ref={heading} tabIndex={-1} className="text-lg font-semibold">
          {title} · 聚合生命周期
        </h1>
        <Card className="space-y-2 border-primary/25 bg-accent/40 p-3">
          <h2 className="flex items-center gap-1.5 font-semibold">
            <ShieldCheck aria-hidden="true" className="size-4 text-primary" />{' '}
            弹性边界独立性契约
          </h2>
          <div
            className={cn(
              'grid gap-2',
              boundary.dependencies.length > 0 && 'sm:grid-cols-2',
            )}
          >
            {boundary.dependencies.length > 0 && (
              <div className="rounded border border-border bg-surface p-2">
                <h3 className="mb-1 text-xs font-semibold">上下文依赖方向</h3>
                <ul className="space-y-2">
                  {boundary.dependencies.map((edge) => (
                    <li key={edge.id} className="text-xs">
                      <p>
                        {[edge.consumerRef, edge.providerRef].map(
                          (ref, index) => (
                            <span key={ref}>
                              {index > 0 && ' → '}
                              {ref === contextRef ? (
                                label(ref)
                              ) : (
                                <Button
                                  type="button"
                                  size="xs"
                                  variant="ghost"
                                  onClick={() => onOpenRelated(ref)}
                                >
                                  {label(ref)}
                                </Button>
                              )}
                            </span>
                          ),
                        )}{' '}
                        <span className="text-muted-foreground">
                          · {edge.kind}
                        </span>
                      </p>
                      {(edge.sockets.length > 0 ||
                        edge.evidence.length > 0) && (
                        <p className="text-muted-foreground wrap-anywhere">
                          {[
                            ...new Set([...edge.sockets, ...edge.evidence]),
                          ].join('、')}
                        </p>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <div className="rounded border border-border bg-surface p-2">
              <h3 className="mb-1 text-xs font-semibold">边界隔离约束</h3>
              <p
                className={cn(
                  'text-xs text-muted-foreground',
                  boundary.writesBack && 'text-warning',
                )}
              >
                {boundary.isolation}
              </p>
              {boundary.constraints.length > 0 && (
                <h3 className="mt-2 text-xs font-semibold">本域不变量</h3>
              )}
              {boundary.constraints.map(
                ({ id, label, description, expression }) => (
                  <p key={id} className="mt-1 text-xs wrap-anywhere">
                    {label}
                    {description && ` · ${description}`}
                    {engineering && <code className="block">{expression}</code>}
                  </p>
                ),
              )}
            </div>
          </div>
        </Card>
        {sources.length > 0 && (
          <section
            aria-label="可追溯步骤"
            className="flex flex-col items-start gap-1"
          >
            <h2 className="font-semibold">可追溯步骤</h2>
            <StorySourceList sources={sources} onOpenSource={onOpenSource} />
          </section>
        )}
        {!story && (
          <p className="text-muted-foreground">此边界下还没有故事。</p>
        )}
        {story && (
          <section className="space-y-2">
            {stories.length > 1 ? (
              <Select
                value={story.id}
                onValueChange={(id) => {
                  const next = stories.find((item) => item.id === id);
                  if (next && next.id !== story.id) onSelectStory(next);
                }}
              >
                <SelectTrigger
                  aria-label="选择边界内的故事"
                  className="max-w-full"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {stories.map(({ id, title }) => (
                    <SelectItem key={id} value={id}>
                      {title}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              <h2 className="font-semibold">{story.title}</h2>
            )}
            {story.description && (
              <p className="text-muted-foreground">{story.description}</p>
            )}
            {story.steps.map((step, index) => (
              <Card
                key={canonicalStepRef(story.id, step.id)}
                data-domain-step={`${story.id}#${step.id}`}
                className={cn(
                  'gap-1 p-2',
                  activeRef === `${story.id}#${step.id}` && 'border-primary',
                )}
              >
                <button
                  type="button"
                  aria-pressed={activeRef === `${story.id}#${step.id}`}
                  onClick={() => onSelectStep(story, step)}
                  className="flex w-full flex-wrap items-center gap-1.5 rounded p-1 text-start text-xs hover:bg-accent focus-visible:outline-2 focus-visible:outline-primary"
                >
                  <span className="tabular-nums text-muted-foreground">
                    {index + 1}
                  </span>
                  <Badge
                    variant="outline"
                    style={{
                      background: CATEGORY_TOKENS.role.businessFill,
                      color: CATEGORY_TOKENS.role.text,
                    }}
                  >
                    {label(step.actingRoleRef)}
                  </Badge>
                  <span>{operations[step.operation].label}</span>
                  <ArrowRight aria-hidden="true" className="size-3" />
                  <Badge
                    variant="outline"
                    style={{
                      background: CATEGORY_TOKENS.participant.businessFill,
                      color: CATEGORY_TOKENS.participant.text,
                    }}
                  >
                    {label(step.entityRef)}
                  </Badge>
                  {step.asOf && (
                    <time
                      dateTime={step.asOf}
                      className="ml-auto text-muted-foreground"
                    >
                      {step.asOf.slice(0, 10)}
                    </time>
                  )}
                </button>
                {!!Object.keys(step.values).length && (
                  <dl className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-x-2 gap-y-0.5 px-1.5 text-xs">
                    {Object.entries(step.values).map(([name, value]) => (
                      <div key={name} className="contents">
                        <dt className="wrap-anywhere text-muted-foreground">
                          {name}
                        </dt>
                        <dd className="wrap-anywhere">
                          {typeof value === 'string'
                            ? value
                            : JSON.stringify(value)}
                        </dd>
                      </div>
                    ))}
                  </dl>
                )}
                {engineering &&
                  activeRef === story.id + '#' + step.id &&
                  renderEngineering(story, step, index + 1)}
              </Card>
            ))}
          </section>
        )}
      </div>
    </section>
  );
}
