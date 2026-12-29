---
title: Contributing & Extending Evidence
description: Add Nx libraries, extend bounded modeling views and verify modeling protocol changes.
docType: how-to
nxProjects:
  - evidence-schema
  - evidence-mcp
  - evidence-evals
nxTargets:
  - evidence-schema:lint
  - evidence-mcp:test
  - evidence-evals:test
covers:
  - libs/evidence-protocol/src/modeling.ts
  - libs/evidence-mcp/src/modeling.ts
  - libs/evidence-evals/src/modelingWorkbench/index.ts
  - eslint.config.mjs
---

# Contributing & Extending Evidence

This guide walks through adding new Nx packages, extending the MCP tool surface, and adding workbench evaluation cases to Evidence. For local setup and commit conventions, pair this with [`CONTRIBUTING.en.md`](https://github.com/evidence-modeling/Evidence/blob/main/CONTRIBUTING.en.md) and [`docs/workspace-layout.md`](https://github.com/evidence-modeling/Evidence/blob/main/docs/workspace-layout.md).

## 1. Adding a New Nx Library

All shared libraries live under `libs/` (or `libs/desktop/` for desktop-specific modules); `apps/` only holds runnable entry points (`cli`, `desktop`, `docs`).

### 1.1 Scaffolding and `package.json` Contracts

After generating a TypeScript or React library with Nx, verify all four workspace invariants:

1. **Four-Dimensional Boundary Tags (`nx.tags`)**: [`eslint.config.mjs`](https://github.com/evidence-modeling/Evidence/blob/main/eslint.config.mjs) enforces one-way dependencies across four tag axes:
   - `type:*`: `type:lib` (libraries cannot import `type:app`).
   - `layer:*`: inward-to-outward rings `schema` → `domain` → `io` → `projection` → `orchestration` (or desktop `contract` / `service` / `ui` / `feature`).
   - `platform:*`: `universal` (zero `node:*` or DOM imports) | `node` | `browser` (cannot import `electron`, `@modelcontextprotocol/sdk`, or Pi SDK).
   - `scope:*`: `shared` / `model` / `api` / `acceptance` / `agent` / `mcp` / `desktop` / `evals` (production code cannot depend on `scope:evals`).
   - Add `surface:browser-safe` if a Node library exposes pure, browser-safe sub-entrypoints (such as `/delivery` or `/projection`).
2. **`@evidence/source` Export Condition**: keep `"@evidence/source": "./src/index.ts"` in `package.json` `exports["."]` so Vitest, Vite, and local tooling resolve TypeScript sources directly instead of stale `dist/` builds.
3. **Dependency Declarations (`workspace:*`)**: declare every runtime dependency in the `package.json` of the package that imports it (root `package.json` holds dev tooling only), and reference sibling packages via `"workspace:*"` (`@nx/dependency-checks` checks both missing and unused declarations).
4. **Sync TypeScript Project References**: Install dependencies, use Nx to update project references, and commit the resulting changes.

```sh
pnpm install
pnpm exec nx sync
```

> If you add or remove an Nx package or change cross-package dependencies, consult `pnpm exec nx graph` and update the affected `.c4` files and `i18n.zh-CN.json` under `docs/architecture/`.

## 2. Change the modeling contract

`modelingProtocol` from `@evidence/protocol/modeling` defines the six tools. Clients and hosts use the current request and response schemas directly. An internal model operator does not become an Agent tool. Extend the appropriate bounded view in `inspect` rather than adding a read tool per feature. Changes to editing go through the EML compiler and `execute`; keep domain rules in their existing libraries. The runtime binds model, principal and grant; the MCP adapter transports that port. Update request and response validation, generated schemas and both reference pages together. Test read scope, denial, stale revisions and durable receipts rather than exposing internal command schemas.

## 3. Verify modeling behavior

Exercise current tools and authorized roles against independently specified business expectations. Begin with protocol, runtime and transport cases. Add reproducible domain examples to the [workbench evaluations](https://github.com/evidence-modeling/Evidence/blob/main/libs/evidence-evals/README.md), not captured tool history. Local tests do not verify a hosted model, real gateway performance or HTTP acceptance at a target service. Treat observed answers and timing as evidence, not ground truth.

## 4. Checks Before Opening a Pull Request

```sh
# Lint (including package boundaries) and typecheck affected projects
pnpm exec nx affected -t lint,typecheck

# Check TypeScript project references
pnpm exec nx sync:check
```

- **Published contracts**: Run `pnpm schemas:generate`, review the generated JSON Schemas, and commit them. CI regenerates the schemas and checks for added, modified or deleted files.
- **Docs or diagrams**: Run `pnpm docs:build` to build the bilingual documentation, LikeC4 interactive sites, and static PNGs.

When a change affects a public example, regenerate and verify it in the example repository.

## Related Reading

- [Living C4: Maintaining Architecture Diagrams](/en/architecture/living-docs) — update the LikeC4 model and translations and build the bilingual diagrams.
- [Agent Harness & Engineering Guardrails](/en/architecture/agent-harness) — runtime constraints, evaluation boundaries and workspace imports.
- [MCP Tools & Write Boundaries](/en/reference/mcp-tools) — complete inventory of read-only and write MCP tools.
- [Trace Modeling Turns with OTLP & Langfuse](/en/how-to/observability) — configure tracing and interpret modeling metadata.
