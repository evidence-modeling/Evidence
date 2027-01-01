import { useId, useState, type ReactNode } from 'react';
import { CircleCheck, FileText, LocateFixed, Undo2 } from 'lucide-react';
import { Button } from '@evidence/desktop-ui-kit';
import {
  formatBusinessQuantity,
  formatBusinessTimestamp,
} from '@evidence/model-core';
import type {
  ModelingRef,
  ModelingSourceLocation,
} from '@evidence/protocol/modeling';
import {
  equalJsonData,
  isRecord,
  JSON_VALUE_SCHEMAS,
  type AttributeAST,
} from '@evidence/schema';
import type { ModelingReceipt } from './modelingReceipts';
import { changedScenarioOutput, scenarioSummary } from './scenarioResults';
import {
  modelingVerificationStatus,
  verificationLabel,
  verificationTone,
} from './storyVerificationStatus';
import type {
  ModelingConversationState,
  ModelingTurn,
} from './useModelingConversation';

type Chat = Pick<
  ModelingConversationState,
  'locate' | 'begin' | 'task' | 'unavailable'
> & {
  scope: Pick<
    ModelingConversationState['scope'],
    | 'revision'
    | 'connected'
    | 'selection'
    | 'storyFiltered'
    | 'sourceAttribute'
    | 'stepAttribute'
    | 'onSourceFilter'
    | 'steps'
  >;
};
type SourceRow = ModelingTurn['sources'][number];
type Preview = ModelingTurn['previews'][number];
type Commit = ModelingTurn['commits'][number];
type Replay = ModelingTurn['rehearsals'][number];
type Change = Preview['diff'][number];
type EvidenceProps = {
  chat: Chat;
  turn: ModelingTurn;
  latest: boolean;
  receipt: ModelingReceipt;
};
type StepAttribute = Chat['scope']['stepAttribute'];

const fieldText: Record<string, string> = {
  label: '名称',
  rootRefs: '领域成员',
  category: '类别',
  kind: '类型',
  value: '值',
  values: '原件字段',
  formula: '算式',
  outcome: '判定结果',
  title: '标题',
  asOf: '业务时点',
  steps: '步骤',
  scenes: '故事分幕',
  queries: '查询操作',
  operation: '操作',
  sequence: '步骤顺序',
  activity: '动作',
  narration: '步骤叙述',
  actorRef: '发起方',
  targetActorRef: '接收方',
  workObjectRef: '业务凭证',
  pathParameters: '参数绑定',
  expect: '预期结果',
  status: '响应状态',
  basedOn: '前置依据',
  access: '操作授权',
  delivery: '交付关联',
  uses: '引用事实',
  entitlementRef: '权益依据',
  requestTransitions: '请求状态变化',
  rejectedBy: '拒绝依据',
  bindingDiagnostic: '凭证匹配诊断',
};
const refText: Partial<Record<ModelingRef['kind'], string>> = {
  context: '业务范围',
  entity: '实体',
  relationship: '关系',
  role: '角色',
  rule: '规则',
  story: '故事',
  step: '步骤',
  example: '案例',
  assumption: '假设',
  dispute: '待讨论事项',
};
const changeCategory: Partial<Record<ModelingRef['kind'], string>> = {
  context: '个业务范围',
  entity: '个实体',
  relationship: '条关系',
  role: '个角色',
  rule: '条规则',
  step: '个步骤',
  example: '个案例',
  assumption: '条假设',
  dispute: '项待讨论事项',
};
const checkText: Record<string, string> = {
  'persistence.reread': '保存后回读',
  'persistence.recovered': '已确认恢复的保存结果',
  'model.strict': '模型校验',
  'rehearsal.replay': '保存检查 · 受影响故事演练',
  'verification.unavailable': '保存后核验不可用',
};

function fieldLabel(field: string) {
  if (Object.hasOwn(fieldText, field)) return fieldText[field]!;
  if (Object.hasOwn(refText, field))
    return refText[field as ModelingRef['kind']]!;
  return field.replace(/^(?:values|input)\./u, '');
}

