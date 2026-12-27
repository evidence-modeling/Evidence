import path from 'node:path';
import { constants } from 'node:fs';
import { open, readdir } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { checkWorkspacePath, workspacePaths } from '@evidence/model-io';
import { z } from 'zod';

export interface ModelingHistorySession {
  id: string;
  updatedAt: string;
  messages: { role: 'user' | 'assistant'; text: string }[];
  truncated: boolean;
}

const header = z.object({
  type: z.literal('session'),
  id: z.uuid(),
  cwd: z.string(),
});
const message = z.object({
  type: z.literal('message'),
  message: z.object({
    role: z.enum(['user', 'assistant']),
    content: z.union([
      z.string(),
      z.array(z.object({ type: z.string(), text: z.string().optional() })),
    ]),
  }),
});
const sessionLimit = 6;
const messageLimit = 40;
const textLimit = 2048;
const byteLimit = 32 * 1024 * 1024;

/** Read old user/assistant text for display only. Never resume Pi or open a SessionManager. */
export async function readModelingHistory(
  root: string,
  signal?: AbortSignal,
): Promise<ModelingHistorySession[]> {
  const directory = path.join(workspacePaths(root).cache, 'sessions');
  checkWorkspacePath(root, directory, 'directory');
  const entries = await readdir(directory, { withFileTypes: true }).catch(
    (error: unknown) => {
      if (
        error &&
        typeof error === 'object' &&
        'code' in error &&
        error.code === 'ENOENT'
      )
        return [];
      throw error;
    },
  );
  const files = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.jsonl'))
    .map(({ name }) => name)
    .sort((left, right) => right.localeCompare(left))
    .slice(0, sessionLimit);
  const sessions: ModelingHistorySession[] = [];
  for (const name of files) {
    signal?.throwIfAborted();
    const target = path.join(directory, name);
    checkWorkspacePath(root, target, 'file');
    const file = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const stat = await file.stat();
      if (!stat.isFile() || !stat.size) continue;
      const stream = file.createReadStream({
        autoClose: false,
        end: byteLimit - 1,
        signal,
      });
      const lines = createInterface({ input: stream, crlfDelay: Infinity });
      try {
        let session: ModelingHistorySession | undefined;
        for await (const line of lines) {
          signal?.throwIfAborted();
          let data: unknown;
          try {
            data = JSON.parse(line);
          } catch {
            if (!session) break;
            continue;
          }
          if (!session) {
            const parsed = header.safeParse(data);
            if (!parsed.success || path.resolve(parsed.data.cwd) !== root)
              break;
            session = {
              id: parsed.data.id,
              updatedAt: stat.mtime.toISOString(),
              messages: [],
              truncated: stat.size > byteLimit,
            };
            continue;
          }
          const parsed = message.safeParse(data);
          if (!parsed.success) continue;
          const { role, content } = parsed.data.message;
          const text =
            typeof content === 'string'
              ? content
              : content
                  .filter(
                    (part) => part.type === 'text' && part.text !== undefined,
                  )
                  .map((part) => part.text)
                  .join('\n');
          if (!text.trim()) continue;
          if (session.messages.length === messageLimit) {
            session.messages.shift();
            session.truncated = true;
          }
          if (text.length > textLimit) session.truncated = true;
          session.messages.push({ role, text: text.slice(0, textLimit) });
        }
        if (session?.messages.length) sessions.push(session);
      } finally {
        lines.close();
        stream.destroy();
      }
    } finally {
      await file.close();
    }
  }
  return sessions;
}
