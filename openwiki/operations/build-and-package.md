---
type: operation
title: "Build, package and maintain Evidence"
description: "Workspace tooling, source resolution, architecture checks, desktop packaging and OpenWiki maintenance."
tags: [build, pnpm, nx, electron, ci, openwiki]
verified:
  - by: openwiki/0.10.1
    at: 2026-12-30T10:41:30.475Z
sources:
  - id: openwiki-source-5bc732f3864550fe80392fe6
    resource: repo://.github/workflows/desktop.yml
  - id: openwiki-source-6d4b4e707b8d60b6ccfa3425
    resource: repo://.github/workflows/openwiki-update.yml
  - id: openwiki-source-b9c537cd7841c97272e0ebfa
    resource: repo://apps/desktop/forge.config.mjs
  - id: openwiki-source-50653d85dd136bcea03c759a
    resource: repo://apps/desktop/README.md
  - id: openwiki-source-f4e3b3e2b2bd53ce892e3c64
    resource: repo://apps/docs/en/reference/cli.md
  - id: openwiki-source-aab3a2670b1310f179a1af83
    resource: repo://CONTRIBUTING.en.md
  - id: openwiki-source-18fab4844d8695b257bd644b
    resource: repo://docs/workspace-layout.md
  - id: openwiki-source-0c1cc5dc86ad401eb9678504
    resource: repo://ENVIRONMENT.md
  - id: openwiki-source-36b616eafb8331e3eddb8d31
    resource: repo://libs/evidence-model-core/src/purity.spec.ts
  - id: openwiki-source-5b54a58d1b51cd490b0e7162
    resource: repo://package.json
generated: { by: "pi", at: "2026-12-30T10:41:30.475Z" }
---

# Build, package and maintain Evidence

Use Node 22 with the root-pinned pnpm 12.16.1 and Nx 24.2.1. Run `pnpm install` with optional dependencies enabled: `@oasdiff/oasdiff` supplies the native comparator. No Go or Docker setup is required. Playwright API acceptance does not need browser binaries.

## Dependencies and checks

Runnable projects live in `apps/`; libraries live in `libs/`. Package manager settings belong in `pnpm-workspace.yaml`. Declare runtime dependencies where they are imported and use `workspace:*` for local packages.

Set `@evidence/source` in TypeScript, bundlers and test runners. Otherwise a local import can resolve to an outdated `dist` build. Use package names in imports but Nx project names for targets.

Nx and ESLint enforce layer, platform and scope direction, including the browser-safe boundaries of Node projects. Check actual dependencies with `pnpm graph`, synchronize TypeScript references with `pnpm exec nx sync` and regenerate changed JSON Schema contracts with `pnpm schemas:generate`.

The Vite resolver in `libs/evidence-model-core/src/purity.spec.ts` additionally rejects Node built-ins in the universal model library.

## Desktop packaging

`nx build desktop` bundles main, preload and renderer through Forge. Forge uses ASAR and ships the staged CLI host as an extra resource. The packaged host is verified before distribution. Electron supervises the CLI over stdio and passes model configuration over a private channel.

Desktop and CLI tags advance independently. A shared-engine change requires publishing the CLI first. Public desktop releases verify the paired package version, checksums and host identity; installing a terminal CLI cannot change the embedded host.

Desktop checks compare terminal and stdio behavior, interrupted writes, read-only questions and handoff. For performance sampling use separate idle runs of `fresh`, `same`, `alternate` and `delivered` to distinguish new workspaces, reopening, switching and publication.

## OpenWiki maintenance

Run `openwiki code --update --print` or dispatch **OpenWiki Update** manually. The schedule is paused. The workflow fetches full history and installs OpenWiki 0.9.0. It removes transient run state before creating a PR; a failed run can still contain completed pages, so check the final outcome rather than assuming the PR means completion. Do not edit generated pages by hand.

See [workspace architecture](../architecture/overview.md), [verification](../testing/verification-strategy.md) and [CLI governance](../workflows/cli-governance.md).
