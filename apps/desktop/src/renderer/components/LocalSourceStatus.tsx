import { useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import type { LocalSource } from '@evidence/desktop-contracts/ipc';
import { Button } from '@evidence/desktop-ui-kit';
import { SourceReplacement } from './SourceReplacement';

type Status =
  | 'loading'
  | 'restored'
  | 'saving'
  | 'saved'
  | 'failed'
  | 'conflict';

// Observe the actual input, including clears by the chat adapter. Never flush an
// old copy on unmount: another window may already have sent or erased it.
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
  const [status, setStatus] = useState<Status>('loading');
  const [retry, setRetry] = useState(0);
  const [conflict, setConflict] = useState<LocalSource>();
  const snapshot = useRef<LocalSource>(undefined);
  const pending = useRef(false);
  const save = (base: string) => {
    const previous = snapshot.current;
    const next = { text, version: crypto.randomUUID() };
    snapshot.current = next;
    pending.current = true;
    setConflict(undefined);
    setStatus('saving');
    void window.evidenceAPI.projects
      .writeSource(root, { ...next, base })
      .then((result) => {
        if (snapshot.current !== next) return;
        pending.current = false;
        if (result !== true) {
          snapshot.current = result;
          if (result.text !== next.text) {
            setConflict(result);
            setStatus('conflict');
            return;
          }
        }
        setStatus('saved');
      })
      .catch(() => {
        if (snapshot.current !== next) return;
        pending.current = false;
        snapshot.current = previous;
        setStatus('failed');
      });
  };
  const receive = useEffectEvent((source: LocalSource, initial: boolean) => {
    const previous = snapshot.current;
    snapshot.current = source;
    if (
      text !== source.text &&
      (pending.current ||
        conflict ||
        status === 'failed' ||
        text !== (previous?.text ?? ''))
    ) {
      pending.current = false;
      if (!source.text && !previous) save(source.version);
      else if (status === 'failed' && previous?.version === source.version)
        save(source.version);
      else {
        setConflict(source);
        setStatus('conflict');
      }
      return;
    }
    pending.current = false;
    setConflict(undefined);
    if (source.text !== text) restore(source.text);
    setStatus('restored');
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
        if (active && !changed) setStatus('failed');
      });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [root, retry]);
  const persist = useEffectEvent(() => {
    const previous = snapshot.current;
    if (previous && !conflict && status !== 'failed' && previous.text !== text)
      save(previous.version);
  });
  useLayoutEffect(() => {
    persist();
  }, [text]);

  if (conflict)
    return (
      <SourceReplacement
        title="本机原文已变化。保留会用当前输入覆盖本机版本，替换会取回下方版本。"
        text={conflict.text || '另一窗口已清空原文。'}
        onKeep={() => save(conflict.version)}
        onReplace={() => {
          setConflict(undefined);
          restore(conflict.text);
          setStatus('restored');
        }}
      />
    );
  if (status === 'failed')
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
  if (!text || status === 'loading') return null;
  return (
    <p role="status" className="px-2 text-xs text-muted-foreground">
      {status === 'saving'
        ? '正在本机保存原文…'
        : status === 'restored'
          ? '已恢复本机原文 · 未发送'
          : '原文已保存在本机 · 未发送'}
    </p>
  );
}
