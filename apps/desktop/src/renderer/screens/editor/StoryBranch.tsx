import type { StoryReadingLine } from '@evidence/model-core';
import { useId, useMemo, useRef, useState } from 'react';
import {
  Button,
  Checkbox,
  Input,
  SelectField,
  SelectItem,
  Textarea,
  toast,
} from '@evidence/desktop-ui-kit';
import type { Story } from '@evidence/schema';
import type { AlternativeState } from './storyAlternativeModel';
import {
  branchContext,
  branchSelection,
  branchStory,
  type BranchFields,
  type BranchPreview,
} from './storyBranchModel';

const initial: BranchFields = {
  condition: '',
  disposition: '',
  continuation: '',
  bindings: {},
  trigger: '',
  asOf: '',
};

export function StoryBranch({
  state,
  line,
  base,
  others,
  isCurrent,
}: {
  state: AlternativeState;
  line: StoryReadingLine;
  base: Story;
  others: Story[];
  isCurrent: () => boolean;
}) {
  const id = useId();
  const { document, graph } = state;
  const context = useMemo(
    () => branchContext({ document, graph }, base, others, line),
    [document, graph, base, others, line],
  );
  const [fields, setFields] = useState(initial);
  const [preview, setPreview] = useState<BranchPreview>();
  const [allowed, setAllowed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const pending = useRef(false);
  const { next, inputs, rule, rejection, modeled, compatible, missing } =
    branchSelection(context, fields);
  const position = line.operation ? `第 ${line.operation.sequence} 步` : '叙述';
  const remedies = useMemo(
    () => context.continuations.filter((item) => context.remedies.has(item.id)),
    [context],
  );
  const available = rule ? remedies : context.continuations;
  const hasRules = remedies.length > 0 && context.rules.length > 0;
  const hasTriggers = hasRules || context.rejections.length > 0;
  const triggerLabel = rule?.label ?? rejection?.title;
  const ready =
    fields.condition.trim() &&
    fields.disposition.trim() &&
    compatible &&
    !missing;
  function change(patch: Partial<BranchFields>) {
    setError(undefined);
    setFields({ ...fields, ...patch });
  }
  async function submit() {
    if (pending.current || !ready) return;
    if (!isCurrent()) {
      setAllowed(false);
      setError('模型已变化，请重新选择步骤。');
      return;
    }
    if (!preview) {
      try {
        setPreview(branchStory(state, context, fields));
        setError(undefined);
      } catch (cause) {
        setError(
          `无法预览分支：${cause instanceof Error ? cause.message : String(cause)}`,
        );
      }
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
          input: { storySources: { upsert: preview.upsert } },
        },
        { expectedRevision: state.persistenceRevision },
      );
      if (!changed) setError('未能添加分支，请核对模型后重试。');
      else if (state.session.revision() === state.persistenceRevision + 1)
        toast(`已添加模拟分支「${preview.upsert[0]!.title}」`);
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
      <p className="text-muted-foreground">
        分叉位置 · {line.group} · {position} · {line.text}
      </p>
      {!preview ? (
        <>
          <div
            className={
              hasTriggers
                ? 'grid min-w-0 gap-2 @sm/trial:grid-cols-2'
                : 'min-w-0'
            }
          >
            <div className="grid min-w-0 content-start gap-1">
              <label htmlFor={`${id}-condition`}>分支条件</label>
              <Input
                required
                id={`${id}-condition`}
                name="condition"
                value={fields.condition}
                onChange={(event) => change({ condition: event.target.value })}
              />
            </div>
            {hasTriggers && (
              <div className="grid min-w-0 content-start gap-1">
                <label htmlFor={`${id}-trigger`}>触发规则</label>
                <SelectField
                  id={`${id}-trigger`}
                  className="min-w-0"
                  value={fields.trigger || '-'}
                  onValueChange={(value) => {
                    const trigger = value === '-' ? '' : value;
                    const negative = context.rejections.find(
                      (item) => item.key === trigger,
                    );
                    change({
                      trigger,
                      bindings: {},
                      ...((negative ||
                        (trigger &&
                          !context.remedies.has(fields.continuation))) && {
                        continuation: '',
                        asOf: '',
                      }),
                    });
                  }}
                >
                  <SelectItem value="-">不绑定规则</SelectItem>
                  {hasRules &&
                    context.rules.map((item) => (
                      <SelectItem key={item.id} value={item.id}>
                        {item.kind === 'breach' ? '违约' : '完成'} ·{' '}
                        {item.label}
                      </SelectItem>
                    ))}
                  {context.rejections.map(({ key, title, status }) => (
                    <SelectItem key={key} value={key}>
                      负向验收 · {title} · {status}
                    </SelectItem>
                  ))}
                </SelectField>
              </div>
            )}
          </div>
          {modeled && (
            <div className="grid min-w-0 gap-1">
              <label htmlFor={`${id}-asOf`}>分叉时间（可选，含时区）</label>
              <Input
                id={`${id}-asOf`}
                name="asOf"
                value={fields.asOf}
                placeholder={
                  line.operation?.step.asOf ?? '2026-01-15T09:30:00+08:00'
                }
                onChange={(event) => change({ asOf: event.target.value })}
              />
            </div>
          )}
          <div className="grid min-w-0 gap-1">
            <label htmlFor={`${id}-disposition`}>处置叙述 · 谁要做什么？</label>
            <Textarea
              required
              id={`${id}-disposition`}
              name="disposition"
              value={fields.disposition}
              onChange={(event) => change({ disposition: event.target.value })}
            />
          </div>
          {rejection ? (
            <p>
              {rejection.counterexample
                ? `按「${rejection.counterexample.example.title}」的输入执行所选操作`
                : '沿用本步输入'}
              ，预期拒绝 {rejection.status}。不执行原故事的后续步骤。
            </p>
          ) : (
            available.length > 0 && (
              <div className="grid min-w-0 gap-1">
                <label htmlFor={`${id}-next`}>接续故事</label>
                <SelectField
                  id={`${id}-next`}
                  aria-describedby={compatible ? undefined : `${id}-next-hint`}
                  className="min-w-0"
                  value={fields.continuation || '-'}
                  onValueChange={(value) => {
                    const continuation = value === '-' ? '' : value;
                    const fork = context.continuations.find(
                      (item) => item.id === continuation,
                    )?.forkedFrom;
                    change({
                      continuation,
                      bindings: {},
                      trigger: fork?.triggerRuleRef ?? fields.trigger,
                      asOf: fork?.asOf ?? '',
                    });
                  }}
                >
                  <SelectItem value="-">
                    {rule ? '选择接续故事' : '仅记录分支叙述'}
                  </SelectItem>
                  {available.map((item) => (
                    <SelectItem key={item.id} value={item.id}>
                      {item.forkedFrom && '违约分支 · '}
                      {item.title}
                    </SelectItem>
                  ))}
                </SelectField>
                {!compatible && (
                  <p id={`${id}-next-hint`} className="text-muted-foreground">
                    请选择在同一业务边界内出具凭证的故事。
                  </p>
                )}
              </div>
            )
          )}
          {inputs.length > 0 && (
            <fieldset className="grid min-w-0 gap-2">
              <legend className="font-medium">绑定输入</legend>
              {inputs.map(({ name, type, choices }) => (
                <div key={name} className="grid min-w-0 gap-1">
                  <label htmlFor={`${id}-${name}-binding`}>
                    {name} · {graph.getEntity(type)?.label ?? type}
                  </label>
                  {choices.length ? (
                    <SelectField
                      id={`${id}-${name}-binding`}
                      className="min-w-0"
                      required
                      placeholder="选择前序结果"
                      value={fields.bindings[name] ?? ''}
                      onValueChange={(ref) =>
                        change({
                          bindings: { ...fields.bindings, [name]: ref },
                        })
                      }
                    >
                      {choices.map((row) => (
                        <SelectItem key={row.ref} value={row.ref}>
                          第 {context.rows.indexOf(row) + 1} 步 ·{' '}
                          {row.step.activity} · {row.ref}
                        </SelectItem>
                      ))}
                    </SelectField>
                  ) : (
                    <p className="text-muted-foreground">
                      截至此步没有匹配的单个结果。请选择其他接续故事。
                    </p>
                  )}
                </div>
              ))}
            </fieldset>
          )}
        </>
      ) : (
        <>
          <div role="status" className="grid gap-1 whitespace-pre-wrap">
            <p className="font-medium">
              为「{base.title}」添加模拟分支，不改动原故事。
            </p>
            <p>
              在「{line.text}」这一步，如果{fields.condition.trim()}
            </p>
            {triggerLabel && <p>触发规则 · {triggerLabel}</p>}
            {modeled && fields.asOf.trim() && (
              <p>分叉时间 · {fields.asOf.trim()}</p>
            )}
            <p>{fields.disposition.trim()}</p>
            {next && <p>接续故事 · {next.title}</p>}
            {inputs.map(({ name }) => (
              <p key={name}>
                绑定输入 · {name} ← {fields.bindings[name]}
              </p>
            ))}
            {preview.upsert.length > 1 && (
              <p>同时添加本次引用的违约处置故事。</p>
            )}
            <p className="text-muted-foreground">
              {preview.count
                ? `共 ${preview.count} 步操作，保存后可验证。叙述不参与判定。`
                : '仅叙述，不新增执行规则或验收用例。'}
            </p>
            {preview.negative.map(({ sequence, status }) => (
              <p key={sequence}>
                负向验收 · 第 {sequence} 步预期拒绝 {status}
              </p>
            ))}
          </div>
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
          disabled={preview ? !allowed : !ready}
        >
          {preview ? '确认添加分支' : '预览分支'}
        </Button>
      </div>
    </form>
  );
}
