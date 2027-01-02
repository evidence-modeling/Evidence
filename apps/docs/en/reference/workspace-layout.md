---
title: Workspace Layout & Git Management
description: Directory structure of .evidence/, shared config.json settings, Git commit vs. ignore boundaries, and external edit conflict detection.
docType: reference
nxProjects:
  - evidence-model-io
  - cli
nxTargets:
  - evidence-model-io:test
covers:
  - libs/evidence-model-io/src/workspace.ts
  - libs/evidence-model-io/src/workspaceConfig.ts
---

# Workspace Layout & Git Management

Every Evidence business project keeps its model and projected artifacts under `.evidence/` at the project root. Initialize an existing folder with `pnpm evidence init --workspace <dir> --name <name>` (fails safely if `.evidence/` already exists).

## Directory Anatomy

```text
my-business-project/
├── AGENTS.md                           # Managed Evidence block; CLAUDE.md only if already present
├── .evidence/
│   ├── INDEX.md                        # Generated workspace navigation
│   ├── markdown.json                   # Markdown rebuild scope and input digests
│   ├── config.json                     # Workspace configuration
│   ├── model/                          # Authoritative model sources (commit to Git)
│   │   ├── model.json                  # Manifest and entryContextRefs
│   │   ├── entities/*.json             # Contexts, participants, roles, and evidence
│   │   ├── relationships/*.json        # `references` and `plays_role` links
│   │   ├── rules/*.json                # CEL derivation, invariant, completion & breach rules
│   │   ├── stories/story--<slug>.json  # One story with scenes, prose, operations and calls
│   │   ├── assumptions/*.json          # Pending assumptions
│   │   └── disputes/*.json             # Dispute playbacks
│   ├── delivery/
│   │   ├── release/                    # openapi.json, topology.json, interaction-map.json, delivery-status.json
│   │   ├── docs/                       # Optional: index.html and local Scalar assets
│   │   ├── development/                # Optional manifest.json, types/ and mock/
│   │   └── implementation/             # manifest.json, slices/, shared protocol and triage
│   │       ├── plan.json               # Tasks, batches and obligation selectors
│   │       ├── tasks.md                # Task assignments
│   │       └── interactions.md         # Operations by role and occurrence
│   ├── acceptance/
│   │   ├── evidence-acceptance.json    # Compact HTTP acceptance plan
│   │   ├── evidence-output-digests.json # Managed acceptance output digests
│   │   ├── bruno-tool-binding.json     # Optional: Bruno step and coverage mapping
│   │   └── bruno.json / *.bru          # Optional: Bruno collection and generated README.md
│   ├── stories/                        # stories.json feeds story.md
│   ├── derived/                        # Snapshots & lineage from `compile` / `lineage`
│   ├── reports/                        # Run reports from verify and test --write-reports
│   └── cache/                          # Local cache & built-in session logs (gitignored)
└── .github/workflows/
    ├── evidence-contract-gate.yml      # Managed static check & oasdiff gate
    ├── evidence-acceptance.yml         # Managed HTTP service acceptance
    └── evidence-contract-fuzz.yml      # Managed OpenAPI contract fuzz workflow
```

`.evidence/model/stories/` is the only story source tree. Each [Story](./dsl-schema) has its own `id`; the filename slug is not an identifier for references. `.evidence/stories/` contains generated reports, not importable sources.

Source directories can contain subdirectories. JSON files in other directories under the model root trigger `source.tree.unknown` and affect the workspace digest. Keep notes and backups outside `.evidence/model/`. Both the reader and the watcher skip `generated/`, `__pycache__/` and path segments starting with a dot.

## Review and republish

Each story source must be a `type: "story"` object with `scenes`.

