---
type: architecture
title: "Typed model commands, sessions and history"
description: "The model-session write boundary, guarded typed operators, host-generated patches, and grouped undo and review behavior."
tags: [model-session, operators, patches, history, mcp]
verified:
  - by: openwiki/0.10.1
    at: 2026-12-30T10:41:30.475Z
sources:
  - id: openwiki-source-9b58253366763d59ca5c6ea8
    resource: repo://apps/docs/en/libraries/evidence-model-session.md
  - id: openwiki-source-18fab4844d8695b257bd644b
    resource: repo://docs/workspace-layout.md
  - id: openwiki-source-90df63ee8e7074881ef0013b
    resource: repo://libs/evidence-model-session/README.md
  - id: openwiki-source-0e6479d67675f933f75f698e
    resource: repo://libs/evidence-model-session/src/mutations/derivationMutations.ts
  - id: openwiki-source-a867089a5a95f4131fcc1a8c
    resource: repo://libs/evidence-model-session/src/mutations/fulfillmentPairMutations.ts
  - id: openwiki-source-38b79f3928be8b9a2cbb103d
    resource: repo://libs/evidence-model-session/src/session/changePlan.spec.ts
  - id: openwiki-source-8bff1d28b6f6217237be826f
    resource: repo://libs/evidence-model-session/src/session/createModelSession.ts
generated: { by: "pi", at: "2026-12-30T10:41:30.475Z" }
---

# Typed model commands, sessions and history

`createModelSession` owns the document, lazy graph, selection and undo/redo history. Submit typed `OperatorCommand` values through `dispatch`. Selection helpers adapt ordered selections to domain facts. The session does no file I/O and does not import the EML compiler.

## One plan, one isolated draft

Typed authoring and compiled EML share `AuthoringPlan`. The broader `ChangePlan` includes diagnostic origins and host-only commands. An origin is not authority. Host-only operations need both explicit host authority and full-model scope; neither a portable plan nor an MCP tool name grants it.

Manual dispatch plans an operation; `preparePlan` preflights an existing batch. Both run the ordered commands on an isolated draft. A later conflict rolls back a valid prefix. Edits that cancel one another leave revision and redo history intact.

Composite fulfillment edits enforce required business-time key data so that an object is not committed without its mandatory timestamps.

A missing baseline or command array is invalid. A revision or digest mismatch is stale. A prepared change still checks writability and the preparation revision at publication; a later edit can therefore invalidate a previously valid candidate.

```mermaid
stateDiagram-v2
    [*] --> Preflight
    Preflight --> Invalid: Missing base or commands
    Preflight --> Stale: Revision or digest differs
    Preflight --> Draft: Matching base
    Draft --> Rejected: Command fails
    Draft --> Prepared: Batch applied
    Prepared --> Stale: Revision changed
    Prepared --> Published: Writable and current
    Published --> Undone: Undo
    Undone --> Published: Redo
```
A prepared change is not yet a published session edit.

## History and host publication

The default history limit is 100. Undo and redo move entries between stacks and restore the before or after document rather than re-executing an operator. A write lock or empty stack prevents travel.

For commit, undo and redo, document changes precede history notifications.

A CLI `model apply` array is a sequence of separately receipted editor operations, **not** one atomic change plan. Changed manual operations queue saves. Runtime checks workbench authorization and actual changes, verifies the save and adopts one undoable checkpoint. Manual and accepted workbench edits share the same editor history.

Desktop MCP uses a separate R grant. A standalone `--edit` binding can request changes but cannot approve its own proposal or undo edits. Inspect an uncertain operation by ID rather than resubmitting.

See [MCP integration](../agents/mcp-integration.md), [renderer synchronization](../desktop/renderer-state.md) and [FM checks](./checks-and-simulation.md).
