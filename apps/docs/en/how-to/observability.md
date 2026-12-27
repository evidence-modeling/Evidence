---
title: Trace Modeling Turns with OTLP & Langfuse
description: Opt in to OTLP or Langfuse and interpret metadata-only modeling v2 traces.
docType: how-to
nxProjects:
  - evidence-agent
nxTargets:
  - evidence-agent:test
covers:
  - libs/evidence-agent/src/telemetry/otlpTelemetry.ts
  - libs/evidence-runtime/src/modeling/workbenchTrace.ts
---

# Trace Modeling Turns with OTLP & Langfuse

Telemetry is off by default. Opt in before starting the workbench to inspect model usage, tool and stage timing, and task outcomes.

## Step 1: Configure an Exporter Before Launching

Set one of the following configurations in the **same shell session** that starts `pnpm desktop`:

### Option A: Local OTLP/HTTP Collector

```sh
export EVIDENCE_OTEL_ENDPOINT=http://127.0.0.1:4318/v1/traces
pnpm desktop
```

Optionally pass `EVIDENCE_OTEL_HEADERS` (comma-separated `Key=Value` pairs; percent-encode commas or `%` inside values).

### Option B: Langfuse (Cloud or Self-Hosted)

```sh
export LANGFUSE_PUBLIC_KEY=pk-lf-...
export LANGFUSE_SECRET_KEY=sk-lf-...
export LANGFUSE_BASE_URL=https://cloud.langfuse.com   # replace for self-hosted instances
export LANGFUSE_TRACING_ENVIRONMENT=development
pnpm desktop
```

The Langfuse SDK sends OTLP/HTTP traces to `${LANGFUSE_BASE_URL}/api/public/otel/v1/traces` with Basic auth. Use the address and project keys for your region. Self-hosted instances need Langfuse v4 ingestion. Set `LANGFUSE_TRACING_ENVIRONMENT` to distinguish development from production. An explicit `EVIDENCE_OTEL_ENDPOINT` takes precedence.

## Step 2: Read a modeling v2 trace

Use `evidence.task.id` to group turns and `evidence.turn.id` to select one. The workbench emits a root `invoke_agent evidence-pi` span per traced turn. A Pi request appears as `generate-model-response` with model, provider, timing and available usage (including cache and reasoning tokens when reported). Missing usage is not zero. A tool call appears as `execute_tool <name>`. Runtime stages such as compilation, persistence, approval wait, lookup and rehearsal appear when executed. Use the task outcome and pause reason to distinguish a completed request from a paused or failed business task; a model stop reason alone cannot tell you that work was saved.

Operation IDs in v2 telemetry are digests. Check an unknown write's original UUID from the workbench or CLI receipt rather than using a hash from tracing. Workbench event latency is not gateway latency and does not prove when a renderer displayed it. Use independent gateway records for request counts, connection state and actual gateway timing.

## Step 3: Keep business content out of traces

Modeling v2 does not export user text, model output or tool payloads even if `EVIDENCE_OTEL_CAPTURE_CONTENT=1` is set. Traces still contain metadata; store and share them only with authorized people. Use observed timing and statuses to guide debugging, and author independent business assertions for evaluation. Local workbench verification, target-service HTTP acceptance and real gateway performance are separate checks.
