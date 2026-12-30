---
title: 5-Minute Quickstart
description: Open a built-in desktop template or check, replay and export an existing workspace with the CLI.
docType: guide
nxProjects:
  - cli
nxTargets:
  - cli:build
covers:
  - apps/cli/src/commands/story.ts
---

# 5-Minute Quickstart

## Explore a model on the desktop

1. Install and launch the desktop app. [Installation & Setup](./installation)
2. Expand **业务模板** (Business Templates), then choose **用模板新建项目** (New Project from Template) on the goods procurement card and save your new project locally. To use an existing project, choose **Open Local Project** (`Cmd/Ctrl+O`) and select the folder containing `.evidence/`.
3. Business view lists only business stories. Select a sentence and choose **查看依据** (Show sources) to check who requests and confirms payment. Press `Shift+D` for engineering view to open a domain or fulfillment system story and check which step issues or reads the receipt. [Review and replay a story](../how-to/story-and-whatif)
4. Press `Cmd/Ctrl+E` to open the Delivery Center and review the model checks and projected OpenAPI operations. [Draft your own model](./first-model)

## Check and export an existing workspace

Open a terminal in the directory containing `.evidence/model/`, such as the project you just saved, and use the installed CLI.

```sh
evidence --version
evidence check
evidence story
evidence story --system
evidence export
evidence export --verify
```

- `check` validates model structure and rules.
- `story` lists business stories only. `story --system` shows system stories and their operation bindings. Add `--flow <id>` to select a story within either category.
- `export` writes the release contract and acceptance plan. `export --verify` compares published files byte for byte.

Start at `.evidence/INDEX.md`. Open `.evidence/delivery/release/openapi.json` for the contract and `.evidence/acceptance/evidence-acceptance.json` for the HTTP test plan. Run `evidence inspect-plan --summary` for flow, step and check counts. The standard export omits Scalar and Bruno; see [export options](../reference/cli#export) to include them.

## Run the full procurement application

Follow the [procurement README](https://github.com/evidence-modeling/example-commodity-rfp/tree/48bd63d77ef59af2b37171bc6e261b297c7f0557#readme) to prepare the application dependencies. From the case repository, run the following commands. The installer reads the CLI version from `.evidence-cli-version`; no Evidence source checkout or global CLI is needed.

```sh
git fetch origin 48bd63d77ef59af2b37171bc6e261b297c7f0557
git switch --detach 48bd63d77ef59af2b37171bc6e261b297c7f0557
scripts/install-evidence
scripts/evidence --version
scripts/evidence export --verify
npm --prefix frontend ci
(cd frontend && npx playwright install chromium)
scripts/accept --with-ui
```

For more models and instructions for running each example, see [Examples and Workflows](./examples).
