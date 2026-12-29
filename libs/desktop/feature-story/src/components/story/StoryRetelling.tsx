import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import {
  storyProjectionStepKey,
  type StoryScene,
  type StoryActSummary,
} from '@evidence/model-core';
import {
  digestCanonicalJson,
  type StoryActivity,
  type Storytelling,
} from '@evidence/schema';
import { Button, Input, Textarea, toast } from '@evidence/desktop-ui-kit';

export type Correction =
  | { activity: StoryActivity }
  | { stepId: string; narration: string };

export interface StorySentence {
  key: string;
  text: string;
  group?: string;
  annotation?: string;
  activity?: StoryActivity;
  scene?: StoryScene;
  /** The exact act occurrence this activity opens or follows. */
  anchorScene?: StoryScene;
}

type Sentence = StorySentence;

export interface StorySentenceFocus {
  flowId: string;
  stepRef?: string;
  text: string;
}

function narrativeIndex(scope: Storytelling, prefix: string) {
  const after = new Map<string | undefined, Sentence[]>();
  for (const item of scope.activities ?? []) {
    const at = after.get(item.afterStepId) ?? [];
    at.push({
      key: `activity:${prefix}:${item.id}`,
      text: `${item.actor}${item.recipient ? `向${item.recipient}` : ''}${item.activity}${item.workObject}`,
      group: item.group,
      annotation: item.annotation,
      activity: item,
    });
    after.set(item.afterStepId, at);
  }
  const notes = new Map(scope.steps?.map((note) => [note.stepId, note]));
  return { after, notes };
}

export function narrativeLines(
  scenes: readonly StoryScene[],
  scope: Storytelling,
  acts?: readonly StoryActSummary[],
) {
  const lines: Sentence[] = [];
  const root = narrativeIndex(scope, '');
  const byStep = new Map<number, typeof root>();
  for (const act of acts ?? []) {
    if (!act.storytelling) continue;
    const index = narrativeIndex(act.storytelling, act.actKey);
    for (const step of act.stepIndexes) byStep.set(step, index);
  }
  for (const scene of scenes) {
    const { after, notes } = byStep.get(scene.stepIndex) ?? root;
    const opening = after.get(undefined);
    if (opening) {
      for (const line of opening) lines.push({ ...line, anchorScene: scene });
      after.delete(undefined);
    }
    lines.push({
      key: `step:${scene.stepIndex}`,
      scene,
      text: scene.narrative.prose,
      ...notes.get(scene.stepId),
    });
    const following = after.get(scene.stepId);
    if (following) {
      for (const line of following) lines.push({ ...line, anchorScene: scene });
      after.delete(scene.stepId);
    }
  }
  return lines;
}

function CorrectionForm({
  line,
  onSave,
  onCancel,
}: {
  line: Sentence;
  onSave: (correction: Correction) => Promise<boolean>;
  onCancel: () => void;
}) {
  const [saving, setSaving] = useState(false);
  return (
    <form
      className="grid gap-2"
      onSubmit={async (event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        const take = (name: string) => String(data.get(name) ?? '').trim();
        const activity = line.activity;
        const correction: Correction = activity
          ? {
              activity: {
                ...activity,
                actor: take('actor'),
                activity: take('activity'),
                workObject: take('workObject'),
                recipient: take('recipient') || undefined,
                annotation: take('annotation') || undefined,
              },
            }
          : { stepId: line.scene!.stepId, narration: take('narration') };
        setSaving(true);
        try {
          if (await onSave(correction)) onCancel();
        } finally {
          setSaving(false);
        }
      }}
    >
      {line.activity ? (
        <div className="grid grid-cols-2 gap-2">
          {(
            [
              ['actor', '谁'],
              ['recipient', '对谁（可选）'],
              ['activity', '做什么'],
              ['workObject', '工作对象'],
              ['annotation', '注释（可选）'],
            ] as const
          ).map(([name, label]) => (
            <label key={name} className="grid gap-1 text-xs">
              {label}
              <Input
                name={name}
                defaultValue={line.activity?.[name]}
                required={name !== 'recipient' && name !== 'annotation'}
                pattern=".*\S.*"
              />
            </label>
          ))}
        </div>
      ) : (
        <label className="grid gap-1 text-xs">
          修改这一步的旁白，单据内容保持不变
          <Textarea name="narration" required defaultValue={line.text} />
        </label>
      )}
      <div className="flex gap-2">
        <Button type="submit" size="xs" disabled={saving}>
          保存纠正
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          disabled={saving}
          onClick={onCancel}
        >
          取消
        </Button>
      </div>
    </form>
  );
}

