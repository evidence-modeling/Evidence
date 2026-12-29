---
title: Agent Harness & Engineering Guardrails
description: Short workbench tasks, the six-tool modeling protocol, and deterministic delivery checks.
docType: architecture
nxProjects:
  - evidence-agent
  - evidence-protocol
  - evidence-runtime
  - evidence-mcp
  - evidence-sensors
  - evidence-evals
  - evidence-model-session
covers:
  - libs/evidence-agent/src/harness/piModelingRunner.ts
  - libs/evidence-runtime/src/modeling/agent.ts
  - libs/evidence-runtime/src/modeling/workbench.ts
  - libs/evidence-protocol/src/modeling.ts
  - libs/evidence-mcp/src/modeling.ts
  - libs/evidence-sensors/src/sensorsEngine.ts
  - eslint.config.mjs
---

# Agent Harness & Engineering Guardrails

Pi is Evidence's built-in modeling assistant. It interprets business language, follows evidence, and drafts local changes. The runtime owns authorization and model transactions. People supply missing facts, settle ambiguity, and approve high-impact changes. Nx and ESLint separately enforce source package boundaries during development.

## How a turn runs

1. A task sent from **AI 指令** (AI Instructions) at the bottom of the desktop editor binds the target, grant and current revision, just like a CLI [short task](../reference/cli#modeling-workbench). Electron main handles window authorization, trusted confirmation and forwarding; the CLI runtime owns the write lease.
   Ordinary messages in business view are read-only. The assistant can identify a change request, but that does not grant write access. Only after you review the wording and target and confirm the change does a separate editing task start. Subsequent ordinary messages remain read-only. Protected changes still require their own approval.
2. `createModelingTask` prepares the current request, selection and verified material needed for this turn. `createPiModelingRunner` starts a fresh in-memory Pi session each turn. It disables discovery of workspace skills, extensions and context files, and disables built-in file and Shell tools. It does not replay old transcripts or roll up summaries. It retries a model request only when the provider confirms context overflow before emitting output and the runner can shrink the input by dropping an older tool result that can be fetched again. It reads one bundled guide at a time, following index links or diagnostic paths as needed.
3. Pi calls the runtime modeling port directly. External MCP adapts the same [tool contract](../reference/mcp-tools) to a separate transport. Read-only tasks have neither the write tool nor the review tool. Replay, manual EML and delivery checks do not require a model service.
4. **画布 AI 对话** (Canvas AI Conversation) displays actual tool outcomes. Temporary answer snapshots contain display text only and do not consume sequence numbers for sources, previews, approvals, commits or rehearsals. Final answers require citation, permission and revision checks. Changing the selection does not retarget a running task; a source is checked against the current revision before opening it.

Business facts live in `.evidence/model/`. A follow-up such as “What if only one payment arrived?” can reuse the task's goal and still-valid references, but not the previous turn's reasoning. Old sessions, tool histories, drafts and grants are not resumable execution state.

The assistant continues while checks or revisions make progress. The runtime tracks usage without imposing task quotas. Missing facts, required approvals or repeated failures can pause a task. If the model cannot fit the input (`context_overflow`) or its output is truncated (`output_truncated`), narrow the selection or split the request, and verify any already-submitted operation before retrying. You can stop a running task in the editor.

## Write and verification boundaries

- `execute` accepts bounded EML. The compiler resolves business references and creates a change plan for the captured model revision; it does not run arbitrary code, overwrite files directly or save a second model source. A preview or local draft repair does not commit the model.
- The runtime checks permissions, revision and digest, writes to the owning workspace and verifies persistence. Only a trusted host can approve or reject the exact proposal. A revision change invalidates the old proposal. After a disconnect, check the original operation ID instead of resubmitting. Eligible committed changes can be undone in the current session.
- Task completion, persistence and replay are independent results. The assistant explains the business change. Check the save receipt for each operation and the replay result for the revision it tested. A successful write cannot settle another write with an unknown outcome. A failed check in the history need not describe the final revision.
- A saved model can still have business gaps. Deterministic engines run formal replay and isolated What-If rehearsal. A hypothesis does not write to the model or mark its formal replay as passed. Delivery still has [three independent gates](../concepts/three-gates): static checks, contract export and compatibility, and HTTP acceptance against an authorized service.

## Engineering guardrails and evidence

- The Agent, protocol, runtime, transport and domain model have separate responsibilities. The renderer consumes projections and requests actions through a guarded interface; it does not own filesystem writes. See [Architecture Overview](./index) and [Contributing & Extending](../how-to/contributing-and-extending) for development boundaries.
- [OTLP / Langfuse tracing](../how-to/observability) is off by default. Modeling traces record metadata, model and tool timing, task outcomes and actual usage when available, without business content. Application traces do not substitute for independent gateway measurements.
- Local contract, transaction and replay checks do not prove final installers, existing-model preservation and rollback, target-service HTTP acceptance, desktop interactions, real gateway runs or performance gates. Verify those separately; assistant text is not a verdict.
