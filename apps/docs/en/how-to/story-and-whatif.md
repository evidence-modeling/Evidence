---
title: Review Stories & Run What-If Breach Simulations
description: Check each sentence of a business story against its sources, inspect operations in domain and fulfillment system stories, and distinguish replay, What-If and HTTP acceptance.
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

In [Xiqiao Classroom](../concepts/domain-storytelling-and-fm), Lin previews a column, decides to buy, pays and opens a full article. The business question is “Can Lin actually read it?” Engineers also need to know which operation granted access, which receipt confirmed it and whose permissions the service checked when it returned the article.

## Review a business story sentence by sentence

1. Open the project containing `.evidence/`. **业务视角** (business view) lists only business stories. Read the scenes in order, select a sentence and choose **查看依据** (Show sources).
2. For “The platform granted Lin access,” follow the numbered sources back to the specific request, grant or confirmation. Only operations referenced by the selected step are sources, not every document in the scene. The entitlement identifies who can read which column. The receipt records what the platform confirmed. The receipt alone cannot prove that Lin can retrieve the full article.
3. “Lin thought it over for two days” can be plain narration, with no document or operation. A preview preceding a purchase does not make it a prerequisite.
4. If a sentence is wrong, describe what happened there. Reviewing the wording does not approve a change, settle assumptions or run a replay. [Check the scope and authorization](./ingestion-and-progressive-modeling) before writing.

## Trace a scene to system operations

Select a step or field and press `Shift+D` for **工程视角** (engineering view). Inspect its system story, field sources and API in place. Choose **查看契约** (View contract) or **查看此步验收** (View acceptance for this step) to inspect that occurrence. Close delivery and press `Shift+D` to return. If the project only has system stories, choose **在工程视角查看操作** (View operations in engineering view). Press `Cmd/Ctrl+I` to inspect upstream sources in the graph.

Use **待讨论** in the inbox to review overdue or incomplete requests and remedies. Recording an answer or asking for a read-only review does not edit the model. Choose **按此修订** to propose a change, check its scope and complete any required approval. Recheck after saving and handle remaining exceptions separately. An empty inbox does not mean delivery checks passed.

| Story              | What to check                                                                                                                                                                                   |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Business           | Each scene is narration or one instance of a system story. Check inputs and outputs by scene instance and step, especially when a story is reused.                                              |
| Domain system      | Check the operations actually used: `create`, `read`, `list`, `update`, `replace` or `delete`. Preview and full access can share `GET /articles/{articleId}` while having different conditions. |
| Fulfillment system | Issue evidence with `issue` or query it with `read` or `list`. Issue a new record for a correction rather than changing history.                                                                |

Check the object, role, HTTP method and path bound to each step, including the conditions for allowing and denying access. Queries belong to their respective systems. A resource alone does not expose a route. Neither a receipt number nor a client-supplied reader ID replaces server-side authorization. See [operation activation and instance isolation](../concepts/model-to-api-binding).

### Author a cross-contract fulfillment example

- Set a fulfillment system story's `contextRef` to its contract or pre-contract context. Start this fulfillment segment with its first cross-role document. Declare existing domain resources in `fixtures` and use `pathParameters` to reference their IDs. In an `issue` step, set `actorRef` to the acting role and `evidenceRef` to its document or local `role.evidence` slot. Give `activity` a concise verb. Ground narration in `values` and `basedOn`; avoid wording such as “the first reader” on reusable steps.
- Use `prerequisites` for completed work and give repeated instances distinct aliases, such as `sub1#paid-1`. In-contract exceptions start at `forkedFrom`; cross-contract recovery uses a separate fulfillment system story that references upstream evidence.
- Name the replay entry point in the business story's `assembly.rootStoryRef`. Bind instances that need provider changes or overrides in `assembly.prerequisiteBindings`. For example, `targetRef: "sub2"` selects the second reader; `instanceOverrides.label` names the reader and `timeShift: "+P2D"` moves the subscription and delegated debit two days later. Key `steps` by provider step ID to override `asOf` or input `values`. Keep effective times consistent with evidence dependencies and fork boundaries. The acceptance compiler recomputes CEL-derived fields for the replay.
- For in-flight delegation, put a local `role.evidence` slot in the caller and declare the provider's evidence in `inputs`. In `assembly.roleBindings`, bind each slot to `providerStoryId`, `returnStepId`, and `inputBindings`. The returned record must play the slot's role via `plays_role`. To switch channels, set `targetRef` and `providerStoryId` in `assembly.prerequisiteBindings`.
- The current acceptance layer still derives HTTP rejections. Declare CEL eligibility or numeric boundary cases in the relevant rule's `counterexamples`. See the [DSL reference](../reference/dsl-schema) for the full source fields.

