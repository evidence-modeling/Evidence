import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Button, toast } from '@evidence/desktop-ui-kit';
import { StoryVerdict } from '@evidence/desktop-feature-story';
import {
  formatBusinessQuantity,
  formatBusinessTimestamp,
} from '@evidence/model-core';
import { digestCanonicalJson } from '@evidence/schema';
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

export function SourceStoryStage({
  sources,
  state,
  surfaces,
  hub,
  modeling,
  storyMenuItems,
  storyToolEditor,
  nextQuestion,
  sourceStepRefs,
  onGraph,
  onViewConcept,
}: {
  onViewConcept: (id: string, field?: string) => void;
  sources: SourceStories;
  state: EditorSessionState;
  surfaces: EditorSurfaces;
  hub: WorkbenchDelivery;
  modeling: EditorModeling;
  storyMenuItems: ReactNode;
  storyToolEditor: ReactNode;
  nextQuestion: ReactNode;
  sourceStepRefs?: ReadonlySet<string>;
  onGraph: (id: string) => void;
}) {
  const source = sources.current!;
  const engineering = surfaces.canvasLens === 'engineering';
  const analysis = hub.currentAnalysis;
  const lines = sourceStepRefs
    ? sources.lines.filter((line) => sourceStepRefs.has(line.key))
    : sources.lines;
  const [expanded, setExpanded] = useState(false);
  const active = sources.focused;
  const walking = !!active;
  const activeIndex = active ? lines.indexOf(active) : -1;
  const lineRef = useRef<HTMLButtonElement>(null);
  const fieldRef = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const cursor = sources.cursor;
  const scroller = useRef<HTMLElement>(null);
  const position = useRef<{
    key: string;
    engineering: boolean;
    offset: number;
  }>(undefined);
  const rememberPosition = useCallback(() => {
    const pane = scroller.current;
    const target = lineRef.current;
    if (!pane || !target || !active) {
      position.current = undefined;
      return;
    }
    const offset = target.offsetTop - pane.scrollTop;
    position.current =
      offset < pane.clientHeight && offset + target.offsetHeight > 0
        ? { key: active.key, engineering, offset }
        : undefined;
  }, [active, engineering]);
  useLayoutEffect(() => {
    setExpanded(false);
    if (active) (fieldRef.current ?? lineRef.current)?.focus();
    else if (cursor) heading.current?.focus();
  }, [cursor, active]);
  useLayoutEffect(() => {
    // Engineering metadata can wrap differently above the selected sentence.
    // Preserve its visual offset without taking focus from the lens switch.
    const previous = position.current;
    if (
      previous &&
      previous.engineering !== engineering &&
      previous.key === active?.key &&
      lineRef.current &&
      scroller.current
    )
      scroller.current.scrollTop = lineRef.current.offsetTop - previous.offset;
    rememberPosition();
  }, [active, engineering, rememberPosition]);
  function choose(line: SourceLine | undefined) {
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
  return (
    <section
      data-workbench-story-reading=""
      ref={scroller}
      onScroll={rememberPosition}
      tabIndex={-1}
      aria-label={
        source.type === 'business_story'
          ? '业务故事'
          : source.type === 'domain_story'
            ? '领域故事详情'
            : '履约故事详情'
      }
      inert={surfaces.deliveryOpen || surfaces.glossaryOpen}
      className="relative h-full min-w-0 overflow-y-auto overscroll-contain"
    >
      <div className="mx-auto grid max-w-4xl gap-5 px-5 py-8 wrap-anywhere @lg/story:px-10">
        <div className="flex flex-wrap items-center gap-2">
          <h1
            ref={heading}
            tabIndex={-1}
            className="me-auto text-xl font-semibold tracking-tight"
          >
            {source.title}
          </h1>
          {engineering && cases && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => inspect()}
            >
              查看验收
            </Button>
          )}
          {state.flows.some((flow) => flow.flowId === source.id) && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => onGraph(source.id)}
            >
              详细过程
            </Button>
          )}
        </div>
        <section aria-label="业务故事复述" className="grid gap-3">
          <div className="flex flex-wrap items-center gap-2 border-b pb-4 text-xs text-muted-foreground">
            <span className="me-auto">
              {simulated && '模拟故事 · '}
              {!sources.steps.length
                ? '仅叙述，尚无可验收的操作'
                : engineering
                  ? '系统故事与操作绑定'
                  : '选中一句话，可以纠正或查看依据。'}
            </span>
            {!walking ? (
              <Button
                size="xs"
                type="button"
                variant="outline"
                disabled={!lines.length}
                onClick={() => choose(lines[0])}
              >
                从头讲一遍
              </Button>
            ) : (
              <>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  disabled={activeIndex <= 0}
                  onClick={() => choose(lines[activeIndex - 1])}
                >
                  上一句
                </Button>
                <span>
                  {activeIndex + 1} / {lines.length}
                </span>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  disabled={activeIndex >= lines.length - 1}
                  onClick={() => choose(lines[activeIndex + 1])}
                >
                  下一句
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => choose(undefined)}
                >
                  结束复述
                </Button>
              </>
            )}
            {storyMenuItems && (
              <details>
                <summary className="cursor-pointer rounded px-2 py-1 hover:bg-accent">
                  故事操作
                </summary>
                {storyMenuItems}
              </details>
            )}
          </div>
          {storyToolEditor}
          <ol aria-label="故事概览" className="grid gap-1">
            {lines.map((line, index) => {
              const op = line.operation;
              const selected = line === active;
              const links = bindings.get(line.key);
              const primary = links?.find(
                ({ use }) => use.origin === 'explicit',
              );
              const acceptanceRef = refs?.get(line.key);
              const sample = acceptanceRef
                ? samples.get(acceptanceRef)
                : undefined;
              const system =
                op?.story.type === 'domain_story' ? '领域' : '履约';
              const sectionStart =
                lines[index - 1]?.sectionId !== line.sectionId;
              const entity =
                selected && op ? state.graph.getEntity(op.entityId) : undefined;
              return (
                <li
                  key={line.key}
                  className={
                    selected ? 'rounded-lg bg-accent/60 p-3' : 'min-w-0'
                  }
                >
                  {sectionStart && (
                    <h2 className="mt-2 mb-1 text-xs font-medium text-muted-foreground">
                      <span className="me-3 tabular-nums">
                        {String(sequence.get(line.sectionId)).padStart(2, '0')}
                      </span>
                      {line.group}
                    </h2>
                  )}
                  <button
                    type="button"
                    ref={selected ? lineRef : undefined}
                    aria-current={selected ? 'step' : undefined}
                    className="block w-full scroll-my-6 rounded py-2 text-start leading-7 hover:bg-accent focus-visible:outline-primary"
                    onClick={() => choose(line)}
                  >
                    <span className={selected ? 'font-semibold' : undefined}>
                      {line.text}
                    </span>
                    {engineering && op && (
                      <span className="ms-3 inline-flex flex-wrap items-baseline gap-x-4 gap-y-1 text-sm">
                        <span className="text-muted-foreground">
                          {system} · {op.story.title}
                        </span>
                        <code className="text-xs text-primary">
                          {primary
                            ? `${primary.route.method} ${primary.route.path}`
                            : analysis
                              ? '未绑定接口'
                              : hub.delivery.error
                                ? '契约分析未完成'
                                : '等待契约分析'}
                        </code>
                      </span>
                    )}
                  </button>
                  {!op && (
                    <span className="text-xs text-muted-foreground">
                      这句是叙述，没有对应操作。
                    </span>
                  )}
                  {selected && op && entity && (
                    <div className="mb-2 grid gap-2 text-sm">
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                        <span className="tabular-nums">
                          第 {op.sequence} 步
                        </span>
                        <span>{op.label}</span>
                        {op.step.asOf && (
                          <time dateTime={op.step.asOf}>
                            {engineering
                              ? op.step.asOf
                              : (formatBusinessTimestamp(op.step.asOf) ??
                                op.step.asOf)}
                          </time>
                        )}
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          onClick={() =>
                            onViewConcept(op.entityId, sources.field?.name)
                          }
                        >
                          概念词典
                        </Button>
                      </div>
                      {!!entity.attributes?.length && (
                        <div
                          role="group"
                          aria-label="本步字段"
                          className="flex flex-wrap gap-1"
                        >
                          {entity.attributes.map((field) => {
                            const value =
                              'values' in op.step
                                ? op.step.values?.[field.name]
                                : undefined;
                            const chosen = field.name === sources.field?.name;
                            const display =
                              (engineering && !chosen) || value === undefined
                                ? undefined
                                : field.valueType === 'timestamp' &&
                                    typeof value === 'string'
                                  ? formatBusinessTimestamp(value)
                                  : formatBusinessQuantity(field, value);
                            const raw =
                              !engineering && display !== undefined
                                ? undefined
                                : typeof value === 'string'
                                  ? value
                                  : JSON.stringify(value);
                            return (
                              <button
                                key={field.name}
                                ref={chosen ? fieldRef : undefined}
                                type="button"
                                aria-pressed={chosen}
                                className="flex min-w-0 scroll-my-6 flex-wrap items-baseline gap-x-2 rounded-md px-2 py-1 text-start hover:bg-accent focus-visible:outline-primary aria-pressed:bg-surface aria-pressed:font-medium aria-pressed:text-primary"
                                onClick={() =>
                                  sources.focusLine(
                                    line,
                                    chosen ? undefined : field.name,
                                  )
                                }
                              >
                                {(!engineering || chosen) && field.label}
                                {display && display !== raw && (
                                  <span className="font-medium tabular-nums">
                                    {display}
                                  </span>
                                )}
                                {engineering && (
                                  <code className="text-xs">
                                    {field.name} · {field.valueType} ·{' '}
                                    {field.required ? 'required' : 'optional'}
                                  </code>
                                )}
                                {raw !== undefined && (
                                  <span className="font-medium tabular-nums">
                                    {raw}
                                  </span>
                                )}
                              </button>
                            );
                          })}
                        </div>
                      )}
                      {sources.field &&
                        (engineering &&
                        primary?.route.fields.some(
                          ({ name }) => name === sources.field?.name,
                        ) ? (
                          <code className="text-xs">
                            {primary.route.method} {primary.route.path} · body.
                            {sources.field.name}
                          </code>
                        ) : (
                          <p className="text-xs leading-5 text-muted-foreground">
                            {sources.field.meaning}
                          </p>
                        ))}
                    </div>
                  )}
                  {selected && !engineering && (
                    <div className="flex flex-wrap items-center gap-3 text-sm text-primary">
                      <button
                        type="button"
                        onClick={() => discuss(line, '这里不对，我想纠正')}
                      >
                        这里不对
                      </button>
                      <button
                        type="button"
                        onClick={() => discuss(line, '还有其他情况，关于')}
                      >
                        还有其他情况
                      </button>
                      {op && (
                        <button
                          type="button"
                          aria-expanded={expanded}
                          onClick={() => setExpanded(!expanded)}
                        >
                          {expanded ? '收起依据' : '查看依据'}
                        </button>
                      )}
                    </div>
                  )}
                  {selected && op && (engineering || expanded) && (
                    <div
                      className="mt-3 grid gap-2 border-t pt-3 text-sm"
                      role="group"
                      aria-label="本句依据"
                    >
                      {sources.lines
                        .filter(
                          (item) =>
                            item.sectionId === line.sectionId &&
                            item.operation &&
                            (!engineering || item === line),
                        )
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
                      {engineering && (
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
                              choose(
                                sources.lines.find(
                                  (candidate) => candidate.key === ref,
                                ),
                              )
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
                                    use.origin === 'explicit'
                                      ? acceptanceRef
                                      : undefined,
                                  )
                                }
                              >
                                {route.method} {route.path}
                              </Button>
                              {use.origin !== 'explicit' &&
                                use.expectedStatus && (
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
                  )}
                </li>
              );
            })}
          </ol>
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
        </section>
        {nextQuestion}
      </div>
    </section>
  );
}
