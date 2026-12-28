import { builtinModules } from 'node:module';
import { fileURLToPath } from 'node:url';

import { ESLint } from 'eslint';
import { build } from 'vite';

it('bundles the package without Node built-ins', async () => {
  const builtins = new Set(builtinModules);

  await build({
    configFile: false,
    logLevel: 'silent',
    resolve: {
      conditions: ['@evidence/source', 'module', 'browser'],
    },
    plugins: [
      {
        name: 'reject-node-builtins',
        enforce: 'pre',
        resolveId(id) {
          if (id.startsWith('node:') || builtins.has(id)) {
            throw new Error(`Model session imports Node built-in: ${id}`);
          }
        },
      },
    ],
    build: {
      write: false,
      minify: false,
      lib: {
        entry: fileURLToPath(new URL('./index.ts', import.meta.url)),
        formats: ['es'],
      },
    },
  });
});

const workspaceLint = new ESLint({
  cwd: fileURLToPath(new URL('../../../', import.meta.url)),
  // Test the actual ESLint boundaries without a cached Nx project graph.
  ruleFilter: ({ ruleId }) =>
    ruleId === 'no-restricted-imports' || ruleId === 'no-restricted-syntax',
});

const core = 'libs/evidence-model-core/src/index.ts';
const session = 'libs/evidence-model-session/src/session/createModelSession.ts';
const compiler = 'libs/evidence-compiler/src/index.ts';
const registry = 'libs/evidence-model-session/src/operators/registry.ts';
const renderer = 'apps/desktop/src/renderer/state/remoteProjection.ts';
const feature = 'libs/desktop/feature-canvas/src/CanvasSelectionActions.tsx';
const agent = 'libs/evidence-agent/src/telemetry/modelingTool.ts';
const restrictedImport = 'no-restricted-imports';
const restrictedSyntax = 'no-restricted-syntax';

it.each([
  [
    core,
    "import { compileSource } from '@evidence/compiler';",
    restrictedImport,
  ],
  [session, "import '@evidence/agent';", restrictedImport],
  [session, "import { app } from 'electron';", restrictedImport],
  [
    compiler,
    "import { createModelSession } from '@evidence/model-session';",
    restrictedImport,
  ],
  [
    compiler,
    "import { readModelDirectory } from '@evidence/model-io';",
    restrictedImport,
  ],
  [compiler, "import('node:fs/promises');", restrictedSyntax],
  [
    registry,
    "import { executeChangePlan } from '../session/changePlan.js';",
    restrictedImport,
  ],
  [
    registry,
    "export { executeCommands } from '../execution/executeCommands.js';",
    restrictedImport,
  ],
  [registry, "import('../execution/executeDraft.js');", restrictedSyntax],
  [
    renderer,
    "import { applyModelPatches } from '@evidence/model-session';",
    restrictedImport,
  ],
  [renderer, "import('@evidence/runtime');", restrictedSyntax],
  [feature, 'session.preparePlan(plan, scope);', restrictedSyntax],
  [
    agent,
    "import { commitModelDirectory } from '@evidence/model-io';",
    restrictedImport,
  ],
  [
    agent,
    "export { createModelSession } from '@evidence/model-session';",
    restrictedImport,
  ],
])('%s rejects %s', async (filePath, code, expectedRule) => {
  const [result] = await workspaceLint.lintText(code, { filePath });
  expect(result?.messages.map(({ ruleId }) => ruleId)).toEqual([expectedRule]);
});

it.each([
  [session, "import { createDomainGraph } from '@evidence/model-core';"],
  [
    compiler,
    "import { createPlanBuilder, type PlanBuilder } from '@evidence/model-core/planning';",
  ],
  [
    registry,
    "import { type CommandObserver } from '../execution/executeCommands.js';",
  ],
  [
    renderer,
    "import { createEditorProjection, type EditorClient } from '@evidence/model-session/view';",
  ],
  [feature, "import { type ModelSession } from '@evidence/model-session';"],
  [feature, 'editor.requestEdit(command); instance.dispatch({ changes });'],
  [
    agent,
    "import { ToolFailureSchema } from '@evidence/model-session/tool-recovery';",
  ],
])('%s permits %s', async (filePath, code) => {
  const [result] = await workspaceLint.lintText(code, { filePath });
  expect(result?.messages).toEqual([]);
});
