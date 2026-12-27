import fs from 'node:fs';
import { registerHooks, syncBuiltinESMExports } from 'node:module';
import path from 'node:path';

// The crash worker uses the same TypeScript source as Vitest. Packages opt in
// with the repository's @evidence/source export condition.
registerHooks({
  resolve(specifier, context, next) {
    try {
      return next(specifier, context);
    } catch (error) {
      if (
        error.code === 'ERR_MODULE_NOT_FOUND' &&
        specifier.startsWith('.') &&
        specifier.endsWith('.js')
      ) {
        return next(specifier.slice(0, -3) + '.ts', context);
      }
      throw error;
    }
  },
});

const [root, stopAt] = process.argv.slice(2);
const rename = fs.renameSync;
const rm = fs.rmSync;
const journal = path.join(root, '.model.stage-transaction');
fs.renameSync = (from, to) => {
  rename(from, to);
  if (
    stopAt === 'partial' &&
    String(from) === path.join(journal, 'data', 'replacement-0') &&
    String(to) === path.join(root, 'model.json')
  )
    process.kill(process.pid, 'SIGKILL');
};
fs.rmSync = (file, options) => {
  // The next state change after committed is a durable committed -> idle
  // transition. Interrupt at its start, before it can hide the commit marker.
  if (
    stopAt === 'committed' &&
    String(file) === path.join(journal, 'next-state') &&
    fs.existsSync(path.join(journal, 'state')) &&
    fs
      .readFileSync(path.join(journal, 'state'), 'utf8')
      .startsWith('committed:')
  )
    process.kill(process.pid, 'SIGKILL');
  rm(file, options);
  if (stopAt === 'unmarked' && String(file) === retiredSource)
    process.kill(process.pid, 'SIGKILL');
};
syncBuiltinESMExports();

// Static imports would run before the TypeScript resolver and crash hooks.
const { commitModelDirectory, readModelDirectory } = await import(
  './diskAdapter.ts'
);
const before = await readModelDirectory(root);
const retiredSource = path.join(
  root,
  before.sourcePaths.get(before.document.stories[0].id),
);
const next = JSON.parse(fs.readFileSync(path.join(root, '.next.json'), 'utf8'));
await commitModelDirectory(root, next, {
  expectedDigest: before.sourceDigest,
  sourcePaths: before.sourcePaths,
  transaction: {
    operationId: 'test-operation',
    prepared(expected) {
      fs.writeFileSync(path.join(root, '.intent'), expected, { flush: true });
      if (stopAt === 'prepared') process.kill(process.pid, 'SIGKILL');
    },
    beforePublish() {
      if (!fs.existsSync(path.join(root, '.intent')))
        throw Error('Publication began without a durable intent');
    },
  },
});
throw Error(`Expected SIGKILL at ${stopAt}`);
