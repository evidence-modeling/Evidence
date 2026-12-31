import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  storyCorrection,
  type CorrectionPlanner,
  type CorrectionPreview,
} from '@evidence/desktop-feature-story';
import {
  Button,
  Checkbox,
  SelectField,
  SelectItem,
  Textarea,
} from '@evidence/desktop-ui-kit';
import type { EditorSessionState } from '../../state/useEditorSession';
import type { EditorModeling } from './useEditorModeling';
import type { SourceLine, SourceStories } from './useSourceStories';

interface CorrectionProps {
  state: EditorSessionState;
  sources: SourceStories;
  line: SourceLine;
  modeling: EditorModeling;
  onClose: () => void;
  onSaved: () => void;
}

type Scope = 'instance' | 'definition';

export function StoryCorrection(props: CorrectionProps) {
  const { state, sources, line, onClose } = props;
  const id = sources.current?.id;
  const field = sources.focused?.key === line.key ? sources.field : undefined;
  const result = useMemo(() => {
    if (!id) return undefined;
    try {
      return storyCorrection(state.document, id, line);
    } catch (cause) {
      if (cause instanceof Error) return cause.message;
      throw cause;
    }
  }, [state.document, id, line]);
  if (!result || typeof result === 'string')
    return (
      <div className="flex flex-wrap items-center gap-2 text-control wrap-anywhere">
        <p role="alert">{result || '请重新选择故事步骤。'}</p>
        <Button type="button" onClick={onClose}>
          关闭
        </Button>
      </div>
    );
  const initial =
    field &&
    (result.targets.find((item) => item.id === `field:${field.name}`) ??
      result.targets.find(
        (item) => item.id === `rule:${field.derivedByRuleRef}`,
      ) ??
      result.targets.find((item) => item.id === `label:${field.name}`));
  return (
    <CorrectionForm
      key={JSON.stringify([
        state.persistenceId,
        state.persistenceRevision,
        id,
        line.key,
        field?.name,
      ])}
      {...props}
      planner={result}
      initialTarget={initial?.id ?? 'text'}
    />
  );
}

