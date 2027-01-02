---
title: 'Module 2: Model Building, CEL Derivation & Static Gates'
description: 'Architecture of the layer:domain engines: DomainGraph, unified operators and ModelSession transactions, native CEL evaluation, and FmCheckReport gates.'
docType: architecture
nxProjects:
  - evidence-model-core
  - evidence-fulfillment
  - evidence-model-session
  - evidence-language
  - evidence-compiler
  - evidence-runtime
  - evidence-cel
  - evidence-canvas-interaction
nxTargets:
  - evidence-model-core:test
  - evidence-fulfillment:test
  - evidence-model-session:test
  - evidence-language:test
  - evidence-compiler:test
  - evidence-runtime:test
  - evidence-cel:test
  - cli:build
covers:
  - libs/evidence-model-core/src/index.ts
  - libs/evidence-fulfillment/src/index.ts
  - libs/evidence-model-session/src/index.ts
  - libs/evidence-language/src/index.ts
  - libs/evidence-compiler/src/index.ts
  - libs/evidence-cel/src/index.ts
---

# Module 2: Model Building, CEL Derivation & Static Gates

<script setup>
import { withBase } from 'vitepress'
</script>

This module sits in `layer:domain` (`platform:universal`), implementing the in-memory graph, controlled mutations, native CEL parsing and evaluation, offline story replay and projection, and static consistency/scope gates.

The three engines below share `layer:domain` and `platform:universal`. Dependency direction is **session → fulfillment → core**; session also reads core directly. Each package has a Vite bundle test that rejects Node built-ins.

- [`evidence-model-core`](/en/libraries/evidence-model-core): Read-only graph, static gates, diagnostics, and story projection.
- [`evidence-fulfillment`](/en/libraries/evidence-fulfillment): Canonical route addressing, scenario replay, What-If evaluation, and dynamic story drift.
- [`evidence-model-session`](/en/libraries/evidence-model-session): Typed operators, patch transactions, selection, and undo/redo.

---

## 1. Input & Output Contract

| Boundary       | Details                                                                                                                                                                       |
| :------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Inputs**     | `DomainModelDocument`, typed operator commands or RFC 6902 patches, explicit business clock `asOf`, and `scopeRefs`.                                                          |
| **Outputs**    | Memoized `DomainGraph`, forward/reverse `ModelTransaction` patches, native CEL ASTs and `bigint`-preserving values, DOM-free swimlane geometry, and `FmCheckReport`.          |
| **Invariants** | All writes preserve a single undo/redo history across UI and MCP channels; evaluation is deterministic in memory with **zero HTTP calls and zero implicit wall-clock reads**. |

---

## 2. Shared Transactions for Desktop Edits and External Tools

<div class="ev-diagram-card">
  <img :src="withBase('/diagrams/c4/static/en/flow-desktop-mcp-write.png')" alt="Desktop writes and read-only external MCP" loading="lazy" />
  <div class="ev-diagram-caption"><a :href="withBase('/diagrams/c4/en/index.html#/view/flow-desktop-mcp-write/')" target="_self">Explore desktop writes and external MCP reads in LikeC4</a></div>
  <div class="ev-diagram-caption">The owning runtime verifies and saves manual or compiled edits. The authorized desktop bridge is read-only. Independent MCP stdio can acquire its own write lease with `--edit`.</div>
</div>

1. **Source material and confirmation**
   - The modeling agent drafts stories from contracts or blueprints, grouping prose, operations and calls to other stories into scenes. It asks the user for missing facts and records pending assumptions separately from confirmed facts. Guides convey methods, not write or approval authority.
2. **Read-only graph and guarded mutators**
   - Core's `createDomainGraph` indexes entities, fulfillment definitions (`FulfillmentDefinition`), and relationships; private mutators in `evidence-model-session` run against Immer drafts with business guards (rejecting self-references, dangling derivation target removals, or invalid `plays_role` directions).
3. **Unified Operators & `ModelSession` (`evidence-model-session`)**
   - The renderer sends typed edit requests. Pi and independently authorized write clients submit bounded EML through the modeling protocol. The CLI runtime checks revisions and uses `createModelSession` to apply operators and maintain undo/redo history.
   - Each window selects objects locally and renders a read-only projection of the confirmed revision.

### EML compilation and execution boundary

