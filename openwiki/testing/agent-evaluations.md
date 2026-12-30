---
type: workflow
title: "Agent evaluations and trace feedback"
description: "Which offline and gateway campaigns exercise the shipped workbench, how to review Promptfoo cases and how to handle trace candidates."
tags: [evaluations, promptfoo, pi, mcp, langfuse]
verified:
  - by: openwiki/0.10.1
    at: 2026-12-30T10:41:30.475Z
sources:
  - id: openwiki-source-15b0dea355ea52ec8c9f9c69
    resource: repo://.github/workflows/agent-evals.yml
  - id: openwiki-source-868f3a421e979f40ec307d55
    resource: repo://docs/observability-langfuse.md
  - id: openwiki-source-18fab4844d8695b257bd644b
    resource: repo://docs/workspace-layout.md
  - id: openwiki-source-2e7b52356935ce5513aea5ed
    resource: repo://libs/evidence-evals/README.md
generated: { by: "pi", at: "2026-12-30T10:41:30.475Z" }
---

# Agent evaluations and trace feedback

Start with `pnpm evals:workbench --local` from the repository root. C01–C09 exercise the modeling runtime, transactions, rehearsal, transport authorization and guide navigation to a non-writing preview. The campaign uses no provider credentials. `evidence-evals:eval-modeling-local` adds isolated fixture changes and reads.

The local CI job builds and tests the affected libraries, checks historical readers and requires a passing local report with findings and offline domain success. This is not proof of model quality, HTTP behavior, gateway performance or release approval.

## Choose a live regression

Use `pnpm evals:workbench --real-gateway` only from an isolated interactive terminal with an approved provider and budget. The local check runs first. The model sees incremental materials, not the expected answers. Inspect the actual evidence and approvals; keep gateway artifacts private.

For first drafts, build `evidence-evals`, then validate `libs/evidence-evals/promptfoo/first-draft-quality.yaml` with Promptfoo. It covers R01, A01, S06 and S07 plus FD01–FD04. Use a private output path and disable sharing and caching for live trials.

The review suite separates persisted behavior from the reply. A18–A23 exercise isolated workspaces rather than desktop controls. A19 is local-only: the host must actually edit between proposal and approval. The live `review-workbench.yaml` cases include a payment dispute and evidence-provider evolution.

## Review a trace before authoring a case

An automatic failure or `eval-candidate` tag is a lead, not a verdict. Inspect task and turn metadata, minimize and redact evidence, and state independent expectations for facts, authorization, replay and sources. Adding a reviewed observation to a Langfuse dataset does not add a regression gate. Missing trace content cannot be reconstructed.

`pnpm nx run evidence-evals:replay-check` verifies graders and readers without certifying a live provider. The frozen P5 matrix and ablations used a retired tool registry. Rescoring its 21-answer archive requires private read-only inputs and a fresh output file; it is not a fallback evaluation of the current agent.

See [turn telemetry](../agents/turn-observability.md) and [verification strategy](./verification-strategy.md).
