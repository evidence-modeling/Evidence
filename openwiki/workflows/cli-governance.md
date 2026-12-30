---
type: workflow
title: "Evidence CLI and layered HTTP acceptance"
description: "From scoped FM checks and story projection to workspace export, compatibility, Playwright API suites, and generated CI gates."
tags: [cli, delivery, openapi, acceptance, bruno, ci]
verified:
  - by: openwiki/0.10.1
    at: 2026-12-30T10:41:30.475Z
sources:
  - id: openwiki-source-83b24dee0a9d9d60cd6e8fc3
    resource: repo://apps/cli/README.md
  - id: openwiki-source-f4e3b3e2b2bd53ce892e3c64
    resource: repo://apps/docs/en/reference/cli.md
  - id: openwiki-source-a965c9157c2ae7565de28ee8
    resource: repo://docs/api-projection.md
  - id: openwiki-source-18fab4844d8695b257bd644b
    resource: repo://docs/workspace-layout.md
  - id: openwiki-source-6d71eb468fb1263201f30ef6
    resource: repo://libs/evidence-acceptance/README.md
  - id: openwiki-source-4e1998b79639c789b2cdeef3
    resource: repo://README.en.md
generated: { by: "pi", at: "2026-12-30T10:41:30.475Z" }
---

# Evidence CLI and layered HTTP acceptance

Run `evidence` at a project root or pass `--workspace <dir>`. Use Node 22.22.2 or later and keep optional dependencies enabled for the native oasdiff binary. Playwright makes HTTP requests directly; no browser installation is needed.

## Check and inspect

`evidence check --scope <context-id>` checks responsibility closure; repeat the flag for multiple Contexts. `--strict` rejects pending assumptions across the entire project, not only the selected scope. Without strict mode they are warnings.

List business stories with `evidence story --format json` and system stories with `--system`. For simulation, copy the exact occurrence from `replay.steps[].ref`, not the display number or a reused step ID. Inspect system bindings for operation, method, path, role and scope. A create does not grant a collection read.

## Export and review

`evidence export` publishes both scopes by default. `--openapi` selects the self-contained release and story reports. `--tests` selects implementation tasks, interactions and the compact HTTP plan. `--verify` compares managed bytes without writing and fails for missing, changed or stale outputs.

Scalar (`--docs`) and Bruno (`--bruno`) are opt-in. `--all` selects both, not development targets. Repeat one-off choices when verifying or configure `delivery.docs` and `delivery.bruno` for desktop, watch and CI. The HTTP runner executes the plan, not Bruno scripts.

`evidence inspect-plan --flow <id>` expands shared prerequisites in execution order and derives the selected obligations. Repeat the flag, use `--summary` for counts, or read a standalone plan with `--input -`. Inspection neither sends requests nor writes files. Do not replace the compact publication with the expanded view.

`export --watch` follows workspace settings and the latest verified disk revision. For disappearing operations review `evidence diff --review-removals` before `export --confirm-removal <digest>`. An edit to either contract expires this approval.

## Exercise a service

Run `evidence test --target "$TEST_URL"` against a test service. Inputs are checked before execution. Even an empty or scoped selection may send a HEAD probe. A response marked `X-Evidence-Mock: 1` invalidates the target without replacing saved reports. `--allow-drift` relaxes response checks, not the input check.

Flows can run concurrently, but steps within a flow stay ordered. Select whole flows by filter, tag or tier; scope a Context and supply dependency URLs with `--stub-map`. Authentication profiles separate primary and foreign subjects. `--as-of` changes the outbound clock, not compiled expectations.

Choose `regression` or `dod` with `--gate`. A baseline selects by flow fingerprints; otherwise selection uses tags. Only DoD can allow qualifying pending flows. Execution errors and strict drift still fail. Permitted zero execution can exit successfully with `passed: false`.

## Interpret CI evidence

Managed workflows install the version recorded in `.evidence-cli-version`. `verify contract` applies strict checks and artifact verification, using native comparison with a valid baseline. `verify acceptance` needs an explicit target; `verify contract-fuzz` additionally needs a published contract and the specified Schemathesis executable.

Read `validation.data.conclusion`, `coverage.executed` and `disposition.allowContinue` together. Stage results under `.evidence/reports/` distinguish a pass from permitted continuation. JSON input identities identify which side, selection, model, configuration and plan were exercised.

See [API projection](../contracts/api-projection.md), [contract diff](../contracts/delivery-routes-and-diff.md), [build](../operations/build-and-package.md) and [testing](../testing/verification-strategy.md).
