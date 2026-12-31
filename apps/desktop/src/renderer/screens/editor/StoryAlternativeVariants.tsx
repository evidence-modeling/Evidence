import { useId, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  alignStoryVariations,
  formatBusinessQuantity,
  formatBusinessTimestamp,
  projectVariationComparison,
  storyExecutionPlan,
  type FlowScenarioTrace,
} from '@evidence/model-core';
import type { Story } from '@evidence/schema';
import {
  readStory,
  storyQueryPolicy,
  storyQueryScope,
} from '@evidence/desktop-feature-story';
import {
  Button,
  Checkbox,
  Input,
  SelectField,
  SelectItem,
  Textarea,
  toast,
} from '@evidence/desktop-ui-kit';
import type { AlternativeState } from './storyAlternativeModel';
import type { SourceLine } from './useSourceStories';
import { alternativeCatalog, branchStory } from './storyAlternativeModel';

type BranchProps = {
  state: AlternativeState;
  line: SourceLine;
  isCurrent: () => boolean;
};

function Branch({
  state,
  line,
  base,
  others,
  isCurrent,
}: BranchProps & { base: Story; others: Story[] }) {
  const id = useId();
  const [condition, setCondition] = useState('');
  const [disposition, setDisposition] = useState('');
  const [continuation, setContinuation] = useState('');
  const [preview, setPreview] = useState<Story>();
  const [allowed, setAllowed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const pending = useRef(false);
  const reusable = others.filter(
    (item) => !Object.keys(item.inputs).length && !item.composition,
  );
  const next = reusable.find((item) => item.id === continuation);
  async function submit() {
    if (pending.current || !condition.trim() || !disposition.trim()) return;
    if (!isCurrent()) {
      setAllowed(false);
      setError('模型已变化，请重新选择步骤。');
      return;
    }
    if (!preview) {
      setPreview(branchStory(base, line, condition, disposition, next));
      return;
    }
    if (!allowed) return;
    setError(undefined);
    pending.current = true;
    setSaving(true);
    try {
      const changed = await state.session.requestEdit(
        {
          operator: 'upsert_stories',
          input: { storySources: { upsert: [preview] } },
        },
        { expectedRevision: state.persistenceRevision },
      );
      if (!changed) setError('未能添加分支，请核对模型后重试。');
      else if (state.session.revision() === state.persistenceRevision + 1)
        toast(`已添加模拟分支「${preview.title}」`);
    } catch (cause) {
      setError(
        `未能添加分支：${cause instanceof Error ? cause.message : String(cause)}`,
      );
    } finally {
      pending.current = false;
      setSaving(false);
      setAllowed(false);
    }
  }
  return (
    <form
      className="grid min-w-0 gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      {!preview ? (
        <>
          <label htmlFor={`${id}-condition`}>分支条件</label>
          <Input
            required
            id={`${id}-condition`}
            name="condition"
            value={condition}
            onChange={(event) => setCondition(event.target.value)}
          />
          <label htmlFor={`${id}-disposition`}>
            发生这种情况时，谁要做什么？
          </label>
          <Textarea
            required
            id={`${id}-disposition`}
            name="disposition"
            value={disposition}
            onChange={(event) => setDisposition(event.target.value)}
          />
          {!!reusable.length && (
            <>
              <label htmlFor={`${id}-next`}>接续故事（可选）</label>
              <SelectField
                id={`${id}-next`}
                value={continuation || '-'}
                onValueChange={(value) =>
                  setContinuation(value === '-' ? '' : value)
                }
              >
                <SelectItem value="-">仅记录分支叙述</SelectItem>
                {reusable.map((item) => (
                  <SelectItem key={item.id} value={item.id}>
                    {item.title}
                  </SelectItem>
                ))}
              </SelectField>
            </>
          )}
        </>
      ) : (
        <>
          <p className="font-medium">
            为「{base.title}」添加模拟分支，不改动原故事。
          </p>
          {preview.scenes[0]?.steps.map((step) => (
            <p key={step.id} className="whitespace-pre-wrap">
              {step.kind === 'narrative' ? step.text : `接续「${next?.title}」`}
            </p>
          ))}
          {!next && (
            <p className="text-muted-foreground">
              仅保存叙述，不新增执行规则。
            </p>
          )}
          <label
            className="flex items-center gap-2"
            htmlFor={`${id}-permission`}
          >
            <Checkbox
              id={`${id}-permission`}
              checked={allowed}
              disabled={saving}
              onCheckedChange={(checked) => setAllowed(checked === true)}
            />
            允许本次修改模型，不改变 AI 权限
          </label>
        </>
      )}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        {preview && (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={saving}
            onClick={() => {
              setError(undefined);
              setPreview(undefined);
              setAllowed(false);
            }}
          >
            继续修改
          </Button>
        )}
        <Button
          type="submit"
          size="xs"
          loading={saving}
          disabled={
            preview ? !allowed : !condition.trim() || !disposition.trim()
          }
        >
          {preview ? '确认添加分支' : '预览分支'}
        </Button>
      </div>
    </form>
  );
}

