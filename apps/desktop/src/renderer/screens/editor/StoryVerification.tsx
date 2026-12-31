import { useMemo, useState } from 'react';
import { skipToken, useQuery } from '@tanstack/react-query';
import { storyExecutionRef } from '@evidence/model-core';
import {
  readStory,
  storyQueryPolicy,
  storyQueryScope,
} from '@evidence/desktop-feature-story';
import type { StoryRehearsal } from '@evidence/desktop-contracts/story';
import type { EditorSessionState } from '../../state/useEditorSession';
import type { SourceLine, SourceStories } from './useSourceStories';
import {
  verificationLabel,
  verificationStatus,
  verificationTone,
} from './storyVerificationStatus';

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
  const flowId = sources.current?.id;
  const [savedFrom, setSavedFrom] = useState<{
    flowId: string;
    revision: number;
  }>();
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
    enabled:
      !!handle &&
      !!flowId &&
      savedFrom?.flowId === flowId &&
      revision === savedFrom.revision + 1,
    queryFn: flowId
      ? ({ signal }) =>
          readStory(signal, () =>
            window.evidenceAPI.story.verify({ rootPath, revision, flowId }),
          )
      : skipToken,
  });
  // A later failure is not a failure of this prefix. Only reuse a completed run.
  const complete =
    through &&
    whole.isSuccess &&
    !whole.isFetching &&
    whole.data.storyId === flowId &&
    verificationStatus(whole.data) === 'passed' &&
    whole.data.results.some((r) => resultRef(r) === through)
      ? whole.data
      : undefined;
  const prefix = useQuery({
    ...storyQueryPolicy,
    queryKey: [...scope, 'verify', flowId, through],
    enabled: !!handle && !!flowId && !!through && !complete,
    queryFn:
      flowId && through
        ? ({ signal }) =>
            readStory(signal, () =>
              window.evidenceAPI.story.verify({
                rootPath,
                revision,
                flowId,
                through,
              }),
            )
        : skipToken,
  });
  return {
    whole,
    prefix,
    complete,
    through,
    flowId,
    available: !!handle && !!flowId,
    byRef: references.byRef,
    byLine: references.byLine,
    onSaved: () => {
      if (flowId) setSavedFrom({ flowId, revision });
    },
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
  const { whole, prefix, through, complete, byRef, available, flowId } =
    verification;
  if (!flowId) return null;
  const query = step ? prefix : whole;
  const cached = step ? complete : undefined;
  const run: StoryRehearsal | undefined =
    cached ?? (query.isSuccess && !query.isFetching ? query.data : undefined);
  if (!available)
    return (
      <p className="text-xs text-muted-foreground" role="status">
        验证未完成。请先恢复连接或解决文件冲突。
      </p>
    );
  if (!run && !query.isFetching && !query.isError) return null;
  if (run && run.storyId !== flowId)
    return (
      <p className="text-xs text-warning" role="status">
        验证未完成：返回的结果不属于当前故事，请重新验证。
      </p>
    );
  const observation =
    step && run ? run.results.find((r) => resultRef(r) === through) : undefined;
  const observed = observation?.result;
  const status = run && verificationStatus(run);
  const verdict =
    status === 'passed' && step && !observation ? 'incomplete' : status;
  return (
    <section
      aria-label={step ? '本步验证' : '流程验证'}
      className="grid max-h-[25vh] min-w-0 gap-1 overflow-auto text-xs leading-5 wrap-anywhere"
      aria-live="polite"
    >
      {query.isFetching && !cached && (
        <p>正在验证{step ? `前 ${step} 步` : '流程'}…</p>
      )}
      {query.isError && !cached && (
        <p className="text-warning">
          验证未完成：{query.error.message}{' '}
          <button
            type="button"
            className="underline"
            onClick={() => void query.refetch()}
          >
            重试
          </button>
        </p>
      )}
      {run && verdict && (
        <>
          <p className={verificationTone[verdict]}>
            {step ? `截至第 ${step} 步 · ` : ''}
            {verificationLabel[verdict]}
            {!step &&
              run.steps.length > 0 &&
              ` · 已执行 ${run.results.length}/${run.steps.length} 步`}
            {verdict !== 'narrative_only' && (
              <span className="text-muted-foreground">
                {' '}
                · 模型模拟，未请求服务
              </span>
            )}
          </p>
          {observed && 'kind' in observed && (
            <p>
              模拟拒绝 {observed.status}
              {verdict === 'passed' ? '，符合预期' : ''}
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
