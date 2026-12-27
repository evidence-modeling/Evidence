import { useId, useState, type ReactNode } from 'react';
import { CircleCheck, FileText, LocateFixed, Undo2 } from 'lucide-react';
import { Button } from '@evidence/desktop-ui-kit';
import { formatBusinessQuantity } from '@evidence/model-core';
import type {
  ModelingRef,
  ModelingSourceLocation,
  ModelingWorkbenchEvent,
} from '@evidence/protocol/modeling';
import {
  equalJsonData,
  isRecord,
  JSON_VALUE_SCHEMAS,
  type AttributeAST,
} from '@evidence/schema';
import type { ModelingConversationState } from './useModelingConversation';

type Chat = Pick<
  ModelingConversationState,
  'locate' | 'begin' | 'task' | 'mode' | 'sameSelection' | 'unavailable'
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
type Turn = NonNullable<ModelingConversationState['active']>;
type SourceRow = Turn['sources'][number];
type Preview = Extract<ModelingWorkbenchEvent, { kind: 'draft.checked' }>;
type Commit = Extract<ModelingWorkbenchEvent, { kind: 'model.committed' }>;
type Replay = Extract<ModelingWorkbenchEvent, { kind: 'rehearsal.finished' }>;
type Change = Preview['diff'][number];
type EvidenceProps = { chat: Chat; turn: Turn; latest: boolean };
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
  requestTransitions: '请求状态变化',
  rejectedBy: '拒绝依据',
};
const refText: Partial<Record<ModelingRef['kind'], string>> = {
  context: '业务范围',
  entity: '实体',
  relationship: '关系',
  role: '角色',
  rule: '规则',
  story: '故事',
  journey: '业务旅程',
  step: '步骤',
  example: '案例',
  assumption: '假设',
  dispute: '待讨论事项',
};
const checkText: Record<string, string> = {
  'persistence.reread': '保存后回读',
  'model.strict': '模型校验',
  'rehearsal.replay': '保存检查 · 受影响故事回放',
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
}: {
  chat: Chat;
  rows: SourceRow[];
  latest: boolean;
}) {
  const { scope, locate } = chat;
  const [expanded, setExpanded] = useState(false);
  const [sourcesOnly, setSourcesOnly] = useState(false);
  const sourcesId = useId();
  const linked = rows.filter(
    ({ event, source }) =>
      source.jump &&
      event.taskId === chat.task?.id &&
      event.base.revision === scope.revision,
  );
  const shown = expanded
    ? sourcesOnly
      ? linked
      : rows
    : rows.filter(({ source }) => source.jump).slice(0, 2);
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
    (relatedSteps.size > 0 ||
      (scope.storyFiltered &&
        rows.some(
          ({ event }) =>
            event.taskId === chat.task?.id &&
            event.base.revision === scope.revision,
        )));
  return (
    <section className="flex min-w-0 flex-col gap-2 text-xs" aria-label="来源">
      <div className="flex flex-wrap items-center gap-1">
        {shown.map(({ event, source }) => {
          const stale = event.base.revision !== scope.revision;
          const attribute =
            source.location && !stale
              ? scope.sourceAttribute(source.location, source.field)
              : undefined;
          const name =
            source.fieldLabel ?? attribute?.label ?? fieldLabel(source.field);
          const label =
            source.title === name ? name : `${source.title} · ${name}`;
          return (
            <div
              key={`${event.sequence}:${source.ref.kind}:${source.ref.id}:${source.field}`}
              className="flex min-w-0 max-w-full flex-wrap items-center gap-1"
            >
              {source.jump ? (
                <Button
                  size="xs"
                  variant="outline"
                  className="h-auto max-w-full min-w-0 justify-start py-1 text-left whitespace-normal"
                  disabled={
                    !scope.connected || stale || event.taskId !== chat.task?.id
                  }
                  onClick={() => void locate(event, source.ref, source.field)}
                >
                  <FileText aria-hidden data-icon="inline-start" />
                  {label}
                </Button>
              ) : (
                <strong>{label}</strong>
              )}
              {expanded && (
                <span className="text-muted-foreground">
                  {valueText(source.value, attribute)}
                  {stale && ' · 来源已过期'}
                </span>
              )}
            </div>
          );
        })}
        <Button
          size="xs"
          variant="ghost"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? '收起来源' : `全部来源（${rows.length}）`}
        </Button>
      </div>
      {expanded && (
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-1" htmlFor={sourcesId}>
            <input
              id={sourcesId}
              type="checkbox"
              checked={sourcesOnly}
              onChange={(e) => setSourcesOnly(e.target.checked)}
            />
            只看可定位原件（{linked.length}/{rows.length} 项）
          </label>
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
  const current =
    event.taskId === chat.task?.id && event.base.revision === scope.revision;
  const step =
    current &&
    location.kind === 'step' &&
    location.flowId === scope.selection?.flowId
      ? scope.steps.find(({ ref }) => ref === location.stepRef)
      : undefined;
  return (
    <Button
      size="xs"
      variant="outline"
      className="h-auto max-w-full min-w-0 justify-start py-1 text-left whitespace-normal"
      disabled={!scope.connected || !current}
      onClick={() => void chat.locate(event, ref, field)}
    >
      <LocateFixed aria-hidden data-icon="inline-start" />
      {step && !showTitle
        ? `定位第 ${step.sequence} 步`
        : `定位${location.title}`}
    </Button>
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
      <Disclosure
        label={unknown ? '预检差异 · 保存待核实' : '预检差异 · 未保存'}
      >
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

function Rehearsal({
  chat,
  rehearsal,
  canExit,
}: {
  chat: Chat;
  rehearsal: Replay;
  canExit: boolean;
}) {
  const { scope, begin, unavailable, sameSelection } = chat;
  const stale = rehearsal.base.revision !== scope.revision;
  const whatIf = rehearsal.mode === 'what_if';
  const ruleChanges: Change[] = [];
  const differences: Change[] = [];
  for (const diff of rehearsal.differences ?? []) {
    (diff.field.startsWith('rules.') ? ruleChanges : differences).push(diff);
  }
  const [firstGap, ...otherGaps] = rehearsal.gaps;
  const failure = rehearsal.firstFailure;
  const failureLocation = failure
    ? rehearsal.stepLocations?.[failure.id]
    : undefined;
  return (
    <section
      className="flex min-w-0 flex-col gap-1 text-xs"
      aria-label="演练结果"
    >
      <p
        className={
          rehearsal.passed
            ? 'font-medium text-success'
            : 'font-medium text-warning'
        }
      >
        {whatIf
          ? `假设推演 · 不写回模型 · ${rehearsal.passed ? '通过' : '存在缺口'}`
          : rehearsal.passed
            ? '正式回放 · 通过'
            : '正式回放未通过'}
        {' · '}
        {rehearsal.compiledCount}/{rehearsal.totalCount} 步
      </p>
      {stale && <p className="text-warning">模型有新版本，待重新核算。</p>}
      {!rehearsal.passed && firstGap && <p>{firstGap.message}</p>}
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
      <Disclosure label={whatIf ? '查看推演' : '查看回放'}>
        <p className="text-muted-foreground">
          依据版本 v{rehearsal.base.revision}
        </p>
        {(rehearsal.passed ? rehearsal.gaps : otherGaps).map(
          ({ message }, index) => (
            <p key={index}>{message}</p>
          ),
        )}
        {differences.map((change, index) => {
          const location =
            !stale && change.ref.kind === 'step'
              ? rehearsal.stepLocations?.[change.ref.id]
              : undefined;
          const attribute =
            location && scope.sourceAttribute(location, change.field);
          return (
            <p key={index} className="tabular-nums">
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
            </p>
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
      {canExit && whatIf && rehearsal.taskId === chat.task?.id && (
        <div>
          <Button
            size="xs"
            variant="outline"
            disabled={unavailable || !sameSelection}
            onClick={() => begin({ kind: 'replay' })}
          >
            退出推演，查看正式模型
          </Button>
        </div>
      )}
    </section>
  );
}

type SavedReceipt = {
  commit: Commit;
  preview?: Preview;
  replays: Replay[];
  sources: SourceRow[];
};

function Saved({
  chat,
  receipt,
  canUndo,
  newestReplay,
  latest,
}: {
  chat: Chat;
  receipt: SavedReceipt;
  canUndo: boolean;
  newestReplay: Replay | undefined;
  latest: boolean;
}) {
  const { commit, preview, replays, sources } = receipt;
  const { scope, begin, unavailable } = chat;
  const { base, checkpoint } = commit;
  const stale = base.revision !== scope.revision;
  const stepLocations = commit.steps;
  const locatable = [...(stepLocations ?? [])];
  if (commit.locations) {
    const stepIds = new Set(stepLocations?.map(({ ref }) => ref.id));
    for (const ref of commit.changes) {
      const location = commit.locations[ref.id];
      if (location && !stepIds.has(ref.id)) locatable.push({ ref, location });
    }
  }
  const [primaryLocation, ...remainingLocations] = locatable;
  const firstTitle =
    primaryLocation?.location.title ?? preview?.impact[0]?.summary;
  const undoable = canUndo && !stale && checkpoint.kind === 'checkpoint';
  const failedCheck = commit.checks.find(({ passed }) => !passed);
  const stepAttribute = stale ? undefined : scope.stepAttribute;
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
        {firstTitle && <span>{firstTitle}</span>}
        <span className="text-muted-foreground">
          {commit.changes.length} 项变更{stale && ' · 历史版本'}
        </span>
      </p>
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
      {failedCheck && (
        <p className="text-xs text-warning">已保存，但保存后检查未通过。</p>
      )}
      <Disclosure label={preview ? '查看差异' : '查看已保存变更'}>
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
          <PreviewDetails preview={preview} stepAttribute={stepAttribute} />
        ) : (
          <>
            <p className="text-muted-foreground">
              本次回执没有对应的预检差异记录。
            </p>
            <ul className="flex flex-col gap-1 pl-3" aria-label="变更对象">
              {commit.changes.map((ref) => (
                <li key={`${ref.kind}:${ref.id}`}>
                  {commit.locations?.[ref.id]?.title ??
                    refText[ref.kind] ??
                    '模型记录'}
                </li>
              ))}
            </ul>
          </>
        )}
        {!!commit.checks.length && (
          <ul className="flex flex-col gap-1 pl-3" aria-label="保存后检查">
            {commit.checks.map(({ code, passed, message }, index) => (
              <li
                key={`${code}:${index}`}
                className={!passed ? 'text-warning' : undefined}
              >
                {Object.hasOwn(checkText, code) ? checkText[code] : code}：
                {passed ? '通过' : '未通过'}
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
          canExit={latest && rehearsal === newestReplay}
        />
      ))}
      {!!sources.length && (
        <Sources chat={chat} rows={sources} latest={latest} />
      )}
    </section>
  );
}

export function ModelingEvidence({ chat, turn, latest }: EvidenceProps) {
  const { commits, previews, rehearsals, sources, finished, blocked } = turn;
  if (!commits.length && !previews.length && !rehearsals.length) {
    return sources.length ? (
      <Sources chat={chat} rows={sources} latest={latest} />
    ) : null;
  }

  const rows: Array<Preview | Commit | Replay | SourceRow> = [
    ...previews,
    ...commits,
    ...rehearsals,
    ...sources,
  ];
  rows.sort(
    (left, right) =>
      ('event' in left ? left.event : left).sequence -
      ('event' in right ? right.event : right).sequence,
  );
  const latestPreview = new Map<string, Preview>();
  const saved = new Map<number, SavedReceipt>();
  const savedByBase = new Map<string, SavedReceipt>();
  const paired = new Set<number>();
  const standalone: SourceRow[] = [];
  for (const row of rows) {
    const event = 'event' in row ? row.event : row;
    const baseKey = `${event.taskId}:${event.base.revision}:${event.base.digest}`;
    if ('event' in row) {
      (savedByBase.get(baseKey)?.sources ?? standalone).push(row);
    } else if (row.kind === 'draft.checked') {
      latestPreview.set(row.operationId, row);
    } else if (row.kind === 'model.committed') {
      const preview = latestPreview.get(row.operationId);
      if (preview) {
        paired.add(preview.sequence);
        latestPreview.delete(row.operationId);
      }
      const receipt: SavedReceipt = {
        commit: row,
        preview,
        replays: [],
        sources: [],
      };
      saved.set(row.sequence, receipt);
      savedByBase.set(baseKey, receipt);
    } else {
      const receipt = savedByBase.get(baseKey);
      if (receipt) {
        receipt.replays.push(row);
        paired.add(row.sequence);
      }
    }
  }
  const latestCommit = commits.at(-1);
  const newestReplay = rehearsals.at(-1);
  const activeProposal = latest ? blocked?.proposal : undefined;
  const proposalPreview =
    activeProposal && latestPreview.get(activeProposal.operationId);
  const { task } = chat;
  return (
    <div className="flex min-w-0 flex-col gap-2 [overflow-wrap:anywhere]">
      {rows.map((event) => {
        if ('event' in event) return null;
        switch (event.kind) {
          case 'draft.checked':
            if (paired.has(event.sequence) || event === proposalPreview)
              return null;
            return (
              <Precheck
                key={event.sequence}
                preview={event}
                scope={chat.scope}
                unknown={
                  blocked?.reason === 'unknown' &&
                  (blocked.operationId === event.operationId ||
                    (!blocked.operationId && event === previews.at(-1)))
                }
              />
            );
          case 'model.committed':
            return (
              <Saved
                key={event.sequence}
                chat={chat}
                receipt={saved.get(event.sequence)!}
                canUndo={
                  latest &&
                  event === latestCommit &&
                  !!task &&
                  event.taskId === task.id &&
                  chat.sameSelection &&
                  chat.mode === task.mode
                }
                newestReplay={newestReplay}
                latest={latest}
              />
            );
          case 'rehearsal.finished':
            return paired.has(event.sequence) ? null : (
              <div
                key={event.sequence}
                className="rounded-lg border border-border px-3 py-2"
              >
                <Rehearsal
                  chat={chat}
                  rehearsal={event}
                  canExit={latest && event === newestReplay}
                />
              </div>
            );
        }
      })}
      {!!standalone.length && (
        <Sources chat={chat} rows={standalone} latest={latest} />
      )}
      {!!commits.length && finished?.status === 'failed' && !turn.answer && (
        <p className="text-xs text-warning">
          变更已保存，但回答中断，未能给出最终结论。
        </p>
      )}
    </div>
  );
}