### Trace a read back to delivery

Open the [video VIP example](https://github.com/evidence-modeling/example-video-vip-membership) repository root in the matching desktop app. Choose **购买并开通 VIP，到期拒绝播放**. Read the business story, then press `Shift+D` and select **到期时拒绝播放**.

- **操作依据** shows the actor input, role, video, membership and business time. Follow a `scene#step` link to the exact occurrence. Playing a role does not establish an active subscription.
- Trace the membership write to its request, calculator outputs and receipt. `uses` selects facts; `basedOn` identifies the request being fulfilled. Activation completes the promise. Playback needs no new receipt. In the engineering companion graph, hover over or select an object to inspect players, references, capability dependencies and delivery links in its schema preview.
- **预期拒绝 403** is an expectation. Choose **工具 → 回放当前选区** and expand **读取核验** to see observed reads. A denial can pass a negative example. A list reports only the returned count. `primary` is a simulation slot, not a verified identity.
- Compare **续费后关闭代扣仍能播放**: replay stops before playback without a host simulation grant. To check the allowed example, follow the example repository instructions and run `node scripts/simulate.mjs story --workspace . --flow renew-membership`. The grant covers only that workspace, story, actor, video and entitlement snapshot. It grants no live access.

## Replay a saved example

Select a business story or standalone system story and choose **回放当前选区** (Replay selection). Selecting a system step replays through that occurrence, including the step itself. Choose **回放全流程** (Replay whole flow) to check later steps too. Return to the original scene and step from the result to check coverage and gaps. A narration-only story has no executable steps and cannot count as a pass.

To ask “What if this receipt were missing?”, use **假设推演** (What-If) to omit an `issue` step within the selection. Steps that require the receipt may stop; later steps that do not depend on it may still run. The simulation neither edits the model nor revokes real evidence.

::: info Offline CLI inspection
Use `evidence story --format json` for business stories and `evidence story --system --format json` for system stories and their operation bindings. Copy `replay.steps[].ref` from the selected story rather than using a display number. See [CLI replay and simulation examples](../reference/cli#story).
:::

## Run What-If Breach Simulations

“What if delivery took place 26 hours late?” is a different question. Keep the delivery receipt and simulate the delay. Open **如果违约或超时** on a fulfillment request and choose a hypothesis supported by the modeled conditions. The example below uses the unloading request from [Freight Dispatch](../guide/examples).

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

## Review acceptance by story

1. Press `Cmd/Ctrl+E` and open **Bruno 黑盒验收** in the Delivery Center. Select a business, domain or fulfillment story and review positive and negative cases separately. For reused system stories, identify the occurrence by business story ID, scene ID and step ID. Narrative scenes send no HTTP requests.
2. Check the method, path, roles and request fields against the published OpenAPI. For full access, check both that Lin can read the article and that another reader cannot use Lin’s entitlement. Review [contract removals](../reference/cli#queries-and-removal-review) before removing the last source of a query.
3. Run `evidence export`, then `evidence test --target "$TEST_URL"` against an authorized test deployment with isolated data. Inspect which cases ran and the responses they received. Generated cases, local replay and stub responses cannot substitute for [acceptance against the target](./ci-gates#http-acceptance).

## Compare late payments and late deliveries

The earlier footage shows the evidence and business rules. For current task controls, see the [Canvas AI Conversation](./ingestion-and-progressive-modeling).

<DemoFilm scene="story-whatif" title="What if payment confirmation arrives late?">
  The third-party payment window closes 24 hours after billing. A late confirmation interrupts steps 3, 8, 9 and 10, including the request for access. Restore the normal flow to check the original receipt. This offline replay leaves the prepaid plan’s HTTP 409 case untested.
</DemoFilm>

<span id="walkthrough-·-simulating-late-delivery-from-unloading"></span>

<DemoFilm scene="freight" title="Why does a 26-hour delay reduce freight from ¥850 to ¥800?">
  After the shipper signs, the delivery receipt triggers two daily deductions of ¥25. Both the payment and the invoice are ¥800. The scoped HTTP check targets the local settlement service, with doubles for waybills and matching. It covers signed deliveries only.
</DemoFilm>
