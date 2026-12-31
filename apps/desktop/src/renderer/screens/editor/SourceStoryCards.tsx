import {
  Fragment,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Button } from '@evidence/desktop-ui-kit';
import { StoryVerification, useStoryVerification } from './StoryVerification';
import { StoryCorrection } from './StoryCorrection';
import { StoryAlternatives } from './StoryAlternatives';
import { BookOpen } from 'lucide-react';
import {
  StoryDrawerBody,
  StoryDrawerFrame,
  StoryDrawerHeader,
  StoryTimeline,
  StoryOperationCard,
  sourceContract,
  sourceFieldPermission,
} from '@evidence/desktop-feature-story';
import {
  formatBusinessQuantity,
  formatBusinessTimestamp,
} from '@evidence/model-core';
import { StoryHttpCoverage } from './StoryHttpCoverage';
import { sourceTimeline } from './sourceTimeline';
import type { WorkbenchChain } from './useWorkbenchChain';
import { StepDiagnostics } from './StepDiagnostics';
import { stepFindings } from './DeliveryStepContext';
import type { WorkbenchRepairs } from './createWorkbenchRepairs';
import type { WorkbenchStep } from './useWorkbenchStep';
import type { WorkbenchCanvas } from './useWorkbenchCanvas';
import type { WorkbenchChecks } from './useWorkbenchChecks';
import type { WorkbenchHealth } from './useWorkbenchHealth';
import { expectedStoryRejectionStatus } from '@evidence/schema';
import {
  businessBasis,
  SourceOperationDetails,
} from './SourceOperationDetails';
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
  nextQuestion,
  returnControl,
  repairs,
  canvas,
  checks,
  stepInfo,
  sourceStepRefs,
  clearSourceFilter,
  debug,
  health,
  onViewConcept,
}: {
  onViewConcept: (id: string, field?: string) => void;
  sources: SourceStories;
  state: EditorSessionState;
  surfaces: EditorSurfaces;
  hub: WorkbenchDelivery;
  modeling: EditorModeling;
  nextQuestion: ReactNode;
  returnControl: ReactNode;
  repairs: WorkbenchRepairs;
  canvas: WorkbenchCanvas;
  checks: WorkbenchChecks;
  stepInfo: WorkbenchStep;
  sourceStepRefs?: ReadonlySet<string>;
  clearSourceFilter: () => void;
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
  type Action = 'basis' | 'correction' | 'alternatives';
  const [panel, setPanel] = useState<{
    key: string;
    revision: number;
    action: Action;
  }>();
  const panelId = useId();
  const trigger = useRef<HTMLButtonElement | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const active = sources.focused;
  const current = active ?? lines.find((line) => line.operation) ?? lines[0];
  const action =
    panel &&
    panel.key === current?.key &&
    panel.revision === state.persistenceRevision
      ? panel.action
      : undefined;
  if (panel && !action) setPanel(undefined);
  const verification = useStoryVerification(
    state,
    sources,
    action === 'basis' ? current : undefined,
  );
  const lineRef = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const cursor = sources.cursor;
  useLayoutEffect(() => {
    setCollapsed(false);
    if (
      surfaces.storyLocation?.source === 'draft_landing' &&
      window.document.activeElement?.matches('[data-canvas-composer]')
    )
      return;
    if (
      engineering &&
      surfaces.storyLocation?.engineering &&
      !cursor?.fieldName &&
      active
    ) {
      const contract = scroller.current?.querySelector<HTMLElement>(
        '[aria-current="step"] [data-engineering-contract]',
      );
      if (contract) {
        contract.focus();
        return;
      }
    }
    if (
      active &&
      !cursor?.fieldName &&
      trigger.current !== window.document.activeElement
    )
      lineRef.current?.focus();
    else if (!active && cursor) heading.current?.focus();
  }, [cursor, active, surfaces.storyLocation]);
  const fieldName = sources.field?.name;
  useLayoutEffect(() => {
    if (
      !active ||
      fieldName ||
      collapsed ||
      surfaces.storyLocation?.source === 'draft_landing'
    )
      return;
    const viewport = scroller.current;
    const card = lineRef.current?.closest<HTMLElement>('[data-story-step]');
    if (!viewport || !card) return;
    function reveal(portElement: HTMLElement, targetElement: HTMLElement) {
      const port = portElement.getBoundingClientRect();
      const target = targetElement.getBoundingClientRect();
      if (target.top < port.top || target.height >= port.height)
        portElement.scrollTop += target.top - port.top;
      else if (target.bottom > port.bottom)
        portElement.scrollTop += target.bottom - port.bottom + 6;
    }
    const target = action ? window.document.getElementById(panelId) : card;
    if (!target) return;
    const animations =
      card.querySelector('[data-motion-disclosure]')?.getAnimations?.() ?? [];
    if (!animations.length) {
      reveal(viewport, target);
      return;
    }
    let current = true;
    void Promise.allSettled(
      animations.map((animation) => animation.finished),
    ).then(() => {
      if (current) reveal(viewport, target);
    });
    return () => {
      current = false;
    };
  }, [active, action, fieldName, collapsed, panelId, verification.prefix.data]);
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
    setPanel(undefined);
    if (line && sourceStepRefs && !sourceStepRefs.has(line.key))
      clearSourceFilter();
    setCollapsed(false);
    trigger.current = null;
    if (line !== active) sources.focusLine(line);
    else if (line) lineRef.current?.focus();
    if (!line) heading.current?.focus();
  }
  function closePanel() {
    setPanel(undefined);
    trigger.current?.focus();
    trigger.current = null;
  }
  function togglePanel(
    next: Action,
    line: SourceLine,
    button: HTMLButtonElement,
  ) {
    if (action === next) {
      closePanel();
      return;
    }
    if (line !== active) sources.focusLine(line);
    trigger.current = button;
    setPanel({
      key: line.key,
      revision: state.persistenceRevision,
      action: next,
    });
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
  const simulated =
    'provenance' in source && source.provenance === 'simulation';

  const progress = health.storyProgress.get(source.id);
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
        <div className="flex flex-wrap items-baseline gap-x-3">
          <span className="text-xs text-muted-foreground">
            {technical
              ? graph.getEntity(op.entityId)?.category === 'evidence'
                ? '凭证'
                : '资源'
              : '这一步'}
          </span>
          <button
            type="button"
            className="font-medium hover:underline"
            onClick={() => onViewConcept(op.entityId)}
          >
            {op.label}
          </button>
          <span>
            {op.actor} · {op.step.activity}
          </span>
        </div>
        {!technical &&
          businessBasis(op, sources.lines).map((item) => {
            const basis = item.operation;
            return (
              <div key={item.key}>
                <span className="me-3 text-muted-foreground">依据</span>
                <button
                  type="button"
                  className="text-start text-primary hover:underline"
                  onClick={() => choose(item)}
                >
                  第 {basis.sequence} 步 · {basis.actor} · {basis.label}
                </button>
              </div>
            );
          })}
        {technical && (
          <>
            <p>
              {operations[op.step.operation]} ·{' '}
              {sources.generated.has(op.story.id) ? line.group : op.story.title}{' '}
              · <code>{op.ref}</code>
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
  function cardActions(line: SourceLine) {
    const props = { state, sources, line, modeling, onClose: closePanel };
    return (
      <>
        {!!line.operation && (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            aria-controls={action === 'basis' ? panelId : undefined}
            aria-expanded={action === 'basis'}
            onClick={(e) => togglePanel('basis', line, e.currentTarget)}
          >
            {action === 'basis' ? '收起依据' : '查看依据'}
          </Button>
        )}
        <Button
          type="button"
          size="xs"
          variant="ghost"
          aria-controls={action === 'correction' ? panelId : undefined}
          aria-expanded={action === 'correction'}
          onClick={(e) => togglePanel('correction', line, e.currentTarget)}
        >
          这里不对
        </Button>
        <Button
          type="button"
          size="xs"
          variant="ghost"
          aria-controls={action === 'alternatives' ? panelId : undefined}
          aria-expanded={action === 'alternatives'}
          onClick={(e) => togglePanel('alternatives', line, e.currentTarget)}
        >
          还有其他情况
        </Button>
        {action && (
          <div id={panelId} key={line.key} className="min-w-0 basis-full pb-3">
            {action === 'basis' && line.operation && (
              <>
                {basis(line, line.operation, engineering)}
                <StoryVerification
                  verification={verification}
                  engineering={engineering}
                  choose={choose}
                  step={line.operation.sequence}
                />
              </>
            )}
            {action === 'correction' && (
              <StoryCorrection {...props} onSaved={verification.onSaved} />
            )}
            {action === 'alternatives' && <StoryAlternatives {...props} />}
          </div>
        )}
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
            data-story-step-toggle=""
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
          {selected && (
            <div className="flex flex-wrap gap-1">{cardActions(line)}</div>
          )}
        </div>
      );
    const scene = scenes.get(line.key);
    const entity = graph.getEntity(op.entityId);
    const acceptanceRef = refs?.get(line.key) ?? line.key;
    const delivery =
      engineering && analysis
        ? sourceContract(
            analysis,
            source.id,
            acceptanceRef,
            op.entityId,
            op.step.id,
          )
        : undefined;
    const route =
      delivery?.binding.route ??
      bindings.get(line.key)?.find(({ use }) => use.origin === 'explicit')
        ?.route;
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
    const findings =
      analysis &&
      health.findingsByStep
        .get(source.id)
        ?.get(delivery?.sequence ?? op.sequence);
    const editable =
      scene?.origin === 'local' &&
      op.story.id === source.id &&
      !!analysis &&
      !hub.delivery.stale &&
      !checks.externalConflict &&
      !modeling.modelActionsBlocked;
    const ownerTitle = sources.generated.has(op.story.id)
      ? line.group
      : op.story.title;
    return (
      <StoryOperationCard
        receipt={scene}
        sequence={op.sequence}
        last={!next?.operation || next.sectionId !== line.sectionId}
        storyEnd={line === allLines.at(-1)}
        stepKey={line.key}
        actor={op.actor}
        object={op.label}
        verb={operations[op.step.operation]}
        evidence={entity?.category === 'evidence'}
        label={
          engineering
            ? [line.text, ownerTitle, technicalLabel].join(' ')
            : line.text
        }
        current={selected}
        open={open}
        summaryRef={selected ? lineRef : undefined}
        onToggle={() => {
          if (line === active) {
            setCollapsed(!collapsed);
            setPanel(undefined);
          } else choose(line);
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
              {findings &&
                [true, false].map((blocking) => {
                  const items = stepFindings(
                    findings.filter((item) => item.blocking === blocking),
                  );
                  return items.length ? (
                    <StepDiagnostics
                      key={String(blocking)}
                      items={items}
                      inline={blocking}
                      busy={modeling.modelActionsBlocked}
                      onRepair={(item) =>
                        repairs.handleHealthAction('repair', item)
                      }
                    />
                  ) : null;
                })}
              {cardActions(line)}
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
            stepIndex: delivery?.sequence ?? op.sequence,
            activity: scene?.activity ?? {
              workObject: { entityId: op.entityId },
            },
          },
          graph,
          flowId: source.id,
          operation:
            op.step.operation === 'issue' ? undefined : op.step.operation,
          binding:
            delivery?.binding ??
            (route ? { route, selectedForExport: true } : undefined),
          negativeCases: delivery?.negativeCases,
          diagnostics: checks.sensors.issues,
          readOnly: !editable,
          canReviseField: scene
            ? sourceFieldPermission(document, scene, op.entityId)
            : undefined,
          onDraft: editable ? modeling.stageComposerDraft : undefined,
          lockRequestInput: editable
            ? canvas.quickMutate?.lockRequestInput
            : undefined,
          onOpenDiagnostics: stepInfo.openStepDiagnostics,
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
              {action !== 'basis' && (
                <code className="text-xs text-muted-foreground">{op.ref}</code>
              )}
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
    <StoryDrawerFrame aria-label="业务故事">
      <section
        aria-label="故事时间线"
        data-story-id={source.id}
        className="flex min-h-0 flex-1 flex-col"
      >
        <StoryDrawerHeader>
          <div className="flex min-h-7 min-w-0 flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
            <span className="me-auto flex min-w-0 items-center gap-1.5 truncate">
              <BookOpen aria-hidden="true" className="size-3.5" />
              故事
              {simulated && ' · 模拟故事'}
            </span>
            <Button
              type="button"
              size="xs"
              disabled={
                !verification.available || verification.whole.isFetching
              }
              onClick={() => void verification.whole.refetch()}
            >
              验证流程
            </Button>
          </div>
          <div className="flex min-h-8 items-center gap-2">
            <h1
              ref={heading}
              tabIndex={-1}
              title={source.title}
              className="me-auto min-w-0 truncate text-[22px] leading-tight font-bold"
            >
              {source.title}
            </h1>
            {returnControl}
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
          <StoryVerification
            verification={verification}
            engineering={engineering}
            choose={choose}
          />
        </StoryDrawerHeader>
        <StoryDrawerBody ref={scroller}>
          <StoryTimeline>
            {lines.map((line, index) => (
              <Fragment key={line.key}>
                {lines[index - 1]?.sectionId !== line.sectionId &&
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
          {nextQuestion}
        </StoryDrawerBody>
      </section>
    </StoryDrawerFrame>
  );
}