function GraphComparison({
  state,
  baseFlow,
  variantFlow,
}: {
  state: AlternativeState;
  baseFlow: FlowScenarioTrace;
  variantFlow: FlowScenarioTrace;
}) {
  const {
    rootPath,
    persistenceId,
    persistenceRevision: revision,
    document,
  } = state;
  const flowId = baseFlow.flowId;
  const variantId = variantFlow.flowId;
  const query = useQuery({
    ...storyQueryPolicy,
    queryKey: [
      ...storyQueryScope(persistenceId, rootPath, revision),
      'compare',
      flowId,
      variantId,
      undefined,
    ],
    queryFn: ({ signal }) =>
      readStory(signal, () =>
        window.evidenceAPI.story.compare({
          rootPath,
          revision,
          flowId,
          variantId,
        }),
      ),
  });
  const rows = useMemo(() => {
    const { before, after } = query.data ?? {};
    if (before?.flowId !== flowId || after?.flowId !== variantId) return;
    return projectVariationComparison({
      rows: alignStoryVariations(before, after),
      baseFlow,
      variantFlow,
      document,
      bindings: [],
    });
  }, [query.data, flowId, variantId, baseFlow, variantFlow, document]);
  if (query.isFetching) return <p role="status">正在比较…</p>;
  if (!rows || query.isError)
    return (
      <p role="alert">
        无法比较这两个故事。{query.error?.message}{' '}
        <Button size="xs" type="button" onClick={() => void query.refetch()}>
          重试
        </Button>
      </p>
    );
  return (
    <div className="grid min-w-0 gap-1" role="status">
      {rows.map((row) => (
        <div
          key={row.key}
          className="grid grid-cols-2 gap-x-3 border-t border-border py-1"
        >
          {[row.base, row.variant].map((step, index) => (
            <div key={index}>
              {step ? (
                <>
                  <p>
                    第 {step.scene.stepIndex} 步 ·{' '}
                    {step.scene.narrative.headline}
                  </p>
                  {row.fields.map((field) => {
                    if (!field.differences.length) return null;
                    const item = index ? field.variant : field.base;
                    return (
                      <p key={field.key}>
                        {field.label} ·{' '}
                        {item?.field?.value ??
                          (item?.status === 'unprovided' ? '未填写' : '未提供')}
                      </p>
                    );
                  })}
                </>
              ) : (
                '无对应步骤'
              )}
            </div>
          ))}
          <p className="col-span-2 text-muted-foreground">
            {
              {
                changed: '有差异',
                shared: '相同',
                single: '仅一例有此步',
                unverified: '尚未核对',
              }[row.classification]
            }
          </p>
        </div>
      ))}
      {!rows.length && <p>暂无可比较的操作。</p>}
    </div>
  );
}

