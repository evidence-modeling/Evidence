import {
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from 'react';
import {
  storyProjectionStepKey,
  type StoryScene,
  type StoryActSummary,
} from '@evidence/model-core';
import type { StoryActivity, Storytelling } from '@evidence/schema';
import {
  Button,
  Input,
  Textarea,
  Select,
  SelectTrigger,
  SelectContent,
  SelectItem,
  SelectValue,
} from '@evidence/desktop-ui-kit';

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

export function StoryRetelling({
  flowId,
  preview,
  onCompareStories,
  lines,
  onCorrect,
  onLocate,
  onInteraction,
  onSentenceFocus,
  storyMenuItems,
}: {
  flowId: string;
  preview: boolean;
  onCompareStories?: (line: StorySentence) => void;
  lines: Sentence[];
  onCorrect?: (value: Correction) => Promise<boolean>;
  onLocate: (stepIndex: number) => void;
  onInteraction?: () => void;
  onSentenceFocus?: (focus?: StorySentenceFocus) => void;
  /** Secondary replay and story actions supplied by the workbench. */
  storyMenuItems?: ReactNode;
}) {
  const [current, setCurrent] = useState<string>();
  const [editing, setEditing] = useState(false);
  const index = current ? lines.findIndex((line) => line.key === current) : -1;
  const line = lines[index];
  const scene = line?.scene;
  const anchor = scene ?? line?.anchorScene;
  const stepRef = anchor && storyProjectionStepKey(anchor);
  const sentence = line?.text;
  useLayoutEffect(() => {
    if (!stepRef || !sentence || !onSentenceFocus) return undefined;
    onSentenceFocus({ flowId, stepRef, text: sentence });
    return () => onSentenceFocus(undefined);
  }, [flowId, onSentenceFocus, sentence, stepRef]);
  const reading = !!line;
  const startButton = useRef<HTMLButtonElement>(null);
  const sentenceText = useRef<HTMLParagraphElement>(null);
  const wasReading = useRef(false);
  useLayoutEffect(() => {
    if (reading) sentenceText.current?.focus();
    else if (wasReading.current)
      startButton.current?.focus({ preventScroll: true });
    wasReading.current = reading;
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
        <StoryRetellingControls
          lines={lines}
          index={index}
          go={go}
          editing={editing}
          startButton={startButton}
          storyMenuItems={!line && storyMenuItems}
        />
      </div>
      {line && (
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
                {onCorrect && (line.activity || scene?.origin === 'local') && (
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => setEditing(true)}
                  >
                    这里不对
                  </Button>
                )}
                {scene && (
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() => {
                      go();
                      onLocate(scene.stepIndex);
                    }}
                  >
                    查看依据
                  </Button>
                )}
                {onCompareStories && (
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() => {
                      onInteraction?.();
                      onCompareStories(line);
                    }}
                  >
                    还有其他情况
                  </Button>
                )}
              </div>
            </>
          )}
        </div>
      )}
    </section>
  );
}

export function StoryRetellingControls<
  T extends Pick<StorySentence, 'key' | 'text'>,
>({
  lines,
  index,
  go,
  editing = false,
  startButton,
  storyMenuItems,
}: {
  lines: readonly T[];
  index: number;
  go: (line?: T) => void;
  editing?: boolean;
  startButton?: Ref<HTMLButtonElement>;
  storyMenuItems?: ReactNode;
}) {
  return (
    <>
      {index < 0 ? (
        <Button
          ref={startButton}
          size="xs"
          variant="outline"
          disabled={!lines.length}
          onClick={() => go(lines[0])}
        >
          从头讲一遍
        </Button>
      ) : (
        <>
          <Select
            value={String(index)}
            disabled={editing}
            onValueChange={(value) => go(lines[Number(value)])}
          >
            <SelectTrigger
              aria-label="选择复述句子"
              size="xs"
              className="tabular-nums"
            >
              <SelectValue>
                {index + 1} / {lines.length}
              </SelectValue>
            </SelectTrigger>
            <SelectContent className="max-w-[min(28rem,90vw)]">
              {lines.map((item, position) => (
                <SelectItem
                  key={item.key}
                  value={String(position)}
                  className="wrap-anywhere"
                >
                  {position + 1} / {lines.length} · {item.text}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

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
      {storyMenuItems && (
        <details className="relative">
          <summary className="cursor-pointer list-none rounded px-2 py-1 text-xs hover:bg-accent focus-visible:outline-primary">
            故事操作
          </summary>
          <div className="absolute end-0 z-10 mt-1 grid min-w-36 gap-1 rounded-md border border-border bg-popover p-1 text-popover-foreground shadow-md">
            {storyMenuItems}
          </div>
        </details>
      )}
    </>
  );
}
