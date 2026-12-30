---
type: architecture
title: "System architecture and dependency boundaries"
description: "How one Evidence model flows through editing, diagnostics, API projection, acceptance compilation and workspace publishing, and how the boundaries are enforced."
tags: [architecture, workspace, model, desktop, cli, delivery, nx]
verified:
  - by: openwiki/0.10.1
    at: 2026-12-30T10:41:30.475Z
sources:
  - id: openwiki-source-d26a9dd82d597767e26d9292
    resource: repo://apps/docs/en/libraries/evidence-delivery-pipeline.md
  - id: openwiki-source-a965c9157c2ae7565de28ee8
    resource: repo://docs/api-projection.md
  - id: openwiki-source-18fab4844d8695b257bd644b
    resource: repo://docs/workspace-layout.md
  - id: openwiki-source-0e0730a873e0b6629a3f8a8f
    resource: repo://libs/evidence-sensors/README.md
generated: { by: "pi", at: "2026-12-30T10:41:30.475Z" }
---

# System architecture and dependency boundaries

The CLI, desktop and docs are applications. Shared libraries own behavior; entry points adapt commands, IPC and modeling tools. The desktop owns presentation and native integration, while `canvas-interaction` projects the canvas. Production libraries cannot depend on evaluation code.

## Who owns a change?

`schema` defines data contracts, `cel` handles expressions and `model-core` owns graph facts, semantic validation, story provenance and typed planning. `fulfillment` consumes those facts for execution and What-If without owning editor history.

EML parsing and compilation lead to the same planning boundary as typed operations. `model-session` executes plans on an isolated draft. Runtime owns the editor, authorization, save queue and writer lease; `model-io` handles files.

```mermaid
flowchart TD
    M[Manual operator] --> P[Shared plan]
    E[EML compiler] --> P
    P --> D[Isolated session draft]
    D --> W[Runtime editor and save queue]
    W --> S[Persisted revision]
    S --> A[API and HAL projection]
    S --> C[Acceptance compilation]
    A --> G[Guarded publication]
    C --> G
    G --> H[HTTP verification]
```
The saved revision is the hand-off between authoring and publication.

Manual edits commit in memory and queue saves. Workbench publication verifies the save before adopting one undoable checkpoint. Use `persistedRevision` for disk state, not the last visible edit.

The API library projects routes and HAL links. The acceptance compiler produces plans; the acceptance runner exercises HTTP. The delivery pipeline publishes the selected artifacts under a revision guard. Static diagnostics, rehearsal and target HTTP checks are separate evidence.

Sensors aggregate diagnostics independently of the agent. Runtime supplies allowed tools and current context to a fresh Pi session. The desktop MCP grant is separate and read-only.

## Build and verification boundaries

Use package names for imports and Nx project names for commands. TypeScript, bundlers and tests need `@evidence/source` to select workspace source rather than a distribution build.

Nx and ESLint restrict dependency direction by type, layer, platform and scope. Libraries cannot import applications. Universal code cannot depend on browser or Node projects; browser features can use only declared browser-safe Node surfaces.

[LikeC4](../../docs/architecture/likec4.config.json) describes system, container and library boundaries. Compare them with `pnpm graph`; `pnpm exec nx sync` updates TypeScript project references.

See [FM DSL](../language/fm-dsl.md), [model sessions](../model/commands-and-session.md), [CLI governance](../workflows/cli-governance.md) and [build and package](../operations/build-and-package.md).
