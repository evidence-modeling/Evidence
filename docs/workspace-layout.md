---
date: 2026-12-08 14:11:16
updated: 2026-12-09 12:13:42
---

# Workspace layout

The repository is one pnpm workspace driven by Nx. Two directories carry code;
each answers a different question.

| Directory       | Holds                                                                                                          | Listed in `pnpm-workspace.yaml` |
| --------------- | -------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| `apps/`         | Runnable entry points: `desktop` (Electron Forge), `cli` (the `evidence` command) and `docs` (VitePress)       | yes (`apps/*`)                  |
| `libs/`         | Model/schema/interaction engines, model I/O, shared tools, API projection, acceptance, delivery, Agent and MCP | yes (`libs/*`)                  |
| `libs/desktop/` | Desktop contracts, native host integration, UI libraries, feature libraries and test support                   | yes (`libs/desktop/*`)          |

Nothing is a library in two toolchains: every `libs/*` entry is a TypeScript
package consumed through pnpm, and no Java or Gradle module lives in this
repository. A new workspace library goes under `libs/`, never under `apps/`.
`apps/desktop` and `apps/cli` compose libraries. `apps/cli` owns the `evidence`
binary and terminal argument parsing. The model I/O, acceptance, and delivery
libraries expose typed functions, not executable entry points. npm releases bundle
those private libraries into one CLI rather than publishing them separately; see
the [CLI release runbook](../.github/cli-release.md).

`@evidence/delivery-contracts` defines workspace policy, HTTP values and errors, and implementation queries for Node and browser consumers. It publishes `workspace-config.schema.json` with the same schema ID used by existing workspaces. `evidence-acceptance-compiler`
compiles stories, route checks, and coverage in memory. It is browser-safe at
the root, though tagged `platform:node` because it consumes `evidence-api/delivery`.
The Node library `evidence-acceptance` publishes HTTP plans, optionally renders Bruno,
runs HTTP acceptance, and compares contracts. `evidence-delivery-pipeline`
composes OpenAPI, the story report and acceptance output, coordinates revision guards,
and publishes artifacts and workflows via model I/O. Runtime calls the pipeline for terminal commands and desktop sessions.
It holds the watch lease through the last pending publication. Acceptance resolves
comparison inputs and returns a diff or model diagnostics. The CLI formats these
results and selects the exit code. The modeling host reads current facts and reports missing evidence separately from authorization and delivery.
Renderer features can import the read-only compiler. Its root exposes story and acceptance projections. Separate `/implementation`, `/products`, `/verification` and `/extensions` entries keep planning, product selection, verification contracts and extension registration independent of the story entry.

Only Electron main may import `@evidence/desktop-native` through `/projects`,
`/config`, `/mcp` and `/ai`. These entries handle local metadata, settings,
external client registration and model provider configuration. The CLI opens a
Runtime editor session; Runtime owns workspace writes and delivery publication.

## Published workspace files

The model manifest `.evidence/model/model.json` declares `storyFormat: 2`.
The adapter stores each authored `Story` as
`.evidence/model/stories/story--<slug>.json` with `type: "story"` and an
ordered `scenes` array. Each scene has a title, an ID and `steps`. Narrative,
operation and reference steps can share a scene. A reference calls another
story with explicit input bindings. Use its occurrence to distinguish repeated
calls and the source story and step IDs to edit the original.

The delivery pipeline publishes `.evidence/stories/stories.json` with one
`stories` array and renders `.evidence/stories/story.md` from it. These files
are generated, not model inputs. `evidence story list --json` instead returns
an array directly. `evidence story verify` checks the saved stories offline;
`evidence test --target "$TEST_URL"` checks the running service.

### Migrating story sources

Close other writers. On a copy of the workspace run `evidence migrate --dry-run`
before opening the model. The importer checks unversioned `business-stories/`,
`domain-stories/` and `fulfillment-stories/` sources, as well as older archives
with step-based `stories/`, `read-stories/` or `journeys/`. A mixed layout,
unversioned scene files or unresolved bindings can block migration. Never
rename files or set the format marker as a substitute for conversion.

