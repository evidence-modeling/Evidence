import { useMemo, useState } from 'react';
import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import {
  alignStoryVariations,
  formatBusinessQuantity,
  formatBusinessTimestamp,
  projectVariationComparison,
  storyExecutionPlan,
  storySources,
  uniqueMatch,
  type StoryExecutionRow,
  type VariationComparisonRow,
} from '@evidence/model-core';
import {
  canonicalStepRef,
  equalJsonData,
  groupDefinedBy,
  type AttributeAST,
  type Story,
} from '@evidence/schema';
import type { StoryRehearsal } from '@evidence/desktop-contracts/story';
import {
  readStory,
  storyQueryPolicy,
  storyQueryScope,
} from '@evidence/desktop-feature-story';
import { Button } from '@evidence/desktop-ui-kit';
import type { AlternativeState } from './storyAlternativeModel';
import {
  verificationLabel,
  verificationStatus,
  verificationTone,
} from './storyVerificationStatus';

type Field = {
  label: string;
  value: unknown;
  display?: string;
  attribute?: AttributeAST;
  changed?: boolean;
};
type Step = {
  row: StoryExecutionRow;
  sequence: number;
  title: string;
  outcome: string;
  fields: Map<string, Field>;
  projection?: VariationComparisonRow;
};
type Pair = { base?: Step; variant?: Step };

const operationLabel = {
  create: '创建',
  update: '更新',
  replace: '替换',
  delete: '删除',
  issue: '签发',
  list: '查询列表',
  read: '读取',
};
const scopeLabel = { public: '公开', own: '本人', authorized: '已授权' };
const readKindLabel = {
  canonical_detail: '详情',
  contextual_detail: '关联详情',
  contextual_collection: '关联列表',
  top_level_collection: '列表',
  async_poll_result: '异步查询结果',
};

