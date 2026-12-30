---
type: reference
title: "Model workspace and source files"
description: "The managed FM source tree, workspace discovery and configuration, deterministic digests and concurrent-write protection."
tags: [model, workspace, source-files, persistence, digest]
verified:
  - by: openwiki/0.10.1
    at: 2026-12-30T10:41:30.475Z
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