Review file changes, story IDs, rules, cases and references. When the preview
is clear, `evidence migrate` backs up the old sources, switches the model and
regenerates delivery. Run `evidence check` and `evidence export --verify`.
`evidence migrate --rollback` restores the previous model, not its publication,
and refuses to overwrite subsequent model edits. Keep the matching original
artifacts or regenerate them with the matching CLI.

### Reading a publication

Start at `.evidence/INDEX.md`. `.evidence/delivery/release/` contains the
self-contained `openapi.json`, `topology.json`, `interaction-map.json` and
`delivery-status.json`. The interaction map describes role entry points,
lifecycle transitions, HAL relations and problem categories. The implementation
cards and `plan.json` describe service, frontend integration and verification
work. `.evidence/acceptance/` holds the compact HTTP plan and output digests.
Resolve the plan with `evidence inspect-plan --flow <id>` before reading steps
and obligations. Use `--summary` for counts. Neither HTTP acceptance nor the
standard export requires Bruno or Scalar. `evidence export --docs` adds Scalar
under `delivery/docs/`; `--bruno` adds the collection, mapping and replay notes
under `acceptance/`. `--all` adds both. Repeat these flags with `--verify` or
set `delivery.docs` and `delivery.bruno` in `.evidence/config.json` for shared
publishing and verification, including desktop, watch and CI.

