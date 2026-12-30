import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { z } from 'zod';
import { createLocalConfig } from '@evidence/desktop-native/config';
import type { LocalSource } from '@evidence/desktop-contracts/ipc';

const source = z.object({ version: z.string(), text: z.string() });
const change = source.extend({ base: z.string(), version: z.uuid() });

// A single main process serializes compare-and-set, including clears. Never
// derive a writer's next version from a counter another window could predict.
export function localSources(userData: string) {
  const stores = new Map<
    string | null,
    { read(): LocalSource; save(value: LocalSource): void }
  >();
  function createStore(root: string | null) {
    const key =
      root === null
        ? 'dashboard'
        : createHash('sha256').update(path.resolve(root)).digest('hex');
    return createLocalConfig(
      path.join(userData, 'unsent', `${key}.json`),
      source,
      { version: '', text: '' },
      '无法读取本机原文。',
    );
  }
  function store(root: string | null) {
    const existing = stores.get(root);
    if (existing) return existing;
    const created = createStore(root);
    stores.set(root, created);
    return created;
  }
  function put(
    root: string | null,
    text: string,
    version: string = randomUUID(),
  ) {
    try {
      store(root).save({ version, text });
    } catch {
      throw new Error(
        '无法在本机保存原文。请先复制原文，再检查本机存储空间和权限。',
      );
    }
  }
  return {
    read: (root: string | null) => store(root).read(),
    write(root: string | null, input: unknown) {
      const parsed = change.safeParse(input);
      if (!parsed.success) throw new Error('原文版本无效。');
      const { base, text, version } = parsed.data;
      const current = store(root).read();
      if (base !== current.version) return current;
      put(root, text, version);
      return true as const;
    },
    seed(root: string, text: string) {
      const current = store(root).read();
      if (current.text && current.text !== text)
        throw new Error('目标项目已有未发送的原文，请先处理后再打开。');
      if (text) put(root, text);
    },
    clear(root: string | null, expected: string) {
      if (!expected || store(root).read().text !== expected) return;
      const version = randomUUID();
      put(root, '', version);
      return { version, text: '' };
    },
  };
}