function Overview({
  lines,
  onSelect,
}: {
  lines: Sentence[];
  onSelect: (line: Sentence) => void;
}) {
  const groups: { name?: string; rows: Sentence[] }[] = [];
  for (const line of lines) {
    const previous = groups.at(-1);
    if (line.group && previous?.name === line.group) previous.rows.push(line);
    else groups.push({ name: line.group, rows: [line] });
  }
  return (
    <ol className="grid gap-2" aria-label="故事概览">
      {groups.map(({ name, rows }) => {
        const content = rows.map((line) => (
          <button
            key={line.key}
            type="button"
            className="block w-full rounded px-2 py-1.5 text-start hover:bg-accent focus-visible:outline-primary"
            onClick={() => onSelect(line)}
          >
            {line.text}
            {line.annotation && (
              <span className="block text-xs text-muted-foreground">
                {line.annotation}
              </span>
            )}
          </button>
        ));
        return (
          <li
            key={rows[0].key}
            className="rounded-lg border border-border bg-surface p-2"
          >
            {name ? (
              <details>
                <summary className="cursor-pointer px-2 py-1 font-medium">
                  {name} · {rows.length} 句
                </summary>
                {content}
              </details>
            ) : (
              content
            )}
          </li>
        );
      })}
    </ol>
  );
}

export interface RetellingReview {
  workspace: string;
  modelId: string;
  onCompare?: (line?: StorySentence) => void;
}

