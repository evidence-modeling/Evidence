---
title: Review Stories & Run What-If Breach Simulations
description: Author narrated domain stories with business clocks, inspect cross-contract plays_role collaboration on the canvas, and evaluate What-If breach hypotheses.
docType: how-to
nxProjects:
  - evidence-model-core
  - evidence-fulfillment
nxTargets:
  - evidence-model-core:test
  - evidence-fulfillment:test
covers:
  - libs/evidence-model-core/src/trace/storyResolver.ts
  - libs/evidence-fulfillment/src/whatIf/whatIfTriggers.ts
---

# Review Stories & Run What-If Breach Simulations

<script setup>
import DemoFilm from '../../.vitepress/theme/DemoFilm.vue'
</script>

Stories turn a static model into a step-by-step timeline. The workbench walkthrough covers existing fulfillment replays, cross-contract `plays_role` collaborations, and **What-If breach simulations**. Phase two changes the [story source files](../reference/workspace-layout), not the workbench. “Journey” below refers to the existing replay view, not a separate model source directory.

## Story Authoring Rules Under FM

- Set a fulfillment system story's `contextRef` to its contract or pre-contract context. Start this fulfillment segment with its first cross-role document. Declare existing domain resources in `fixtures` and use `pathParameters` to reference their IDs. In an `issue` step, set `actorRef` to the acting role and `evidenceRef` to its document or local `role.evidence` slot. Give `activity` a concise verb. Ground narration in `values` and `basedOn`; avoid wording such as “the first reader” on reusable steps.
- Use `prerequisites` for completed work and give repeated instances distinct aliases, such as `sub1#paid-1`. In-contract exceptions start at `forkedFrom`; cross-contract recovery uses a separate fulfillment system story that references upstream evidence.
- Name the replay entry point in the business story's `assembly.rootStoryRef`. Bind instances that need provider changes or overrides in `assembly.prerequisiteBindings`. For example, `targetRef: "sub2"` selects the second reader; `instanceOverrides.label` names the reader and `timeShift: "+P2D"` moves the subscription and delegated debit two days later. Key `steps` by provider step ID to override `asOf` or input `values`. Keep effective times consistent with evidence dependencies and fork boundaries. The acceptance compiler recomputes CEL-derived fields for the replay.
- For in-flight delegation, put a local `role.evidence` slot in the caller and declare the provider's evidence in `inputs`. In `assembly.roleBindings`, bind each slot to `providerStoryId`, `returnStepId`, and `inputBindings`. The returned record must play the slot's role via `plays_role`. To switch channels, set `targetRef` and `providerStoryId` in `assembly.prerequisiteBindings`.
- The current acceptance layer still derives HTTP rejections. Declare CEL eligibility or numeric boundary cases in the relevant rule's `counterexamples`. See the [DSL reference](../reference/dsl-schema) for the full source fields.

## Review a story or journey

Download or clone the relevant model from the [example index](../guide/examples). Open the folder containing `.evidence/`.

1. Open a workspace such as `column-subscription` and select a story or journey in **业务故事**. Read the narrative or choose **从头讲一遍** to go through it sentence by sentence.
2. Select a sentence. Choose **这里不对** to correct it, **还有其他情况** to describe an exception or **查看依据** to check the supporting record. Confirming the wording does not approve changes or resolve every assumption.
3. Open **详细过程** to inspect the steps by act. Aliases distinguish repeated instances. Select a step to see its document and computed or carried-over fields. Use `Cmd/Ctrl+I` to inspect prerequisites or cross-contract delegation in the companion graph.

::: info Offline CLI Inspection
From the freight workspace root, run `evidence story --flow late-settlement` with the installed CLI (supporting `--format markdown|json|text` and `--export` to refresh `.evidence/stories/story.*`).
:::

## Run What-If Breach Simulations

Open `freight-dispatch` and select step 8 (**Unloading Request**) in `on-time-settlement`.

