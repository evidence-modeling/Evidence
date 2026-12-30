---
type: reference
title: "Model workspace and source files"
description: "The managed FM source tree, workspace discovery and configuration, deterministic digests and concurrent-write protection."
tags: [model, workspace, source-files, persistence, digest]
verified:
  - by: openwiki/0.10.1
    at: 2026-12-30T10:41:30.475Z
sources:
  - id: openwiki-source-071346aefc35f06c994e9037
    resource: repo://apps/docs/en/libraries/evidence-model-io.md
  - id: openwiki-source-18fab4844d8695b257bd644b
    resource: repo://docs/workspace-layout.md
  - id: openwiki-source-38e18c58a2be3089edddbc1a
    resource: repo://libs/evidence-model-core/src/adapters/modelSourceFiles.ts
  - id: openwiki-source-9008514a60858ff717f539ab
    resource: repo://libs/evidence-model-core/src/validation/fmCheck.ts
  - id: openwiki-source-2c4cbeffd18cdc1b75d15ef4
    resource: repo://libs/evidence-model-io/src/adapters/diskAdapter.ts
  - id: openwiki-source-4fa503355d9f3a8084bea718
    resource: repo://libs/evidence-model-io/src/adapters/modelRoot.ts
  - id: openwiki-source-726b0b42cc6a0e8dea07bce1
    resource: repo://libs/evidence-model-io/src/adapters/modelTransaction.spec.ts
  - id: openwiki-source-db39fc21ba11467f7991d32b
    resource: repo://libs/evidence-model-io/src/watchModelSource.spec.ts
  - id: openwiki-source-dedfc22fcf8046b31159c04e
    resource: repo://libs/evidence-model-io/src/workspace.spec.ts
  - id: openwiki-source-ebae7169c4c86b4368b9d4c7
    resource: repo://libs/evidence-schema/src/model/document.ts
  - id: openwiki-source-e12423d7a58654d9825f39d4
    resource: repo://libs/evidence-sensors/src/native/modelSources.ts
generated: { by: "pi", at: "2026-12-30T10:41:30.475Z" }
---

# Model workspace and source files

The authored tree is `.evidence/model/`. `model.json` sits beside `entities/`, `relationships/`, `rules/`, `business-stories/`, `domain-stories/`, `fulfillment-stories/`, `assumptions/` and `disputes/`. The generated `.evidence/stories/stories.json` supplies the business and engineering reports; it is not another source.

The strict manifest specifies CEL and entry contexts without an internal `schemaVersion`.

## Discovery and parsing

Workspace discovery walks up to `.evidence` or a Git boundary. Opening validates the directory, configuration and path safety. An incomplete child workspace is not a reason to fall back to its parent. Managed reads and writes reject redirected paths.

The in-memory codec derives paths from the object category, kind and slug. Story file prefixes are `business-story--`, `domain-story--` and `fulfillment-story--`. A single-file bundle uses the same three collections and validates cross-story references together.

JSON under the retired `stories/`, `read-stories/` and `journeys/` source directories affects reads and fingerprints, but is not rewritten. The parser reports `story.source.retired`. Author queries as `read` or `list` steps in domain or fulfillment stories.

## Stable reads and writes

The disk digest orders relative paths and hashes file bytes. Moving a checkout does not change that digest. A directory read returns the document, issues, paths, files and source digest together.

An FM check that detects changed input digests reports an inconsistent model.

`commitModelDirectory` compares the stable snapshot to the expected digest and refuses source issues or drift with `WORKSPACE_CHANGED`. It serializes against retained paths and validates staged content. Without transaction options it rechecks the digest before replacement.

The journaled path distinguishes interrupted replacements from a durable commit. Recovery tests restore the old set before the commit marker and retain the complete new version after it. An unrelated source edit prevents blind recovery.

The source watcher coalesces changes, handles deletion and recreation, watches retired JSON to surface errors and excludes generated outputs. Closing cancels pending notifications.

See [FM schema](../language/fm-dsl.md), [desktop host](../desktop/app-shell.md) and [CLI governance](../workflows/cli-governance.md).
