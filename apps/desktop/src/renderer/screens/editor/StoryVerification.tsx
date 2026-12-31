import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { storyExecutionRef } from '@evidence/model-core';
import {
  readStory,
  storyQueryPolicy,
  storyQueryScope,
} from '@evidence/desktop-feature-story';
import type { EvidenceStoryApi } from '@evidence/desktop-contracts/story';
import type { EditorSessionState } from '../../state/useEditorSession';
import type { SourceLine, SourceStories } from './useSourceStories';

type Replay = Awaited<ReturnType<EvidenceStoryApi['verify']>>;
const status = {
  passed: '验证通过',
  failed: '验证未通过',
  incomplete: '验证未完成',
  narrative_only: '仅有叙述',
};
function resultRef({ sceneId, stepId }: { sceneId?: string; stepId?: string }) {
  if (!sceneId || !stepId) return;
  return stepId.includes('#') ? stepId : `${sceneId}#${stepId}`;
}

export function useStoryVerification(
  state: EditorSessionState,
  sources: SourceStories,
  boundary?: SourceLine,
) {
  const { rootPath, persistenceRevision: revision } = state;
  const handle =
    state.runtimeConnected && state.persistence.kind !== 'conflict'
      ? state.persistenceId
      : undefined;
  const flowId = sources.current!.id;
  const [savedFrom, setSavedFrom] = useState<number>();
  const { lines, plan } = sources;
  const references = useMemo(() => {
    const byRef = new Map<string, SourceLine>();
    const byLine = new Map<string, string>();
    for (const line of lines) {
      if (!line.operation) continue;
      const ref = plan ? storyExecutionRef(plan, line.key) : line.key;
      byRef.set(ref, line);
      byLine.set(line.key, ref);
    }
    return { byRef, byLine };
  }, [plan, lines]);
  const through = boundary && references.byLine.get(boundary.key);
  const scope = storyQueryScope(handle, rootPath, revision);
  const whole = useQuery({
    ...storyQueryPolicy,
    queryKey: [...scope, 'verify', flowId],
    enabled: !!handle && savedFrom !== undefined && revision === savedFrom + 1,
    queryFn: ({ signal }) =>
      readStory(signal, () =>
        window.evidenceAPI.story.verify({ rootPath, revision, flowId }),
      ),
  });
  // A later failure is not a failure of this prefix. Only reuse a completed run.
  const complete =
    through &&
    whole.data?.passed &&
    whole.data.results.some((r) => resultRef(r) === through)
      ? whole.data
      : undefined;
  const prefix = useQuery({
    ...storyQueryPolicy,
    queryKey: [...scope, 'verify', flowId, through],
    enabled: !!handle && !!through && !complete,
    queryFn: ({ signal }) =>
      readStory(signal, () =>
        window.evidenceAPI.story.verify({
          rootPath,
          revision,
          flowId,
          through,
        }),
      ),
  });
  return {
    whole,
    prefix,
    complete,
    through,
    available: !!handle,
    byRef: references.byRef,
    onSaved: () => setSavedFrom(revision),
  };
}

export function StoryVerification({
  verification,
  engineering,
  choose,
  step,
}: {
  verification: ReturnType<typeof useStoryVerification>;
  engineering: boolean;
  choose: (line: SourceLine) => void;
  step?: number;
}) {
  const { whole, prefix, through, complete, byRef, available } = verification;
  const query = step ? prefix : whole;
  const run: Replay | undefined = step ? (complete ?? prefix.data) : whole.data;
  if (!available)
    return (
      <p className="text-xs text-muted-foreground" role="status">
        当前版本无法验证，请先恢复连接或解决文件冲突。
      </p>
    );
  if (!run && !query.isFetching && !query.isError) return null;
  const observed =
    step && run
      ? run.results.find((r) => resultRef(r) === through)?.result
      : undefined;
  return (
    <section
      aria-label={step ? '本步验证' : '流程验证'}
      className="grid max-h-[25vh] min-w-0 gap-1 overflow-auto text-xs leading-5 wrap-anywhere"
      aria-live="polite"
    >
      {query.isFetching && !complete && (
        <p>正在验证{step ? `前 ${step} 步` : '流程'}…</p>
      )}
      {query.isError && !complete && (
        <p className="text-destructive">
          无法读取验证结果：{query.error.message}{' '}
          <button
            type="button"
            className="underline"
            onClick={() => void query.refetch()}
          >
            重试
          </button>
        </p>
      )}
      {run && (
        <>
          <p className={run.passed ? 'text-success' : 'text-warning'}>
            {step ? `截至第 ${step} 步 · ` : ''}
            {status[run.status]}
            {!step &&
              run.steps.length > 0 &&
              ` · 已执行 ${run.results.length}/${run.steps.length} 步`}
            <span className="text-muted-foreground">
              {' '}
              · 模型模拟，未请求服务
            </span>
          </p>
          {observed && 'kind' in observed && (
            <p>
              模拟拒绝 {observed.status}
              {run.passed ? '，符合预期' : ''}
            </p>
          )}
          {Array.isArray(observed) && <p>模拟读取 {observed.length} 条记录</p>}
          {run.gaps.map((gap, index) => {
            const ref = resultRef(gap);
            const line = ref && byRef.get(ref);
            return (
              <p key={index}>
                {line && line.operation && (
                  <button
                    type="button"
                    className="me-2 text-start text-primary underline"
                    onClick={() => choose(line)}
                  >
                    第 {line.operation.sequence} 步 · {line.operation.label}
                  </button>
                )}
                {gap.message}
                {engineering && (
                  <code className="ms-1">
                    {gap.code} {ref}
                  </code>
                )}
              </p>
            );
          })}
          {engineering && step && observed && (
            <details>
              <summary className="cursor-pointer text-muted-foreground">
                模拟结果 · {through}
              </summary>
              <pre className="max-h-48 overflow-auto whitespace-pre-wrap">
                {JSON.stringify(observed, null, 2)}
              </pre>
            </details>
          )}
        </>
      )}
    </section>
  );
}
