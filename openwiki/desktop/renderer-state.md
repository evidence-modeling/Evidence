---
type: architecture
title: "Renderer session, layout and live synchronization"
description: "How the renderer consumes Runtime revisions, recovers missing events and keeps local selection, chat and delivery previews in sync."
tags: [desktop, renderer, session, ipc, persistence]
verified:
  - by: openwiki/0.10.1
    at: 2026-12-30T10:41:30.475Z
sources:
  - id: openwiki-source-50653d85dd136bcea03c759a
    resource: repo://apps/desktop/README.md
  - id: openwiki-source-18fab4844d8695b257bd644b
    resource: repo://docs/workspace-layout.md
  - id: openwiki-source-7a643a6ad1c75ad88766bfb1
    resource: repo://libs/desktop/feature-agent/README.md
  - id: openwiki-source-a80ba44e7df3e84abac6f214
    resource: repo://libs/desktop/feature-delivery/README.md
  - id: openwiki-source-46c1ec856939fdee83b77bbe
    resource: repo://libs/desktop/feature-story/README.md
generated: { by: "pi", at: "2026-12-30T10:41:30.475Z" }
---

# Renderer session, layout and live synchronization

The renderer uses `@evidence/model-session/view` for local selection and projections. Runtime owns the writable session, persistence queue and workspace lease. Manual edits and accepted modeling plans share revisions and undo history. No renderer feature writes the model tree.

## Revision and event flow

Each window has an authorized session handle. Edits carry the expected revision and operation ID. The workbench sends `modeling.*` through `projects.request`, consumes typed events, recovers gaps with `modeling.snapshot` and checks a source again with `modeling.locate` before navigating.

```mermaid
sequenceDiagram
    participant V as Editor view
    participant E as Electron host
    participant R as CLI runtime
    V->>E: Request with window handle
    E->>R: Authorized editor operation
    R-->>V: Revision and modeling events via host
    opt Missing events
        V->>E: Request modeling.snapshot
        E->>R: Recover bound view
        R-->>V: Current snapshot via host
    end
```
A gap calls for a snapshot rather than a second write.

The conversation adapter consumes events in order, publishes at most one running snapshot per animation frame and settles the final snapshot when IPC completes. Regenerating a selected response starts a fresh task with its original message and focus.

A single thread provider stays mounted during ledger visits. It keeps the composer, suggestions and conversation together. Starting a new conversation does not discard unsubmitted EML for the same story and step.

## Independent views of the same revision

Delivery preview reads the live editor. Its guards and opening baseline survive closing the dialog. The shell supplies persisted artifact status only for a matching revision. Compare against the released OpenAPI document when available and the opening model before first publication.

Playback does not wait for delivery analysis. Advancing, selecting a step or navigating a fork moves the same cursor. The delivery feature owns chain debugging and shares a read-only snapshot with the canvas; selection alone does not open the drawer.

When the host disconnects, preserve the draft and compare the disk copy before reloading. Reopening creates a new session, but publication drains through the shared queue. Neither recovery nor reconnection repeats a pending write.

See [desktop lifecycle](./app-shell.md), [canvas and inspector](./canvas-and-inspector.md), [patch review](./ingestion-and-patch-review.md) and [model sessions](../model/commands-and-session.md).
