import { builtinModules } from 'node:module';
import nx from '@nx/eslint-plugin';
import { defineConfig, globalIgnores } from 'eslint/config';
import * as jsoncParser from 'jsonc-eslint-parser';

const arbitraryHexColor = String.raw`/(?:[\w-]+-\[|\[[\w-]+:)[^\s\]]*#[a-fA-F0-9]{3,8}\b[^\s\]]*\]/`;
const desktopRenderer = 'apps/desktop/src/renderer/**/*.{ts,tsx}';
const desktopPreload = 'apps/desktop/src/preload/**/*.ts';
const desktopFeatureSources = 'libs/desktop/feature-*/src/**/*.{ts,tsx}';
const desktopReactLibraries = 'libs/desktop/{feature-*,ui-chat,ui-kit}';
const desktopBrowserSources = `${desktopReactLibraries}/src/**/*.{ts,tsx}`;
const desktopModelEditors = [desktopRenderer, desktopFeatureSources];
const sourceExtensions = '{ts,tsx,mts,cts,js,jsx,mjs,cjs}';
const tests = [`**/*.{spec,test}.${sourceExtensions}`];
const retiredJsonImports = [
  {
    name: 'canonicalize',
    message: 'Use compactCanonicalJson from @evidence/schema.',
  },
];
const privateModelModule = {
  regex: String.raw`(?:^@evidence/model-|(?:^|/)evidence-model-)(?:core|session)/(?:src|dist|execution|mutations|operators|selection|session)(?:/|$)`,
  message: 'Use the public model package API.',
};
const privateModelImports = [
  privateModelModule,
  {
    group: ['@evidence/model-core', '@evidence/model-session'],
    importNamePattern: '(?:Mutator|Operator)$',
    allowTypeImports: true,
    message: 'Dispatch a registered model operator.',
  },
];
const evidencePackage = (packages) =>
  `(?:^@evidence/|(?:^|/)evidence-)(?:${packages})(?:/|$)`;
const localModelWriterPattern = `^@evidence/model-session$|${evidencePackage('model-io|runtime')}`;
const editorWriteImports = {
  regex: `${localModelWriterPattern}|${evidencePackage('agent')}`,
  allowTypeImports: true,
  message: 'Request model edits through the Runtime editor port.',
};
const agentWriteImports = {
  regex: localModelWriterPattern,
  allowTypeImports: true,
  message: 'Agent tools must request model writes through the Runtime host.',
};
const localModelWriteMethods =
  'applyPlan|preparePlan|applyCommittedTransaction|applyCommittedTurn|reloadDocument|lockDocument|captureCheckpoint|createModelSession|applyModelPatches';
const localModelWriteSyntax = (message) => [
  {
    selector: `CallExpression[callee.type="MemberExpression"]:matches([callee.property.name=/^(${localModelWriteMethods})$/], [callee.property.value=/^(${localModelWriteMethods})$/])`,
    message,
  },
  {
    selector:
      'CallExpression[callee.type="MemberExpression"][callee.object.name=/^(session|modelSession)$/]:matches([callee.property.name="dispatch"], [callee.property.value="dispatch"])',
    message,
  },
];
const desktopSyntax = [
  {
    selector:
      'JSXOpeningElement[name.type="JSXIdentifier"][name.name="select"]',
    message: 'Use Select from @evidence/desktop-ui-kit.',
  },
  {
    selector: `Literal[value=${arbitraryHexColor}], TemplateElement[value.raw=${arbitraryHexColor}]`,
    message: 'Use a desktop theme token for Tailwind colors.',
  },
  {
    selector:
      'CallExpression[callee.type="MemberExpression"]:matches([callee.property.name=/^(mutate|applyPatchBatch)$/], [callee.property.value=/^(mutate|applyPatchBatch)$/])',
    message: 'Request model edits through the Runtime editor port.',
  },
];