function SceneResult({
  state,
  story,
  stories,
}: {
  state: AlternativeState;
  story: Story;
  stories?: Story[];
}) {
  const { rootPath, persistenceId, persistenceRevision: revision } = state;
  const flowId = story.id;
  const query = useQuery({
    ...storyQueryPolicy,
    queryKey: [
      ...storyQueryScope(persistenceId, rootPath, revision),
      'verify',
      flowId,
    ],
    queryFn: ({ signal }) =>
      readStory(signal, () =>
        window.evidenceAPI.story.verify({ rootPath, revision, flowId }),
      ),
  });
  const run = query.data;
  return (
    <div className="grid content-start gap-1">
      <strong>{story.title}</strong>
      {stories &&
        story.scenes.map((scene) => (
          <div key={scene.id} className="border-t border-border pt-1">
            {scene.steps.map((step) => (
              <p key={step.id}>
                {step.kind === 'narrative'
                  ? step.text
                  : step.kind === 'reference'
                    ? (stories.find((item) => item.id === step.storyRef)
                        ?.title ?? step.storyRef)
                    : step.activity}
              </p>
            ))}
          </div>
        ))}
      {query.isFetching ? (
        <p role="status">正在验证…</p>
      ) : query.isError ? (
        <p role="alert">
          验证未完成：{query.error.message}{' '}
          <Button size="xs" type="button" onClick={() => void query.refetch()}>
            重试
          </Button>
        </p>
      ) : (
        run && (
          <div role="status">
            <p className="font-medium">
              {
                {
                  passed: '验证通过',
                  failed: '验证未通过',
                  incomplete: '验证未完成',
                  narrative_only: '仅有叙述',
                }[run.status]
              }{' '}
              · 已执行 {run.results.length}/{run.steps.length} 步
            </p>
            {run.gaps.map((gap, i) => (
              <p key={i}>{gap.message}</p>
            ))}
            {stories &&
              run.results.map(({ result, sceneId, stepId }) => {
                if (!result || !('type' in result)) return null;
                const entity = state.graph.getEntity(result.type);
                if (!entity) return null;
                return (
                  <details key={`${sceneId}#${stepId}`}>
                    <summary className="cursor-pointer text-primary">
                      {entity.label} · {sceneId}
                    </summary>
                    {entity.attributes?.map((field) => {
                      const value = result.data?.[field.name];
                      if (value === undefined || field.name === 'id')
                        return null;
                      const display =
                        field.valueType === 'timestamp' &&
                        typeof value === 'string'
                          ? formatBusinessTimestamp(value)
                          : formatBusinessQuantity(field, value);
                      return (
                        <p key={field.name}>
                          {field.label} ·{' '}
                          {display ??
                            (typeof value === 'string'
                              ? value
                              : JSON.stringify(value))}
                        </p>
                      );
                    })}
                  </details>
                );
              })}
          </div>
        )
      )}
    </div>
  );
}

export function StoryAlternativeVariants({
  state,
  line,
  flowId,
  create,
  isCurrent,
}: BranchProps & { flowId: string; create: boolean }) {
  const { document, flows } = state;
  const catalog = useMemo(() => {
    try {
      return alternativeCatalog({ document, flows }, flowId);
    } catch (error) {
      if (error instanceof Error) return error;
      throw error;
    }
  }, [document, flows, flowId]);
  const id = useId();
  const [selected, setSelected] = useState<string>();
  if (catalog instanceof Error)
    return <p role="alert">无法读取故事：{catalog.message}</p>;
  const { base, others, variants } = catalog;
  if (create)
    return (
      <Branch
        state={state}
        line={line}
        base={base}
        others={others}
        isCurrent={isCurrent}
      />
    );
  if (!others.length) return <p>暂无其他故事。可以补充分支后再比较。</p>;
  const variant = others.find((story) => story.id === selected) ?? variants[0];
  const baseFlow = flows.find((flow) => flow.flowId === flowId);
  const variantFlow =
    variant && flows.find((flow) => flow.flowId === variant.id);
  const graph =
    baseFlow &&
    variantFlow &&
    storyExecutionPlan(document, flowId)?.route === 'graph' &&
    storyExecutionPlan(document, variantFlow.flowId)?.route === 'graph';
  const stories = graph ? undefined : [base, ...others];
  return (
    <>
      <label htmlFor={id}>与「{base.title}」比较</label>
      <SelectField
        id={id}
        placeholder="选择对照故事"
        value={variant?.id ?? ''}
        onValueChange={setSelected}
      >
        {others.map((story) => (
          <SelectItem key={story.id} value={story.id}>
            {story.title}
            {variants.includes(story) && ' · 相关变体'}
          </SelectItem>
        ))}
      </SelectField>
      {!variants.length && !variant && (
        <p>暂无关联变体，也可以选择其他故事比较。</p>
      )}
      {variant && (
        <div className="grid min-w-0 grid-cols-2 gap-3">
          {[base, variant].map((story) => (
            <SceneResult
              key={story.id}
              state={state}
              story={story}
              stories={stories}
            />
          ))}
        </div>
      )}
      {graph && (
        <GraphComparison
          state={state}
          baseFlow={baseFlow}
          variantFlow={variantFlow}
        />
      )}
    </>
  );
}
