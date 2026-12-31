# Evidence CLI

Model-driven API contracts and black-box HTTP acceptance for `.evidence/` workspaces.

```sh
npm install --global @evidence-modeling/cli@next
evidence --help
evidence --version
```

Requires Node.js 22.22.2 or later. Use the installed CLI from your workspace root. Business CI workflows read the exact published version from `.evidence-cli-version` in the repository root. To run without a global install, use
`npx @evidence-modeling/cli@next --help`.

`evidence test` uses Playwright for HTTP requests only; no browser installation
is needed. `evidence diff` uses `@oasdiff/oasdiff@1.46.0`, which installs its
native binary on macOS, Linux, and Windows (x64 and arm64). If you omitted
optional npm dependencies, reinstall with `--include=optional`. To supply your
own binary, including on other platforms, set `EVIDENCE_OASDIFF_BIN` to an oasdiff
1.46.0 executable; the CLI does not look for oasdiff on `PATH`.

From a directory containing `.evidence/model/`, run `evidence check`, `evidence story list`, `evidence story verify` and `evidence export`. The desktop app can save a project from a built-in template. The [example index](https://evidence-modeling.github.io/Evidence/en/guide/examples) links to public models and the full application repositories.

## Migrate an older model

Current workspaces use `storyFormat: 2` in `.evidence/model/model.json` and one
`.evidence/model/stories/story--<slug>.json` per authored story. Use the story’s
`id`, not its filename, to select it. Opening, checking or exporting an older
model does not migrate it. Keep a copy and close other writers first.

```sh
evidence migrate --dry-run --json
```

Review `status`, `issues`, changed files, stories, rules, counterexamples and
review references. `deliveryImpact` compares both sources under the current
export policy: OpenAPI operations and schemas, access grants, positive and
negative HTTP steps, Bruno files and observed rule results. Each row lists
counts, digests and added, removed or changed keys. Differences or projection
errors block migration before backup. This is not a comparison against a
previously published release or a live HTTP test. Preview does not write.
The importer checks unversioned
models with separate story directories and older archives with top-level
steps, read stories or journeys. Mixed formats, unmarked scene files and
ambiguous bindings can block migration. Resolve blockers in the original
format and repeat the preview; do not just set the manifest version.

For `preview`, migrate the copy and review the regenerated artifacts. `current`
means no migration is needed. A `blocked` report exits with status 1.

```sh
evidence migrate
evidence check
evidence export --verify
```

Keep the reported backup (`.evidence/model/.model.backup-stories-v1.json`)
private. `evidence migrate --rollback` restores the prior model sources only
if the backup matches the migrated revision. It
refuses to overwrite later model edits. Restore the matching publication
separately or regenerate it with the original toolchain. `--rollback` and
`--dry-run` are mutually exclusive.

## Edit a project

Use an empty directory for `evidence init --name "My model" --no-github`.
For a project with existing stories, close its editor and save this example as `ops.json` in a disposable copy.

```json
[
  {
    "operator": "update_model_manifest",
    "input": { "name": "Purchase orders" }
  }
]
```

```sh
digest=$(evidence inspect --digest)
evidence model apply --input ops.json --if-digest "$digest" --json
evidence check
evidence story list
evidence export
evidence export --verify --strict
```

Review `persistedRevision` in the receipt. If the digest changed, inspect the
current project before retrying. The desktop includes a matching CLI, so you
can open the same directory there and continue editing. Wait for delivery to
sync before closing the window and verifying again.

## Inspect stories offline

`evidence story` and `evidence story list` report authored stories. Run the
first command, then set `STORY_ID` to an exact ID from the list:

```sh
evidence story list --json
evidence story show "$STORY_ID" --json
evidence story verify "$STORY_ID"
```

The JSON result is an array, even for one story. Each `type: "story"` has
`scenes[].steps[]` containing `narrative`, `operation` or `reference` entries.
Operations use `create`, `read`, `update` or `delete`. Creating evidence issues
a receipt. For reads, `operation.cardinality` selects `one` or `many`;
`operation.mode` selects a `partial` or `full` update. A narrative-only draft
returns `narrative_only`, not a pass. `replay` shows execution results and gaps.
`evidence story verify` without an ID checks all stories. Verification returns
1 if there are no stories or any selected replay did not pass. Use `--flow <id>`
instead of a positional ID, never both.

For a What-If, copy the exact `replay.steps[].ref` into `STEP_REF`. This
distinguishes repeated calls to the same story. List available triggers, then
set `TRIGGER_ID` to one of the returned IDs:

```sh
evidence story simulate "$STORY_ID" --step "$STEP_REF" --json
evidence story simulate "$STORY_ID" --step "$STEP_REF" --trigger "$TRIGGER_ID" --json
```

Use `missing_evidence` when offered for a receipt creation to see which
operations depend on that record. These checks do not edit the model or send
HTTP requests. Use `evidence test --target "$TEST_URL"` for service acceptance.

## Read the publication

Run `evidence export` and start at `.evidence/INDEX.md`. Give code generators
`.evidence/delivery/release/openapi.json`. Find a capability in
`.evidence/delivery/implementation/manifest.json` and open its card and shared
protocol or triage file as needed. In the same directory, `tasks.md` groups work by
responsibility and links to `interactions.md`. Read `plan.json` for stable task IDs,
and prerequisites. Service and verification tasks select checks by
`obligationSelector.sliceKey`; query `evidence context <sliceKey> --audience testing`
for resolved obligations. Regenerate these files from each revision's sources
before comparing revisions. Keep historical reports separate.

```sh
evidence context "$OPERATION_ID" --audience frontend
evidence export --verify
```

Set `OPERATION_ID` to the operation ID from OpenAPI before running the command. It queries the saved
model and also accepts `full`, `backend` and `testing`.

`.evidence/acceptance/evidence-acceptance.json` stores a compact `AcceptancePlan`.
Its flow steps are indices, and derived flows can reference a shared prefix.
Use `evidence inspect-plan --summary` for counts or `evidence inspect-plan --flow <id>`
for resolved steps and obligations as JSON. Repeat `--flow` to select several
flows, or omit it to read all. `--input -` reads the plan from stdin. Do not
write the resolved view back to the publication.

The standard export and `evidence test` do not require Bruno or Scalar.
`evidence export --docs` adds `.evidence/delivery/docs/index.html` and local
Scalar assets. `evidence export --bruno` adds the collection, mapping and
`.evidence/acceptance/README.md` for the official Bruno CLI. Use `--all` for
both. Repeat the same flags for `--verify`, or set `delivery.docs` and
`delivery.bruno` in `.evidence/config.json` for desktop, watch and CI.
Unselected managed extras are retired on export if unchanged.
See [workspace migration](https://evidence-modeling.github.io/Evidence/en/reference/workspace-layout#migrate-an-existing-workspace)
for upgrading existing releases and preserving local edits.

The frontend view identifies caller inputs, role-specific readable results and
next actions. Check the current HAL links before offering an action. Keep UI
tests for each story in your product repository. Service verification depends
on the service task and business prerequisites, independently of frontend work.

## Replay a published scenario

The procurement example enables HTTP replay, MSW and TypeScript. Development targets default to off in new projects. For HTTP alone, set `delivery.development` to `{"mock": ["http"]}` in `.evidence/config.json`.

```sh
evidence export --workspace ./example-commodity-rfp
evidence export --workspace ./example-commodity-rfp --verify
evidence mock --workspace ./example-commodity-rfp --flow direct-order --port 4010
```

Use `http://127.0.0.1:4010` with `X-Evidence-Session: demo` and the step’s `roleRef` as `X-Evidence-Role`. Send `POST /__evidence/reset` with the session header to reset. Keep credentials out of replay. Stop with `Ctrl+C` and point acceptance at an authorized test deployment. Responses marked `X-Evidence-Mock: 1` fail verification.

For the request body, TypeScript and MSW examples, see the [procurement walkthrough](https://evidence-modeling.github.io/Evidence/en/guide/examples#procurement-with-typescript-http-and-msw). Re-export older plans from the matching model even when replay is disabled. In the resolved view, look up each referenced fact in `data.examples[step.exampleRef]`.

## Rebuild Markdown offline

```sh
evidence render --workspace <dir>
evidence render --workspace <dir> --report <stage>
```

Use the directory containing `.evidence/`. Copy `.evidence/markdown.json` and
all JSON inputs it records from one export, preserving relative paths. The
manifest identifies the export scope and input digests. The single story report
`.evidence/stories/story.md` comes from `.evidence/stories/stories.json`. The
publication stores its array under `stories`, whereas `evidence story list --json`
returns an array directly. Rebuilding updates managed Markdown
and navigation blocks, preserving surrounding text. If an input is missing or
mismatched, restore it from the same publication before retrying.

For a saved report, use its basename as the stage, for example `--report dod`.
This renders `.evidence/reports/dod.md` from the same run’s redacted `dod.json`.
Neither mode reads the source model or contacts a test service.

## Check acceptance inputs

`evidence test --target http://127.0.0.1:8080 --json` validates the saved model,
settings, the HTTP plan and the published OpenAPI contract before sending a request.
Review stale files and run `evidence export` explicitly. If inputs change during
preparation, wait for delivery to finish and start a new run. `--allow-drift`
only affects the service response. Inspect `input.executedSide` and
`input.selectionDigest` alongside the business verdict. Check the service for
side effects before retrying an interrupted request.

## Run verification gates

A scoped run or a selection with zero flows can still send an unauthenticated
`HEAD` probe. If `test`, `verify acceptance` or `verify contract-fuzz` detects
`X-Evidence-Mock: 1`, the CLI reports an invalid target and exits nonzero.
Saved reports remain unchanged and belong to previous runs.

```sh
evidence verify contract --baseline-workspace "$BASE_DIR" --require-baseline
evidence verify acceptance --target "$TEST_URL"
evidence verify contract-fuzz --target "$TEST_URL"
```

`verify contract` runs strict model and managed-artifact checks, then compares
published OpenAPI with native oasdiff when a baseline is available. Set `BASE_DIR`
to the checkout of the baseline publication when the comparison is required.
`verify acceptance` requires an explicit target URL for the test deployment.
`verify contract-fuzz` uses that deployment's URL, the workspace's published
OpenAPI, and Schemathesis 4.35.0 (`st` on `PATH`).

Use an authorized test deployment and fresh, isolated data for each HTTP run.
Both acceptance and fuzz testing may change service state.

`verify` saves JSON, Markdown, applicable JUnit XML and SARIF for located static
findings in `.evidence/reports/`. Use `--json` or `--report markdown|junit|sarif`
for a single stdout format. An allowed zero-execution result or pending DoD can
exit `0`. Read the report conclusion and executed count for the business result.

A full export generates the three GitHub Actions workflows by default. Refresh
only the YAML with `evidence export --github-only`. Review the regenerated files
and keep the CI toolchain version aligned with the exporter. See the
[CI gates guide](https://evidence-modeling.github.io/Evidence/en/how-to/ci-gates) for
workflow inputs, permissions, and upgrades.

## Modeling workbench

Use a short, read-only task to ask about evidence in a saved workspace:

```sh
evidence agent exec --workspace . --prompt "Which receipt proves payment?"
```

Set `EVIDENCE_PI_AGENT_DIR` to the absolute Pi configuration directory and
`EVIDENCE_PI_HARNESS_CONFIG` to a JSON object with `providerId`, `modelId`, and
optionally `apiKey` and `thinkingLevel`. Keep credentials private. Model provider
charges can apply. `workbench ask` takes the same arguments; add `--edit` only
if you intend to change the model. `evidence agent` accepts terminal input but
never resumes the previous full Pi inference history.

Use `workbench preview --input change.eml` to check EML without saving. It
replays affected stories on the candidate model and distinguishes
new gaps from existing ones. These results are not a replay of saved evidence.
Use `workbench apply --input change.eml` to request a commit. Review high-impact
proposals in a real interactive terminal. For a `Represent` draft with missing
evidence of the authority to act, confirm that fact only if the source supports
it, then separately approve the edit. `workbench replay --flow <id>` runs a
saved example; `workbench what-if --flow <id> --omit <ref>` temporarily omits a receipt creation.
These commands do not need a model provider. Use `--json` for a versioned event
stream without interactive approval, and check `task.finished`, not intermediate
output. If a submission has an unknown result, query the original UUID with
`workbench verify --operation <uuid>` rather than resubmitting. A save or replay
is not HTTP acceptance.

The JSON operators in `model apply` and manual `assumption resolve` remain human CLI
commands. They are not MCP tools or Agent permissions.
Each operator is atomic and can expand to at most 512 modeling instructions.
For example, `delete_relationships` emits one instruction per distinct relationship
ID, while `upsert_entities` handles its entities in one instruction. Split oversized
independent edits into separate operators. The limit applies per operator, not to
the entire input array.

## Local services

- `evidence mcp --stdio --workspace .` serves an independent workspace read-only by default. Use `--flow <id>` to select a saved story, or add `--edit` for a trusted write client after closing the project's other writers. `evidence mcp --stdio --bridge` uses desktop registration credentials for a read-only connection. After standard MCP initialization, check `tools/list` and `get_state`, then call `read_guide` with `{}` for the bundled index or `{"path": "eml/language"}` for a guide. See [MCP configuration](https://evidence-modeling.github.io/Evidence/en/how-to/ai-and-mcp#connect-mcp-clients).
- `evidence app-server --stdio` is the paired Desktop–CLI JSON-RPC channel, not the public MCP interface. It uses Content-Length framing and a 6.0 handshake. Use the CLI shipped with the desktop build rather than mixing versions. See the [CLI reference](https://evidence-modeling.github.io/Evidence/en/reference/cli#modeling-workbench) for task commands and flags.

See the [Evidence documentation](https://evidence-modeling.github.io/Evidence/) and
[issue tracker](https://github.com/evidence-modeling/Evidence/issues).
