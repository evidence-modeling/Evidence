---
type: integration
title: "Native Pi sessions and modeling tools"
description: "How the host supplies turn context and permissions to a fresh Pi session, handles approval and distinguishes a candidate from a saved model."
tags: [agent, acp, pi, mcp, desktop]
verified:
  - by: openwiki/0.10.1
    at: 2026-12-30T10:41:30.475Z
sources:
  - id: openwiki-source-98a4b672a6affa306901989d
    resource: repo://libs/evidence-agent/README.md
  - id: openwiki-source-7b7c509b1b560079f6a8ea53
    resource: repo://libs/evidence-agent/src/harness/piModelingRunner.ts
  - id: openwiki-source-39f11f73a9d2e3f784b99ed9
    resource: repo://libs/evidence-runtime/src/modeling/agentTurnPreparation.ts
generated: { by: "pi", at: "2026-12-30T10:41:30.475Z" }
---

# Native Pi sessions and modeling tools

Each modeling turn starts a fresh **in-memory Pi session**. Provider services can be reused, but the prior conversation is for the user to read, not a transcript or rolling summary fed to the next turn.

## What the model receives

The runtime prepares the current model, mode and selection. An explicit focus takes precedence over the selection. Reusing context requires both the model reference and the mode to match.

The runner takes its system instructions from the turn. It disables discovery of skills, extensions, prompt templates, themes and context files. Editing a file in a project cannot add a guide to this path.

Pi’s built-in tools are disabled. The runner adapts the host’s tool definitions, passes each call and its cancellation signal back to the host, and removes active tools when approval is pending. The model can explain the request but cannot approve it by calling another tool.

```mermaid
flowchart TD
    T[Turn with selection and mode] --> S[Fresh Pi session]
    S --> H[Call host tool]
    H --> D{Host response}
    D -->|Invalid draft| R[Repair with edit ID and version]
    R --> H
    D -->|Approval needed| P[Explain and wait]
    D -->|Unknown write| Q[Check original operation]
    D -->|Receipt| B[Use current base for replay]
```
The host response determines whether another modeling call is appropriate.

## Recovery and evidence

A failed draft is repaired with its edit ID, edit version, a new operation ID and a uniquely matching edit. Missing facts need a business answer. If a write outcome is unknown, check the original operation instead of repeating it. A candidate is not a saved result and deferred replay is not verification.

Cancellation combines the turn and runner signals and aborts the session. Pi automatic compaction and automatic retry are off. The runner distinguishes cancellation, blocking, context overflow, output exhaustion and provider failure from a completed turn.

Local model-service tests exercise calls, cancellation and redacted telemetry. Real-model evaluations use a separate workbench.

See [MCP tools and transport](./mcp-integration.md), [turn observability](./turn-observability.md), and [ingestion and patch review](../desktop/ingestion-and-patch-review.md).