1. Stop `export --watch` and close the desktop workspace. Back up the model, configuration, handwritten bindings, workflows, publication and historical reports. Record the CLI and desktop versions. Keep credentials in secure storage.
2. Run `evidence check` for static validation and `evidence story verify` for offline replay at the workspace root. Review story and step IDs, rule counterexamples, assumption and dispute references, and bindings for repeated calls.
3. Update consumers, templates and tests against the [current contracts](./stability-and-versioning). Select offline docs or Bruno below if needed. On `WORKFLOW_NOT_MANAGED` or unclear ownership, back up and move custom files out of managed paths, preserving local edits.
4. Run `evidence export` and `evidence export --verify` with matching options from each revision’s own model, including any published baseline. Never mix publications. Check counts with `evidence inspect-plan --summary`, then [inspect examples and checks by flow](../libraries/evidence-acceptance). Use [`render`](./cli#render) to rebuild Markdown in a copy containing only JSON from this publication.
5. Run [HTTP acceptance](../how-to/ci-gates) in an authorized, isolated environment and check execution counts and verdicts. If interrupted, stop writes and retain diagnostics. Correct the current consumer or model, then export and verify again.

## Shared settings

With a workspace open in the desktop app, press `Cmd/Ctrl+,` and choose **项目与交付** (Project and Delivery). Saving writes all fields to `.evidence/config.json`. Commit this file with the model so the desktop, CLI, and GitHub Actions share its defaults. This example shows the built-in values.

```json
{
  "delivery": {
    "agentsMd": true,
    "githubWorkflows": true,
    "docs": false,
    "bruno": false
  },
  "acceptance": {
    "timeoutMs": 5000,
    "concurrency": 4,
    "allowDrift": false,
    "allowPending": false
  }
}
```

`timeoutMs` accepts integers from 500 to 120000 and `concurrency` accepts integers from 1 to 32. `allowPending` applies only to the `dod` gate. Successful representations use `application/hal+json`; OpenAPI 3.1 declares operation methods and input schemas.

The release contains a self-contained `openapi.json` with document-local references. `topology.json` identifies business context links, async seams and variation points. `interaction-map.json` lists roles, entry relations, transitions and problem categories. Read the scenes in `stories/story.md` or inspect `stories[].replay.steps[].bindings[]` in `stories/stories.json` for each occurrence’s API bindings.

Offline docs and Bruno are off by default. Set `delivery.docs` to `true` to browse Scalar in `.evidence/delivery/docs/index.html` with its sibling assets intact. Set `delivery.bruno` to `true` to replay requests using `acceptance/README.md`. `evidence test` requires neither.

For one export, use `evidence export --docs`, `--bruno` or `--all` (both) and repeat the same options for verification. Desktop, watch and CI use the shared settings. If you disable an output in the selected scope, `--verify` reports leftover files. The next export removes unchanged files with verifiable ownership. Local edits block replacement; back them up and move handwritten content out of managed directories first.

Explicit CLI flags override shared settings. Unknown configuration fields fail validation. Omitted settings use built-in defaults, not values inferred from published artifacts. `evidence init --no-github` records the workflow opt-out.

Set `delivery.agentsMd` to `false` to disable synchronization and verification of the root agent sections in the CLI. The workspace index is still generated.

Turning off GitHub workflows stops updating and verifying those files. GitHub continues to recognize committed workflows. Desktop and `evidence export --watch` refresh release contracts and selected acceptance artifacts from valid saved models. Model validation failures or external edits to the acceptance tree preserve the last valid contract and suite. Compilation records pending assumptions in `release/delivery-status.json` and continues. CI requires zero pending assumptions with `evidence verify contract`.

### Optional development outputs

Merge this fragment into `.evidence/config.json`. Each list is optional. Omit `delivery.development` to disable all targets. Unknown or repeated targets fail validation.

```json
{
  "delivery": {
    "development": {
      "types": ["typescript"],
      "mock": ["http", "msw"]
    }
  }
}
```

| Selection                       | Files under `.evidence/delivery/development/`                                                                                           |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Any target                      | `manifest.json` records selections, paths, generator versions, input and output digests, coverage and gaps. It excludes its own digest. |
| `types` includes `typescript`   | `types/api.d.ts` comes from the published OpenAPI 3.1 schemas via a pinned `openapi-typescript`.                                        |
| `mock` includes `http` or `msw` | `mock/scenarios.json` contains ordered requests and responses for both adapters. Only `http` enables [`evidence mock`](./cli#mock).     |
| `mock` includes `msw`           | `mock/msw/handlers.ts` exports `handlersFor` and `reset`. Your app owns MSW installation, worker registration and lifecycle.            |

Desktop saves and `export --watch` follow these selections without starting a server. To retire a target, remove it and run a full `evidence export` followed by `evidence export --verify`. Only unchanged files with verified ownership can be removed. Preserve local changes and move custom declarations or handlers out of managed paths before retrying a conflict. With everything disabled, consumers can still use OpenAPI and the HTTP plan without TypeScript or MSW. See the [procurement walkthrough](../guide/examples#procurement-with-typescript-http-and-msw).

## What to Commit vs. Ignore

| Path                                           | Role & Git Policy                                                                                                    |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `.evidence/config.json`                        | Delivery and acceptance settings shared by the desktop, CLI, and CI. Commit with the model.                          |
| `.evidence/model/`                             | Single source of truth. Always review and commit with business changes.                                              |
| `.evidence/delivery/`, `.evidence/acceptance/` | Contract, cards, acceptance plan and selected optional outputs. Check them with `export --verify` before committing. |
| `.github/workflows/evidence-*.yml`             | Managed CI workflows placed at the business repo root (skip with `--no-github`).                                     |
| `.evidence/stories/`                           | Commit `stories.json` and `story.md` with the release. Regenerate with `export` and check with `export --verify`.    |
| `.evidence/cache/`, `.evidence/reports/`       | Local sessions and run artifacts; keep gitignored.                                                                   |

## Persistence & External Conflict Detection

- Kept AI turns and manual desktop edits auto-save atomically per modified file (`Cmd/Ctrl+S` flushes queued writes immediately and syncs deliverables).
- If external tools or Git modify `.evidence/model/` on disk, file digests detect the change, pause local writes, and prompt **Reload** so you can inspect the Git diff before adopting the external version.
