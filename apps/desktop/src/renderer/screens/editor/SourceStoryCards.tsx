import {
  Fragment,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Button, toast } from '@evidence/desktop-ui-kit';
import { BookOpen, Star } from 'lucide-react';
import {
  StoryDrawerBody,
  StoryDrawerFrame,
  StoryDrawerHeader,
  StoryTimeline,
  StoryOperationCard,
  StoryVerdict,
  StoryRetellingControls,
} from '@evidence/desktop-feature-story';
import {
  formatBusinessQuantity,
  formatBusinessTimestamp,
  uniqueMatch,
} from '@evidence/model-core';
import { StoryHttpCoverage } from './StoryHttpCoverage';
import { sourceTimeline } from './sourceTimeline';
import type { WorkbenchChain } from './useWorkbenchChain';
import type { WorkbenchHealth } from './useWorkbenchHealth';
import {
  digestCanonicalJson,
  expectedStoryRejectionStatus,
} from '@evidence/schema';
import { SourceOperationDetails } from './SourceOperationDetails';
import { deliverySourceRefs } from '@evidence/desktop-feature-delivery';
import type { EditorSessionState } from '../../state/useEditorSession';
import type { EditorSurfaces } from './useEditorSurfaces';
import type { WorkbenchDelivery } from './useWorkbenchDelivery';
import type { EditorModeling } from './useEditorModeling';
import {
  operationBindings,
  type SourceLine,
  type SourceStories,
} from './useSourceStories';

const operations = {
  create: '创建',
  list: '读取集合',
  read: '读取',
  update: '修改',
  replace: '替换',
  delete: '删除',
  issue: '出具',
};
const scopes = {
  public: '公开',
  own: '本人',
  authorized: '需授权',
  actor: '操作角色',
};
const dependencies = {
  'strong-etag': '版本校验',
  hal: '资源导航',
  'async-poll': '异步轮询',
  'async-result': '异步结果',
  fixture: '预置资源',
};

