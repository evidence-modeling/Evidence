---
type: testing
title: "Verification boundaries and focused tests"
description: "Which Evidence test layer proves schema, editing, delivery, HTTP, desktop and architecture behavior and which dependencies each test needs."
tags: [testing, vitest, nx, api, desktop, contracts]
verified:
  - by: openwiki/0.10.1
    at: 2026-12-30T10:41:30.475Z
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
