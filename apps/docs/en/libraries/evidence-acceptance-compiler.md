---
title: evidence-acceptance-compiler
description: Browser-safe compilation of acceptance flows, hypermedia navigation, network coverage, and route negative cases.
docType: library
nxProjects:
  - evidence-acceptance-compiler
nxTargets:
  - evidence-acceptance-compiler:build
  - evidence-acceptance-compiler:test
  - evidence-acceptance-compiler:typecheck
  - evidence-acceptance-compiler:lint
covers:
  - libs/evidence-acceptance-compiler/src/index.ts
  - libs/evidence-acceptance-compiler/src/projectSuite.ts
  - libs/evidence-acceptance-compiler/src/negativeDefenses.ts
  - libs/evidence-acceptance-compiler/src/purity.spec.ts
---

# `evidence-acceptance-compiler`

Use `@evidence/acceptance-compiler` to compile a validated model in memory. The root entry is browser-safe: it does not touch files, start processes, or run HTTP tests. Nx tags it `layer:projection` and `surface:browser-safe` (with `platform:node` because it depends on the browser-safe `evidence-api/delivery` entry of a Node-tagged package).

- `compileAcceptancePlan` compiles a tool-neutral in-memory plan from the validated model and effective policy. `serializeAcceptancePlan(plan)` produces the compact publication. `validateAcceptancePlan(raw)` validates and resolves references. `consumeAcceptancePlan` accepts the publication or an already resolved plan.
- Use `resolveFlow` and `iterateSteps` for complete sequences including prefixes, and `iterateObligations` to select checks by flow or occurrence. `resolveObligation` looks up a check by ID and `summarizeCoverage` summarizes coverage. See the [reader examples](./evidence-acceptance).
- `negativeDefensesOf` and `routeNegativeCasesOf` power route-level checks in the desktop; `byNegativeStatus` and `groupRouteNegativeCases` summarize them for display.
- `acceptanceTiers` and `negativeDerivationRules` define the canonical tier and rule order. `expandPath` and `domainSeedResourceId` keep compilation and execution aligned.

Use [`evidence-acceptance`](/en/libraries/evidence-acceptance) for HTTP execution and Bruno assets. `src/purity.spec.ts` checks the compiler’s browser bundle for Node built-ins.

```sh
pnpm nx run-many -t lint,typecheck,test -p evidence-acceptance-compiler
```
