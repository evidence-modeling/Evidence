---
title: Review Stories & Run What-If Breach Simulations
description: Verify a story in the model, trace a step, correct mistakes, simulate alternatives and test a running service separately.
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

## Check a story step by step {#review-a-business-story-sentence-by-sentence}

1. Open a project containing `.evidence/`. Choose a story in **故事导航** (Story navigation), select an operation card and open **查看依据** (Show sources). Alongside the object and sources, check the model result from the beginning through this occurrence, inclusive.
2. For “The platform granted Lin access,” follow the numbered sources back to the specific request, grant or confirmation. Only operations referenced by the selected step are sources, not every document in the scene. The entitlement identifies who can read which column. The receipt records what the platform confirmed. The receipt alone cannot prove that Lin can retrieve the full article.
3. “Lin thought it over for two days” can be plain narration, with no document or operation. A preview preceding a purchase does not make it a prerequisite.
4. Choose **这里不对** (Correct this) if a fact is wrong, or **还有其他情况** (Explore alternatives) if the original is valid but another outcome is possible. You can also correct narration or add a branch there, but narration has no operation to verify.

## Trace a scene to its operations {#trace-a-scene-to-system-operations}

Select an operation or field and press `Shift+D` for **工程视角** (engineering view). On the same card, inspect field sources, the API and access conditions. Choose **查看契约** (View contract) or open **查看此步验收** (View acceptance for this step) under **查看依据** to inspect that occurrence. Press `Shift+D` to return. Switching views does not grant AI edit access.

Use **待讨论** in the inbox to review overdue or incomplete requests and remedies. Recording an answer or asking for a read-only review does not edit the model. Choose **按此修订** to propose a change, check its scope and complete any required approval. Recheck after saving and handle remaining exceptions separately. An empty inbox does not mean delivery checks passed.

A scene can mix narration, operations and references to other stories. For each reuse of a payment sequence, check the reader, bill and receipt bound to that call. Use `create` for a new resource or evidence record and `read` for one item or a collection. Only eligible resources support `update` or `delete`. Preview and full access can share `GET /articles/{articleId}` while requiring different permissions.

Check the object, role, HTTP method and path bound to each step, including the conditions for allowing and denying access. Queries belong to their respective systems. A resource alone does not expose a route. Neither a receipt number nor a client-supplied reader ID replaces server-side authorization. See [operation activation and instance isolation](../concepts/model-to-api-binding).

### Author a cross-contract fulfillment example

- Identify the contract or pre-contract context with `contextRef`. Start the fulfillment segment with its first cross-role record. Declare existing resources in `fixtures` and use `pathParameters` for their IDs where needed. To create evidence, use `operation: { action: "create" }`, with `actorRef` for the acting role and `objectRef` for the object. Base `activity` on `values` and `basedOn`; avoid terms like “the first payment” in reusable steps.
- Use `prerequisites` for completed work and give repeated instances distinct aliases, such as `sub1#paid-1`. In-contract exceptions start at `forkedFrom`; cross-contract recovery uses a separate story that references upstream evidence.
- Name the replay entry point for prerequisite composition in `composition.rootStoryRef`. Bind instances that need provider changes or overrides in `composition.prerequisiteBindings`. For example, `targetRef: "sub2"` selects the second reader; `instanceOverrides.label` names the reader and `timeShift: "+P2D"` moves the subscription and delegated debit two days later. Key `steps` by provider step ID to override `asOf` or input `values`. Keep effective times consistent with evidence dependencies and fork boundaries. The acceptance compiler recomputes CEL-derived fields for the replay.
- For in-flight delegation, put a local `role.evidence` slot in the caller and declare the provider's evidence in `inputs`. In `composition.roleBindings`, bind each slot to `providerStoryId`, `returnStepId`, and `inputBindings`. The returned record must play the slot's role via `plays_role`. To switch channels, set `targetRef` and `providerStoryId` in `composition.prerequisiteBindings`.
- Anchor business counterexamples in the relevant rule’s `counterexamples` to a passing story step. Change only a submittable input, such as returning one item instead of two. Check that the same rule rejects it. Do not supply derived values or hard-code a failure status. Acceptance derives protocol checks such as submitting a forbidden field. See the [DSL reference](../reference/dsl-schema).

### Trace a read back to delivery

