---
type: workflow
title: "Story review, model health and delivery surfaces"
description: "Where the desktop shows model objects, diagnostics, business stories and delivery review, and what those actions change or leave read-only."
tags: [desktop, workspace, ledger, story, delivery]
verified:
  - by: openwiki/0.10.1
    at: 2026-12-30T10:41:30.475Z
sources:
  - id: openwiki-source-50653d85dd136bcea03c759a
    resource: repo://apps/desktop/README.md
  - id: openwiki-source-18fab4844d8695b257bd644b
    resource: repo://docs/workspace-layout.md
generated: { by: "pi", at: "2026-12-30T10:41:30.475Z" }
---

# Story review, model health and delivery surfaces

Start in the business view with the story timeline. **查看依据** on a sentence shows the supporting domain resources and fulfillment records. Narration alone needs no operation, and reading it neither replays the story nor approves a change. Shift+D switches to engineering view without losing the reading position.

Cmd/Ctrl+B toggles navigation and Cmd/Ctrl+I the companion graph. They have independent widths. The graph becomes an overlay below 1180 px and navigation below 920 px. Opening chain debugging below 1360 px closes navigation until reopened. Double-click a divider or press Home to reset it.

## Trace a result or challenge a decision

Select a receipt to see the example and calculation inputs. Follow its supporting evidence to an earlier step. The whole-story graph highlights the current step without changing range. Pan or zoom to pause automatic following; locating changes from the latest turn does not resume it.

Confirming wording is local. An assumption requires its own decision; asking a question does not change it. A successful correction saves the decision with the model changes. The inbox includes disputes, while the pending count covers assumptions with destinations. Project preflight also includes decisions without a step. Recheck after resolving them.

Replay through a selected occurrence or run the full saved flow. What-If can omit evidence to expose downstream dependencies. Neither sends HTTP. A saved business counterexample records the expected result for regression against a later revision.

## Diagnose delivery

Inspect the step contract for exposure, roles, sources, locks and CEL rules. A diagnostic badge leads to its step or the project preflight. Cmd/Ctrl+E opens delivery, where publication status is distinct from static coverage, rehearsal, stub responses and backend receipts.

Before running a chain, check target, identity and prerequisites. Filtered execution runs only visible negative cases, each with separate prerequisites. A prerequisite failure stops the run and is not a rejection by the selected operation. If a result is unknown, check side effects before retrying.

A publication failure can be retried for the same saved revision once the output problem is fixed. Resolve conflicts first and wait for updated status. A scheduled retry is not success.

See [canvas and inspector](./canvas-and-inspector.md), [renderer state](./renderer-state.md), [patch review](./ingestion-and-patch-review.md), and [delivery routing](../contracts/delivery-routes-and-diff.md).