export function SourceStoryCards({
  sources,
  state,
  surfaces,
  hub,
  modeling,
  storyMenuItems,
  storyToolEditor,
  nextQuestion,
  sourceStepRefs,
  debug,
  health,
  onViewConcept,
  onOpenProjection,
}: {
  onViewConcept: (id: string, field?: string) => void;
  onOpenProjection: (id: string) => void;
  sources: SourceStories;
  state: EditorSessionState;
  surfaces: EditorSurfaces;
  hub: WorkbenchDelivery;
  modeling: EditorModeling;
  storyMenuItems: ReactNode;
  storyToolEditor: ReactNode;
  nextQuestion: ReactNode;
  sourceStepRefs?: ReadonlySet<string>;
  debug: WorkbenchChain;
  health: WorkbenchHealth;
}) {
  const source = sources.current!;
  const engineering = surfaces.canvasLens === 'engineering';
  const analysis = hub.currentAnalysis;
  const lines = sourceStepRefs
    ? sources.lines.filter((line) => sourceStepRefs.has(line.key))
    : sources.lines;
  const { graph, document, flows } = state;
  const { lines: allLines } = sources;
  const scenes = useMemo(
    () =>
      sourceTimeline(
        { current: source, lines: allLines },
        { document, graph, flows },
      ),
    [source, allLines, document, graph, flows],
  );
  const [expanded, setExpanded] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const active = sources.focused;
  const current = active ?? lines.find((line) => line.operation);
  const activeIndex = active ? lines.indexOf(active) : -1;
  const lineRef = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const cursor = sources.cursor;
  useLayoutEffect(() => {
    setExpanded(false);
    setCollapsed(false);
    if (active && !cursor?.fieldName) lineRef.current?.focus();
    else if (!active && cursor) heading.current?.focus();
  }, [cursor, active]);
  const fieldName = sources.field?.name;
  useLayoutEffect(() => {
    if (!fieldName || !cursor?.fieldName || cursor.fieldName !== fieldName)
      return;
    const selected = Array.from(
      scroller.current?.querySelectorAll<HTMLElement>('[data-story-field]') ??
        [],
    ).find(
      (node) =>
        node.dataset.storyField === fieldName && !node.closest('[inert]'),
    );
    (
      selected?.querySelector<HTMLElement>('button[aria-pressed]') ?? selected
    )?.focus();
  }, [cursor, fieldName]);
  function choose(line?: SourceLine) {
    setCollapsed(false);
    if (line !== active) sources.focusLine(line);
    if (!line) heading.current?.focus();
  }
  function discuss(line: SourceLine, prompt: string) {
    if (modeling.composerDraft) {
      toast.info('请先处理输入中的现有草稿，再讨论这句话。');
      return;
    }
    const result = modeling.stageComposerDraft(
      {
        focus: { kind: 'canvas' },
        readOnly: true,
        prompt: `${prompt}「${line.text}」${sources.field ? `中的「${sources.field.label}」` : ''}：`,
      },
      {
        label: line.group,
        readOnly: true,
        sentenceDiscussion: true,
        selection: { flowId: source.id, stepRef: line.operation?.ref },
      },
    );
    if (!result.accepted) toast.error(result.reason);
    else if (line !== active) sources.focusLine(line);
  }
  const refs = useMemo(
    () =>
      engineering && analysis
        ? deliverySourceRefs(analysis, state.document, source.id)
        : undefined,
    [engineering, analysis, state.document, source.id],
  );
  const bindings = useMemo(
    () => operationBindings(analysis, source, refs),
    [analysis, source, refs],
  );
  const cases = analysis?.acceptanceFlows?.find(
    (flow) => flow.id === source.id && flow.steps.length,
  );
  const samples = useMemo(
    () => new Map(cases?.steps.map((step) => [step.ref, step])),
    [cases],
  );
  function inspect(routeId?: string, ref?: string) {
    hub.setDeliveryTarget({
      requestId: ++hub.deliveryRequest.current,
      ...(ref || !routeId
        ? { storyId: source.id, stepRef: ref, routeId }
        : { routeId }),
    });
    hub.setDeliveryTab(routeId ? 'openapi' : 'bruno');
    surfaces.showDeliveryWorkspace();
  }
  const sequence = new Map<string, number>();
  for (const line of sources.lines)
    if (!sequence.has(line.sectionId))
      sequence.set(line.sectionId, sequence.size + 1);
  const verdict = useMemo(
    () =>
      digestCanonicalJson({
        source,
        steps: sources.steps.map(({ ref, step }) => ({ ref, step })),
      }),
    [source, sources.steps],
  );
  const simulated =
    'provenance' in source && source.provenance === 'simulation';

  const title =
    source.type === 'business_story'
      ? '业务故事'
      : source.type === 'domain_story'
        ? '领域故事'
        : '履约故事';
  const progress = health.storyProgress.get(source.id);
  const favoriteLabel = sources.favorite ? '取消收藏故事' : '收藏故事';
  const projection = useMemo(() => {
    if (!engineering || source.type === 'domain_story') return;
    // Presentations can share a root. Only the assembly owns the journey ID.
    const journey = source.type === 'business_story';
    if (
      journey &&
      (!source.assembly || source.assembly.status === 'NEEDS_REBIND')
    )
      return;
    const flow = uniqueMatch(
      flows.filter(({ flowId }) => flowId === source.id),
    );
    if (flow?.source !== 'authored' || !!flow.journey !== journey) return;
    return journey ? '装配旅程' : '履约投影';
  }, [engineering, flows, source]);
  const compilation = engineering
    ? debug.flowProgress.get(source.id)
    : undefined;
  function basis(
    line: SourceLine,
    op: NonNullable<SourceLine['operation']>,
    technical: boolean,
  ) {
    const links = bindings.get(line.key);
    const acceptanceRef = refs?.get(line.key);
    const sample = acceptanceRef ? samples.get(acceptanceRef) : undefined;
    return (
      <div
        className="grid gap-2 border-b border-border py-2 text-xs wrap-anywhere"
        role="group"
        aria-label="本句依据"
      >
        {(technical ? [line] : sources.lines)
          .filter((item) => item.sectionId === line.sectionId && item.operation)
          .map((item) => {
            const basis = item.operation!;
            return (
              <div
                key={item.key}
                className="flex flex-wrap items-baseline gap-x-3"
              >
                <span className="text-xs text-muted-foreground">
                  {basis.story.type === 'domain_story'
                    ? '领域资源'
                    : '履约凭证'}
                </span>
                <button
                  type="button"
                  className="font-medium hover:underline"
                  onClick={() => onViewConcept(basis.entityId)}
                >
                  {basis.label}
                </button>
                <span>
                  {basis.actor} · {basis.step.activity}
                </span>
              </div>
            );
          })}
        {technical && (
          <>
            <p>
              {operations[op.step.operation]} · {op.story.title} ·{' '}
              <code>{op.ref}</code>
            </p>
            <SourceOperationDetails
              operation={op}
              steps={sources.steps}
              graph={state.graph}
              onFollow={(ref) =>
                choose(sources.lines.find((candidate) => candidate.key === ref))
              }
            />
            {links?.map(({ route, use }) => (
              <div
                key={route.id + use.origin}
                className="flex flex-wrap items-center gap-2 text-xs"
              >
                <span>
                  {use.origin === 'explicit'
                    ? '明确需求'
                    : `必要依赖 · ${dependencies[use.dependency]}`}
                </span>
                <span>{scopes[use.scope]}</span>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  className="text-primary hover:underline"
                  onClick={() =>
                    inspect(
                      route.id,
                      use.origin === 'explicit' ? acceptanceRef : undefined,
                    )
                  }
                >
                  {route.method} {route.path}
                </Button>
                {use.origin !== 'explicit' && use.expectedStatus && (
                  <span>预期拒绝 {use.expectedStatus}</span>
                )}
              </div>
            ))}
            {sample ? (
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => inspect(undefined, sample.ref)}
              >
                查看此步验收 · 预期 {sample.status}
              </Button>
            ) : (
              <span className="text-xs text-muted-foreground">
                {analysis
                  ? '尚无此步的验收用例'
                  : (hub.delivery.error ?? '正在读取验收用例')}
              </span>
            )}
          </>
        )}
      </div>
    );
  }
  function corrections(line: SourceLine) {
    return (
      <>
        <Button
          size="xs"
          variant="ghost"
          onClick={() => discuss(line, '这里不对，我想纠正')}
        >
          这里不对
        </Button>
        <Button
          size="xs"
          variant="ghost"
          onClick={() => discuss(line, '还有其他情况，关于')}
        >
          还有其他情况
        </Button>
      </>
    );
  }
  function row(line: SourceLine, next?: SourceLine) {
    const op = line.operation;
    const selected = current === line;
    if (!op)
      return (
        <div
          data-story-activity={line.key}
          className="ms-[14px] grid gap-1 border-s-2 border-border ps-6 text-sm leading-6"
        >
          <button
            type="button"
            ref={selected ? lineRef : undefined}
            aria-current={selected ? 'step' : undefined}
            className="rounded py-1 text-start wrap-anywhere hover:bg-accent focus-visible:outline-primary aria-current:bg-accent"
            onClick={() => choose(line)}
          >
            {line.text}
          </button>
          <span className="text-xs text-muted-foreground">
            这句是叙述，没有对应操作。
          </span>
          {selected && !engineering && <div>{corrections(line)}</div>}
        </div>
      );
    const scene = scenes.get(line.key);
    const entity = graph.getEntity(op.entityId);
    const route = bindings
      .get(line.key)
      ?.find(({ use }) => use.origin === 'explicit')?.route;
    const acceptanceRef = refs?.get(line.key);
    const system = op.story.type === 'domain_story' ? '领域' : '履约';
    const status = expectedStoryRejectionStatus(op.step);
    const open = selected && !collapsed;
    const field = selected ? sources.field : undefined;
    function selectField(name: string) {
      sources.focusLine(line, name === field?.name ? undefined : name);
    }
    const technicalLabel = route
      ? route.method + ' ' + route.path
      : analysis
        ? '未绑定接口'
        : hub.delivery.error
          ? '契约分析未完成'
          : '等待契约分析';
    const receiptFields = scene?.documentCard;
    return (
      <StoryOperationCard
        receipt={scene}
        sequence={op.sequence}
        last={!next?.operation || next.sectionId !== line.sectionId}
        stepKey={line.key}
        actor={op.actor}
        object={op.label}
        verb={operations[op.step.operation]}
        evidence={entity?.category === 'evidence'}
        label={
          engineering
            ? [line.text, system + ' · ' + op.story.title, technicalLabel].join(
                ' ',
              )
            : line.text
        }
        current={selected}
        open={open}
        summaryRef={selected ? lineRef : undefined}
        onToggle={() => {
          if (selected) setCollapsed(!collapsed);
          else choose(line);
        }}
        engineering={engineering}
        business={
          open && (
            <>
              {!scene && (
                <div className="grid gap-2 rounded-md border border-border bg-background p-3 text-[13px] leading-6 wrap-anywhere">
                  <p>{line.text}</p>
                  {op.step.asOf && (
                    <time
                      className="text-xs text-muted-foreground"
                      dateTime={op.step.asOf}
                    >
                      {formatBusinessTimestamp(op.step.asOf) ?? op.step.asOf}
                    </time>
                  )}
                  {status !== undefined && (
                    <p className="text-warning">预期被拒绝，不代表实际结果</p>
                  )}
                </div>
              )}
              <div className="flex flex-wrap gap-1 empty:hidden">
                {entity?.attributes?.map((attr) => {
                  if (
                    receiptFields?.submittedFields.some(
                      ({ name }) => name === attr.name,
                    ) ||
                    receiptFields?.systemFields.some(
                      ({ name }) => name === attr.name,
                    )
                  )
                    return null;
                  const value =
                    'values' in op.step
                      ? op.step.values?.[attr.name]
                      : undefined;
                  const display =
                    value === undefined
                      ? undefined
                      : attr.valueType === 'timestamp' &&
                          typeof value === 'string'
                        ? formatBusinessTimestamp(value)
                        : formatBusinessQuantity(attr, value);
                  return (
                    <Button
                      type="button"
                      key={attr.name}
                      size="xs"
                      variant="ghost"
                      data-story-field={attr.name}
                      aria-pressed={attr.name === field?.name}
                      onClick={() => selectField(attr.name)}
                      className="h-auto min-w-0 whitespace-normal wrap-anywhere aria-pressed:bg-accent"
                    >
                      {attr.label}{' '}
                      {display ??
                        (typeof value === 'string'
                          ? value
                          : JSON.stringify(value))}
                    </Button>
                  );
                })}
              </div>
              {field && (
                <p className="text-xs leading-5 text-muted-foreground">
                  {field.meaning}
                </p>
              )}
              {expanded && basis(line, op, false)}
            </>
          )
        }
        actions={
          open && (
            <>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={() => onViewConcept(op.entityId, field?.name)}
              >
                <BookOpen aria-hidden="true" className="size-3.5" />
                概念词典
              </Button>
              {!engineering && (
                <>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    aria-expanded={expanded}
                    onClick={() => setExpanded(!expanded)}
                  >
                    {expanded ? '收起依据' : '查看依据'}
                  </Button>
                  {corrections(line)}
                </>
              )}
              {engineering && route && (
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  onClick={() => inspect(route.id, acceptanceRef)}
                >
                  查看契约
                </Button>
              )}
            </>
          )
        }
        contract={{
          sourceValues:
            !scene && 'values' in op.step ? op.step.values : undefined,
          scene: {
            timing: scene?.timing,
            documentCard: scene?.documentCard,
            engineeringXRay: scene?.engineeringXRay,
            storyId: scene?.storyId ?? op.story.id,
            stepId: scene?.stepId ?? op.step.id,
            stepRef: acceptanceRef ?? line.key,
            stepIndex: op.sequence,
            activity: scene?.activity ?? {
              workObject: { entityId: op.entityId },
            },
          },
          graph,
          flowId: source.id,
          operation:
            op.step.operation === 'issue' ? undefined : op.step.operation,
          binding: route ? { route, selectedForExport: true } : undefined,
          revision: analysis?.revision,
          selectedField: field?.name,
          onSelectField: selectField,
          onViewConcept: (name) => onViewConcept(op.entityId, name),
          onOpenDeliveryRoute: (id) => inspect(id, acceptanceRef),
          resolveDebug: (intent) =>
            debug.resolveStepDebug(source.id, intent)?.intent,
          onOpenDebug: (intent) => debug.openStepDebug(source.id, intent),
          operationDetails: open && engineering && (
            <>
              {basis(line, op, true)}
              {field &&
                route?.method !== 'GET' &&
                route?.fields.some((item) => item.name === field.name) && (
                  <code className="text-xs">
                    {route.method} {route.path} · body.{field.name}
                  </code>
                )}
            </>
          ),
        }}
      />
    );
  }
  return (
    <StoryDrawerFrame
      aria-label={source.type === 'business_story' ? title : title + '详情'}
    >
      <section
        aria-label="业务故事复述"
        className="flex min-h-0 flex-1 flex-col"
      >
        <StoryDrawerHeader>
          <div className="flex min-h-7 min-w-0 flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
            <span className="me-auto flex min-w-0 items-center gap-1.5 truncate">
              <BookOpen aria-hidden="true" className="size-3.5" />
              {title}
              {simulated && ' · 模拟故事'}
            </span>
            <StoryRetellingControls
              lines={lines}
              index={activeIndex}
              go={choose}
              storyMenuItems={storyMenuItems}
            />
          </div>
          <div className="flex min-h-8 items-center gap-2">
            <h1
              ref={heading}
              tabIndex={-1}
              title={source.title}
              className="min-w-0 truncate text-[22px] leading-tight font-bold"
            >
              {source.title}
            </h1>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="me-auto"
              aria-label={favoriteLabel}
              aria-pressed={sources.favorite}
              title={favoriteLabel}
              onClick={sources.toggleFavorite}
            >
              <Star
                aria-hidden="true"
                className={sources.favorite ? 'size-4 fill-current' : 'size-4'}
              />
            </Button>
            {projection && (
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => onOpenProjection(source.id)}
              >
                {projection}
              </Button>
            )}
            {engineering && cases && (
              <Button size="xs" variant="outline" onClick={() => inspect()}>
                查看验收
              </Button>
            )}
          </div>
          <div
            role="group"
            aria-label="流程分析"
            className="flex min-h-6 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground tabular-nums"
          >
            <span className="me-auto">
              {sources.steps.length
                ? `共 ${sources.steps.length} 步`
                : '仅叙述，尚无可验收的操作'}
            </span>
            {progress?.exampleReady !== undefined && (
              <span>
                示例数据齐备{' '}
                <strong>
                  {progress.exampleReady}/{progress.total}
                </strong>{' '}
                步
              </span>
            )}
            {engineering && sources.steps.length > 0 && (
              <>
                <StoryHttpCoverage
                  analysis={analysis}
                  storyId={source.id}
                  steps={sources.steps}
                  bindings={bindings}
                />
                <span>
                  {compilation?.modelingReadyPrefixLength !== undefined
                    ? `已编译 ${compilation.compiledCount}/${compilation.totalCount} 步`
                    : '编译未核对'}
                </span>
              </>
            )}
          </div>
        </StoryDrawerHeader>
        <StoryDrawerBody ref={scroller}>
          {storyToolEditor}
          <StoryTimeline>
            {lines.map((line, index) => (
              <Fragment key={line.key}>
                {source.type === 'business_story' &&
                  lines[index - 1]?.sectionId !== line.sectionId &&
                  line.group !== source.title && (
                    <h2 className="flex gap-2 pt-1 text-sm font-semibold text-primary">
                      <span className="tabular-nums">
                        {String(sequence.get(line.sectionId)).padStart(2, '0')}
                      </span>
                      {line.group}
                    </h2>
                  )}
                {row(line, lines[index + 1])}
              </Fragment>
            ))}
          </StoryTimeline>
          {!engineering && !sourceStepRefs && (
            <StoryVerdict
              key={verdict}
              flowId={source.id}
              review={{
                workspace: state.rootPath,
                modelId: state.document.manifest.id,
              }}
              lines={sources.lines}
              fingerprint={verdict}
              onChoose={(item) =>
                choose(lines.find((line) => line.key === item.key))
              }
            />
          )}

          {nextQuestion}
        </StoryDrawerBody>
      </section>
    </StoryDrawerFrame>
  );
}
