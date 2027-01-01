import { useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import type { LocalSource } from '@evidence/desktop-contracts/ipc';
import { Button } from '@evidence/desktop-ui-kit';
import { SourceReplacement } from './SourceReplacement';

export function LocalSourceStatus({
  root,
  text,
  restore,
  onLoaded,
}: {
  root: string | null;
  text: string;
  restore: (text: string) => void;
  onLoaded?: (source: LocalSource) => void;
}) {
  const [issue, setIssue] = useState<'failed' | LocalSource>();
  const [retry, setRetry] = useState(0);
  const snapshot = useRef<LocalSource>(undefined);
  const pending = useRef(false);
  const save = (base: string) => {
    const previous = snapshot.current;
    const next = { text, version: crypto.randomUUID() };
    snapshot.current = next;
    pending.current = true;
    if (issue) setIssue(undefined);
    void window.evidenceAPI.projects
      .writeSource(root, { ...next, base })
      .then((result) => {
        if (snapshot.current !== next) return;
        pending.current = false;
        if (result !== true) {
          snapshot.current = result;
          if (result.text !== next.text) setIssue(result);
        }
      })
      .catch(() => {
        if (snapshot.current !== next) return;
        pending.current = false;
        snapshot.current = previous;
        setIssue('failed');
      });
  };
  const receive = useEffectEvent((source: LocalSource, initial: boolean) => {
    const previous = snapshot.current;
    snapshot.current = source;
    if (
      text !== source.text &&
      (pending.current || issue || text !== (previous?.text ?? ''))
    ) {
      pending.current = false;
      if (!source.text && !previous) save(source.version);
      else if (issue === 'failed' && previous?.version === source.version)
        save(source.version);
      else setIssue(source);
      return;
    }
    pending.current = false;
    setIssue(undefined);
    if (source.text !== text) restore(source.text);
    if (initial) onLoaded?.(source);
  });
  useLayoutEffect(() => {
    let active = true;
    let changed = false;
    const api = window.evidenceAPI.projects;
    const unsubscribe = api.onSourceChanged((source) => {
      changed = true;
      receive(source, false);
    });
    void api
      .readSource(root)
      .then((source) => {
        if (active && !changed) receive(source, retry === 0);
      })
      .catch(() => {
        if (active && !changed) setIssue('failed');
      });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [root, retry]);
  const persist = useEffectEvent(() => {
    const previous = snapshot.current;
    if (previous && !issue && previous.text !== text) save(previous.version);
  });
  useLayoutEffect(() => {
    persist();
  }, [text]);

  if (!issue) return null;
  if (issue !== 'failed')
    return (
      <SourceReplacement
        title="本机原文已变化。保留会用当前输入覆盖本机版本，替换会取回下方版本。"
        text={issue.text || '另一窗口已清空原文。'}
        onKeep={() => save(issue.version)}
        onReplace={() => {
          setIssue(undefined);
          restore(issue.text);
        }}
      />
    );
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center gap-2 px-2 text-xs text-destructive"
    >
      本机原文未同步，重新打开时可能仍是旧稿。关闭前请先复制原文。
      <Button
        size="xs"
        variant="outline"
        type="button"
        onClick={() => setRetry((n) => n + 1)}
      >
        重试同步
      </Button>
    </div>
  );
}
