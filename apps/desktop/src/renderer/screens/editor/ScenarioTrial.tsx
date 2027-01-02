import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import {
  Button,
  Input,
  SelectField,
  SelectItem,
} from '@evidence/desktop-ui-kit';
import type { ScenarioChange } from '@evidence/desktop-contracts/story';
import type { FlowScenarioTrace, FlowStepTrace } from '@evidence/model-core';
import type { AlternativeState } from './storyAlternativeModel';
import { changedScenarioOutput, scenarioSummary } from './scenarioResults';

export function ScenarioTrial({
  state,
  flow,
  onLocate,
}: {
  state: AlternativeState;
  flow: FlowScenarioTrace;
  onLocate?: (stepRef: string, fieldName?: string) => void;
}) {
  const { persistenceRevision: revision, rootPath } = state;
  const [kind, setKind] = useState<ScenarioChange['kind']>('input');
  const [stepRef, setStepRef] = useState('');
  const [field, setField] = useState('');
  const [observedStep, setObservedStep] = useState('');
  const [observedField, setObservedField] = useState('');
  const [error, setError] = useState('');
  const trial = useMutation({
    networkMode: 'always',
    mutationFn: (change: ScenarioChange) => {
      if (
        state.session.revision() !== revision ||
        state.session.isDocumentLocked()
      )
        throw Error('当前保存版本已变化。');
      return window.evidenceAPI.story.rehearse({
        rootPath,
        revision,
        flowId: flow.flowId,
        changes: [change],
      });
    },
  });
  const { data: run, mutate: runScenario, reset } = trial;
  function clearTrial() {
    reset();
    setError('');
  }
  const current =
    state.session.revision() === revision && !state.session.isDocumentLocked();
  const step = flow.steps.find(({ ref }) => ref === stepRef);
  const differences =
    run?.status === 'ok' && run.mode === 'what_if' ? run.data.diff : [];
  const outputRef = `${flow.flowId}/${observedStep}`;
  const observed =
    run?.status === 'ok' &&
    observedField &&
    run.sources.find(
      ({ ref, field }) =>
        ref.id === outputRef && field === `values.${observedField}`,
    );
  const changedOutput = changedScenarioOutput(
    differences,
    observed ? { id: outputRef, field: observedField } : undefined,
  );
  const outputStep = flow.steps.find(({ ref }) => ref === observedStep);
  const sharedSteps = new Map<string, FlowStepTrace>(
    flow.steps.flatMap((step) =>
      step.referenceCall || step.callStack?.length
        ? [[`${flow.flowId}/${step.ref}`, step] as const]
        : [],
    ),
  );
  return (
    <details className="rounded-md border p-2">
      <summary className="cursor-pointer font-medium">试一个假设</summary>
      <p>只使用当前保存的故事。时间须带秒和时区；输入按字段原单位填写。</p>
      <form
        className="my-2 grid gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (!current || !step) return;
          const data = new FormData(event.currentTarget);
          const value = String(data.get('value') ?? '').trim();
          if (kind === 'input') {
            try {
              runScenario({
                kind,
                stepRef,
                field,
                value: JSON.parse(value),
              });
            } catch {
              setError('请输入有效的 JSON 值；文字用双引号。');
            }
          } else if (kind === 'time')
            runScenario({ kind, stepRef, asOf: value });
          else runScenario({ kind, stepRef });
        }}
      >
        <label className="grid gap-1">
          变化项
          <SelectField
            aria-label="变化项"
            value={kind}
            onValueChange={(value) => {
              setKind(value as ScenarioChange['kind']);
              clearTrial();
            }}
          >
            <SelectItem value="input">替换一个输入</SelectItem>
            <SelectItem value="time">更改发生时点</SelectItem>
            <SelectItem value="missing_evidence">暂缺一份凭证</SelectItem>
          </SelectField>
        </label>
        <label className="grid gap-1">
          推演实例
          <SelectField
            aria-label="推演实例"
            placeholder="选择故事步骤"
            value={stepRef}
            onValueChange={(value) => {
              setStepRef(value);
              setField('');
              clearTrial();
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
        {kind === 'input' && (
          <label className="grid gap-1">
            输入字段
            <SelectField
              aria-label="输入字段"
              placeholder="选择输入字段"
              disabled={!step}
              value={field}
              onValueChange={(value) => {
                setField(value);
                clearTrial();
              }}
            >
              {step &&
                state.graph
                  .getEntity(step.objectRef)
                  ?.attributes?.map(({ name, label }) => (
                    <SelectItem key={name} value={name}>
                      {label ?? name}
                    </SelectItem>
                  ))}
            </SelectField>
          </label>
        )}
        {kind !== 'missing_evidence' && (
          <label>
            {kind === 'input'
              ? '变化后的值（文字用双引号）'
              : '演练时点（例如 2026-01-01T10:00:00+08:00）'}
            <Input name="value" required key={kind} onChange={clearTrial} />
          </label>
        )}
        <label className="grid gap-1">
          核对结果所在步骤（可选）
          <SelectField
            aria-label="核对结果所在步骤（可选）"
            value={observedStep || 'all'}
            onValueChange={(value) => {
              setObservedStep(value === 'all' ? '' : value);
              setObservedField('');
              clearTrial();
            }}
          >
            <SelectItem value="all">查看整笔变化</SelectItem>
            {flow.steps.map(({ ref, sequence, entityLabel }) => (
              <SelectItem key={ref} value={ref}>
                {sequence} · {entityLabel}
              </SelectItem>
            ))}
          </SelectField>
        </label>
        {outputStep && (
          <label className="grid gap-1">
            核对结果字段
            <SelectField
              aria-label="核对结果字段"
              placeholder="选择字段"
              value={observedField}
              onValueChange={(value) => {
                setObservedField(value);
                clearTrial();
              }}
            >
              {state.graph
                .getEntity(outputStep.objectRef)
                ?.attributes?.map(({ name, label }) => (
                  <SelectItem key={name} value={name}>
                    {label ?? name}
                  </SelectItem>
                ))}
            </SelectField>
          </label>
        )}
        <Button
          type="submit"
          size="xs"
          disabled={
            !current ||
            trial.isPending ||
            !step ||
            (kind === 'input' && !field) ||
            (!!outputStep && !observedField)
          }
        >
          运行只读推演
        </Button>
      </form>
      {trial.isPending && <p role="status">正在推演…</p>}
      {(error || trial.error) && (
        <p role="alert">{error || `推演未运行：${trial.error?.message}`}</p>
      )}
      {current &&
        run &&
        (run.status !== 'ok' ? (
          <p role="status">推演未运行：{run.reason}</p>
        ) : (
          <div className="grid gap-1 wrap-anywhere" role="status">
            <p>
              {flow.flowTitle} · v{run.base.revision} ·{' '}
              {observedField && run.passed && !observed
                ? '未观察到选定字段'
                : scenarioSummary(run, changedOutput)}{' '}
              · 模拟结果
            </p>
            {observed && (
              <p>
                核对字段 {observedField} · 模拟值{' '}
                {JSON.stringify(observed.value)}
              </p>
            )}
            {!changedOutput && run.passed && (!observedField || observed) && (
              <p>请核对该输入是否参与规则。不能据此判断实际业务不受影响。</p>
            )}
            {run.gaps.map(({ ref, code, message }, index) => (
              <p key={index}>
                {ref?.id} · {code} · {message}
              </p>
            ))}
            {differences.map((diff, index) => {
              const call = sharedSteps.get(diff.ref.id);
              const name = /^(?:input|values)\.(.+)$/.exec(diff.field)?.[1];
              const field =
                diff.field === 'asOf'
                  ? 'asOf'
                  : call && name && state.graph.attribute(call.objectRef, name)
                    ? name
                    : undefined;
              return (
                <div
                  key={index}
                  className="flex flex-wrap items-center gap-x-2"
                >
                  <p>
                    {diff.ref.id} · {diff.field}：
                    {'before' in diff ? JSON.stringify(diff.before) : '无'} →{' '}
                    {'after' in diff ? JSON.stringify(diff.after) : '无'}
                    {call && ` · 共享来源：${call.storyId}#${call.stepId}`}
                  </p>
                  {call && onLocate && (
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      aria-label={`定位调用 · ${call.ref} · ${diff.field}`}
                      onClick={() => onLocate(call.ref, field)}
                    >
                      定位调用
                    </Button>
                  )}
                </div>
              );
            })}
            {run.sources
              .filter(
                ({ field, ref }) =>
                  field === 'rejectedBy' ||
                  field === 'basedOn' ||
                  (ref.kind === 'rule' && field === 'outcome'),
              )
              .map(({ ref, field, value }, index) => (
                <p key={index}>
                  {ref.id} ·{' '}
                  {field === 'basedOn'
                    ? '上游依据'
                    : field === 'rejectedBy'
                      ? '拒绝规则'
                      : '规则结果'}
                  ：{JSON.stringify(value)}
                </p>
              ))}
          </div>
        ))}
    </details>
  );
}
