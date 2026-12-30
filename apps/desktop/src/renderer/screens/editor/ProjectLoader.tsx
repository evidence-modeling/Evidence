import { useEffect, useState, type ReactNode } from 'react';
import { createActor, fromPromise, type SnapshotFrom } from 'xstate';
import { Button } from '@evidence/desktop-ui-kit';
import { errorMessage, openEditor } from '../../state/editorPersistence';

const opening = fromPromise(
  async ({ input, signal }: { input: string; signal: AbortSignal }) => {
    // Leave the one-shot launch prompt for the surviving Strict Mode mount.
    await Promise.resolve();
    signal.throwIfAborted();
    return openEditor(input);
  },
);

export const ProjectLoader = ({
  rootPath,
  children,
}: {
  rootPath: string;
  children: (project: Awaited<ReturnType<typeof openEditor>>) => ReactNode;
}) => {
  const [state, setState] = useState<SnapshotFrom<typeof opening>>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const actor = createActor(opening, { input: rootPath });
    actor.subscribe({
      next: setState,
      error: () => setState(actor.getSnapshot()),
    });
    actor.start();
    return () => {
      actor.stop();
    };
  }, [rootPath, attempt]);

  if (!state || state.status === 'active' || state.status === 'stopped') {
    return (
      <div className="flex h-full items-center justify-center bg-background text-[12px] text-muted-foreground">
        正在读取 .evidence/model 源树…
      </div>
    );
  }

  if (state.status === 'error') {
    return (
      <OpenFailure
        rootPath={rootPath}
        detail={errorMessage(state.error)}
        retry={() => setAttempt((value) => value + 1)}
      />
    );
  }

  return children(state.output);
};

function OpenFailure({
  rootPath,
  detail,
  retry,
}: {
  rootPath: string;
  detail: string;
  retry(): void;
}) {
  const [feedback, setFeedback] = useState('');
  async function copy() {
    try {
      await navigator.clipboard.writeText(detail);
      setFeedback('已复制错误详情');
    } catch {
      setFeedback('复制失败，请展开错误详情，选中文字后复制。');
    }
  }
  async function home() {
    try {
      await window.evidenceAPI.projects.openDashboard();
    } catch (error) {
      setFeedback(`未能打开首页：${errorMessage(error)}`);
    }
  }
  const name = rootPath.split(/[/\\]/).filter(Boolean).at(-1);
  return (
    <main className="flex h-full overflow-auto bg-background p-6 text-sm">
      <section className="m-auto w-full max-w-md min-w-0 space-y-3 rounded-lg border border-border bg-surface p-4">
        <h1 className="font-semibold">无法打开项目</h1>
        <p role="alert" className="text-xs wrap-anywhere text-muted-foreground">
          {rootPath
            ? `${name ?? rootPath} · 读取项目文件失败`
            : '缺少项目路径，请返回首页选择项目。'}
        </p>
        <details className="text-xs">
          <summary className="cursor-pointer">错误详情</summary>
          <pre className="mt-1 max-h-60 overflow-auto whitespace-pre-wrap wrap-anywhere select-text">
            {detail}
          </pre>
        </details>
        <div className="flex flex-wrap gap-2">
          {rootPath && (
            <Button size="sm" variant="default" onClick={retry}>
              重新打开
            </Button>
          )}
          <Button
            size="sm"
            variant={rootPath ? 'outline' : 'default'}
            onClick={home}
          >
            返回首页
          </Button>
          <Button size="sm" variant="ghost" onClick={copy}>
            复制详情
          </Button>
        </div>
        {feedback && (
          <p role="status" className="text-xs wrap-anywhere select-text">
            {feedback}
          </p>
        )}
      </section>
    </main>
  );
}