// This local reading mark never changes an assumption, a dispute or a model file.
export function StoryVerdict({
  review,
  flowId,
  lines,
  scope,
  fingerprint,
  onChoose,
}: {
  review: RetellingReview;
  flowId: string;
  lines: Sentence[];
  scope?: Storytelling;
  fingerprint?: string;
  onChoose: (line: Sentence) => void;
}) {
  const storageKey = `evidence.retelling.v1:${JSON.stringify([review.workspace, review.modelId, flowId])}`;
  const [saved, setSaved] = useState(() => {
    try {
      return localStorage.getItem(storageKey);
    } catch {
      return null;
    }
  });
  const [choosing, setChoosing] = useState(false);
  const version = () =>
    fingerprint ??
    digestCanonicalJson({
      scope,
      lines: lines.map(({ key, text, annotation, group, activity, scene }) => ({
        key,
        text,
        annotation,
        group,
        activity,
        step: scene?.stepRef,
        hash: scene?.stepHash,
        card: scene?.documentCard,
        timing: scene?.timing.rawIso,
      })),
    });
  const matched = !!saved && saved === version();
  function record() {
    const digest = matched ? null : version();
    try {
      if (digest) localStorage.setItem(storageKey, digest);
      else localStorage.removeItem(storageKey);
      setSaved(digest);
    } catch {
      toast.error('未能保存本机核对记录，请检查工作台存储。');
    }
  }
  return (
    <div className="grid gap-2 border-t pt-2 text-sm">
      <p role="status">
        {matched
          ? '本机已核对这段叙述'
          : saved
            ? '故事有变化，请重新核对'
            : '这段经历符合实际吗？'}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button size="xs" variant="outline" onClick={record}>
          {matched ? '撤销确认' : '故事说得对'}
        </Button>
        <Button
          size="xs"
          variant="outline"
          aria-expanded={choosing}
          onClick={() => setChoosing(!choosing)}
        >
          需要纠正
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        只核对这段叙述。假设、规则和争议仍需单独审核。
      </p>
      {choosing && (
        <ol className="grid gap-1" aria-label="选择要纠正的句子">
          {lines.map((item, index) => (
            <li key={item.key}>
              <button
                type="button"
                className="w-full rounded p-1 text-start hover:bg-accent focus-visible:outline-primary"
                onClick={() => onChoose(item)}
              >
                {index + 1}. {item.text}
              </button>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

export function StoryRetelling({
  scope,
  flowId,
  preview,
  review,
  lines,
  onCorrect,
  onLocate,
  onInteraction,
  onSentenceFocus,
  overview,
  onOverview,
  storyMenuItems,
}: {
  scope: Storytelling;
  flowId: string;
  preview: boolean;
  review?: RetellingReview;
  lines: Sentence[];
  onCorrect?: (value: Correction) => Promise<boolean>;
  onLocate: (line: Sentence) => void;
  onInteraction?: () => void;
  onSentenceFocus?: (focus?: StorySentenceFocus) => void;
  overview: boolean;
  onOverview: (active: boolean) => void;
  /** Secondary replay and story actions supplied by the workbench. */
  storyMenuItems?: ReactNode;
}) {
  const [current, setCurrent] = useState<string>();
  const [editing, setEditing] = useState(false);
  if (!overview && current !== undefined) {
    setCurrent(undefined);
    setEditing(false);
  }
  const index = lines.findIndex((line) => line.key === current);
  const line = overview ? lines[index] : undefined;
  const anchor = line?.scene ?? line?.anchorScene;
  const stepRef = anchor && storyProjectionStepKey(anchor);
  const sentence = line?.text;
  useLayoutEffect(() => {
    if (!stepRef || !sentence || !onSentenceFocus) return undefined;
    onSentenceFocus({ flowId, stepRef, text: sentence });
    return () => onSentenceFocus(undefined);
  }, [flowId, onSentenceFocus, sentence, stepRef]);
  const reading = !!line;
  const sentenceText = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    if (reading) sentenceText.current?.focus();
  }, [reading]);
  const go = (next?: Sentence) => {
    onInteraction?.();
    setEditing(false);
    setCurrent(next?.key);
  };
  return (
    <section aria-label="业务故事复述" className="grid gap-2">
      <div className="flex flex-wrap items-center justify-end gap-1 text-xs">
        {preview && (
          <span className="me-auto text-muted-foreground">
            按模型推演 · 仅预览
          </span>
        )}
        {!line && (
          <>
            <Button
              size="xs"
              variant="outline"
              onClick={() => {
                onOverview(true);
                go(lines[0]);
              }}
            >
              从头讲一遍
            </Button>
            <details className="relative">
              <summary className="cursor-pointer list-none rounded px-2 py-1 text-xs hover:bg-accent focus-visible:outline-primary">
                故事操作
              </summary>
              <div className="absolute end-0 z-10 mt-1 grid min-w-36 gap-1 rounded-md border border-border bg-popover p-1 text-popover-foreground shadow-md">
                <Button
                  size="xs"
                  variant="ghost"
                  aria-pressed={overview}
                  onClick={() => {
                    onInteraction?.();
                    onOverview(true);
                  }}
                >
                  返回故事正文
                </Button>
                <Button
                  size="xs"
                  variant="ghost"
                  aria-pressed={!overview}
                  onClick={() => onOverview(false)}
                >
                  详细过程
                </Button>
                {storyMenuItems}
              </div>
            </details>
          </>
        )}
        {line && (
          <>
            <span className="tabular-nums">
              {index + 1} / {lines.length}
            </span>
            <Button
              size="xs"
              variant="ghost"
              disabled={editing || index === 0}
              onClick={() => go(lines[index - 1])}
            >
              上一句
            </Button>
            <Button
              size="xs"
              variant="outline"
              disabled={editing || index === lines.length - 1}
              onClick={() => go(lines[index + 1])}
            >
              下一句
            </Button>
            <Button
              size="xs"
              variant="ghost"
              disabled={editing}
              onClick={() => go()}
            >
              结束复述
            </Button>
          </>
        )}
      </div>
      {line ? (
        <div className="grid gap-2 rounded-lg border border-primary/50 bg-surface p-3">
          {line.group && <p className="text-xs text-primary">{line.group}</p>}
          {editing && onCorrect ? (
            <CorrectionForm
              key={line.key}
              line={line}
              onSave={onCorrect}
              onCancel={() => setEditing(false)}
            />
          ) : (
            <>
              <p
                ref={sentenceText}
                tabIndex={-1}
                aria-live="polite"
                className="text-base font-medium"
              >
                {line.text}
              </p>
              {line.annotation && (
                <p className="text-xs text-muted-foreground">
                  {line.annotation}
                </p>
              )}
              <div className="flex flex-wrap gap-1">
                {onCorrect &&
                  (line.activity || line.scene?.origin === 'local') && (
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={() => setEditing(true)}
                    >
                      这里不对
                    </Button>
                  )}
                {line.scene && (
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() => {
                      go();
                      onLocate(line);
                    }}
                  >
                    查看依据
                  </Button>
                )}
                {review?.onCompare && (
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() => {
                      onInteraction?.();
                      review.onCompare?.(line);
                    }}
                  >
                    还有其他情况
                  </Button>
                )}
              </div>
              {!preview && review && index === lines.length - 1 && (
                <StoryVerdict
                  key={JSON.stringify([
                    review.workspace,
                    review.modelId,
                    flowId,
                  ])}
                  review={review}
                  flowId={flowId}
                  lines={lines}
                  scope={scope}
                  onChoose={(item) => {
                    if (
                      onCorrect &&
                      (item.activity || item.scene?.origin === 'local')
                    ) {
                      go(item);
                      setEditing(true);
                    } else {
                      go();
                      onLocate(item);
                    }
                  }}
                />
              )}
            </>
          )}
        </div>
      ) : (
        overview && <Overview lines={lines} onSelect={go} />
      )}
    </section>
  );
}
