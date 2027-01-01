import { useState } from 'react';
import { useQueries } from '@tanstack/react-query';
import {
  Button,
  Input,
  SelectField,
  SelectItem,
} from '@evidence/desktop-ui-kit';
import type { ComparisonCaseInput } from '@evidence/desktop-contracts/discussions';
import type { FlowScenarioTrace } from '@evidence/model-core';
import type { EditorSessionState } from '../../state/useEditorSession';
import type { WorkbenchHealth } from './useWorkbenchHealth';
import {
  ambiguousConditions,
  caseResult,
  expectationsConflict,
  scenarioInputIdentity,
  scenarioOutputAt,
  scenarioReplayQuery,
  scenarioSummary,
  sharedScenarioCalls,
} from './scenarioResults';
import { ScenarioTrial } from './ScenarioTrial';

const conditions = [
  ['inputSource', '输入来源（材料或记录位置）'],
  ['attribution', '预期提出者或材料位置'],
  ['subject', '业务对象与归属'],
  ['period', '适用期间'],
  ['currency', '币种（不适用请注明）'],
  ['unit', '计量单位（不适用请注明）'],
  ['trigger', '履约触发'],
  ['completion', '完成依据'],
] as const;

function ExpectationForm({
  state,
  base,
  flow,
  authoredFlow,
  save,
}: {
  state: EditorSessionState;
  base: FlowScenarioTrace;
  flow: FlowScenarioTrace;
  authoredFlow?: FlowScenarioTrace;
  save: WorkbenchHealth['discussions']['retainComparisonCase'];
}) {
  const [stepRef, setStepRef] = useState('');
  const [field, setField] = useState('');
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');
  const step = flow.steps.find(({ ref }) => ref === stepRef);
  const attributes = step && state.graph.getEntity(step.entityId)?.attributes;
  return (
    <form
      className="grid gap-2 rounded-md border p-3"
      onSubmit={async (event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const data = new FormData(form);
        const text = (name: string) => String(data.get(name) ?? '').trim();
        const attribute = attributes?.find(({ name }) => name === field);
        if (!step || !attribute || !conditions.every(([name]) => text(name)))
          return;
        if (!authoredFlow?.steps.some(({ ref }) => ref === stepRef)) {
          setNotice('找不到这个实例的原始输入，未保存预期。');
          return;
        }
        let expected: ComparisonCaseInput['expected'];
        try {
          const value: unknown = JSON.parse(text('expected'));
          if (
            value !== null &&
            typeof value !== 'boolean' &&
            typeof value !== 'string' &&
            !(typeof value === 'number' && Number.isFinite(value))
          )
            throw Error();
          expected = value;
        } catch {
          setNotice(
            '请输入一个值：数字、true、false、null，或用双引号包住的文字。',
          );
          return;
        }
        if (
          state.session.revision() !== state.persistenceRevision ||
          state.session.isDocumentLocked()
        )
          return;
        setSaving(true);
        setNotice('');
        try {
          if (
            await save({
              baseStoryId: base.flowId,
              storyId: flow.flowId,
              stepRef,
              entityId: step.entityId,
              field,
              valueType: attribute.valueType,
              inputSource: text('inputSource'),
              inputIdentity: scenarioInputIdentity(authoredFlow, stepRef),
              attribution: text('attribution'),
              subject: text('subject'),
              period: text('period'),
              currency: text('currency'),
              unit: text('unit'),
              trigger: text('trigger'),
              completion: text('completion'),
              revision: state.persistenceRevision,
              sourceDigest: state.sourceDigest,
              use: data.get('holdout') ? 'holdout' : 'regression',
              expected,
            })
          ) {
            form.reset();
            setStepRef('');
            setField('');
            setNotice('已保存到本机，尚未核对。');
          }
        } finally {
          setSaving(false);
        }
      }}
    >
      <fieldset disabled={saving} className="grid min-w-0 gap-2">
        <legend>案例 · {flow.flowTitle}</legend>
        <label className="grid gap-1">
          结果所在步骤
          <SelectField
            aria-label="结果所在步骤"
            placeholder="选择具体步骤或调用实例"
            disabled={saving}
            value={stepRef}
            onValueChange={(value) => {
              setStepRef(value);
              setField('');
            }}
          >
            {flow.steps.map((item) => (
              <SelectItem key={item.ref} value={item.ref}>
                {item.sequence} · {item.entityLabel} ·{' '}
                {item.instanceLabel ?? item.ref}
              </SelectItem>
            ))}
          </SelectField>
        </label>
        <label className="grid gap-1">
          核对字段
          <SelectField
            aria-label="核对字段"
            placeholder="选择字段"
            disabled={saving || !step}
            value={field}
            onValueChange={setField}
          >
            {attributes?.map(({ name, label }) => (
              <SelectItem key={name} value={name}>
                {label ?? name}
              </SelectItem>
            ))}
          </SelectField>
        </label>
        <label>
          预期值（文字用双引号）
          <Input name="expected" maxLength={2048} required />
        </label>
        <div className="grid gap-2 sm:grid-cols-2">
          {conditions.map(([name, label]) => (
            <label key={name}>
              {label}
              <Input name={name} maxLength={2048} required />
            </label>
          ))}
        </div>
        <label>
          <input type="checkbox" required />{' '}
          预期来自上述人员或材料，不是照抄本次模型输出。
        </label>
        <label>
          <input
            type="checkbox"
            name="holdout"
            defaultChecked={flow.flowId !== base.flowId}
          />{' '}
          保留为独立例，不用于本次修订
        </label>
        <Button type="submit" size="sm" disabled={saving || !field}>
          保存独立预期
        </Button>
      </fieldset>
      <p role="status">{notice}</p>
    </form>
  );
}