function valueText(value: unknown, attribute?: AttributeAST): string {
  if (attribute) {
    const formatted = formatBusinessQuantity(attribute, value, 'symbol');
    if (formatted !== undefined) value = formatted;
  }
  if (typeof value === 'string')
    return value.replace(
      /\b[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\b/gi,
      '关联对象',
    );
  if (isRecord(value) && JSON_VALUE_SCHEMAS.money.safeParse(value).success) {
    const amount = formatBusinessQuantity(
      { valueType: 'money' },
      value,
      'symbol',
    );
    if (amount !== undefined) return amount;
  }
  if (Array.isArray(value))
    return value.map((item) => valueText(item)).join('、') || '（空）';
  if (isRecord(value)) {
    if (
      typeof value.label === 'string' &&
      typeof value.category === 'string' &&
      typeof value.kind === 'string' &&
      typeof value.kindLabel === 'string' &&
      Object.keys(value).length === 4
    )
      return `「${valueText(value.label)}」 · ${valueText(value.kindLabel)}`;
    return (
      Object.entries(value)
        .map(([field, item]) => `${fieldLabel(field)}：${valueText(item)}`)
        .join('；') || '（空）'
    );
  }
  if (typeof value === 'boolean') return value ? '是' : '否';
  return value == null ? '（无）' : String(value);
}

function Disclosure({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <details className="min-w-0 text-xs">
      <summary className="cursor-pointer rounded-sm py-1 font-medium text-primary focus-visible:outline-2 focus-visible:outline-ring">
        {label}
      </summary>
      <div className="flex min-w-0 flex-col gap-2 pt-1">{children}</div>
    </details>
  );
}

function ChangeValue({
  label,
  before,
  after,
  attribute,
}: {
  label: string;
  before?: unknown;
  after?: unknown;
  attribute?: AttributeAST;
}) {
  if (
    label === fieldText.rootRefs &&
    Array.isArray(before) &&
    Array.isArray(after)
  ) {
    const prior = new Set(before),
      next = new Set(after);
    const added = after.filter((item) => !prior.has(item)).length;
    const removed = before.filter((item) => !next.has(item)).length;
    return (
      <>
        {label}：{before.length} → {after.length}（
        {[added && `新增 ${added} 项`, removed && `移除 ${removed} 项`]
          .filter(Boolean)
          .join('，') || '顺序调整'}
        ）
      </>
    );
  }
  return (
    <>
      {label}：
      <span className="text-muted-foreground">
        {before === undefined ? '（新增）' : valueText(before, attribute)}
      </span>{' '}
      <span aria-hidden>→</span>
      <span className="sr-only">变为</span>{' '}
      <strong className="font-medium">
        {after === undefined ? '（移除）' : valueText(after, attribute)}
      </strong>
    </>
  );
}

type Step = Record<string, unknown> & { id: string; sequence: number };
function stepList(value: unknown): Step[] {
  return Array.isArray(value)
    ? value.filter(
        (item): item is Step =>
          isRecord(item) &&
          typeof item.id === 'string' &&
          typeof item.sequence === 'number',
      )
    : [];
}

function StepChanges({
  change,
  stepAttribute,
}: {
  change: Change;
  stepAttribute?: StepAttribute;
}) {
  const before = 'before' in change ? stepList(change.before) : [];
  const after = 'after' in change ? stepList(change.after) : [];
  const prior = new Map(before.map((step) => [step.id, step]));
  const next = new Map(after.map((step) => [step.id, step]));
  const rows: ReactNode[] = [];
  for (const id of new Set([...prior.keys(), ...next.keys()])) {
    const a = prior.get(id);
    const b = next.get(id);
    if (equalJsonData(a, b)) continue;
    const step = b ?? a!;
    const valuesBefore = isRecord(a?.values) ? a.values : {};
    const valuesAfter = isRecord(b?.values) ? b.values : {};
    rows.push(
      <li key={id}>
        <span className="font-medium">
          {!a ? '新增' : !b ? '移除' : '修改'}第 {step.sequence} 步
          {typeof step.activity === 'string' && ` · ${step.activity}`}
        </span>
        <ul className="flex flex-col gap-1 pl-3">
          {Array.from(
            new Set([
              ...Object.keys(valuesBefore),
              ...Object.keys(valuesAfter),
            ]),
            (key) => {
              const left = Object.hasOwn(valuesBefore, key)
                ? valuesBefore[key]
                : undefined;
              const right = Object.hasOwn(valuesAfter, key)
                ? valuesAfter[key]
                : undefined;
              if (equalJsonData(left, right)) return null;
              const field = `values.${key}`;
              const entity = step.workObjectRef;
              const attribute =
                typeof entity === 'string' &&
                (!a || !b || a.workObjectRef === b.workObjectRef)
                  ? stepAttribute?.(entity, key)
                  : undefined;
              return (
                <li key={key}>
                  <ChangeValue
                    label={attribute?.label ?? fieldLabel(field)}
                    before={left}
                    after={right}
                    attribute={attribute}
                  />
                </li>
              );
            },
          )}
          {a &&
            b &&
            Array.from(
              new Set([...Object.keys(a), ...Object.keys(b)]),
              (field) => {
                if (
                  field === 'id' ||
                  field === 'values' ||
                  equalJsonData(a[field], b[field])
                )
                  return null;
                const label = fieldLabel(field);
                return (
                  <li key={field}>
                    {field === 'sequence' ||
                    field === 'activity' ||
                    field === 'asOf' ||
                    field === 'narration' ? (
                      <ChangeValue
                        label={label}
                        before={a[field]}
                        after={b[field]}
                      />
                    ) : (
                      `${label}已调整`
                    )}
                  </li>
                );
              },
            )}
        </ul>
      </li>,
    );
  }
  return rows.length ? (
    <ul className="flex flex-col gap-2">{rows}</ul>
  ) : (
    <p>步骤已调整。</p>
  );
}

export function Changes({
  diff,
  impact,
  stepAttribute,
}: Pick<Preview, 'diff' | 'impact'> & { stepAttribute?: StepAttribute }) {
  return (
    <>
      {!!diff.length && (
        <ul className="flex flex-col gap-1 pl-3" aria-label="差异">
          {diff.map((change, index) => (
            <li
              key={`${change.ref.kind}:${change.ref.id}:${change.field}:${index}`}
            >
              {change.field === 'steps' ? (
                <StepChanges change={change} stepAttribute={stepAttribute} />
              ) : (
                <ChangeValue
                  label={fieldLabel(change.field)}
                  before={'before' in change ? change.before : undefined}
                  after={'after' in change ? change.after : undefined}
                />
              )}
            </li>
          ))}
        </ul>
      )}
      {impact.map(({ ref, summary }, index) => (
        <p key={`${ref.kind}:${ref.id}:${index}`}>影响：{summary}</p>
      ))}
    </>
  );
}

function Sources({
  chat,
  rows,
  latest,
  citedOnly = false,
}: {
  chat: Chat;
  rows: SourceRow[];
  latest: boolean;
  citedOnly?: boolean;
}) {
  const { scope, locate } = chat;
  const [expanded, setExpanded] = useState(false);
  const [sourcesOnly, setSourcesOnly] = useState(false);
  const sourcesId = useId();
  const currentSource = ({ event }: SourceRow) =>
    event.taskId === chat.task?.id && event.base.revision === scope.revision;
  const linked = expanded
    ? rows.filter((row) => row.source.jump && currentSource(row))
    : [];
  const canLimitSources = linked.length > 0 && linked.length < rows.length;
  let shown = canLimitSources && sourcesOnly ? linked : rows;
  if (!expanded) {
    shown = [];
    for (const row of rows) {
      if (
        row.citation === undefined &&
        (citedOnly || !row.source.jump || !currentSource(row))
      )
        continue;
      shown.push(row);
      if (shown.length === 2) break;
    }
  }
  const relatedSteps = new Set<string>();
  if (latest && expanded) {
    for (const {
      source: { location },
    } of linked) {
      if (
        location?.kind === 'step' &&
        location.flowId === scope.selection?.flowId
      ) {
        relatedSteps.add(location.stepRef);
      }
    }
  }
  const canFilter =
    latest &&
    expanded &&
    (relatedSteps.size > 0 ||
      (scope.storyFiltered && rows.some(currentSource)));
  return (
    <section className="flex min-w-0 flex-col gap-2 text-xs" aria-label="来源">
      <div className="flex flex-wrap items-center gap-1">
        {shown.map((row) => {
          const { event, source, citation } = row;
          const stale = event.base.revision !== scope.revision;
          const current = currentSource(row);
          const attribute =
            source.location && current
              ? scope.sourceAttribute(source.location, source.field)
              : undefined;
          const name =
            source.fieldLabel ?? attribute?.label ?? fieldLabel(source.field);
          const title =
            source.title === name || source.title === source.field
              ? name
              : `${source.title} · ${name}`;
          const raw = source.value;
          const timestamp =
            expanded &&
            typeof raw === 'string' &&
            (source.field === 'asOf' ||
              (source.valueType ?? attribute?.valueType) === 'timestamp')
              ? formatBusinessTimestamp(raw)
              : undefined;
          const number = citation === undefined ? '' : `[${citation}] `;
          const example =
            source.provenance === 'simulation' ? ' · 模拟样例' : '';
          const label = `${number}${title}${example}`;
          return (
            <div
              key={`${event.sequence}:${source.ref.kind}:${source.ref.id}:${source.field}`}
              className="flex min-w-0 max-w-full flex-wrap items-center gap-1"
            >
              {source.jump && current ? (
                <Button
                  size="xs"
                  variant="outline"
                  className="h-auto max-w-full min-w-0 justify-start py-1 text-left whitespace-normal"
                  disabled={!scope.connected}
                  onClick={() => void locate(event, source.ref, source.field)}
                >
                  <FileText aria-hidden data-icon="inline-start" />
                  {label}
                </Button>
              ) : (
                <strong>
                  {label}
                  {!expanded && stale && ' · 来源已过期'}
                </strong>
              )}
              {expanded && (
                <>
                  <span className="text-muted-foreground">
                    {timestamp ? (
                      <time dateTime={String(raw)}>{timestamp}</time>
                    ) : (
                      valueText(raw, attribute)
                    )}
                    {stale && ' · 来源已过期'}
                  </span>
                  {timestamp && (
                    <Disclosure label="查看原值">
                      <code className="break-all">{String(raw)}</code>
                    </Disclosure>
                  )}
                </>
              )}
            </div>
          );
        })}
        <Button
          size="xs"
          variant="ghost"
          aria-expanded={expanded}
          onClick={() => setExpanded((open) => !open)}
        >
          {expanded ? '收起来源' : `全部来源（${rows.length}）`}
        </Button>
      </div>
      {(canLimitSources || canFilter) && (
        <div className="flex flex-wrap items-center gap-2">
          {canLimitSources && (
            <label className="flex items-center gap-1" htmlFor={sourcesId}>
              <input
                id={sourcesId}
                type="checkbox"
                checked={sourcesOnly}
                onChange={(e) => setSourcesOnly(e.target.checked)}
              />
              只看可定位来源（{linked.length}/{rows.length} 项）
            </label>
          )}
          {canFilter && (
            <Button
              size="xs"
              variant="outline"
              onClick={() =>
                scope.onSourceFilter(
                  scope.storyFiltered ? undefined : relatedSteps,
                )
              }
            >
              {scope.storyFiltered
                ? '查看全流程'
                : `在故事中仅看相关原件（${relatedSteps.size}/${scope.steps.length} 步）`}
            </Button>
          )}
        </div>
      )}
    </section>
  );
}

function Locate({
  chat,
  event,
  ref,
  location,
  field,
  showTitle,
}: {
  chat: Chat;
  event: Commit | Replay;
  ref: ModelingRef;
  location: ModelingSourceLocation;
  field: 'change' | 'rehearsal';
  showTitle?: boolean;
}) {
  const { scope } = chat;
  const step =
    location.kind === 'step' && location.flowId === scope.selection?.flowId
      ? scope.steps.find(({ ref }) => ref === location.stepRef)
      : undefined;
  return (
    <Button
      size="xs"
      variant="outline"
      className="h-auto max-w-full min-w-0 justify-start py-1 text-left whitespace-normal"
      disabled={!scope.connected}
      onClick={() => void chat.locate(event, ref, field)}
    >
      <LocateFixed aria-hidden data-icon="inline-start" />
      {step && !showTitle
        ? `定位第 ${step.sequence} 步`
        : `定位${location.title}`}
    </Button>
  );
}

function StoryChecks({
  runs,
  phase,
}: {
  runs: Preview['rehearsals'] | Commit['rehearsals'];
  phase: '预检' | '保存后';
}) {
  if (!runs?.length) return null;
  return (
    <ul
      className="grid gap-1 text-xs wrap-anywhere"
      aria-label={`${phase}验证`}
    >
      {runs.map((run, index) => {
        const status = modelingVerificationStatus(run);
        return (
          <li key={index}>
            {phase} · {run.composition && '组合故事'}「{run.title}」 ·{' '}
            <span className={verificationTone[status]}>
              {verificationLabel[status]}
            </span>
            {run.totalCount > 0 &&
              ` · ${run.compiledCount}/${run.totalCount} 步`}
          </li>
        );
      })}
    </ul>
  );
}

function PreviewDetails({
  preview,
  stepAttribute,
}: {
  preview: Preview;
  stepAttribute?: StepAttribute;
}) {
  return (
    <>
      <Changes
        diff={preview.diff}
        impact={preview.impact}
        stepAttribute={stepAttribute}
      />
      {!!preview.requiredApprovals.length && (
        <p>
          需重新核对：
          {preview.requiredApprovals.map(({ summary }) => summary).join('；')}
        </p>
      )}
      {preview.gaps.map(({ message }, index) => (
        <p key={index}>缺口：{message}</p>
      ))}
    </>
  );
}

function Precheck({
  preview,
  scope,
  unknown,
}: {
  preview: Preview;
  scope: Chat['scope'];
  unknown: boolean;
}) {
  return (
    <div className="rounded-lg border border-border px-3 py-2">
      <StoryChecks runs={preview.rehearsals} phase="预检" />
      <Disclosure label={unknown ? '查看待查证变更' : '预检差异 · 未保存'}>
        <p className="text-muted-foreground">
          依据版本 v{preview.base.revision} · {preview.diff.length} 项差异
        </p>
        <PreviewDetails
          preview={preview}
          stepAttribute={
            preview.base.revision === scope.revision
              ? scope.stepAttribute
              : undefined
          }
        />
        {!preview.diff.length && !preview.gaps.length && <p>没有模型差异。</p>}
      </Disclosure>
      {preview.base.revision !== scope.revision && (
        <p className="text-xs text-warning">预检已过期，需重新核对当前版本。</p>
      )}
    </div>
  );
}

function replayNotRun(rehearsal: Replay) {
  if (
    rehearsal.mode !== 'replay' ||
    rehearsal.passed ||
    rehearsal.totalCount > 0
  )
    return;
  const gap = rehearsal.gaps[0];
  if (gap?.code === 'replay.stale') return '模型版本已变化，未能回放。';
  if (gap?.code !== 'replay.denied') return;
  switch (gap.message) {
    case 'scope.denied':
    case 'grant.revoked':
      return '当前权限不允许回放。';
    case 'replay.cancelled':
      return '回放已取消，未取得回放结果。';
    default:
      return '未能取得模型回放结果。';
  }
}

function Rehearsal({
  chat,
  rehearsal,
  saved = false,
}: {
  chat: Chat;
  rehearsal: Replay;
  saved?: boolean;
}) {
  const { scope } = chat;
  const notRun = replayNotRun(rehearsal);
  if (notRun)
    return (
      <section
        className="flex min-w-0 flex-col gap-1 text-xs"
        aria-label="演练结果"
      >
        <p className="font-medium text-warning">模型回放未执行 · 验证未完成</p>
        <p className="text-muted-foreground">
          {notRun}
          {saved && '已有的保存回执仍然有效。'}
        </p>
        <Disclosure label="查看技术详情">
          <p>依据版本 v{rehearsal.base.revision}</p>
          {rehearsal.gaps.map(({ code, message }, index) => (
            <p key={index}>
              <code>{code}</code> · {message}
            </p>
          ))}
        </Disclosure>
      </section>
    );
  const stale = rehearsal.base.revision !== scope.revision;
  const whatIf = rehearsal.mode === 'what_if';
  const canLocate = !stale && rehearsal.taskId === chat.task?.id;
  const status = modelingVerificationStatus(rehearsal);
  const ruleChanges: Change[] = [];
  const differences: Change[] = [];
  for (const diff of rehearsal.differences ?? []) {
    (diff.field.startsWith('rules.') ? ruleChanges : differences).push(diff);
  }
  const [firstGap, ...otherGaps] = rehearsal.gaps;
  const failure = rehearsal.firstFailure;
  const failureLocation =
    canLocate && failure ? rehearsal.stepLocations?.[failure.id] : undefined;
  const hasDetails =
    otherGaps.length > 0 || differences.length > 0 || ruleChanges.length > 0;
  return (
    <section
      className="flex min-w-0 flex-col gap-1 text-xs"
      aria-label="演练结果"
    >
      <p className={`font-medium ${verificationTone[status]}`}>
        {whatIf ? '假设推演 · 不写回模型' : '模型回放'} ·{' '}
        {whatIf
          ? scenarioSummary(rehearsal, changedScenarioOutput(differences))
          : verificationLabel[status]}
        {rehearsal.totalCount > 0 &&
          ` · ${rehearsal.compiledCount}/${rehearsal.totalCount} 步`}
      </p>
      {status !== 'narrative_only' &&
      (!whatIf || rehearsal.provenance === 'simulation') ? (
        <p className="text-muted-foreground">
          {rehearsal.provenance === 'simulation' &&
            '含模拟样例，不能据此确认实际业务记录。'}
          {!whatIf && '回放不是 HTTP 验收。'}
        </p>
      ) : null}
      {stale && <p className="text-warning">模型有新版本，待重新核算。</p>}
      {firstGap && <p>{firstGap.message}</p>}
      {failure && failureLocation && (
        <div className="flex flex-wrap gap-2">
          <Locate
            chat={chat}
            event={rehearsal}
            ref={failure}
            location={failureLocation}
            field="rehearsal"
          />
        </div>
      )}
      {rehearsal.reads?.length ? (
        <Disclosure label={`读取核验（${rehearsal.reads.length}）`}>
          <ol className="divide-y divide-border wrap-anywhere">
            {rehearsal.reads.map(({ ref, read }) => {
              const location = rehearsal.stepLocations?.[ref.id];
              const outcome = read.result;
              return (
                <li key={ref.id} className="flex flex-col gap-1 py-2">
                  <p className="font-medium">
                    {read.resource} ·{' '}
                    {outcome.kind === 'rejected'
                      ? `拒绝 ${outcome.status} · ${outcome.code ?? '未提供原因码'}`
                      : outcome.kind === 'collection'
                        ? `返回 ${outcome.count} 项`
                        : '允许读取'}
                  </p>
                  {outcome.kind === 'allowed' && read.entitlement && (
                    <p>本次主体、目标与权益通过读取校验</p>
                  )}
                  {outcome.kind === 'rejected' && outcome.reason && (
                    <p>
                      {
                        {
                          policy: '操作授权或实例条件未通过',
                          ownership: '本人范围校验未通过',
                          simulation: '模拟授权未匹配主体、目标与权益快照',
                        }[outcome.reason]
                      }
                    </p>
                  )}
                  <p>
                    {read.role} ·{' '}
                    {read.actor === 'primary' &&
                    rehearsal.provenance === 'simulation'
                      ? '模拟主体槽 primary'
                      : read.actor || '无具体主体'}{' '}
                    ·{' '}
                    {
                      {
                        public: '公开读取',
                        own: '本人范围',
                        authorized: '按授权条件核验',
                      }[read.scope]
                    }
                  </p>
                  {read.target && (
                    <p>
                      {outcome.kind === 'collection' ? '上级' : '目标'} ·{' '}
                      {read.target}
                    </p>
                  )}
                  {read.entitlement && <p>权益 · {read.entitlement}</p>}
                  {read.asOf && <time dateTime={read.asOf}>{read.asOf}</time>}
                  {location?.kind === 'step' && (
                    <p className="text-muted-foreground">{location.stepRef}</p>
                  )}
                </li>
              );
            })}
          </ol>
        </Disclosure>
      ) : null}
      {(!saved || hasDetails) && (
        <Disclosure label={whatIf ? '查看推演' : '查看回放'}>
          {!saved && (
            <p className="text-muted-foreground">
              依据版本 v{rehearsal.base.revision}
            </p>
          )}
          {otherGaps.map(({ message }, index) => (
            <p key={index}>{message}</p>
          ))}
          {differences.map((change, index) => {
            const location =
              change.ref.kind === 'step'
                ? rehearsal.stepLocations?.[change.ref.id]
                : undefined;
            const attribute =
              canLocate && location
                ? scope.sourceAttribute(location, change.field)
                : undefined;
            return (
              <div
                key={index}
                className="flex flex-wrap items-center gap-x-2 gap-y-1 tabular-nums"
              >
                {location?.kind === 'step' && <span>{location.stepRef}</span>}
                {change.field === 'evidence' ? (
                  '移除输入凭证'
                ) : (
                  <ChangeValue
                    label={`${change.field.startsWith('input.') ? '输入 · ' : ''}${attribute?.label ?? fieldLabel(change.field)}`}
                    before={'before' in change ? change.before : undefined}
                    after={'after' in change ? change.after : undefined}
                    attribute={attribute}
                  />
                )}
                {canLocate && location && (
                  <Locate
                    chat={chat}
                    event={rehearsal}
                    ref={change.ref}
                    location={location}
                    field="rehearsal"
                  />
                )}
              </div>
            );
          })}
          {!!ruleChanges.length && (
            <Disclosure label={`规则求值变化（${ruleChanges.length} 项）`}>
              <ul className="flex flex-col gap-1 pl-3">
                {ruleChanges.map((change, index) => (
                  <li key={index}>
                    <ChangeValue
                      label={fieldLabel(change.field.slice(6))}
                      before={'before' in change ? change.before : undefined}
                      after={'after' in change ? change.after : undefined}
                    />
                  </li>
                ))}
              </ul>
            </Disclosure>
          )}
        </Disclosure>
      )}
    </section>
  );
}

function Saved({
  chat,
  receipt,
  canUndo,
  latest,
}: {
  chat: Chat;
  receipt: Extract<ModelingReceipt, { kind: 'save' }>;
  canUndo: boolean;
  latest: boolean;
}) {
  const { commit, preview, replays, sources } = receipt;
  const { scope, begin, unavailable } = chat;
  const { base, checkpoint } = commit;
  const stale = base.revision !== scope.revision;
  const canLocate = !stale && commit.taskId === chat.task?.id;
  const stepLocations = commit.steps;
  const locatable = canLocate && stepLocations ? [...stepLocations] : [];
  if (canLocate && commit.locations) {
    const stepIds = new Set(stepLocations?.map(({ ref }) => ref.id));
    for (const ref of commit.changes) {
      const location = commit.locations[ref.id];
      if (location && !stepIds.has(ref.id)) locatable.push({ ref, location });
    }
  }
  const [primaryLocation, ...remainingLocations] = locatable;
  const firstTitle =
    primaryLocation?.location.title ??
    stepLocations?.[0]?.location.title ??
    (commit.changes[0] && commit.locations?.[commit.changes[0].id]?.title) ??
    preview?.impact[0]?.summary;
  const undoable = canUndo && !stale && checkpoint.kind === 'checkpoint';
  const failedCheck = commit.checks.some(
    ({ passed, code }) => !passed && code !== 'rehearsal.replay',
  );
  const verificationUnavailable = commit.checks.some(
    ({ code }) => code === 'verification.unavailable',
  );
  const stepAttribute = stale ? undefined : scope.stepAttribute;
  const { stories, operations } = commit.storyChanges ?? {};
  const storySummary = [
    stories && `${stories} 个故事`,
    operations && `${operations} 个操作`,
  ]
    .filter(Boolean)
    .join(' · ');
  const categories = new Map<string, number>();
  let categorized = 0;
  for (const { kind } of commit.changes) {
    const category = changeCategory[kind];
    if (category) {
      categories.set(category, (categories.get(category) ?? 0) + 1);
      categorized++;
    }
  }
  const summary = Array.from(
    categories,
    ([category, count]) => `${count} ${category}`,
  ).join('、');
  return (
    <section
      aria-label={`已保存版本 ${base.revision}`}
      className="flex min-w-0 flex-col gap-2 rounded-lg border border-border px-3 py-2"
    >
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
        <span className="inline-flex items-center gap-1 font-semibold text-success">
          <CircleCheck aria-hidden className="size-3.5" />
          已保存版本 {base.revision}
        </span>
        {!storySummary && firstTitle && <span>{firstTitle}</span>}
        {stale && <span className="text-muted-foreground">历史版本</span>}
      </p>
      {storySummary && (
        <p className="text-xs text-muted-foreground">变更 {storySummary}</p>
      )}
      {(primaryLocation || undoable) && (
        <div className="flex flex-wrap items-center gap-2">
          {primaryLocation && (
            <Locate
              chat={chat}
              event={commit}
              {...primaryLocation}
              field="change"
            />
          )}
          {undoable && (
            <Button
              size="xs"
              variant="outline"
              disabled={unavailable}
              onClick={() =>
                begin({
                  kind: 'undo',
                  base,
                  checkpoint: { kind: 'checkpoint', id: checkpoint.id },
                })
              }
            >
              <Undo2 aria-hidden data-icon="inline-start" />
              撤销本次修改
            </Button>
          )}
        </div>
      )}
      <StoryChecks runs={commit.rehearsals} phase="保存后" />
      {!commit.rehearsals?.length &&
        commit.checks.map(({ code, passed, message }, index) => {
          if (code !== 'rehearsal.replay' || passed) return null;
          const status =
            message === 'no_steps' ? 'narrative_only' : 'incomplete';
          return (
            <p key={index} className={`text-xs ${verificationTone[status]}`}>
              保存后 · {verificationLabel[status]}
            </p>
          );
        })}
      {failedCheck && (
        <p
          role={
            latest && !stale && commit.taskId === chat.task?.id
              ? 'alert'
              : undefined
          }
          className="text-xs text-warning"
        >
          {verificationUnavailable ? '验证未完成。' : '保存后检查未通过。'}
        </p>
      )}
      <Disclosure label={preview ? '查看差异' : '查看已保存变更'}>
        <p className="text-muted-foreground">
          {commit.changes.length} 个模型对象变更
        </p>
        {summary && (
          <p className="text-muted-foreground">
            {categorized < commit.changes.length && '其中：'}
            {summary}
          </p>
        )}
        {!!remainingLocations.length && (
          <div className="flex flex-wrap gap-1">
            {remainingLocations.map(({ ref, location }) => (
              <Locate
                key={`${ref.kind}:${ref.id}`}
                chat={chat}
                event={commit}
                ref={ref}
                location={location}
                field="change"
                showTitle
              />
            ))}
          </div>
        )}
        {preview ? (
          <>
            <StoryChecks runs={preview.rehearsals} phase="预检" />
            <PreviewDetails preview={preview} stepAttribute={stepAttribute} />
          </>
        ) : commit.changes.length ? (
          <ul className="flex flex-col gap-1 pl-3" aria-label="变更对象">
            {commit.changes.map((ref) => (
              <li key={`${ref.kind}:${ref.id}`}>
                {commit.locations?.[ref.id]?.title ??
                  refText[ref.kind] ??
                  '模型记录'}
              </li>
            ))}
          </ul>
        ) : null}
        {!!commit.checks.length && (
          <ul className="flex flex-col gap-1 pl-3" aria-label="保存后检查">
            {commit.checks.map(({ code, passed, message }, index) => (
              <li
                key={`${code}:${index}`}
                className={!passed ? 'text-warning' : undefined}
              >
                {Object.hasOwn(checkText, code) ? checkText[code] : code}：
                {code === 'rehearsal.replay' && message === 'no_steps'
                  ? verificationLabel.narrative_only
                  : passed
                    ? '通过'
                    : '未通过'}
                {message && ` · ${message}`}
              </li>
            ))}
          </ul>
        )}
      </Disclosure>
      {replays.map((rehearsal) => (
        <Rehearsal
          key={rehearsal.sequence}
          chat={chat}
          rehearsal={rehearsal}
          saved
        />
      ))}
      {!!sources.length && (
        <Sources chat={chat} rows={sources} latest={latest} />
      )}
    </section>
  );
}

export function ModelingEvidence({
  chat,
  turn,
  latest,
  receipt,
}: EvidenceProps) {
  const { task } = chat;
  switch (receipt.kind) {
    case 'precheck':
      return (
        <Precheck
          preview={receipt.preview}
          scope={chat.scope}
          unknown={receipt.unknown}
        />
      );
    case 'save':
      return (
        <Saved
          chat={chat}
          receipt={receipt}
          canUndo={
            latest &&
            receipt.commit === turn.commits.at(-1) &&
            !!task &&
            receipt.commit.taskId === task.id &&
            task.mode === 'W'
          }
          latest={latest}
        />
      );
    case 'replay':
      if (
        receipt.rehearsal.mode === 'what_if' &&
        receipt.rehearsal.base.revision !== chat.scope.revision
      )
        return null;
      return (
        <div className="rounded-lg border border-border px-3 py-2">
          <Rehearsal chat={chat} rehearsal={receipt.rehearsal} />
        </div>
      );
    case 'sources':
      return (
        <Sources
          chat={chat}
          rows={receipt.sources}
          latest={latest}
          citedOnly={
            !!turn.blocked?.proposal ||
            !!turn.finished?.unresolved?.length ||
            !!turn.finished?.cited
          }
        />
      );
  }
}