const editorAgentImport = {
  regex: '(?:^@evidence/agent|(?:^|/)evidence-agent)(?:/|$)',
  message:
    'Use @evidence/model-session for read story maintenance. Keep agent orchestration outside editor transactions.',
};
const nativeImport = {
  regex: '(?:^@evidence/desktop-native|(?:^|/)desktop/native)(?:/|$)',
  message: 'Native is available only to desktop main.',
};
const fsPattern = '^(?:node:)?fs(?:/|$)';
const fsMessage = 'Route filesystem I/O through @evidence/model-io.';
const fsImport = { regex: fsPattern, message: fsMessage };
const sessionHostImport = {
  regex: `^(?:electron|@earendil-works/pi-coding-agent)(?:/|$)|${evidencePackage('agent')}`,
  message: 'Model sessions are independent of the Agent and Electron hosts.',
};
const compilerIoImport = {
  regex: `^(?:node:|(?:${builtinModules.join('|')})(?:/|$))`,
  message: 'EML compilation is platform independent and does not perform I/O.',
};
const enginePackages =
  'model-core|model-session|fulfillment|compiler|api|acceptance|acceptance-compiler|delivery-pipeline|sensors|model-io';
const rendererSensorsPattern = '^@evidence/sensors(?:/|$)';
const rendererSensorsMessage =
  'Run sensors through the CLI workspace session; read diagnostics from evidence-model-core.';
const rendererSensorsImport = {
  regex: rendererSensorsPattern,
  message: rendererSensorsMessage,
};
const mainEnginePattern = `^@evidence/(?:${enginePackages}|schema)(?:/|$)`;
const contractEnginePattern = `^@evidence/(?:${enginePackages}|agent)(?:/|$)`;
const schemaPattern = '^@evidence/schema(?:/|$)';
const mainEngineMessage =
  'Compose model transactions, validation and delivery through the CLI workspace session.';
const contractEngineMessage =
  'Desktop contracts may import engine types only. Move runtime logic to the owning layer.';

const browserImportPatterns = [
  {
    group: ['node:*', 'fs', 'path', 'child_process', 'os', 'stream'],
    message:
      'This project is tagged platform:browser. Ask the process over IPC instead of importing a Node builtin; the renderer bundle cannot resolve it.',
  },
  nativeImport,
  ...privateModelImports,
];
const browserImportPaths = [
  ...retiredJsonImports,
  ...[
    '@evidence/api',
    '@evidence/agent',
    '@evidence/mcp',
    '@evidence/mcp/cli',
  ].map((name) => ({
    name,
    message:
      'Import the browser-safe subpath (`…/delivery` or `…/browser`). The package root re-exports Node-only modules.',
  })),
  ...[
    '@evidence/acceptance',
    '@evidence/acceptance/runner',
    '@evidence/delivery-pipeline',
  ].map((name) => ({
    name,
    message:
      'Use @evidence/acceptance-compiler for pure projections or call desktop services over IPC for Node-only delivery.',
  })),
];
const rendererImportPatterns = [
  ...privateModelImports,
  nativeImport,
  rendererSensorsImport,
];

const runtimeImportSyntax = (pattern, message) => {
  const escaped = pattern.replaceAll('/', '\\/');
  return [
    { selector: `ImportExpression[source.value=/${escaped}/]`, message },
    {
      selector: `CallExpression[callee.name='require'][arguments.0.value=/${escaped}/]`,
      message,
    },
    {
      selector: `TSImportEqualsDeclaration[importKind!="type"][moduleReference.expression.value=/${escaped}/]`,
      message,
    },
  ];
};
const runtimeImportsSyntax = (patterns) =>
  patterns.flatMap(({ regex, message }) => runtimeImportSyntax(regex, message));

function internalBoundary(
  files,
  pattern,
  message,
  { exceptions = [], syntax = [] } = {},
) {
  const escaped = pattern.replaceAll('/', '\\/');
  return {
    files,
    ignores: [...tests, ...exceptions],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: `:matches(ImportDeclaration, ExportNamedDeclaration, ExportAllDeclaration)[source.value=/${escaped}/]`,
          message,
        },
        ...syntax,
        ...runtimeImportSyntax(pattern, message),
      ],
    },
  };
}

