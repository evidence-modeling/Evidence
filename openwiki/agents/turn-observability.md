---
type: operation
title: "Modeling turn observability and feedback"
description: "How workbench turn and tool spans exclude modeling content and how committed checkpoints link to undo and overwrite feedback."
tags: [agent, pi, observability, telemetry, evaluations]
verified:
  - by: openwiki/0.10.1
    at: 2026-12-30T10:41:30.475Z
---

# Modeling turn observability and feedback

A workbench turn starts an `invoke_agent evidence-pi` span with session, task, turn and attempt identifiers. The workbench marks `execute` as the write tool. Individual calls have `execute_tool` spans.

## What gets exported

Without a configured OTLP endpoint, Langfuse credentials or a supplied processor, the harness returns a no-op tracer. It loads the exporter lazily and falls back to no tracing if initialization fails. An explicit OTLP endpoint selects the OTLP route.

`EVIDENCE_OTEL_CAPTURE_CONTENT=1` opts eligible traces into content capture. **Modeling turns still exclude content.** The workbench sends empty prompt and user strings and the exporter checks the modeling flag before collecting input, tool arguments or output.

## From an edit to feedback

Feedback follows the committed checkpoint, not the latest visible conversation. Runtime keeps up to 256 checkpoint-to-trace mappings in memory, evicting the oldest when full. An unknown checkpoint is ignored. Undo and overwrite signals are recorded at most once per kind per checkpoint.

Recording runs asynchronously. Closing clears the mappings, waits for pending jobs and shuts down telemetry. A failed export does not reverse an editor action.

For diagnosis, separate the local workbench campaign from a live gateway evaluation. The local campaign exercises Runtime, Protocol and the SDK adapter without evaluating a provider or authorizing a release.

See [telemetry settings](../../docs/observability-langfuse.md) and [agent evaluations](../testing/agent-evaluations.md).
