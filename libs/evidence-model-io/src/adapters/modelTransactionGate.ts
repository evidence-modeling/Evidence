import {
  closeSync,
  fsyncSync,
  lstatSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

export class ModelTransactionUnknownError extends Error {
  readonly code = 'MODEL_TRANSACTION_UNKNOWN';

  constructor(cause?: unknown) {
    super(
      'MODEL_TRANSACTION_UNKNOWN: the model publication needs verification',
      {
        cause,
      },
    );
    this.name = 'ModelTransactionUnknownError';
  }
}

// Hidden from model scans/exports and matched by the workspace's *.stage-* ignore rule.
export const transactionDirectory = (root: string) =>
  path.join(root, '.model.stage-transaction');

export type TransactionState = {
  phase: 'active' | 'committed' | 'idle';
  token: string;
};

export function readTransactionState(
  root: string,
): TransactionState | undefined {
  try {
    const directory = transactionDirectory(root);
    const entry = lstatSync(directory, { throwIfNoEntry: false });
    if (!entry) return undefined;
    if (
      !entry.isDirectory() ||
      (process.platform !== 'win32' && entry.mode & 0o077)
    ) {
      throw Error('Invalid or non-private model journal directory');
    }
    const file = path.join(directory, 'state');
    const state = lstatSync(file, { throwIfNoEntry: false });
    if (!state) return undefined;
    if (!state.isFile()) throw Error('Invalid model journal state path');
    const match = /^(active|committed|idle):([a-f0-9-]{36})\n$/.exec(
      readFileSync(file, 'utf8'),
    );
    if (!match) throw Error('Invalid model journal state');
    return { phase: match[1] as TransactionState['phase'], token: match[2]! };
  } catch (error) {
    throw new ModelTransactionUnknownError(error);
  }
}

export function readIdleTransactionToken(root: string): string | undefined {
  const state = readTransactionState(root);
  if (state && state.phase !== 'idle') throw new ModelTransactionUnknownError();
  return state?.token;
}

export function syncDirectory(directory: string): void {
  // Node cannot open and flush directory handles on Windows; file data is
  // still flushed there and the atomic renames survive process interruption.
  if (process.platform === 'win32') return;
  const fd = openSync(directory, 'r');
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

export function writeTransactionState(
  directory: string,
  state: TransactionState,
): void {
  const temporary = path.join(directory, 'next-state');
  rmSync(temporary, { force: true });
  writeFileSync(temporary, `${state.phase}:${state.token}\n`, {
    flag: 'wx',
    mode: 0o600,
    flush: true,
  });
  renameSync(temporary, path.join(directory, 'state'));
  syncDirectory(directory);
}
