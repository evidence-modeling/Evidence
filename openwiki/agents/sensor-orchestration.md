---
type: architecture
title: "Native sensors and delivery gates"
description: "How the Node sensor engine checks a shared model snapshot and how Evidence distinguishes authoring diagnostics from API hand-off readiness."
tags: [sensors, diagnostics, stage-gate, api, desktop]
verified:
  - by: openwiki/0.10.1
    at: 2026-12-30T10:41:30.475Z
sources:
  - id: openwiki-source-18fab4844d8695b257bd644b
    resource: repo://docs/workspace-layout.md
  - id: openwiki-source-af9657a39da75b817ec14cba
    resource: repo://libs/evidence-model-core/src/diagnostics/diagnosticIndex.spec.ts
  - id: openwiki-source-05bd80aa003f94bffd3e3ef4
    resource: repo://libs/evidence-model-core/src/diagnostics/diagnosticIndex.ts
  - id: openwiki-source-b0e375f7daff08ad608bc15f
    resource: repo://libs/evidence-model-core/src/diagnostics/sensorReport.ts
  - id: openwiki-source-0e0730a873e0b6629a3f8a8f
    resource: repo://libs/evidence-sensors/README.md
  - id: openwiki-source-e12423d7a58654d9825f39d4
    resource: repo://libs/evidence-sensors/src/native/modelSources.ts
  - id: openwiki-source-92171a4c3c39a01ff84ed700
    resource: repo://libs/evidence-sensors/src/native/nativeApiSensor.ts
  - id: openwiki-source-07556c0e011c467fe7093818
    resource: repo://libs/evidence-sensors/src/native/nativeNegativeCoverage.ts
  - id: openwiki-source-6158767bcaa9474b5a41084f
    resource: repo://libs/evidence-sensors/src/native/nativeSensors.ts
  - id: openwiki-source-8d446b81de4d3bc0c7a2533a
    resource: repo://libs/evidence-sensors/src/native/nativeStageGate.ts
  - id: openwiki-source-fd9aa9cab2d96467e6b67d40
    resource: repo://libs/evidence-sensors/src/sensorsEngine.spec.ts
  - id: openwiki-source-3acd4a9207221c1e731f00a5
    resource: repo://libs/evidence-sensors/src/sensorsEngine.ts
generated: { by: "pi", at: "2026-12-30T10:41:30.475Z" }
---

# Native sensors and delivery gates

`@evidence/sensors` runs Node checks independently of the agent. `@evidence/model-core` owns the shared findings, report aggregation and diagnostic indexes. These checks never write the model and do not replace HTTP acceptance or a business decision.

## Snapshot and findings

The native run loads one managed source tree or uses the supplied document. The FM check and key-data audit share traceability. Negative coverage, complexity and assumptions contribute findings to the same report.

An in-memory document has a stable digest for the run. An unresolved key-data provider yields a warning; the report emits at most 40 such findings but counts every unresolved item. With none owed it emits `KEY_DATA_RESOLVED`. Aggregation deduplicates by `issueId` (later value wins) and recounts severity. The diagnostic index uses explicit known targets or a context fallback and keeps the highest severity per target.

Rule and capability-operation gaps from negative coverage are informational. For non-template stories the first uncompiled step with its own gaps yields `STORY_ACCEPTANCE_FRONTIER`. Modeling and example gaps block; other categories warn.

The API audit records baseline differences as warnings and counts changes of level two or higher as breaking. With no issues it emits `API_ALIGNED`.

If API analysis fails, earlier findings survive alongside a blocking `SENSOR_UNAVAILABLE` issue and an unavailable API sensor marker.

## API stage gate

Zero blockers allows preview. Readiness additionally requires a passing gate, no outstanding key-data decisions and, when there is an API summary, no uncovered entities or breaking changes.

Empty scope fails. Each gate reruns the native checks and compares the supplied FM digest, if any, with the fresh result. Manifest scope uses the checked entry contexts.

The gate adds blockers and non-network warnings from the API audit and the story frontier to the FM reasons. Strict assumption enforcement also belongs to the runtime check and delivery-verification paths; do not infer their result from a canvas refresh.

The engine tests distinguish empty manifest scope, stale saved evidence and a draft refresh from release authorization.

See [FM checks and simulation](../model/checks-and-simulation.md), [key-data lineage](../language/key-data-and-provenance.md) and [CLI governance](../workflows/cli-governance.md).