Evidence Modeling Language (EML) describes one edit, not a second model source file. `@evidence/language` parses text into an AST with source ranges or returns diagnostics. It does not depend on the domain model. `@evidence/compiler` resolves references against a read-only snapshot and uses `@evidence/model-core` and `@evidence/schema` to produce an ordered change plan. Compilation errors return diagnostics without editing the model. Both libraries carry `type:lib`, `layer:domain`, `platform:universal`, and `scope:model`.

`@evidence/model-core/change-plan` defines the plan types. `dispatch` plans manual commands. EML and direct callers can build plans through `@evidence/model-core/planning`. `ModelSession` checks the baseline and permissions, executes the whole plan on an isolated draft, maintains derived stories and review state, then validates the final model. A failed step never commits a partial change. The session does not depend on the compiler.

In EML, `Story` starts a story. `Narrate`, `Create`, `Read`, `Update`, `Delete` and `Call` populate the scenes. The target of `Create` determines whether it creates a resource or an evidence record. Execution projections retain each occurrence. Edit the source for shared changes and use `overrides` for one call. See [modeling tools](../reference/mcp-tools).

The desktop editor can adopt manual changes before its queue saves them asynchronously. Workbench previews never write to disk. On submission the host checks actual impact and approvals, saves under the writer lease and verifies the outcome before adopting the candidate. Pi calls the runtime port directly, and `@evidence/mcp/modeling` exposes the same contract externally. External tools cannot grant themselves permissions or approve proposals.

---

## 3. Native CEL & Transient Example Oracle (`evidence-cel`)

- **Scoped AST Analysis (`analyzeCelExpression`)**: Parses expressions with `@marcbachmann/cel-js`, excluding built-ins and macro loop locals for attribute lineage and Inspector diagnostics.
- Stories, rule inputs and outputs, and HTTP requests and responses require safe JSON integers for `int`, `uint`, and `money.minorUnits` (−9,007,199,254,740,991 to 9,007,199,254,740,991). `uint` cannot be negative. Replace `"42"` with `42`. Store identifiers outside this range in string fields rather than converting them to numbers.
- `date` is a real calendar date, such as `"2024-02-29"`. A `timestamp` must include seconds and a time zone, as in `"2026-01-15T12:30:00+08:00"`. Fractional seconds and lowercase `t` and `z` are valid. CEL still returns timestamps in UTC at whole-second precision.
- `duration` uses CEL text such as `"1h30m"` or `"1ns"`. Rehearsal preserves nanosecond precision. Stories, rules and HTTP fields all reject `"1 day"` and `"PT1H"`.
- **Transient Oracle (`evaluateRuleOnExample`)**: Requires an explicit RFC 3339 `asOf` timestamp and cloned typed inputs—acting as a **compile-time expectation oracle, never a backend simulator**.

---

## 4. Static Gates (`FmCheckReport`) & Story Simulation

`buildFmCheckReport` explicitly separates static consistency from scoped delivery completeness:

- `consistent`: `true` when zero static syntax, reference, or traceability errors exist and `currentDigest()` did not change mid-check.
- `complete`: `null` when no `--scope` is given (never claims completeness implicitly); `true` only when `selectScope` verifies every attribute source, `timeRole`, primary request, and confirmation pair within the selected context.
- `testExampleCount` & `humanConfirmation`: Explicitly counts declared story steps (not executed tests) and sets `"not-asserted-by-machine"`.
- **Stories & What-If**: Core resolves static timelines with `resolveStoryTraces` for `evidence-canvas-interaction` to lay out and highlight. `evidence-fulfillment` evaluates deterministic breach hypotheses with `evaluateWhatIfTrigger`, without network I/O.
- **Projection & Context**: `evidence-model-core` exports `projectModelStories` and `projectStoryFacts` to turn traces into scenes and document cards shared by the CLI and desktop. `evidence-fulfillment`'s `buildWhatIfFocusContext` assembles the context for the selected fulfillment request. These functions neither call the agent nor generate narration; `evidence-agent` retains the prompt guidance for writing narration.

---

## 5. Minimal Verification

```sh
pnpm nx run-many -t test -p evidence-model-core,evidence-fulfillment,evidence-model-session
pnpm nx run-many -t test -p evidence-language,evidence-compiler
pnpm nx test evidence-cel

pnpm nx build cli
pnpm evidence check --workspace ./my-workspace --json
pnpm evidence story list --workspace ./my-workspace --json
pnpm evidence story verify --workspace ./my-workspace
```

> Related: [The Three Independent Gates](/en/concepts/three-gates) · [Server-Side CEL & Capabilities](/en/how-to/cel-derivation)
