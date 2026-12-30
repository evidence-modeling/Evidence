---
type: guide
title: "Evidence quickstart and task map"
description: "Install Evidence, verify a tutorial workspace, and find guides to modeling, story review, OpenAPI and HTTP acceptance."
tags: [quickstart, evidence, cli, desktop, acceptance]
verified:
  - by: openwiki/0.10.1
    at: 2026-12-30T10:41:30.475Z
sources:
  - id: openwiki-source-f4e3b3e2b2bd53ce892e3c64
    resource: repo://apps/docs/en/reference/cli.md
  - id: openwiki-source-18fab4844d8695b257bd644b
    resource: repo://docs/workspace-layout.md
  - id: openwiki-source-0c1cc5dc86ad401eb9678504
    resource: repo://ENVIRONMENT.md
  - id: openwiki-source-4e1998b79639c789b2cdeef3
    resource: repo://README.en.md
generated: { by: "pi", at: "2026-12-30T10:41:30.475Z" }
---

# Evidence quickstart and task map

Evidence starts with an FM business model rather than an ORM or HTTP framework. Use Node 22 and the pinned pnpm workspace, then install dependencies and build the CLI or start the desktop.

## Set up and try a working example

Start with `examples/commodity-rfp` or create a project from the built-in procurement template. Run `evidence check`, list business and system stories, render a story, export deliverables and inspect the Delivery Center. For a published model, download the example repository and follow its pinned CLI instructions.

Paste business material on the dashboard. **整理成业务故事** sends it to configured AI; **带入工作台** keeps it unsent until an explicit task. The built-in Pi can use a provider or local OpenAI-compatible endpoint. Cursor and Claude Desktop register through the editor MCP menu and must be registered again after restart.

Use `evidence story simulate` with the exact occurrence reference from the story report. Open `GET /` in a published contract to discover actions. Then run `evidence export --verify` and `evidence test --target "$TEST_URL"` against a real service.

## Pick the right form of evidence

Static checks report model validity and scope. Story replay and What-If are local model evidence and do not send HTTP. Delivery export produces the contract and acceptance plan. HTTP acceptance tests a deployed target. A saved receipt, successful replay and passing HTTP acceptance are separate results.

Start at `.evidence/INDEX.md` for the published contract, topology, interaction map and acceptance plan. Use `evidence inspect-plan --summary` for counts or `--flow` to inspect ordered prerequisites and obligations without sending requests. Review examples and capabilities before implementing a service.

## Find a topic

Use the generated source wiki for architecture and implementation boundaries. For end-to-end business examples, use the bilingual handbook and independent example repositories; source and tests remain authoritative.

Generated navigation links point to the architecture, modeling, desktop, agent, delivery and verification pages in this wiki.

|