In **详细过程**, expand **What if this step breaches the agreement or times out?** at the bottom of the step. The choices come from the fulfillment conditions in the current model.

| Hypothesis                      | Modeled Condition                                                 |
| ------------------------------- | ----------------------------------------------------------------- |
| **Overdue Non-Delivery**        | Deadline passed with no matching confirmation receipt issued.     |
| **Late Confirmation**           | Confirmation occurred after the allowed time window.              |
| **Quantity / Amount Shortfall** | Delivered count or paid amount fell below the required threshold. |
| **Failed Outcome**              | Recorded result failed the completion predicate.                  |
| **Missing Supporting Evidence** | Required reference evidence was missing or unlinked.              |

1. **Spot Frozen Downstream Steps**: Selecting **Late Confirmation** highlights which downstream steps lose their causal basis and freeze.
2. **View modeled remedies**: Click **View Branch** on a recorded remedy to jump straight into `late-settlement` — comparing 8 hours early (`85,000` invoice, `0` penalty) against 26 hours late (`5,000` deducted across two 24-hour intervals, `80,000` invoice).
3. **Record an agreed remedy separately**: Select the relevant request and describe the agreed change below the story. Confirm only after checking its scope. Specify who takes over, which receipt confirms the new obligation and which downstream steps stop. Check the actual draft and any high-impact proposal in the conversation. After a confirmed save, replay the new branch; the hypothesis itself is still read-only.
4. **Return to Normal Flow**: Click the active hypothesis again or click **Resume Normal Flow**.

### Three Guardrails for What-If Breach Discovery

- **Retry, cancellation, or manual handoff ≠ compensation**: Use a separate editing task to model a remedy branch only when an actual new compensating obligation is agreed. If no confirmation record is known, add only the request and breach edge. Undecided options like "retry or stop auto-renewal" remain open clarification items.
- **Separate overdue non-delivery from late confirmation**: `missing_confirmation` (`on_deadline`) establishes only that no confirmation arrived by the deadline—never invent penalty totals without actual late confirmation data; `late_confirmation` (`on_emit`) computes deductions from the actual confirmation timestamp and values.
- **Never fabricate CEL for unmodeled business calendars**: When terms specify "three business days" without a modeled calendar or start event, retain the business condition for clarification instead of converting it to `72h`.

### Bridge to Delivery Center: Flow-by-Flow API Review

Press `Cmd/Ctrl+E` to open the **Delivery Center** and jump from the story browser into **Flow Review** to inspect how each story step maps to its OpenAPI route, stripped derived inputs, and `403` / `409` / `422` / `502` / `503` acceptance examples.

Choose a GET in the existing read-story view to review its readers. Removing a reader adds a 403 case and saves the query as `authored`; keep at least one reader. Open the Bruno preview to inspect prerequisites. The gap list shows uncovered operations on active entities. Query sources are saved as domain or fulfillment system stories, and [query synchronization](../reference/cli#read-scenarios-and-removal-review) preserves `authored` queries. Check the published contract and acceptance results to determine whether a GET is available and behaves as expected.

## Compare late payments and late deliveries

The earlier footage shows the evidence and business rules. For current task controls, see the [Canvas AI Conversation](./ingestion-and-progressive-modeling).

<DemoFilm scene="story-whatif" title="What if payment confirmation arrives late?">
  The third-party payment window closes 24 hours after billing. A late confirmation interrupts steps 3, 8, 9 and 10, including the request for access. Restore the normal flow to check the original receipt. This offline replay leaves the prepaid plan’s HTTP 409 case untested.
</DemoFilm>

<span id="walkthrough-·-simulating-late-delivery-from-unloading"></span>

<DemoFilm scene="freight" title="Why does a 26-hour delay reduce freight from ¥850 to ¥800?">
  After the shipper signs, the delivery receipt triggers two daily deductions of ¥25. Both the payment and the invoice are ¥800. The scoped HTTP check targets the local settlement service, with doubles for waybills and matching. It covers signed deliveries only.
</DemoFilm>