function CorrectionForm({
  state,
  modeling,
  line,
  planner,
  initialTarget,
  onClose,
  onSaved,
}: CorrectionProps & { planner: CorrectionPlanner; initialTarget: string }) {
  const id = useId();
  const { session, persistenceRevision: revision } = state;
  const { targets, source, call } = planner;
  const [selected, setSelected] = useState(initialTarget);
  const target = targets.find(({ id }) => id === selected) ?? targets[0]!;
  const [choice, setChoice] = useState<Scope>();
  const global = target.kind === 'rule' || target.kind === 'label';
  const scope = call && !global ? choice : 'definition';
  const [draft, setDraft] = useState<string>();
  const [preview, setPreview] = useState<CorrectionPreview>();
  const [allowed, setAllowed] = useState(false);
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const pending = useRef(false);
  const title = useRef<HTMLHeadingElement>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  const unavailable =
    !state.runtimeConnected ||
    state.reloadError ||
    state.persistence.kind !== 'persisted' ||
    modeling.modelActionsBlocked ||
    session.isDocumentLocked();
  if (allowed && unavailable) setAllowed(false);
  const value = draft ?? (scope && planner.original(target, scope)) ?? '';
  useLayoutEffect(() => {
    if (!preview && editor.current) editor.current.focus();
    else title.current?.focus();
  }, [preview, scope, selected]);

  function reset() {
    setDraft(undefined);
    setPreview(undefined);
    setError(undefined);
    setAllowed(false);
  }

  function plan() {
    if (!scope) return;
    try {
      setPreview(planner.preview(target, scope, value));
      setError(undefined);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      editor.current?.focus();
    }
  }

  async function save() {
    if (pending.current || !preview || !allowed || unavailable || !scope)
      return;
    if (
      session.isDocumentLocked() ||
      session.revision() !== revision ||
      session.getDocument() !== state.document
    ) {
      setAllowed(false);
      setError('模型已变化，请重新选择步骤并预览。');
      return;
    }
    pending.current = true;
    setSaving(true);
    setError(undefined);
    try {
      const changed = await session.requestEdit(preview.command, {
        expectedRevision: revision,
      });
      if (!changed) {
        setError('未能确认变更，请核对原内容后重试。');
        return;
      }
    } catch (cause) {
      setError(
        `未能确认保存，请核对项目状态。${cause instanceof Error ? cause.message : String(cause)}`,
      );
      return;
    } finally {
      pending.current = false;
      setAllowed(false);
      setSaving(false);
    }
    // requestEdit adopts the acknowledged revision before resolving. The
    // revision-keyed form may already be gone; verification belongs to the reader.
    onSaved();
  }

  return (
    <form
      aria-labelledby={`${id}-title`}
      className="grid min-w-0 gap-3 border-t border-border pt-3 text-control wrap-anywhere"
      onSubmit={(event) => {
        event.preventDefault();
        if (preview) void save();
        else plan();
      }}
    >
      <h4
        id={`${id}-title`}
        ref={title}
        tabIndex={-1}
        className="font-semibold"
      >
        {preview ? '预览变更' : '提出纠正'}
      </h4>
      {!preview ? (
        <>
          {targets.length > 1 && (
            <div className="grid min-w-0 gap-1">
              <label htmlFor={`${id}-target`}>修改对象</label>
              <SelectField
                id={`${id}-target`}
                name="target"
                value={target.id}
                onValueChange={(next) => {
                  reset();
                  setChoice(undefined);
                  setSelected(next);
                }}
              >
                {targets.map((item) => (
                  <SelectItem key={item.id} value={item.id}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectField>
            </div>
          )}
          {planner.inherited && !global && (
            <p>
              此步骤继承自「{source}
              」。修改来源定义会影响所有引用它的故事，预览后再决定是否保存。
            </p>
          )}
          {call && !global && (
            <fieldset className="flex min-w-0 flex-wrap gap-x-4 gap-y-1">
              <legend className="mb-1">修改范围</legend>
              {(['instance', 'definition'] as const).map((option) => (
                <label
                  key={option}
                  className="flex min-h-control items-center gap-1.5"
                >
                  <input
                    type="radio"
                    name="scope"
                    value={option}
                    required
                    className="accent-primary focus-visible:ring-2 focus-visible:ring-ring"
                    checked={choice === option}
                    onChange={() => {
                      reset();
                      setChoice(option);
                    }}
                  />
                  {option === 'instance'
                    ? '仅修改当前实例'
                    : `修改来源定义 · ${source}`}
                </label>
              ))}
            </fieldset>
          )}
          {scope && (
            <div className="grid min-w-0 gap-1">
              <label htmlFor={`${id}-value`}>
                {target.kind === 'text'
                  ? '步骤叙述'
                  : target.kind === 'rule'
                    ? '规则表达式（CEL）'
                    : target.kind === 'label'
                      ? '字段显示名'
                      : `${target.field.label}（${target.field.valueType}）`}
              </label>
              {target.kind === 'label' && (
                <p className="text-muted-foreground">
                  修改显示名会影响所有使用此字段的故事，字段标识不变。
                </p>
              )}
              {target.kind === 'field' && (
                <p className="text-muted-foreground">{target.field.meaning}</p>
              )}
              {target.kind === 'rule' && (
                <p className="text-muted-foreground">
                  {target.rule.description} 修改规则会影响所有使用它的故事。
                </p>
              )}
              <Textarea
                id={`${id}-value`}
                name="value"
                ref={editor}
                rows={2}
                required
                value={value}
                aria-invalid={!!error}
                aria-describedby={error ? `${id}-error` : undefined}
                className={target.kind === 'rule' ? 'font-mono' : undefined}
                onChange={(event) => {
                  setDraft(event.target.value);
                  setError(undefined);
                }}
              />
            </div>
          )}
        </>
      ) : (
        <>
          <div className="grid gap-1 whitespace-pre-wrap">
            <p className="font-medium">
              {target.label} ·{' '}
              {global
                ? '全部引用'
                : scope === 'instance'
                  ? `当前实例 · ${line.key}`
                  : `来源定义 · ${source}`}
            </p>
            <p className="text-muted-foreground">
              原内容：{preview.before || '未填写'}
            </p>
            <p>修改为：{preview.after}</p>
          </div>
          {call && !global && scope === 'definition' && (
            <p className="text-muted-foreground">
              已有单独设置的实例会保留原有设置。
            </p>
          )}
          <p>
            可能受影响的故事（{preview.affected.length}）：
            {preview.affected.map((story) => story.title).join('、')}
          </p>
          <label
            className="flex items-center gap-2"
            htmlFor={`${id}-permission`}
          >
            <Checkbox
              id={`${id}-permission`}
              name="permission"
              checked={allowed}
              disabled={!!unavailable || saving}
              onCheckedChange={(checked) => setAllowed(checked === true)}
            />
            允许本次修改模型，不改变 AI 权限
          </label>
          {unavailable && !saving && (
            <p role="status">当前无法保存，请先核对项目同步状态。</p>
          )}
        </>
      )}
      {error && (
        <p role="alert" id={`${id}-error`} className="text-destructive">
          {error}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button
          type="button"
          variant="ghost"
          disabled={saving}
          onClick={onClose}
        >
          取消
        </Button>
        {preview && (
          <Button
            type="button"
            disabled={saving}
            onClick={() => {
              setAllowed(false);
              setError(undefined);
              setPreview(undefined);
            }}
          >
            继续修改
          </Button>
        )}
        <Button
          type="submit"
          variant="default"
          loading={saving}
          disabled={!!preview && (!allowed || !!unavailable)}
        >
          {preview ? '确认修改并保存' : '预览变更'}
        </Button>
      </div>
    </form>
  );
}