export function ComparisonChecks({
  state,
  base,
  variant,
  authoredFlows,
  discussions,
  available,
  onLocate,
}: {
  state: EditorSessionState;
  base: FlowScenarioTrace;
  variant?: FlowScenarioTrace;
  authoredFlows: readonly FlowScenarioTrace[];
  discussions: WorkbenchHealth['discussions'];
  available: boolean;
  onLocate: (flowId: string, stepRef: string, fieldName?: string) => void;
}) {
  const [form, setForm] = useState<'base' | 'variant'>();
  const [execution, setExecution] = useState<{
    revision: number;
    digest: string;
    nonce: string;
    cases: Set<string>;
  }>();
  const [changing, setChanging] = useState(false);
  const { persistenceRevision: revision } = state;
  const manual =
    execution?.revision === revision && execution.digest === state.sourceDigest
      ? execution
      : undefined;
  const cases = (discussions.comparisonCases ?? []).filter(
    ({ baseStoryId, storyId, use, sourceDigest }) =>
      baseStoryId === base.flowId &&
      (use === 'regression' ||
        sourceDigest !== state.sourceDigest ||
        storyId === base.flowId ||
        storyId === variant?.flowId),
  );
  const followup = cases.filter(
    ({ sourceDigest }) => sourceDigest !== state.sourceDigest,
  );
  const sharedCalls = sharedScenarioCalls(
    authoredFlows,
    manual
      ? cases.filter(
          ({ id, sourceDigest }) =>
            manual.cases.has(id) || sourceDigest !== state.sourceDigest,
        )
      : followup,
  );
  const targets = new Set([
    ...followup.map(({ storyId }) => storyId),
    ...sharedCalls.map(({ flow }) => flow.flowId),
  ]);
  if (manual) {
    targets.add(base.flowId);
    if (variant) targets.add(variant.flowId);
    for (const { storyId } of cases) targets.add(storyId);
  }
  const ids = [...targets];
  const results = useQueries({
    queries: ids.map((flowId) =>
      scenarioReplayQuery(
        state,
        flowId,
        available && discussions.ready,
        manual?.nonce,
      ),
    ),
  });
  const runs = new Map(ids.map((id, index) => [id, results[index]!]));
  const formFlow =
    form === 'base' ? base : form === 'variant' ? variant : undefined;
  return (
    <details className="rounded-md border p-3">
      <summary className="cursor-pointer font-medium">核对预期与回归</summary>
      <div className="mt-2 grid gap-2">
        <p>
          先从业务方或材料记录预期，再运行模型。不按金额对齐交易；每条预期只核对选定的实例、字段及条件。
        </p>
        <p>这里只核对模型。目标服务请在「交付」查看 HTTP 断言和运行回执。</p>
        {!available || !discussions.ready ? (
          <p role="status">
            {discussions.error || '等待当前保存版本与本机记录。'}
          </p>
        ) : (
          <>
            <div className="flex flex-wrap gap-2">
              <Button
                size="xs"
                variant="outline"
                onClick={() => setForm(form === 'base' ? undefined : 'base')}
              >
                记录主例预期
              </Button>
              {variant && (
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() =>
                    setForm(form === 'variant' ? undefined : 'variant')
                  }
                >
                  记录对照例预期
                </Button>
              )}
              <Button
                size="xs"
                variant="outline"
                onClick={() => {
                  setExecution({
                    revision,
                    digest: state.sourceDigest,
                    nonce: crypto.randomUUID(),
                    cases: new Set(cases.map(({ id }) => id)),
                  });
                }}
              >
                运行案例核对
              </Button>
              <Button
                size="xs"
                variant="outline"
                onClick={() => void discussions.exportArchive()}
              >
                导出本机记录
              </Button>
            </div>
            {formFlow && (
              <ExpectationForm
                key={`${formFlow.flowId}:${revision}`}
                state={state}
                base={base}
                flow={formFlow}
                authoredFlow={authoredFlows.find(
                  ({ flowId }) => flowId === formFlow.flowId,
                )}
                save={discussions.retainComparisonCase}
              />
            )}
            {manual &&
              [base, ...(variant ? [variant] : [])]
                .filter(
                  (flow) =>
                    !cases.some(({ storyId }) => storyId === flow.flowId),
                )
                .map((flow) => {
                  const result = runs.get(flow.flowId);
                  const run = result?.data;
                  return (
                    <div key={flow.flowId} role="status">
                      {flow.flowTitle} · 尚未核对（无独立预期） ·{' '}
                      {result?.isFetching
                        ? '运行中'
                        : run?.status === 'ok'
                          ? scenarioSummary(run)
                          : (run?.reason ?? result?.error?.message)}
                      {run?.status === 'ok' && (
                        <details>
                          <summary>查看模拟观察 · v{run.base.revision}</summary>
                          {run.gaps.map(({ ref, message }, index) => (
                            <p key={`gap:${index}`}>
                              {ref?.id} · {message}
                            </p>
                          ))}
                          {run.sources
                            .filter(
                              ({ field }) =>
                                field === 'result' ||
                                field.startsWith('values.'),
                            )
                            .map(({ ref, field, value }, index) => (
                              <p key={index}>
                                {ref.id} · {field}：{JSON.stringify(value)}
                              </p>
                            ))}
                        </details>
                      )}
                    </div>
                  );
                })}
            {sharedCalls.length > 0 && (
              <section aria-label="共享来源的调用" className="grid gap-2">
                <h3 className="font-medium">
                  共享来源的调用（{sharedCalls.length} 次）
                </h3>
                <p>每次调用单独回放。一个案例的预期不适用于其他调用。</p>
                <ul className="grid gap-2">
                  {sharedCalls.map(({ flow, step, fields }) => {
                    const result = runs.get(flow.flowId);
                    const run = !result?.isFetching ? result?.data : undefined;
                    return (
                      <li
                        key={`${flow.flowId}/${step.ref}`}
                        className="grid gap-1 rounded-md border p-2 wrap-anywhere"
                      >
                        <p className="font-medium">
                          {flow.flowTitle} ·{' '}
                          {step.instanceLabel && `${step.instanceLabel} · `}
                          {step.ref}
                        </p>
                        <p>
                          共享来源：{step.storyId}#{step.stepId}
                        </p>
                        <p role="status">
                          {result?.isFetching
                            ? '回放中'
                            : run?.status === 'ok'
                              ? `v${run.base.revision} · ${scenarioSummary(run)}`
                              : (run?.reason ??
                                result?.error?.message ??
                                '未回放')}
                        </p>
                        {[...fields].map((field) => {
                          const attribute = state.graph.attribute(
                            step.entityId,
                            field,
                          );
                          const label = attribute?.label ?? field;
                          const recorded = cases.some(
                            (item) =>
                              item.storyId === flow.flowId &&
                              item.stepRef === step.ref &&
                              item.field === field,
                          );
                          const actual =
                            run?.status === 'ok' && run.passed
                              ? scenarioOutputAt(run, {
                                  storyId: flow.flowId,
                                  stepRef: step.ref,
                                  field,
                                })
                              : undefined;
                          return (
                            <div
                              key={field}
                              className="flex flex-wrap items-center gap-x-2 gap-y-1"
                            >
                              <span>
                                {label}
                                {actual === undefined
                                  ? ''
                                  : ` · 模拟观察 ${JSON.stringify(actual)}`}{' '}
                                ·{' '}
                                {recorded
                                  ? '预期见下方案例'
                                  : '尚未核对（本对照无独立预期）'}
                              </span>
                              <Button
                                type="button"
                                size="xs"
                                variant="outline"
                                aria-label={`定位调用 · ${flow.flowTitle} · ${step.ref} · ${label}`}
                                onClick={() =>
                                  onLocate(
                                    flow.flowId,
                                    step.ref,
                                    attribute && field,
                                  )
                                }
                              >
                                定位调用
                              </Button>
                            </div>
                          );
                        })}
                      </li>
                    );
                  })}
                </ul>
              </section>
            )}
            {cases.length === 0 && !manual && (
              <p>尚未核对：没有已保存的预期。</p>
            )}
            {cases.map((item) => {
              const result = runs.get(item.storyId);
              const flow = authoredFlows.find(
                ({ flowId }) => flowId === item.storyId,
              );
              const step = flow?.steps.find(({ ref }) => ref === item.stepRef);
              const valid =
                flow &&
                step?.entityId === item.entityId &&
                state.graph.attribute(item.entityId, item.field)?.valueType ===
                  item.valueType &&
                scenarioInputIdentity(flow, item.stepRef) ===
                  item.inputIdentity;
              const conflict = cases.some((other) =>
                expectationsConflict(item, other),
              );
              const ambiguous = discussions.comparisonCases?.some((other) =>
                ambiguousConditions(item, other),
              );
              const run = manual
                ? manual.cases.has(item.id)
                  ? result
                  : undefined
                : state.sourceDigest !== item.sourceDigest
                  ? result
                  : undefined;
              const outcome = caseResult(
                valid && !conflict && !ambiguous && !run?.isFetching
                  ? run?.data
                  : undefined,
                item,
              );
              return (
                <article
                  className="grid gap-1 rounded-md border p-2"
                  key={item.id}
                >
                  <p className="font-medium">
                    {flow?.flowTitle ?? item.storyId} · {item.field} ·{' '}
                    {item.use === 'holdout' ? '保留独立例' : '回归例'}
                  </p>
                  <p role="status">
                    {!valid
                      ? '案例目标、字段或输入已变化，未比较'
                      : conflict
                        ? '同一条件下的预期相互冲突'
                        : ambiguous
                          ? '同一实例登记了不同适用条件，未比较数值'
                          : run?.isFetching
                            ? '核对中'
                            : run?.error
                              ? `未运行：${run.error.message}`
                              : outcome.label}
                    {run?.data?.status === 'ok' &&
                      ` · v${run.data.base.revision}`}
                  </p>
                  <p>
                    预期 {JSON.stringify(item.expected)}
                    {outcome.actual !== undefined &&
                      ` · 模拟观察 ${JSON.stringify(outcome.actual)}`}
                    {typeof outcome.actual === 'number' &&
                      typeof item.expected === 'number' &&
                      outcome.actual !== item.expected &&
                      ` · 差额（观察 − 预期）${outcome.actual - item.expected}`}{' '}
                    · {item.currency} / {item.unit}
                  </p>
                  <details>
                    <summary>适用条件与来源</summary>
                    {conditions.map(([key, label]) => (
                      <p key={key}>
                        {label}：{item[key]}
                      </p>
                    ))}
                    <p>
                      {item.stepRef} · 记录于 {item.recordedAt}（模型 v
                      {item.revision}）
                    </p>
                    {item.usedAtRevision !== undefined && (
                      <p>在 v{item.usedAtRevision} 转为回归例。</p>
                    )}
                    {run?.data?.status === 'ok' &&
                      run.data.gaps.map(({ ref, code, message }, index) => (
                        <p key={index}>
                          {ref?.id} · {code} · {message}
                        </p>
                      ))}
                  </details>
                  {item.use === 'holdout' && (
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={changing}
                      onClick={async () => {
                        setChanging(true);
                        try {
                          await discussions.useComparisonCase(
                            item.id,
                            revision,
                          );
                        } finally {
                          setChanging(false);
                        }
                      }}
                    >
                      转为回归例，不再作为独立检验
                    </Button>
                  )}
                </article>
              );
            })}
            <ScenarioTrial
              key={`${base.flowId}:${revision}`}
              state={state}
              flow={base}
              onLocate={(stepRef, field) =>
                onLocate(base.flowId, stepRef, field)
              }
            />
          </>
        )}
      </div>
    </details>
  );
}
