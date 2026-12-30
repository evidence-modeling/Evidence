---
type: testing
title: "Verification boundaries and focused tests"
description: "Which Evidence test layer proves schema, editing, delivery, HTTP, desktop and architecture behavior and which dependencies each test needs."
tags: [testing, vitest, nx, api, desktop, contracts]
verified:
  - by: openwiki/0.10.1
    at: 2026-12-30T10:41:30.475Z
sources:
  - id: openwiki-source-15b0dea355ea52ec8c9f9c69
    resource: repo://.github/workflows/agent-evals.yml
  - id: openwiki-source-5bc732f3864550fe80392fe6
    resource: repo://.github/workflows/desktop.yml
  - id: openwiki-source-18fab4844d8695b257bd644b
    resource: repo://docs/workspace-layout.md
  - id: openwiki-source-0c1cc5dc86ad401eb9678504
    resource: repo://ENVIRONMENT.md
  - id: openwiki-source-0f199049c5caafde8a73c99a
    resource: repo://libs/evidence-acceptance-compiler/src/businessStoryCompiler.spec.ts
  - id: openwiki-source-69194dd44ae68eeebf2657cf
    resource: repo://libs/evidence-acceptance-compiler/src/projectSuite.spec.ts
  - id: openwiki-source-52494437c053eaa47b925161
    resource: repo://libs/evidence-acceptance-compiler/src/purity.spec.ts
  - id: openwiki-source-9c808e1ae49ca8ee06960519
    resource: repo://libs/evidence-acceptance/src/runner/executionBoundary.spec.ts
  - id: openwiki-source-308b551091d63e8e127045ab
    resource: repo://libs/evidence-acceptance/src/runner/httpRunner.spec.ts
  - id: openwiki-source-537266363714a65c38d0cac1
    resource: repo://libs/evidence-acceptance/src/runner/stubs/contractStubs.spec.ts
  - id: openwiki-source-36b616eafb8331e3eddb8d31
    resource: repo://libs/evidence-model-core/src/purity.spec.ts
  - id: openwiki-source-250952d342f4822e0dd1cf3a
    resource: repo://libs/evidence-model-core/src/validation/strictValidate.storySources.spec.ts
  - id: openwiki-source-d72e0b169ed5313d27b92071
    resource: repo://libs/evidence-model-core/tests/fixtures/README.md
  - id: openwiki-source-1070a18644bc7ea8989b3f70
    resource: repo://libs/evidence-model-io/src/adapters/diskAdapter.spec.ts
  - id: openwiki-source-38b79f3928be8b9a2cbb103d
    resource: repo://libs/evidence-model-session/src/session/changePlan.spec.ts
  - id: openwiki-source-5b416537f5003551df44da23
    resource: repo://libs/evidence-runtime/src/artifactPipelineService.spec.ts
  - id: openwiki-source-b58f839a189d87a7e1f37d39
    resource: repo://vitest.config.mts
generated: { by: "pi", at: "2026-12-30T10:41:30.475Z" }
---

# Verification boundaries and focused tests

Choose the smallest test that observes the changed behavior. The root Vitest configuration discovers project configs under `apps/` and `libs/`. Use the project configuration for a focused run so source resolution stays consistent.

```sh
pnpm exec vitest run --config libs/evidence-model-session/vitest.config.mts src/session/changePlan.spec.ts
```

## Model, session and storage

`strictValidate.storySources.spec.ts` checks all three authored story types, prevents forward scene bindings and checks domain parents, writers and conflicting scopes. Those checks do not execute HTTP.

`changePlan.spec.ts` distinguishes one undoable mixed-origin batch from a rejected prefix, a net no-op and a command with forged authority. Test user-visible document and history state after failure, not just a thrown error.

The disk adapter tests refuse a second write from an old revision and recover interrupted multi-file publication. Runtime pipeline tests check that the same saved revision produces API and acceptance artifacts, bad CEL preserves earlier products and a superseded plan cannot publish late.

## Compilation versus execution

`businessStoryCompiler.spec.ts` covers narrative-only selections, scene-specific bindings, missing fixtures and rejected mutations. `projectSuite.spec.ts` checks gap locations and prerequisite ordering. A correct plan is not proof that a service honors it.

`httpRunner.spec.ts` rejects invalid suite references before POST, discards runs that encounter a development mock and enforces stage barriers. Contract stub cases cover caller-scoped replay keys, private agreement snapshots and versioned aggregate writes. Runtime prepares inputs; the executor must not discover workspaces or credentials.

## Host and packaging boundaries

Desktop checks cover paired RPC, write interruption, read-only questions, stale rehearsal locations and CLI handoff. Offline workbench CI exercises the real modeling runtime without certifying a live gateway, performance or release approval.

The model-core and acceptance-compiler purity tests use Vite resolvers to reject Node built-ins. Keep these checks when moving logic between pure projections and Node adapters.

Reuse actual managed model trees and clone fixture input instead of mutating shared examples. The API testing entry provides shared fixture builders; acceptance can reuse them without importing private tests. Re-pin digest vectors only for an intentional canonicalization change, because path and content hashes are part of the saved evidence contract.

See [Evaluation campaigns](../testing/agent-evaluations.md), [Build and CI](../operations/build-and-package.md), [Target HTTP acceptance](../workflows/cli-governance.md).