const desktopHostImports = [rendererSensorsImport, nativeImport];
const desktopEditorSyntax = [
  ...desktopSyntax,
  ...runtimeImportsSyntax(desktopHostImports),
];
const desktopWriteSyntax = [
  ...runtimeImportsSyntax([
    privateModelModule,
    ...desktopHostImports,
    editorWriteImports,
  ]),
  ...localModelWriteSyntax(editorWriteImports.message),
];
const operatorExecutorImport = {
  regex: String.raw`^(?:@evidence/model-session$|(?:\.\./)+index(?:\.[cm]?[jt]s)?$|\.\.?/(?:.*/)?(?:execution(?:/|$)|session/(?:changePlan|createModelSession|hostCommands|graphCommands|growthCommands|administrativeCommands|jsonPatches|transactions)(?:\.[cm]?[jt]s)?$))`,
  allowTypeImports: true,
  message: 'Registered operators build plans; only the session executes them.',
};
const modelBoundaryRules = (patterns) => ({
  'no-restricted-imports': [
    'error',
    {
      paths: retiredJsonImports,
      patterns: [...privateModelImports, ...patterns],
    },
  ],
  'no-restricted-syntax': ['error', ...runtimeImportsSyntax(patterns)],
});
const vitestConfig = '{projectRoot}/vitest.config.{js,ts,mjs,mts}';
const dependencyChecks = ({
  ignoredFiles = [vitestConfig],
  ignoredDependencies = [],
} = {}) => ({
  '@nx/dependency-checks': ['error', { ignoredFiles, ignoredDependencies }],
});

