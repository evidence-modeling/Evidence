---
title: evidence-delivery-pipeline
description: Node workspace orchestration for OpenAPI releases, acceptance suites, and managed CI.
docType: library
nxProjects:
  - evidence-delivery-pipeline
nxTargets:
  - evidence-delivery-pipeline:build
  - evidence-delivery-pipeline:test
  - evidence-delivery-pipeline:typecheck
  - evidence-delivery-pipeline:lint
covers:
  - libs/evidence-delivery-pipeline/src/index.ts
  - libs/evidence-delivery-pipeline/src/renderDeliverables.ts
  - libs/evidence-delivery-pipeline/src/syncWorkspacePipeline.ts
  - libs/evidence-delivery-pipeline/src/syncDeliverables.ts
  - libs/evidence-delivery-pipeline/src/githubActionsProjector.ts
  - libs/evidence-delivery-pipeline/github-actions/*.yml
---

# `evidence-delivery-pipeline`

`@evidence/delivery-pipeline` is the Node-only workspace orchestration layer used by the CLI and desktop services. It composes [OpenAPI projection](/en/libraries/evidence-api) with the [acceptance compiler](/en/libraries/evidence-acceptance-compiler) and the [suite renderer](/en/libraries/evidence-acceptance).

- `renderDeliverables(model, options)` validates and returns the OpenAPI release, workspace navigation, and the selected acceptance assets. These include the compact HTTP plan, capability cards, task plan and interaction guides. `delivery.docs` selects offline Scalar assets and `delivery.bruno` selects the Bruno collection and mapping. Both are off by default. The host writes the publication. [Markdown rendering](../reference/cli#render) reads only JSON from that publication.
- `projectStoryReports` preserves authored `scenes` and expands occurrences and API bindings in `replay.steps` for each story. `.evidence/stories/stories.json` contains an object with `kind: "StoryReports"`, `source` and a `stories` array. `renderStoryReports` produces `story.md` alongside it. Neither file is model source; replay does not establish HTTP acceptance.
- In `.evidence/markdown.json`, `data.hasResourceWrites` records whether any story execution plan writes a resource. Offline rendering uses this boolean to include aggregate ETag guidance in the full workspace index. The publication digest covers the flag. If it is missing, rerun `evidence export` from the matching model revision.
- `planWorkspaceDeliverables` resolves effective configuration and prepares a plan; `verifyWorkspaceDeliverables` compares planned and existing bytes and `commitWorkspaceDeliverables` publishes through model I/O.
- `syncWorkspacePipeline` uses `createWorkspaceRevisionGuard` to prevent stale OpenAPI and acceptance outputs from replacing newer revisions. `compileWorkspaceAcceptanceBaseline(effectiveConfig, model)` applies the same contract validation to an in-memory baseline.
- `scaffoldWorkspace` initializes a workspace. `githubActionsProjector` generates managed GitHub Actions workflows from bundled native YAML templates. The templates call `evidence verify` to run the gates. `renderWorkspaceIndex` and `renderAgentsEntryBlock` generate workspace navigation.

On the command line, use `pnpm evidence export` to publish or `pnpm evidence export --watch` for the same configuration-based autosync as desktop, and `pnpm evidence export --verify` to check for drift. Browser code must use the compiler or call desktop services over IPC.

Both outputs use the same model revision. `delivery/release/delivery-status.json` records `pendingAssumptions` without putting review details in OpenAPI or Bruno or cutting off a rehearsal.

```sh
pnpm nx run-many -t lint,typecheck,test -p evidence-delivery-pipeline
```
