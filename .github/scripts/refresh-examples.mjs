import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const source = fileURLToPath(new URL('../../', import.meta.url));
const root = join(source, 'examples');
const { values, positionals } = parseArgs({
  options: { verify: { type: 'boolean' } },
  allowPositionals: true,
});

// Repositories are independent, and one repository can publish several models.
function* workspaces(directory, repo) {
  if (existsSync(join(directory, '.git'))) repo = directory;
  if (existsSync(join(directory, '.evidence/model/model.json'))) {
    yield { directory, repo };
    return;
  }
  for (const child of readdirSync(directory, { withFileTypes: true })) {
    if (
      !child.isDirectory() ||
      child.name.startsWith('.') ||
      child.name === 'node_modules'
    )
      continue;
    const path = join(directory, child.name);
    if (!repo || existsSync(join(path, '.evidence/model/model.json')))
      yield* workspaces(path, repo);
  }
}

function sizes(directory) {
  const tree = join(directory, '.evidence');
  let bytes = 0;
  let files = 0;
  for (const item of readdirSync(tree, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (!item.isFile()) continue;
    const path = join(item.parentPath, item.name);
    if (
      /(^|[/\\])(cache|reports|\.[^/\\]*\.stage-[^/\\]*)[/\\]/.test(
        relative(tree, path),
      )
    )
      continue;
    bytes += statSync(path).size;
    files++;
  }
  return { bytes, files };
}

const selected = new Map(
  [...workspaces(root)].map((entry) => [
    relative(root, entry.directory),
    entry,
  ]),
);
const names = positionals.length ? positionals : [...selected.keys()].sort();
if (!names.length || names.some((name) => !selected.has(name)))
  throw Error(
    `Select installed example workspaces: ${[...selected.keys()].join(', ')}`,
  );
const { version } = JSON.parse(
  readFileSync(join(source, 'apps/cli/package.json'), 'utf8'),
);
for (const name of names) {
  const { directory, repo } = selected.get(name);
  try {
    const pin = readFileSync(
      join(repo, '.evidence-cli-version'),
      'utf8',
    ).trim();
    if (pin !== version)
      throw Error(`CLI pin ${pin} differs from local ${version}`);
    const launcher = existsSync(join(repo, 'scripts/simulate.mjs'))
      ? [process.execPath, 'scripts/simulate.mjs']
      : [resolve(repo, 'scripts/evidence')];
    const before = sizes(directory);
    for (const verify of values.verify ? [true] : [false, true]) {
      const [command, ...args] = launcher;
      const result = spawnSync(
        command,
        [
          ...args,
          'export',
          '--workspace',
          directory,
          ...(verify ? ['--verify'] : []),
        ],
        {
          cwd: repo,
          stdio: ['ignore', 2, 2],
          env: { ...process.env, EVIDENCE_SOURCE_ROOT: source },
        },
      );
      if (result.error) throw result.error;
      if (result.status !== 0)
        throw Error(`${verify ? 'verification' : 'export'} failed`);
    }
    console.log(JSON.stringify({ name, before, after: sizes(directory) }));
  } catch (error) {
    console.error(`${name}: ${error.message}`);
    process.exitCode = 1;
  }
}