export default defineConfig(
  globalIgnores([
    '**/dist/',
    '**/out-tsc/',
    '**/.vitepress/cache/',
    '**/.vitepress/dist/',
    '**/evidence-delivery-pipeline/scalar/**',
    'scalar/**',
    '**/vite.config.*.timestamp*',
    '**/vitest.config.*.timestamp*',
    'apps/desktop/{out,.vite,resources}/',
    'apps/docs/public/diagrams/c4/',
  ]),
  {
    files: ['apps/desktop/**/*', `${desktopReactLibraries}/**/*`],
    extends: nx.configs['flat/react'],
  },
  nx.configs['flat/base'],
  nx.configs['flat/typescript'],
  nx.configs['flat/javascript'],
  internalBoundary(
    ['libs/evidence-protocol/src/**/*.ts'],
    '^(node:|fs$|child_process$|os$|path$|stream$)',
    'CLI protocol is platform independent.',
  ),
  {
    files: ['**/*.{ts,tsx,cts,mts,js,jsx,cjs,mjs}'],
    rules: {
      'no-restricted-imports': ['error', { paths: retiredJsonImports }],
    },
  },
  {
    files: ['apps/desktop/src/main/**/*.ts'],
    ignores: tests,
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: retiredJsonImports,
          patterns: [
            {
              regex: mainEnginePattern,
              allowTypeImports: true,
              message: mainEngineMessage,
            },
          ],
        },
      ],
      'no-restricted-syntax': [
        'error',
        ...runtimeImportSyntax(mainEnginePattern, mainEngineMessage),
      ],
    },
  },
  {
    files: ['libs/desktop/contracts/src/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: retiredJsonImports,
          patterns: [
            {
              regex: contractEnginePattern,
              allowTypeImports: true,
              message: contractEngineMessage,
            },
            {
              regex: schemaPattern,
              allowTypeImports: true,
              allowImportNamePattern:
                '^(?:\\w+Schema|isDomainModelDocumentShape)$',
              message:
                'Use only schemas and validation guards from evidence-schema in IPC contracts.',
            },
          ],
        },
      ],
      'no-restricted-syntax': [
        'error',
        ...runtimeImportSyntax(contractEnginePattern, contractEngineMessage),
        ...runtimeImportSyntax(schemaPattern, contractEngineMessage),
      ],
    },
  },
  {
    files: ['**/*.ts', '**/*.tsx', '**/*.js', '**/*.jsx'],
    rules: {
      '@nx/enforce-module-boundaries': [
        'error',
        {
          enforceBuildableLibDependency: true,
          allow: [
            '^.*/eslint(\\.base)?\\.config\\.[cm]?[jt]s$',
            '../../../../test-fixtures/piModel.mjs',
            '../../../evidence-schema/tests/story-design/xiqiao.js',
          ],
          depConstraints: [
            {
              sourceTag: 'type:app',
              onlyDependOnLibsWithTags: ['type:lib'],
            },
            {
              sourceTag: 'type:lib',
              onlyDependOnLibsWithTags: ['type:lib'],
            },

            {
              sourceTag: 'layer:schema',
              onlyDependOnLibsWithTags: [],
            },
            {
              sourceTag: 'layer:domain',
              onlyDependOnLibsWithTags: ['layer:schema', 'layer:domain'],
            },
            {
              sourceTag: 'layer:io',
              onlyDependOnLibsWithTags: ['layer:domain', 'layer:schema'],
            },
            {
              sourceTag: 'layer:ui',
              onlyDependOnLibsWithTags: ['layer:ui', 'layer:schema'],
            },
            {
              sourceTag: 'layer:projection',
              onlyDependOnLibsWithTags: [
                'layer:projection',
                'layer:domain',
                'layer:io',
                'layer:schema',
              ],
            },
            {
              sourceTag: 'layer:orchestration',
              onlyDependOnLibsWithTags: [
                'layer:orchestration',
                'layer:projection',
                'layer:domain',
                'layer:io',
                'layer:schema',
              ],
            },
            {
              sourceTag: 'layer:service',
              onlyDependOnLibsWithTags: [
                'surface:runtime',
                'layer:contract',
                'layer:orchestration',
                'layer:projection',
                'layer:io',
                'layer:domain',
                'layer:schema',
              ],
            },
            {
              sourceTag: 'layer:contract',
              onlyDependOnLibsWithTags: [
                'surface:protocol',
                'layer:schema',
                'layer:domain',
                'layer:projection',
                'layer:orchestration',
              ],
            },
            {
              sourceTag: 'layer:feature',
              onlyDependOnLibsWithTags: [
                'layer:contract',
                'layer:ui',
                'layer:orchestration',
                'layer:projection',
                'layer:domain',
                'layer:schema',
                'layer:testing',
              ],
            },
            {
              sourceTag: 'layer:testing',
              onlyDependOnLibsWithTags: [
                'layer:domain',
                'layer:contract',
                'layer:ui',
                'layer:schema',
              ],
            },
            {
              sourceTag: 'layer:app',
              onlyDependOnLibsWithTags: ['*'],
            },

            {
              sourceTag: 'surface:runtime',
              notDependOnLibsWithTags: ['scope:desktop', 'layer:testing'],
              bannedExternalImports: ['electron', 'react', 'react-dom'],
            },
            {
              sourceTag: 'scope:cli',
              notDependOnLibsWithTags: ['scope:desktop'],
              bannedExternalImports: ['electron'],
            },
            {
              sourceTag: 'surface:protocol',
              bannedExternalImports: [
                'electron',
                'react',
                'node:*',
                'fs',
                'path',
                'os',
                'child_process',
                'stream',
              ],
              notDependOnLibsWithTags: ['scope:desktop', 'platform:node'],
            },
            {
              sourceTag: 'platform:universal',
              onlyDependOnLibsWithTags: ['platform:universal'],
            },
            {
              sourceTag: 'platform:node',
              onlyDependOnLibsWithTags: [
                'platform:node',
                'platform:universal',
                'platform:browser',
              ],
            },
            {
              sourceTag: 'platform:browser',
              onlyDependOnLibsWithTags: [
                'platform:browser',
                'platform:universal',
                'surface:browser-safe',
              ],
              bannedExternalImports: [
                'electron',
                '@modelcontextprotocol/sdk',
                '@earendil-works/pi-coding-agent',
              ],
            },

            ...[
              'shared',
              'model',
              'api',
              'acceptance',
              'delivery',
              'sensors',
              'agent',
              'mcp',
              'desktop',
              'cli',
              'docs',
            ].map((scope) => ({
              sourceTag: 'scope:' + scope,
              notDependOnLibsWithTags: ['scope:evals'],
            })),
            {
              sourceTag: 'scope:evals',
              onlyDependOnLibsWithTags: [
                'scope:shared',
                'scope:model',
                'scope:api',
                'scope:sensors',
                'scope:agent',
                'scope:mcp',
              ],
            },
            {
              sourceTag: 'scope:shared',
              notDependOnLibsWithTags: ['scope:desktop', 'layer:testing'],
            },
            {
              sourceTag: 'scope:model',
              notDependOnLibsWithTags: ['scope:desktop', 'layer:testing'],
            },
            {
              sourceTag: 'scope:api',
              notDependOnLibsWithTags: ['scope:desktop', 'layer:testing'],
            },
            {
              sourceTag: 'scope:acceptance',
              notDependOnLibsWithTags: [
                'scope:delivery',
                'scope:desktop',
                'scope:agent',
                'scope:mcp',
                'layer:testing',
              ],
            },
            {
              sourceTag: 'scope:delivery',
              notDependOnLibsWithTags: [
                'scope:desktop',
                'scope:agent',
                'scope:mcp',
                'layer:testing',
              ],
            },
            {
              sourceTag: 'scope:sensors',
              notDependOnLibsWithTags: [
                'scope:desktop',
                'scope:agent',
                'scope:mcp',
                'layer:testing',
              ],
            },
            {
              sourceTag: 'scope:agent',
              notDependOnLibsWithTags: [
                'scope:desktop',
                'scope:mcp',
                'scope:sensors',
                'layer:testing',
              ],
            },
            {
              sourceTag: 'scope:mcp',
              notDependOnLibsWithTags: ['scope:desktop', 'layer:testing'],
            },
          ],
        },
      ],
    },
  },
  {
    files: desktopModelEditors,
    rules: { 'no-restricted-syntax': ['error', ...desktopEditorSyntax] },
  },
  ...[
    [
      'model-core',
      fsImport,
      {
        regex: evidencePackage('fulfillment|model-session|compiler'),
        message:
          'The core defines the model and plans; it does not compile or execute them.',
      },
    ],
    [
      'fulfillment',
      fsImport,
      {
        regex: evidencePackage('model-session'),
        message: 'Model dependencies flow from session to fulfillment to core.',
      },
    ],
    ['model-session', fsImport, sessionHostImport],
    [
      'compiler',
      compilerIoImport,
      {
        regex: evidencePackage('model-session|model-io|runtime'),
        message:
          'EML compilation produces a change plan; only the host executes or persists it.',
      },
    ],
  ].map(([source, ...imports]) => ({
    files: [`libs/evidence-${source}/src/**/*.${sourceExtensions}`],
    rules: modelBoundaryRules(imports),
  })),
  {
    files: [
      `libs/evidence-model-session/src/operators/**/*.${sourceExtensions}`,
    ],
    ignores: tests,
    rules: modelBoundaryRules([
      fsImport,
      sessionHostImport,
      operatorExecutorImport,
    ]),
  },
  {
    files: [
      'libs/evidence-runtime/src/editor.ts',
      'libs/evidence-runtime/src/mcpSession.ts',
    ],
    rules: {
      'no-restricted-imports': [
        'error',
        { paths: retiredJsonImports, patterns: [editorAgentImport] },
      ],
      'no-restricted-syntax': [
        'error',
        ...runtimeImportSyntax(
          editorAgentImport.regex,
          editorAgentImport.message,
        ),
      ],
    },
  },
  {
    files: ['libs/evidence-{agent,mcp}/src/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        { paths: retiredJsonImports, patterns: privateModelImports },
      ],
    },
  },
  {
    files: [
      'libs/evidence-{api,acceptance,acceptance-compiler,delivery-pipeline,sensors,mcp}/src/**/*.{ts,mts,cts,js,mjs,cjs}',
      'libs/desktop/native/src/**/*.{ts,mts,cts,js,mjs,cjs}',
      'apps/cli/src/**/*.ts',
    ],
    ignores: [
      ...tests,
      'libs/evidence-acceptance/src/runner/playwright/**/*.ts',
      'libs/evidence-acceptance/src/diff/oasdiffRunner.ts',
      'libs/desktop/native/src/mcp/clientRegistration.ts',
    ],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: retiredJsonImports,
          patterns: [
            ...privateModelImports,
            { regex: fsPattern, message: fsMessage },
          ],
        },
      ],
      'no-restricted-syntax': [
        'error',
        ...runtimeImportSyntax(fsPattern, fsMessage),
      ],
    },
  },
  {
    files: [`libs/evidence-agent/src/**/*.${sourceExtensions}`],
    ignores: tests,
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: retiredJsonImports,
          patterns: [...privateModelImports, fsImport, agentWriteImports],
        },
      ],
      'no-restricted-syntax': [
        'error',
        ...runtimeImportsSyntax([
          privateModelModule,
          fsImport,
          agentWriteImports,
        ]),
        ...localModelWriteSyntax(agentWriteImports.message),
      ],
    },
  },
  {
    files: ['libs/evidence-acceptance-compiler/src/**/*.ts'],
    ignores: tests,
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: retiredJsonImports,
          patterns: [
            ...privateModelImports,
            {
              group: ['node:*', ...builtinModules],
              message: 'The acceptance compiler must be browser-safe.',
            },
            {
              regex: '^@evidence/api(?:$|/(?!delivery$))',
              message: 'Import only @evidence/api/delivery.',
            },
          ],
        },
      ],
    },
  },
  internalBoundary(
    ['libs/evidence-model-io/src/{workspaceFiles,workspaceConfig}.ts'],
    String.raw`^(?:@evidence/model-io$|\..*/(?:workspace|workspaceConfig|index)(?:\.[jt]s)?$)`,
    'Workspace files and configuration cannot depend on workspace discovery or initialization.',
  ),
  internalBoundary(
    ['libs/evidence-runtime/src/rpc/handlers/**/*.ts'],
    String.raw`^(?:(?:node:)?fs(?:/|$)|@evidence/(?:model-io|runtime|agent|acceptance)(?:/|$)|\..*/host(?:\.[jt]s)?$)`,
    'Use the session and Runtime services for files, agent turns and acceptance execution.',
  ),
  internalBoundary(
    ['libs/evidence-acceptance-compiler/src/*.ts'],
    String.raw`^(?:@evidence/acceptance-compiler/|\..*/)(?:implementation|products|verification|extensions|extensionRegistry)(?:/|\.|$)`,
    'Story compilation cannot depend on implementation planning, product selection, verification or extensions.',
    {
      exceptions: ['**/{schemaArtifacts,extensions,extensionRegistry}.ts'],
      syntax: runtimeImportSyntax(fsPattern, fsMessage),
    },
  ),
  internalBoundary(
    ['libs/evidence-acceptance-compiler/src/products/**/*.ts'],
    String.raw`^(?:\.\./|@evidence/(?!(?:schema|delivery-contracts)$))`,
    'Keep product definitions independent of compilation and execution. Use FM and delivery contracts.',
    { syntax: runtimeImportSyntax(fsPattern, fsMessage) },
  ),
  {
    files: [desktopRenderer],
    rules: {
      'no-restricted-imports': [
        'error',
        { paths: retiredJsonImports, patterns: rendererImportPatterns },
      ],
    },
  },
  {
    files: [desktopRenderer],
    ignores: tests,
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: retiredJsonImports,
          patterns: [...rendererImportPatterns, editorWriteImports],
        },
      ],
    },
  },
  {
    files: [
      `${desktopReactLibraries}/**/*.{ts,tsx}`,
      'libs/desktop/testing/**/*.{ts,tsx}',
    ],
    rules: {
      'no-restricted-imports': [
        'error',
        { paths: browserImportPaths, patterns: browserImportPatterns },
      ],
    },
  },
  {
    files: [desktopBrowserSources],
    ignores: tests,
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: browserImportPaths,
          patterns: [...browserImportPatterns, editorWriteImports],
        },
      ],
    },
  },
  {
    files: [desktopBrowserSources],
    ignores: tests,
    rules: { 'no-restricted-syntax': ['error', ...desktopWriteSyntax] },
  },
  {
    files: desktopModelEditors,
    ignores: tests,
    rules: {
      'no-restricted-syntax': [
        'error',
        ...desktopSyntax,
        ...desktopWriteSyntax,
      ],
    },
  },
  {
    files: [desktopPreload],
    rules: {
      'no-restricted-imports': [
        'error',
        { paths: retiredJsonImports, patterns: [nativeImport] },
      ],
      'no-restricted-syntax': [
        'error',
        ...runtimeImportSyntax(nativeImport.regex, nativeImport.message),
      ],
    },
  },
  {
    files: [desktopPreload],
    ignores: tests,
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: retiredJsonImports,
          patterns: [...rendererImportPatterns, editorWriteImports],
        },
      ],
      'no-restricted-syntax': ['error', ...desktopWriteSyntax],
    },
  },
  {
    files: ['libs/desktop/native/src/projects/**/*.ts'],
    ignores: tests,
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: retiredJsonImports,
          patterns: [
            ...privateModelImports,
            { regex: fsPattern, message: fsMessage },
            {
              regex: '(?:^|/)(?:ai|mcp)(?:/|$)',
              message: 'Projects cannot import private AI or MCP modules.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['libs/desktop/ui-chat/src/assistant-ui/**/*.{ts,tsx}'],
    rules: {
      'no-empty': ['error', { allowEmptyCatch: true }],
      '@typescript-eslint/no-empty-function': 'off',
      'jsx-a11y/heading-has-content': 'off',
      'jsx-a11y/anchor-has-content': 'off',
    },
  },
  {
    files: [
      'apps/cli/**/*.json',
      'apps/desktop/package.json',
      'libs/{desktop,evidence-*}/**/*.json',
    ],
    languageOptions: { parser: jsoncParser },
    rules: dependencyChecks(),
  },
  {
    files: ['apps/cli/package.json'],
    rules: dependencyChecks({
      ignoredFiles: [vitestConfig, '{projectRoot}/scripts/**'],
    }),
  },
  {
    files: ['apps/desktop/package.json'],
    rules: dependencyChecks({
      ignoredFiles: [
        '{projectRoot}/forge.config.mjs',
        '{projectRoot}/vite.*.config.mjs',
        '{projectRoot}/vitest.config.mts',
        '{projectRoot}/scripts/**',
        '{projectRoot}/tests/**',
        '{projectRoot}/**/*.spec.{ts,tsx}',
      ],
      ignoredDependencies: [
        '@testing-library/jest-dom',
        '@testing-library/react',
        'electron',
        'libavoid-js',
        'tw-animate-css',
        'tw-shimmer',
      ],
    }),
  },
  {
    files: [
      'libs/evidence-{acceptance,delivery-contracts,protocol,runtime,schema}/**/package.json',
    ],
    rules: dependencyChecks({
      ignoredFiles: [
        vitestConfig,
        '{projectRoot}/**/*.spec.ts',
        '{projectRoot}/tests/**',
      ],
    }),
  },
  {
    files: ['libs/evidence-model-session/package.json'],
    rules: dependencyChecks({
      ignoredFiles: [vitestConfig, '{projectRoot}/src/purity.spec.ts'],
    }),
  },
  {
    files: [`${desktopReactLibraries}/**/package.json`],
    rules: dependencyChecks({
      ignoredFiles: [
        vitestConfig,
        '{projectRoot}/**/*.spec.{ts,tsx}',
        '{projectRoot}/**/*.test.{ts,tsx}',
      ],
    }),
  },
  {
    files: ['libs/desktop/contracts/**/package.json'],
    rules: dependencyChecks({ ignoredFiles: [] }),
  },
  {
    files: ['libs/desktop/testing/**/package.json'],
    rules: dependencyChecks({
      ignoredFiles: [vitestConfig, '{projectRoot}/vitest.setup.ts'],
    }),
  },
  {
    files: ['libs/evidence-canvas-interaction/**/package.json'],
    rules: dependencyChecks({ ignoredDependencies: ['libavoid-js'] }),
  },
  {
    files: ['libs/evidence-evals/**/package.json'],
    rules: dependencyChecks({ ignoredDependencies: ['promptfoo'] }),
  },
);
