---
type: architecture
title: "Static checks, CEL and model rehearsal"
description: "How the FM check, scope completeness, deterministic CEL evaluation, story replay and What-If differ from HTTP acceptance."
tags: [model, fm-check, cel, simulation, what-if, acceptance]
verified:
  - by: openwiki/0.10.1
    at: 2026-12-30T10:41:30.475Z
sources:
  - id: openwiki-source-50653d85dd136bcea03c759a
    resource: repo://apps/desktop/README.md
  - id: openwiki-source-53fa6ab7900b73c36533f316
    resource: repo://apps/docs/en/libraries/evidence-cel.md
  - id: openwiki-source-c05d05a25b1a4b1353e13c93
    resource: repo://apps/docs/en/libraries/evidence-fulfillment.md
  - id: openwiki-source-18fab4844d8695b257bd644b
    resource: repo://docs/workspace-layout.md
  - id: openwiki-source-9008514a60858ff717f539ab
    resource: repo://libs/evidence-model-core/src/validation/fmCheck.ts
  - id: openwiki-source-6cb2575ba15d61a5ab346399
    resource: repo://libs/evidence-model-core/src/validation/scope/scopeSelection.ts
  - id: openwiki-source-3acd4a9207221c1e731f00a5
    resource: repo://libs/evidence-sensors/src/sensorsEngine.ts
generated: { by: "pi", at: "2026-12-30T10:41:30.475Z" }
---

# Static checks, CEL and model rehearsal

The FM report is static evidence, not a signature or an HTTP result. `buildFmCheckReport` gathers source errors, strict model issues, story business-evidence errors, traceability and scope findings. A different ending digest sets `inputChanged` and makes the run inconsistent. Without a scope, `complete` is null even when whole-model gaps are listed; with one it requires consistency and no gaps. `valid` requires no errors and `complete !== false`. Advisories are separate, and `testExampleCount` counts declared story steps rather than executed examples.

## Scope and downstream evidence

Use distinct independent Context IDs. An empty list, repeated ID or fulfillment slice is not a valid scope. Selection keeps whole Contexts and real outbound dependencies; a shared participant alone must not bring in another contract.

A saved report can be well-formed but stale. Its consumer checks the requested scope, consistency, validation, gaps and digest. The API stage gate reruns sensors; a mismatched supplied digest prevents hand-off. Strict assumption policy is applied by Runtime for both CLI and RPC.

## Deterministic CEL and story inputs

Analyze expressions and rules for missing aliases, attributes and return-type mismatches. Iterate `many` bindings using CEL collection macros. When an example uses a clock, supply an explicit RFC 3339 `asOf` matching the binding. Convert runtime values with `celValueToJson`, not raw JSON serialization.

Rehearsal can accept canonical decimal strings for 64-bit CEL integers. JSON integer fields in HTTP requests and responses still require safe integers. The acceptance compiler flags incompatible examples before execution.

## What-If and drift

`@evidence/fulfillment` consumes a model snapshot and rule primitives without a live editor or filesystem. Its execution ports include an explicit clock and capability providers. It owns dynamic drift detection; a static model comparison instead uses `diffDomainModels` in core.

A selected system step replays through that occurrence, inclusive. What-If can omit an issue step and show downstream effects. Hypotheses such as overdue non-delivery or a missing proof are read-only; recording a remedy needs a separate edit. Neither local operation contacts the backend.

A preview exercises the unsaved candidate and distinguishes new gaps from existing ones. Verify the saved revision with `workbench replay --flow <id>` and run HTTP acceptance separately. A save receipt proves neither.

See [FM schema](../language/fm-dsl.md), [native sensors](../agents/sensor-orchestration.md) and [CLI governance](../workflows/cli-governance.md).