function useVerification(state: AlternativeState, flowId: string) {
  const { rootPath, persistenceRevision: revision, persistenceId } = state;
  return useQuery({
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
}

function Summary({
  story,
  titles,
  query,
}: {
  story: Story;
  titles: ReadonlyMap<string, string>;
  query: UseQueryResult<StoryRehearsal>;
}) {
  const run = query.data;
  const status = run && verificationStatus(run);
  const showOriginal =
    query.isError ||
    (status && status !== 'passed') ||
    story.scenes.some((scene) =>
      scene.steps.some((step) => step.kind !== 'operation'),
    );
  return (
    <td>
      <strong>{story.title}</strong>
      {query.isFetching ? (
        <p role="status">正在验证…</p>
      ) : query.isError || !run || !status ? (
        <p role="alert" className="text-destructive">
          无法读取验证结果。{query.error?.message}
          <Button
            type="button"
            size="xs"
            variant="ghost"
            onClick={() => void query.refetch()}
          >
            重试
          </Button>
        </p>
      ) : (
        <div role="status">
          <p className={verificationTone[status]}>
            {verificationLabel[status]}
          </p>
          {run.steps.length > 0 && (
            <p>
              已执行 {run.results.length}/{run.steps.length} 步
            </p>
          )}
          {run.gaps.map((gap, i) => (
            <p key={i}>
              {gap.sceneId &&
                gap.stepId &&
                `${canonicalStepRef(gap.sceneId, gap.stepId)} · `}
              {gap.message}
            </p>
          ))}
        </div>
      )}
      {showOriginal && (
        <details key={story.id} open={status === 'narrative_only'}>
          <summary className="cursor-pointer text-primary">故事原文</summary>
          {story.scenes.map((scene) => (
            <div key={scene.id} className="whitespace-pre-wrap">
              {scene.steps.map((step) => (
                <p key={step.id}>
                  {step.kind === 'narrative'
                    ? step.text
                    : step.kind === 'reference'
                      ? (titles.get(step.storyRef) ?? step.storyRef)
                      : step.activity}
                </p>
              ))}
            </div>
          ))}
        </details>
      )}
    </td>
  );
}

function stepsFor(
  graph: AlternativeState['graph'],
  rows: readonly StoryExecutionRow[],
  run: StoryRehearsal,
  projections: readonly VariationComparisonRow[],
  side: keyof Pair,
): Step[] {
  // Graph replay returns a qualified stepId; materialized calls return scene + local id.
  const results = new Map(
    run.results.map((entry) => [
      canonicalStepRef(entry.sceneId, entry.stepId),
      entry,
    ]),
  );
  const projected = new Map(
    projections.map((row) => [row[side]?.stepRef, row]),
  );
  return rows.map((row, index) => {
    const { step, ref, entityRef } = row;
    const entity = graph.getEntity(entityRef);
    const projection = projected.get(ref);
    const scene = projection?.[side]?.scene;
    const fields = new Map<string, Field>();
    function add(label: string, value: unknown, display?: string) {
      if (value !== undefined) fields.set(label, { label, value, display });
    }
    function record(group: string, data?: Readonly<Record<string, unknown>>) {
      if (!data) return;
      for (const [name, value] of Object.entries(data)) {
        if (value === undefined) continue;
        const attribute = entity?.attributes?.find(
          (item) => item.name === name,
        );
        fields.set(`${group}:${name}`, {
          label: `${group} · ${attribute?.label ?? name}`,
          value,
          attribute,
        });
      }
    }
    const operation = 'operation' in step ? step.operation : 'issue';
    add('操作', operation, operationLabel[operation]);
    add('操作对象', entityRef, entity?.label);
    add('操作人', step.actorRef, graph.getEntity(step.actorRef)?.label);
    if ('actorSlot' in step && step.actorSlot)
      add(
        '操作身份',
        step.actorSlot,
        step.actorSlot === 'foreign' ? '其他人' : '本人',
      );
    if (step.deniedActorRefs?.length)
      add(
        '禁止操作的角色',
        step.deniedActorRefs,
        step.deniedActorRefs
          .map((id) => graph.getEntity(id)?.label ?? id)
          .join('、'),
      );
    if ('pathParameters' in step) record('路径参数', step.pathParameters);
    if ('targetActorRef' in step && step.targetActorRef)
      add(
        '接收人',
        step.targetActorRef,
        graph.getEntity(step.targetActorRef)?.label,
      );
    if (step.asOf)
      add('演练时点', step.asOf, formatBusinessTimestamp(step.asOf));
    add('目标', row.targetRef);
    add('上级', row.parentRef);
    add('授权依据', row.entitlementRef);
    if (row.basedOn.length) add('依据', row.basedOn, row.basedOn.join('、'));
    record('引用', row.uses);
    if ('scope' in step) add('查询范围', step.scope, scopeLabel[step.scope]);
    if ('readKind' in step && step.readKind)
      add('查询方式', step.readKind, readKindLabel[step.readKind]);
    if ('halRel' in step) add('关联关系', step.halRel);
    if ('queryParams' in step) record('查询条件', step.queryParams);
    if ('values' in step) record('输入', step.values);
    record('预期', step.expect);
    for (const field of projection?.fields ?? []) {
      const item = field[side];
      if (!item || item.status === 'missing') continue;
      const group = field.group === 'submitted' ? '输入' : '凭证';
      fields.set(`${group}:${field.name}`, {
        label: `${group} · ${field.label}`,
        value: item.field?.rawValue ?? item.field?.value,
        display: item.status === 'unprovided' ? '未填写' : item.field?.value,
        changed: field.differences.length > 0,
      });
    }
    const entry = results.get(ref);
    const result = entry?.result;
    let outcome = entry ? '已执行' : '未执行';
    if (result && 'kind' in result) {
      outcome = `模拟拒绝 ${result.status}`;
      record('拒绝结果', result.data);
    } else if (result && 'type' in result) {
      record('实际', result.data);
      if (result.data?.id === undefined) add('实例编号', result.id);
    } else if (result) {
      outcome = `读取 ${result.length} 条记录`;
      result.forEach((item, i) => {
        const group = `第 ${i + 1} 条`;
        record(group, item.data);
        if (item.data?.id === undefined) add(`${group} · 实例编号`, item.id);
      });
    }
    const text = ('narration' in step && step.narration) || step.activity;
    return {
      row,
      sequence: index + 1,
      title:
        scene?.narrative.headline ?? `${text} · ${entity?.label ?? entityRef}`,
      outcome,
      fields,
      projection,
    };
  });
}

// Keep the graph's authored alignment. Elsewhere match a call path first, and
// only use local identities when unique on BOTH sides of the entire comparison.
function align(base: Step[], variant: Step[]): Pair[] {
  const matches = new Map<Step, Step>();
  const used = new Set<Step>();
  const keys: ((step: Step) => string | undefined)[] = [
    ({ projection }) => projection?.key,
    ({ row }) => row.ref,
    ({ row }) => `${row.storyId}#${row.stepId}`,
    ({ row }) => `${row.entityRef}#${row.stepId}`,
    ({ row }) =>
      `${row.entityRef}:${row.step.actorRef}:${'operation' in row.step ? row.step.operation : 'issue'}`,
  ];
  for (const key of keys) {
    const right = groupDefinedBy(variant, key);
    for (const [id, candidates] of groupDefinedBy(base, key)) {
      const a = uniqueMatch(candidates);
      const b = uniqueMatch(right.get(id));
      if (!a || !b || matches.has(a) || used.has(b)) continue;
      if (a.projection !== b.projection) continue;
      matches.set(a, b);
      used.add(b);
    }
    if (matches.size === Math.min(base.length, variant.length)) break;
  }
  const pairs: Pair[] = [];
  let cursor = 0;
  function insertBefore(end: number) {
    while (cursor < end) {
      const step = variant[cursor++];
      if (!used.has(step)) pairs.push({ variant: step });
    }
  }
  for (const step of base) {
    const match = matches.get(step);
    if (match) insertBefore(match.sequence - 1);
    pairs.push({ base: step, variant: match });
  }
  insertBefore(variant.length);
  return pairs;
}

function StepCell({ step }: { step?: Step }) {
  if (!step) return <td className="text-muted-foreground">无对应步骤</td>;
  return (
    <td>
      <p className="font-medium">
        第 {step.sequence} 步 · {step.title}
      </p>
      <p className="text-muted-foreground">
        {step.outcome} · {step.row.ref}
      </p>
    </td>
  );
}

function FieldCell({ field }: { field?: Field }) {
  if (!field) return <td className="text-muted-foreground">缺失</td>;
  const { value, display, attribute } = field;
  const formatted =
    attribute?.valueType === 'timestamp' && typeof value === 'string'
      ? formatBusinessTimestamp(value)
      : attribute && formatBusinessQuantity(attribute, value);
  const text =
    display ||
    formatted ||
    (typeof value === 'string' && value ? value : JSON.stringify(value)) ||
    '未填写';
  return (
    <td className="whitespace-pre-wrap">
      {text.length > 80 ? (
        <details>
          <summary className="cursor-pointer text-primary">查看完整值</summary>
          {text}
        </details>
      ) : (
        text
      )}
    </td>
  );
}

function StepRows({ base, variant }: Pair) {
  const [expanded, setExpanded] = useState(false);
  const keys = new Set([
    ...(base?.fields.keys() ?? []),
    ...(variant?.fields.keys() ?? []),
  ]);
  const fields = Array.from(keys, (key) => {
    const a = base?.fields.get(key);
    const b = variant?.fields.get(key);
    const changed =
      !a || !b || a.changed || b.changed || !equalJsonData(a.value, b.value);
    return { key, a, b, changed };
  });
  const single = !base || !variant;
  const changed =
    single ||
    base.title !== variant.title ||
    base.outcome !== variant.outcome ||
    base.projection?.classification === 'changed' ||
    fields.some((field) => field.changed);
  const incomplete = base?.projection?.incomplete || base?.outcome === '未执行';
  const canExpand = fields.some((field) => single || !field.changed);
  return (
    <tbody>
      <tr className="border-t border-border bg-muted/50">
        <th scope="row" className="font-medium">
          {single
            ? '步骤缺失'
            : changed
              ? '不同'
              : incomplete
                ? '尚未核对'
                : '相同'}
          {canExpand && (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              className="block h-auto px-0 text-primary whitespace-normal"
              aria-expanded={expanded}
              aria-label={`${expanded ? '收起' : '展开'}字段：${base?.row.ref ?? variant?.row.ref}`}
              onClick={() => setExpanded(!expanded)}
            >
              {expanded ? '收起字段' : '展开字段'}
            </Button>
          )}
        </th>
        <StepCell step={base} />
        <StepCell step={variant} />
      </tr>
      {fields.map(({ key, a, b, changed }) =>
        expanded || (!single && changed) ? (
          <tr key={key} className="border-t border-border">
            <th scope="row" className="font-normal text-muted-foreground">
              {a?.label ?? b?.label}
              {changed && (
                <span className="block font-medium text-foreground">
                  {!a || !b ? '字段缺失' : '不同'}
                </span>
              )}
            </th>
            <FieldCell field={a} />
            <FieldCell field={b} />
          </tr>
        ) : null,
      )}
    </tbody>
  );
}

export function StoryVariantComparison({
  state,
  base,
  variant,
}: {
  state: AlternativeState;
  base: Story;
  variant: Story;
}) {
  const {
    rootPath,
    persistenceId,
    persistenceRevision: revision,
    document,
    flows,
    graph,
  } = state;
  const flowId = base.id;
  const variantId = variant.id;
  const sources = useMemo(() => storySources(document), [document]);
  const titles = useMemo(
    () =>
      new Map(
        [
          ...sources.businessStories,
          ...sources.domainStories,
          ...sources.fulfillmentStories,
        ].map((story) => [story.id, story.title]),
      ),
    [sources],
  );
  const left = useMemo(
    () => storyExecutionPlan(document, flowId, sources),
    [document, flowId, sources],
  );
  const right = useMemo(
    () => storyExecutionPlan(document, variantId, sources),
    [document, variantId, sources],
  );
  const baseFlow =
    left?.route === 'graph' && flows.find((flow) => flow.flowId === flowId);
  const variantFlow =
    right?.route === 'graph' && flows.find((flow) => flow.flowId === variantId);
  const compareGraph = !!baseFlow && !!variantFlow;
  const a = useVerification(state, flowId);
  const b = useVerification(state, variantId);
  const comparison = useQuery({
    ...storyQueryPolicy,
    queryKey: [
      ...storyQueryScope(persistenceId, rootPath, revision),
      'compare',
      flowId,
      variantId,
      undefined,
    ],
    enabled: compareGraph,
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
  const pending =
    a.isFetching || b.isFetching || (compareGraph && comparison.isFetching);
  const projections = useMemo(() => {
    const { before, after } = comparison.data ?? {};
    if (
      !baseFlow ||
      !variantFlow ||
      before?.flowId !== flowId ||
      after?.flowId !== variantId
    )
      return;
    return projectVariationComparison({
      rows: alignStoryVariations(before, after),
      baseFlow,
      variantFlow,
      document,
      bindings: [],
    });
  }, [comparison.data, baseFlow, variantFlow, flowId, variantId, document]);
  const pairs = useMemo(() => {
    if (
      pending ||
      !left ||
      !right ||
      !a.data ||
      !b.data ||
      a.isError ||
      b.isError
    )
      return;
    return align(
      stepsFor(graph, left.rows, a.data, projections ?? [], 'base'),
      stepsFor(graph, right.rows, b.data, projections ?? [], 'variant'),
    );
  }, [
    pending,
    left,
    right,
    a.data,
    b.data,
    a.isError,
    b.isError,
    graph,
    projections,
  ]);
  return (
    <>
      {compareGraph &&
        !comparison.isFetching &&
        (!projections || comparison.isError) && (
          <p role="alert" className="text-destructive">
            无法读取凭证对比。{comparison.error?.message}
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={() => void comparison.refetch()}
            >
              重试
            </Button>
          </p>
        )}
      <table className="w-full table-fixed border-collapse text-start tabular-nums wrap-anywhere [&_td]:p-1 [&_th]:p-1 [&_th]:text-start [&_tr]:align-top">
        <caption className="pb-1 text-start text-muted-foreground">
          步骤与字段对比 · 模型模拟，未请求服务
        </caption>
        <thead>
          <tr className="border-b border-border">
            <th scope="col" className="w-1/4">
              实例/字段
            </th>
            <th scope="col">原故事</th>
            <th scope="col">变体</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <th scope="row" className="font-medium">
              验证结果
            </th>
            <Summary story={base} titles={titles} query={a} />
            <Summary story={variant} titles={titles} query={b} />
          </tr>
        </tbody>
        {pairs?.map((pair) => (
          <StepRows
            key={JSON.stringify([
              pair.base?.row.instanceId,
              pair.variant?.row.instanceId,
            ])}
            {...pair}
          />
        ))}
      </table>
      {pending && <p role="status">正在比较…</p>}
      {pairs?.length === 0 && <p>暂无可比较的操作。</p>}
    </>
  );
}