[Optional development targets](../apps/docs/en/reference/workspace-layout.md#optional-development-outputs)
publish `.evidence/delivery/development/manifest.json`, `types/api.d.ts` for
TypeScript, `mock/scenarios.json` for either replay target and
`mock/msw/handlers.ts` for MSW. Keep them with the matching contract and plan.

`.evidence/markdown.json` records the scope and input digests of a full,
`--openapi` or `--tests` export. Keep it and its JSON inputs at their published
paths. `evidence render --workspace <dir>` rebuilds managed Markdown offline,
including the navigation blocks. `evidence render --workspace <dir> --report <stage>`
reads the redacted JSON for one saved run and writes that report's Markdown.
Use `evidence export --verify` to check the publication against the saved model.
See [migrating an existing workspace](../apps/docs/en/reference/workspace-layout.md#migrate-an-existing-workspace)
when updating older publications.

## Desktop canvas and playback

Search and diagnostic navigation use the complete graph to identify targets. A target can exist while hidden by scope or collapse, or while layout has no coordinates. Use the visible layout for camera bounds and focus positions.

The framework-free `evidence-canvas-interaction` package groups each fulfillment
request with its results inside contract Contexts. WebCola lays out the contents
of domain Contexts and arranges Context frames and top-level cards together in
two dimensions. `libavoid-js` routes relationships around the cards. The package
also projects flow progress, participant roles, branch anchors and the current
narrative into canvas overlays. The desktop
canvas renders these alongside the structural model and follows the selected
step. The story feature supplies playback, narration and What-If evaluations.
The editor shares one flow and step selection between the canvas and details rail.

`evidence-api` publishes one OpenAPI document with internal references.
Its companion `topology.json` records context
ownership, business async seams and variation points, independently of deployment. See the [API delivery guide](api-projection.md) for the file
layout and the [desktop navigation guide](../apps/desktop/README.md#editor-navigation)
for the current controls.

## Dependency declarations

- A runtime dependency is declared in the `package.json` of the project that
  imports it. `apps/desktop` owns its Electron and React stack,
  `libs/evidence-mcp` owns the MCP SDK and zod.
- The root `package.json` holds dev tooling only (Nx, TypeScript, ESLint,
  Vitest, Vite plugins) and the `packageManager` pin. Adding a runtime
  dependency there hides it from every consumer that actually needs it.
- A dependency on a workspace package uses the `workspace:*` protocol — pnpm
  refuses to resolve `0.0.1` against the registry, and the protocol is rewritten
  to a real version if the package is ever published.
- `@nx/dependency-checks` enforces both directions on the JSON manifests:
  an import without a declaration and a declaration without an import both fail
  `nx lint`.

## Package manager

pnpm is pinned in `package.json` (`"packageManager": "pnpm@12.16.1"`); the
lockfile is `pnpm-lock.yaml` and CI should install with
`pnpm install --frozen-lockfile`. Keep optional dependencies enabled so the official `@oasdiff/oasdiff` package installs the native comparator used by the CLI and tests.

`pnpm-workspace.yaml` owns workspace settings; do not duplicate them in
`.npmrc` or `package.json`.

| Key                        | Value                                                                                                       | Why                                                                                                                                                                                                 |
| -------------------------- | ----------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `nodeLinker`               | `hoisted`                                                                                                   | Electron Forge walks the app's runtime tree with `flora-colossus`, which does not follow pnpm's symlinks; Forge's docs require a hoisted linker. This also keeps `apps/desktop` packaging working.  |
| `blockExoticSubdeps`       | `false`                                                                                                     | `electron-winstaller` depends on `@electron/node-gyp` through a git URL, and pnpm refuses transitive exotic dependencies by default.                                                                |
| `allowBuilds`              | esbuild, electron, nx, `@swc/core`, protobufjs, `@google/genai`, electron-winstaller, fs-xattr, macos-alias | Enables lifecycle scripts for the runtime, build tools and native installer helpers. The DMG maker uses fs-xattr and macos-alias.                                                                   |
| `minimumReleaseAgeExclude` | the `@earendil-works/pi-*@1.12.0` set                                                                       | pnpm 12 refuses packages published inside a quarantine window. The Pi SDK is the modeling runtime and is pinned exactly, so the exemption is per version: a newer release has to be reviewed again. |

Because the linker is hoisted, an undeclared import can still resolve locally;
the `@nx/dependency-checks` rule, not the installer, is the guard.
`node_modules/.cache` holds build caches. After deleting `node_modules`, rerun `pnpm install`.

## How imports resolve

Workspace packages are consumed from source, not from `dist`:

1. Each `libs/*/package.json` exports its entry twice, once per condition:

   ```json
   ".": {
     "@evidence/source": "./src/index.ts",
     "types": "./dist/index.d.ts",
     "import": "./dist/index.js"
   }
   ```

2. `tsconfig.base.json` sets `customConditions: ["@evidence/source"]`, so the
   type checker reads `src` and needs no `paths` table.
3. Every bundler and test runner repeats the condition in `resolve.conditions`:
   `apps/desktop/vite.*.config.mjs`, `apps/desktop/vitest.config.mts`, and each
   `libs/*/vitest.config.mts`.

   A new consumer config that omits it falls back to `dist`, which is why the
   library had to be built first — the failure looks like a missing module
   rather than a missing condition.

4. `tsconfig.json` references every project so `tsc --build` and `typecheck`
   stay incremental, and each library's `tsconfig.lib.json` references only the
   libraries it imports.

Because of this, `nx run desktop:build` does not wait for library builds;
`^production` in the target inputs still invalidates the cache when a dependency
changes.

## Project names and tags

Use the npm package name in imports (`@evidence/schema`, `@evidence/mcp`,
`@evidence/desktop-contracts`) and the Nx project name on the command line
(`evidence-schema`, `evidence-mcp`, `desktop-contracts`). The project name is
set by `nx.name` in `package.json` or by `name` in `project.json`.

Tags drive `@nx/enforce-module-boundaries` in `eslint.config.mjs`:

- `type:app` may depend on `type:lib`, never on another app.
- `type:lib` may depend on `type:lib`.
- `layer:*` enforces dependency direction: schema → domain → I/O/projection →
  orchestration; UI controls, desktop contracts, host integration and features have explicit
  allowed inputs. Apps compose the layers; libraries cannot import apps.
- `platform:universal` cannot import Node/browser projects; browser features
  may consume Node libraries only through declared browser-safe surfaces.
  The root ESLint config also prohibits Node builtins and the
  unsafe package roots.
- `scope:*` records business ownership and disallows reverse edges (for example,
  the delivery pipeline composes acceptance and API, but acceptance cannot
  depend on delivery, Agent, or desktop).
- Model packages form a one-way graph: `evidence-model-session` depends on `evidence-fulfillment` for canonical route addressing, and both depend on the read-only `evidence-model-core`.
- `libs/evidence-language` (`@evidence/language`) parses Evidence Modeling Language (EML) without depending on other workspace packages. `libs/evidence-compiler` (`@evidence/compiler`) reads the parsed program and model snapshot through `@evidence/language`, `@evidence/model-core`, and `@evidence/schema`. Both are tagged `type:lib`, `layer:domain`, `platform:universal`, and `scope:model`.
- `@evidence/model-core/planning` lets typed callers and the EML compiler build the same `AuthoringPlan` from a snapshot. The broader `ChangePlan` contract lives in `@evidence/model-core/change-plan`, including per-command diagnostic origins and host-only commands. An origin is not a grant.
- `evidence-model-session` plans manual operators and executes both manual and compiled plans on one isolated draft path, without importing the compiler. Host-only commands require explicit host authority and full model scope; they are not EML or MCP operations. Runtime preflights each candidate and owns publication.
- `@evidence/protocol` defines browser-safe editor JSON-RPC and exports `modelingProtocol` from `@evidence/protocol/modeling` for the current tool schemas. The full modeling surface is `get_state`, `read_guide`, `inspect`, `execute`, `rehearse`, and `review`. R mode exposes only `get_state`, `read_guide`, `inspect`, and `rehearse`. Runtime binds the grant, model and task before exposing the port. `@evidence/mcp/modeling` adapts the port to MCP; it does not register primitive model operators or own a writer. `review` is a query, not a way to approve a proposal.
- Runtime owns the workspace lease, model session and save queue. Desktop modeling uses the active editor's write path: manual edits and accepted modeling plans share the same revisions and undo history. Terminal commands call Runtime directly. Electron supervises `app-server --stdio`, binds each window to its authorized session, and sends provider configuration through a private channel. Only a trusted host can approve or reject a proposal, against the displayed revision and plan digest.
- Renderer features use `@evidence/model-session/view` for projections and local selection. The workbench sends `modeling.*` requests over `projects.request`; it reads typed `modeling` events, recovers gaps with `modeling.snapshot`, and rechecks source locations through `modeling.locate`. It never persists source files. The desktop build checks rendered chunks for workspace writers.
- `desktop-contracts` contains transport types, channel constants and input
  validation. Renderer features use domain or projection entry points for
  selection, story and delivery behavior.
- The runtime uses `evidence-model-io` for workspace files. Native path selection, external client registration and process startup stay in the desktop shell.
- A desktop window detaches after its final save. The runtime retains the writer lease until publication drains. Reopening creates a new session and shares the same publication queue. Explicit close and shutdown wait for the queue.
- The runtime verifies the model, settings, suite and reachable contract files before acceptance. The HTTP runner consumes only prepared in-memory inputs. Reads and the final file swap share a per-workspace queue. HTTP requests run outside it.

## Modeling entry points

Desktop forms and `evidence model apply --input <file>` submit registered
operators to the Runtime editor. A CLI JSON array is a sequence of separately
receipted editor operations, not a single atomic plan. Each changed manual
operation commits in memory and queues a save; `persistedRevision` identifies
what is on disk.

The desktop workbench, `evidence workbench ask --prompt <text>` and
`evidence agent exec --prompt <text>` use the same short-task runner. Terminal
questions are read-only unless started with `--edit`. Use `workbench preview
--input <file>` to preflight EML without saving, or `workbench apply --input
<file>` to request publication. Runtime checks authorization and the candidate's
actual changes, then verifies the save before adopting one undoable workbench
checkpoint. `workbench replay --flow <id>` checks saved examples;
`workbench what-if --flow <id> --omit <ref>` temporarily omits evidence without
writing. A save receipt, successful replay and a passing HTTP acceptance run
are three separate results.

The authorized desktop MCP bridge reads the open editor through its existing
App Server session. `modeling.external.call` carries the validated modeling
request in `call`. Its separate R grant cannot write, approve a proposal, or
borrow the window's own authoring permissions.
Registered external clients use `mcp --stdio --bridge` to forward to the
bound, authenticated loopback endpoint.
`evidence mcp --stdio --workspace <dir>` binds a workspace at startup and is
read-only by default. Explicit `--edit` grants W and obtains a writer lease;
it does not give the MCP client approval or undo authority. The host binds the
workspace, model and permissions; tool arguments cannot override them. Use
`inspect` with `view: operation` to check an unknown outcome,
or `workbench verify --operation <uuid>` in a trusted terminal. Do not resubmit
the write. Only a trusted workbench or interactive terminal may decide an
actual proposal.

Standard MCP initialization identifies the MCP transport and server software;
clients use `tools/list` to discover the modeling tool schemas. The App Server
handshake (`6.0`) and workbench event envelope (`1`) are separate, as are EML
and the bundled guide content version. The saved model does not depend on EML
drafts, guide content or chat history.
`modeling.history` returns user and assistant text for display, not tool traces
or context for the next turn.

See the [model authoring architecture and acceptance checks](internal/model-authoring/README.md)
for the entry-point boundaries and the [EML](internal/model-authoring/eml-commands.md)
and [operator](internal/model-authoring/operator-mutations.md) capability matrices.

## Business ownership

Use this table to decide where a business rule belongs. A package can serve more
than one logical module. The `core-pipeline`, `agent-mcp`, and `desktop-workbench`
[LikeC4 views](architecture/views.c4) show physical dependencies. Library names
below omit `libs/evidence-`.

| Logical module | Decision owner                                                                                                                                                                                                                                                                                                                                                                                                                                         | Handoff and review evidence                                                                                                                                                                                                                                                                                                                                                    |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Modeling       | [model-core](../libs/evidence-model-core/src) owns the model graph, rule facts, validation, and traceability. [schema](../libs/evidence-schema/src) owns data contracts, and [cel](../libs/evidence-cel/src) owns expressions.                                                                                                                                                                                                                         | **Static:** ESLint bars core imports from fulfillment and model-session. **Review:** Modeling produces model facts for consumers.                                                                                                                                                                                                                                              |
| Story          | [model-core story](../libs/evidence-model-core/src/story) and [trace](../libs/evidence-model-core/src/trace) own stories, call expansion, step provenance, and business changes. Core owns [domain queries](../libs/evidence-model-core/src/queries) and [semantic validation](../libs/evidence-model-core/src/validation).                                                                                                                            | **Review:** Put new cross-story analysis in core and HTTP readiness in the acceptance compiler.                                                                                                                                                                                                                                                                                |
| Authoring      | [model-core](../libs/evidence-model-core/src/planning/index.ts) owns shared typed planning. [model-session](../libs/evidence-model-session/src/session/createModelSession.ts) owns operator adaptation, candidate execution and history. [Runtime](../libs/evidence-runtime/src/modeling/index.ts) owns workbench authorization, preflight and publication.                                                                                            | [Change-plan tests](../libs/evidence-model-session/src/session/changePlan.spec.ts) cover atomicity, authorization and undo; [Workbench tests](../libs/evidence-runtime/src/modeling/workbench.spec.ts) cover the live editor and publication.                                                                                                                                  |
| Simulation     | [fulfillment](../libs/evidence-fulfillment/src) owns fulfillment execution, state, and What-If.                                                                                                                                                                                                                                                                                                                                                        | **Static:** ESLint bars fulfillment imports from model-session. **Review:** Simulation consumes model facts and reports simulation results. HTTP acceptance has its own evidence.                                                                                                                                                                                              |
| Delivery       | [api](../libs/evidence-api/src) owns routes and contract projection. [delivery-pipeline](../libs/evidence-delivery-pipeline/src) owns artifact plans, content, and guarded publication.                                                                                                                                                                                                                                                                | **Review:** Write through [model-io](../libs/evidence-model-io/src) and obtain the revision and publication authorization from Workspace. Select [export products](../libs/evidence-acceptance-compiler/src/products/index.ts) and build the [implementation plan](../libs/evidence-acceptance-compiler/src/implementation/index.ts) through their dedicated compiler entries. |
| Verification   | model-core produces static check facts, [sensors](../libs/evidence-sensors/src) aggregate diagnostics, [acceptance-compiler](../libs/evidence-acceptance-compiler/src) compiles acceptance, and [acceptance](../libs/evidence-acceptance/src) runs it. Runtime applies the final model-check and delivery-verification decisions in [queries.ts](../libs/evidence-runtime/src/queries.ts) and [delivery.ts](../libs/evidence-runtime/src/delivery.ts). | **Review:** Entry points map results to presentation, protocol, and exit codes. Domain replay, static validation and target HTTP checks are separate results. **Behavior:** [Assumption gate tests](../apps/cli/src/commands/assumptionGates.spec.ts) compare CLI and RPC outcomes in strict and default modes.                                                                |
| Workspace      | Runtime's [workspaceOwner.ts](../libs/evidence-runtime/src/workspaceOwner.ts), [editor.ts](../libs/evidence-runtime/src/editor.ts), and [livePersistence.ts](../libs/evidence-runtime/src/livePersistence.ts) coordinate leases, revisions, saving, and publication. model-io adapts disk access.                                                                                                                                                      | **Review:** Workspace supplies the snapshot and publication guard. Verification determines passage. **Behavior:** [Artifact pipeline tests](../libs/evidence-runtime/src/artifactPipelineService.spec.ts) cover discarding stale publications.                                                                                                                                 |
| Assistant      | [Runtime modeling tasks](../libs/evidence-runtime/src/modeling/agent.ts) bind authorization and verify sources. [The Pi runner](../libs/evidence-agent/src/harness/piModelingRunner.ts) starts one in-memory session per turn and handles model capacity.                                                                                                                                                                                              | It receives current context and allowed tools over the host port, not a transcript or a legacy inference session. [Bundled guides](../libs/evidence-runtime/src/modeling/guides.ts) are versioned and read one entry at a time by path; sources are rechecked before a jump.                                                                                                   |

[CLI](../apps/cli), [protocol](../libs/evidence-protocol), and [MCP](../libs/evidence-mcp)
adapt commands, transport, and tools. The [desktop app](../apps/desktop) and
[desktop libraries](../libs/desktop) own presentation, interaction, and native
integration. [canvas-interaction](../libs/evidence-canvas-interaction) owns canvas
projection. [docs](../apps/docs) consume these capabilities for documentation.
Production libraries cannot depend on `scope:evals`.

The archetype catalog owns exclusions and clarification prompts. For example, denying a request for a quote excludes the matching procurement pattern. A deposit can prompt a question without adding a step to a story.

Story rehearsal and execution share the conversion to CEL inputs. An `int` or `uint` can use a canonical decimal string within its 64-bit range. HTTP integer fields require safe JSON integers in both requests and responses. The acceptance compiler reports incompatible examples before execution.

### Dependencies inside a package

Nx checks project dependencies. `eslint.config.mjs` also checks these imports inside production code, including dynamic imports and re-exports.

- In `model-io`, `workspaceFiles.ts` owns paths, containment checks and managed reads and writes. `workspaceConfig.ts` uses those operations. `workspace.ts` composes both for discovery and initialization.
- Runtime's `rpc/handlers` use the session and application services. The host composes the handlers. A handler cannot import the host, filesystem, model I/O, Agent or HTTP runner directly.
- The root of `@evidence/acceptance-compiler` exposes story compilation and acceptance plans. Use `/implementation` for implementation views, `/products` for product selection, `/verification` for verification plans and reports, and `/extensions` for extension registration. Product definitions use FM and delivery contracts. Schema generation can collect all the entries.

### Verification entry points

- Use the [authoring regression checks](internal/model-authoring/README.md#验收入口) for plan execution, authorization, rollback, and consistency between entry points.
- `pnpm evals:workbench --local` runs the [offline workbench acceptance campaign](../.github/workflows/agent-evals.yml) against Runtime, Protocol, and the SDK MCP adapter. It does not assess a live model gateway or authorize a release. See [modeling telemetry](observability-langfuse.md) for the separate gateway campaign.
- [CLI check](../apps/cli/src/commands/check.ts) and the [workspace handler](../libs/evidence-runtime/src/rpc/handlers/workspace.ts) for `check.run` use `checkModel` to combine FM validity with the strict assumption gate.
- [CLI export verification](../apps/cli/src/commands/export.ts) and the [delivery handler](../libs/evidence-runtime/src/rpc/handlers/delivery.ts) for `delivery.verify` use `deliveryVerification` to combine artifact drift, implementation validation and the strict assumption gate.

## Architecture & extraction boundaries (C4 source of truth)

The authoritative system, container, and library dependency boundaries (all product projects under `apps/` and `libs/` and their Nx tags) live in the LikeC4 architecture model at [`docs/architecture/`](architecture/likec4.config.json) and the bilingual [Architecture Overview](../apps/docs/en/architecture/index.md).

- Use `pnpm graph` to inspect actual project dependencies and `pnpm exec nx sync` to update TypeScript project references.
- Run `pnpm schemas:generate` after changing JSON Schema contracts. Commit generated changes with their sources.
- Run `pnpm --dir apps/docs exec likec4 validate --json --no-layout ../../docs/architecture` for a quick model check. Run `pnpm c4:build /tmp/evidence-likec4` for the official bilingual sites and PNG exports, including localization and browser checks.

## Common commands

```bash
pnpm desktop:check                           # package and verify desktop entries and template assets
pnpm install                                 # from the lockfile
pnpm install --frozen-lockfile               # dependency install in CI


pnpm add --filter @evidence/desktop zustand     # add a dep to one project
pnpm add -Dw vitest                          # add root dev tooling

nx graph                                     # dependency graph
nx run-many --target=lint                    # what `pnpm lint` runs
nx run-many --target=build                   # the app and every library
nx run-many --target=test                    # every Vitest project
nx affected --target=test --base=main        # only what a branch touched
```

Root scripts are thin wrappers: `pnpm build`, `pnpm test`, `pnpm lint` all call
`nx run-many`, so the target graph — not the script — decides what runs. Use `pnpm desktop` for the modeling workbench and `pnpm docs:dev` for the user documentation site.

CLI and desktop releases use separate Nx groups. Preview versions and release
notes with `pnpm nx release --groups=cli --skip-publish --dry-run` or substitute
`desktop`. Run `pnpm release:preflight <group> <version>` on clean `main` with
the exact proposed version. After approval, repeat the Nx command without
`--dry-run`, keeping `--skip-publish`.
The tag workflows run `pnpm nx release publish --groups=cli` for the tested npm
tarball and `pnpm nx release publish --groups=desktop` for packaged installers.
Only the release workflows should run live publishes.

`apps/desktop` defines `build`, `package`, `verify-packaged`,
`make`, `nx-release-publish`, `start` and `typecheck`. The cached `build` writes
an unsigned host app to `out/check`; the uncached release targets use `out/` and
forward the target architecture to Forge. `@nx/eslint/plugin` infers `lint`
from the root `eslint.config.mjs`. `@nx/vitest` infers `test` from each
`vitest.config.mts`. Shared test settings live in `vitest.shared.mjs`.
Project-level overrides can add prerequisites without replacing the inferred command.

`docs` has `build`, `lint`, and `typecheck` targets. `pnpm docs:build` uses
the cached VitePress build; `DOCS_BASE` is part of its cache key. Run `pnpm knip`
for an optional unused-code report.

`nx.json` holds common cache and dependency defaults. CI runs `nx sync:check`
for TypeScript references, then runs `nx affected -t generate-schemas` and checks for
changed, missing or untracked schemas. Each affected project runs the shared generator in `libs/evidence-schema/scripts/` against its own compiled artifacts.

## Story-first desktop workbench

`apps/desktop/src/renderer/screens/editor` coordinates the story navigator,
central story stage, and companion graph. The stage shows the selected story,
a support domain's aggregate lifecycle, or two aligned examples. The navigator
and companion graph have independent widths and collapse controls. The business view starts with the graph closed. With the graph open at 1440 px, the
initial widths are 274 px for navigation, 606 px for the story and 560 px for the
graph. Double-click a divider or press Home on it to restore its default. Below
1180 px the graph opens as an overlay. Navigation uses an overlay below 920 px
and closes when the chain drawer opens below 1360 px. Users can reopen it.

The graph starts on **整个故事**. Selecting a step highlights it without switching
ranges. **当前步骤** isolates one interaction. With **自动跟随** on, the whole-story
graph frames new objects and links together after an AI turn. Pan or zoom to pause
following. **本轮新增** or **本轮修改** locates the changes without resuming automatic
movement. **重新跟随** resumes it.

**故事导航** keeps a single story list and the cross-story review inbox in both
lenses. On a saved story, **验证流程** runs the whole model simulation. The
operation card’s **查看依据** verifies through that occurrence. **这里不对**
previews a correction before saving; **还有其他情况** opens simulations,
comparisons and branch authoring. Narration offers the latter two actions only.
The business header keeps project and save status visible. Search and the overflow menu provide access to the graph, engineering view, delivery and settings.

`Shift+D` adds **工程契约 X 光** to each operation card and contract badges to the graph.
Expand the step and then a field to see exposure, roles, field provenance, source
locks and CEL rules. **联调此步** opens the **链式联调** drawer at that step. The
drawer contains **正向联调** and **负向用例**, not a second contract view. The graph
toolbar opens the entity ledger (`Cmd/Ctrl+1`).

The Delivery feature groups step-level diagnostic findings by flow and sequence, so repairs
are available in the step instead of a separate diagnostics drawer. The delivery
center (`Cmd/Ctrl+E`) owns the cross-model preflight and a single scrolling content
area for OpenAPI, session Diff, and Bruno. Canvas diagnostic badges focus their
step contract when available; otherwise they open the preflight list.

`libs/desktop/feature-story` owns navigation, triage, comparisons, sentence rows and
step contracts. Delivery owns the chain session and sends a read-only snapshot
through the editor to Canvas. Agent adapts the chat thread. Ledger projects
entity rows and exports CSV. `libs/desktop/feature-canvas` renders a selection bar for
renaming, relationship cardinality and isolation, and navigation to aggregates,
stories and the ledger. Selection never opens the chain drawer.
`libs/evidence-model-core` derives the story projection, domain dependencies,
and variation alignment from the model. Field challenges and architecture
choices use the desktop review turn, and terminology edits use one
`libs/evidence-model-session` checkpoint across the document.

## Adding a library

```bash
pnpm exec nx g @nx/js:library libs/evidence-foo \
  --name=evidence-foo --importPath=@evidence/foo \
  --bundler=tsc --unitTestRunner=vitest --linter=eslint \
  --tags=type:lib,layer:domain,platform:universal,scope:model
pnpm exec nx sync
pnpm exec nx sync:check
```

`pnpm install` links the new workspace package and updates the lockfile. Nx's
TypeScript sync generator manages project references; do not hand-maintain a
second dependency graph. Check the `exports` source condition, `workspace:*`
dependencies in each consumer, the generated references, and the new project's
`nx.tags`. For a browser library, check that the root ESLint browser scope
covers its directory. Use an existing `libs/desktop/feature-*`
package as the template for JSX, browser tests and tagging; the workspace does
not install the Nx React/Vite scaffolders.