In a [working copy](../guide/examples#open-an-example) of the [video VIP example](https://github.com/evidence-modeling/example-video-vip-membership), choose **购买并开通 VIP，到期拒绝播放** in **故事导航**. Press `Shift+D` and select **到期时拒绝播放**.

- Open **查看依据** and check the actor, role, video, membership and business time. Follow the source to the exact occurrence. Playing a role does not establish an active membership.
- Trace the membership write to its request, calculator outputs and receipt. `uses` selects facts; `basedOn` identifies the request being fulfilled. Activation completes the promise. Playback needs no new receipt. In the engineering companion graph, hover over or select an object to inspect players, references, capability dependencies and delivery links in its schema preview.
- **预期拒绝 403** is an expectation. Inspect the simulation through this step. An observed denial that matches the expectation can pass, but it does not prove a running service refused the request. `primary` is a simulation slot, not a verified identity.
- Compare **续费后关闭代扣仍能播放**: replay stops before playback without a host simulation grant. To check the allowed example, return to the original revision, use its pinned tools and run `node scripts/simulate.mjs story --workspace . --flow renew-membership`. The grant covers only that workspace, story, actor, video and entitlement snapshot. It grants no live access.

## Verify a flow and correct a sample {#replay-a-saved-example}

Choose **验证流程** (Verify flow) beside the story title. Check for passed, failed, incomplete or narration-only status. Compare the number of executed steps with the total and follow linked gaps back to their steps. Passing through one step under **查看依据** says nothing about later steps. Narration alone cannot pass. Supply missing sample inputs, or restore synchronization if disconnected or in conflict.

**Manual corrections do not need AI.** Choose **这里不对**, then the text, editable input, field label or CEL rule. For a referenced step, choose **仅修改当前实例** (this instance only) or **修改来源定义** (source definition) when prompted. Use **预览变更** to compare values and affected stories. Labels and rules apply to all references; editing a definition preserves explicit instance overrides. Check **允许本次修改模型，不改变 AI 权限** (allow this edit without changing AI permissions), then select **确认修改并保存**. Review verification on the saved revision and check other affected stories separately. If the model changes, reselect the step and preview again.

**AI corrections require separate permission.** **先讨论** and **仅讨论** are read-only. Choose **提出修改** or, in engineering view, **编辑模型** before sending the step and intended change. If offered a suggestion, select **按这条修改故事**, check its wording, scope and revision, then choose **确认修改**. Protected edits require separate approval. Check the save receipt. [Review permissions and changes](./ingestion-and-progressive-modeling)

### Trace a payment to its price

For a payment of ¥199, open **查看依据** on the confirmation and follow the actual bill to the order price and any quotation. Matching amounts do not link two records. A check compares the amount received with the amount due. A reference reuses an upstream value. A calculation can combine inputs such as this period’s payments and an agreed royalty rate.

To open the record behind an amount, choose **追溯依据**, then **查看原单据** or **查看模拟单据**. As in **业务追溯**, choose **返回原单据** to return to the original occurrence, field, and reading position. The amount trace also restores the evidence view and focus.

::: info Offline CLI inspection
Use `evidence story list` to find an ID and `evidence story show <id> --format json` to inspect that story. Copy `replay.steps[].ref`, not a display number. Use `evidence story verify <id>` for a pass/fail exit status. For supported requests, `evidence story simulate <id> --step <ref>` lists hypotheses; add `--trigger <id>` to run one. None of these commands contacts a service. See [CLI examples](../reference/cli#story).
:::

## Explore alternatives, compare and branch {#run-what-if-breach-simulations}

Select a card and open **还有其他情况** (Explore alternatives). The first three options are read-only: they neither change the model nor revoke real evidence.

1. **凭证缺失** (Missing evidence): Select eligible records up to this point and choose **推演凭证缺失**. Check whether the simulation omitted the selected records and which steps lost their basis. Unrelated later steps may still run. A missing dependency alone is not a breach verdict.
2. **超时与违约** (Timeout and breach): Choose a fulfillment request and a supported condition, such as a missing or late confirmation, a shortfall, a failed outcome or missing proof. Check whether the simulation covers only this call. Distinguish rule rejection, a breach and an incomplete decision. Review interrupted steps and use **查看分支** for a modeled remedy. In [Freight Dispatch](../guide/examples), delivery eight hours early earns ¥850. A 26-hour delay costs ¥25 for each of two started 24-hour periods, bringing the invoice to ¥800.
3. **比较故事变体** (Compare variants): Select a related variant or another story. Compare steps, results and gaps. Identify the changed inputs before deciding whether the terms differ. Two runs of one example are not two agreements.
4. **补充分支** (Add a branch): Enter the condition, who acts and what they do. Optionally select an eligible continuation story. Choose **预览分支**, review the branch, check **允许本次修改模型，不改变 AI 权限**, then select **确认添加分支**. This saves a separate simulated story without editing the original. Narration alone adds no executable rule or acceptance case. Once there are operations, verify both stories separately.

### Three Guardrails for What-If Breach Discovery

- **Retry, cancellation, or manual handoff ≠ compensation**: Use a separate editing task to model a remedy branch only when an actual new compensating obligation is agreed. If no confirmation record is known, add only the request and breach edge. Undecided options like "retry or stop auto-renewal" remain open clarification items.
- **Separate overdue non-delivery from late confirmation**: `missing_confirmation` (`on_deadline`) establishes only that no confirmation arrived by the deadline—never invent penalty totals without actual late confirmation data; `late_confirmation` (`on_write`) computes deductions from the actual confirmation timestamp and values.
- **Never fabricate CEL for unmodeled business calendars**: When terms specify "three business days" without a modeled calendar or start event, retain the business condition for clarification instead of converting it to `72h`.

### Record an expectation before running the second example

In **双例同屏对照**, open **核对预期与回归**. Select the exact step occurrence and result field for the primary or comparison story. Record the expected value from a person or source, then identify the inputs, business object and owner, applicable period, currency, unit, trigger, and evidence of completion. Equal amounts do not identify the same transaction. You can run without an independent expectation, but the result is marked as not checked against one.

Keep an example held out if it must remain independent of model changes. To use it in a revision, explicitly convert it to a regression case, then use the regular preview and approval flow. Saved regression cases replay on subsequent saved revisions. If policy changes, add a new expectation with its own conditions instead of replacing the old one. Local records can be exported and are not passed to the modeling task.

Under **共享来源的调用**, check replay observations by occurrence, including ordinary story references. Use **定位调用** to open the exact step in the calling story. An observation without its own expectation is not a pass against the original case’s expectation.

Use **试一个假设** to change a saved input, time, or evidence assumption where supported. Results are simulations; an unchanged output applies only to the tested change, not all real-world cases.

## Review acceptance by story

1. Open Delivery Center (`Cmd/Ctrl+E`) to review positive and negative cases by story, or choose **查看依据** and then **查看此步验收** on an operation card in engineering view. When a sequence is reused, check inputs and expectations by story ID and the exact step reference for that occurrence. Narration sends no HTTP requests.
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
