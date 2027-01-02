---
title: Draft and revise a story from source material
description: Start a story from source material, distinguish manual corrections from AI editing, preview EML and verify alternatives.
docType: how-to
nxProjects:
  - evidence-agent
  - evidence-runtime
  - desktop
covers:
  - apps/desktop/src/renderer/screens/editor/EditorAiComposer.tsx
  - apps/desktop/src/renderer/screens/editor/ModelingConversation.tsx
  - libs/evidence-runtime/src/modeling/workbench.ts
---

# Draft and revise a story from source material

Start with an experience, a discrepancy, a question, or some source material. When online with [AI configured](./ai-and-mcp), **先讨论** starts a read-only discussion; **整理成业务故事** requests a first draft without requiring a questionnaire. A question alone cannot edit the model. When offline, unconfigured or unable to read configuration, **带入工作台** opens the text without sending it, even after reconnecting. `Cmd/Ctrl+Enter` follows the primary action and is inactive while settings load.

When the workspace has no stories, the story area shows the selected quote, its source and one question. Keep, answer, or defer a clue without creating contracts or rules. Quotes and answer history stay on this device and are not exported with the model or contracts. After saving a temporary project, continue in the saved workspace. The first story opens only after a confirmed commit. If the outcome is unknown, check the same operation before trying another.

Use **导出本机讨论备份** in the project menu to back up local discussions. Keep the full archive if you roll back: the legacy history in the archive does not include new clues. The archive can contain business quotes, so handle it like the original material.

Choose an example below the input, or open **更多示例** (More examples) and click **填入原文** to fill the input without sending or creating a project. Use **筛选** to filter by fulfillment pattern. Where available, **用模板新建** creates a project from a template and **查看案例** opens a web page.

For a blank model or service blueprint, choose **新建项目** at the top and select a template. Use **打开本地项目** for an existing `.evidence/` workspace.

When the text matches a local pattern, expand the summary below the input to review the reasons and open questions. Check actual terms and records for amounts, deadlines, roles and acceptance results.

The dashboard and each project keep separate unsent text on this computer, outside the model. Reopening restores the text without sending it. Saving a temporary draft as a local project moves the text to that project. Windows on the same project share the text. If edits conflict, compare the two versions before keeping or replacing your input. Clearing or sending removes that local copy. If synchronization fails, copy the text before closing the window.

Import one file at a time (up to 20 MB). The combined text, including paragraph breaks, must fit within 65,536 characters after trimming leading and trailing whitespace. Oversized text stays editable. Keep a separate copy and send one step at a time.

The companion graph shows the same complete model while you read. Selecting a story, step, or field changes what the graph emphasizes, not what it contains. You can browse existing objects even if there are no stories. Panning or zooming pauses automatic follow; resuming it moves the camera only if the target is offscreen. Click the background to clear local highlights without leaving the story. Use the expand and restore buttons in the graph header to get more space and return to your previous camera.

## Review decisions in the story

Follow an item in **收件箱 → 待确认** (Inbox → Pending review) to the relevant step. Select **确认业务口径** to confirm the current choice, or adopt an alternative on the card. To ask about the impact first, select **继续讨论**. Asking “Would monthly billing affect equipment returns?” doesn't change the model. To apply a correction, enter “We return the equipment first and bill at month end” and select **按此修订**.

Check the affected steps, rules and decision after the save. If the revision fails, the assumption stays pending. If you switch targets or the model changes, locate the item again. To revisit a decision, locate it in the review history and select **重新审阅**.

### Correct text or inputs on a step {#comment-on-individual-steps-then-revise-together}

Select the step in **故事导航** and choose **这里不对**. For reused text or inputs, choose **仅修改当前实例** (this instance only) or **修改来源定义** (source definition). Rules and field labels are shared. Choose **预览变更**, check the values and affected stories, tick **允许本次修改模型，不改变 AI 权限** and select **确认修改并保存**. Permission covers this manual save only. If the model changes, locate the step, preview and confirm again. To preserve the original example, [compare variants or add a branch](./story-and-whatif) instead.

### Question a field or supplement dispute evidence

- Select a field, check **查看依据** for its sources, and ask about its calculation in **先讨论** or **仅讨论** without editing the field. For a dispute, check the original records first. A person must decide a pending dispute.
- Review the proof chain on the dispute card. When evidence is missing, select **报告缺口** (Report Gap), then **补充凭证** (Supplement Evidence). You can add a lead in **事实或凭证来源（选填）** (Fact or Evidence Source, Optional), then select **授权 AI 补证** (Authorize AI to Supplement). Verifiable new evidence updates that dispute and returns it to pending review, without rewriting the source records or confirming the dispute. If no new proof is available, the gap remains. Check the chain again. Select **确认举证** (Confirm Evidence) when complete, or **重新审阅** (Reopen Review) to revisit an already confirmed dispute.

### Handle open business questions

The inbox and **接下来可以核对** (Next to check) share one recommendation. Use **定位依据** (Locate evidence) or **向 AI 核对** (Check with AI) to check the same occurrence. Review an existing dispute under **待确认** (Pending review) instead of opening a second discussion. Ordinary discussion and AI follow-ups stay out of the inbox unless you choose **保留为业务线索** (Keep as a business clue). If you don't know yet, say so. You can stop the discussion without providing another record.

Under **收件箱 → 待讨论** (Inbox → Business questions), choose **回答** (Answer). A suggested reply only fills the text box. Use **记录回答** (Record answer), **查看回答** (View answer) or **稍后讨论** (Defer). Record what is unknown, undecided, disputed or specific to this occurrence without changing the model or clearing a delivery blocker. Recheck if the evidence changes; recorded answers remain available when the original target is gone.

When a change is needed, write the confirmed approach in the same question and choose **按此修订** (Revise). You can check with AI first and return via **返回审阅记录** (Back to review records), without switching to the story's edit entry point. The answer is saved locally before the scoped edit request. Protected edits still require approval, and a save does not mean the original issue passed recheck.

A clue linked to a first draft is checked against the evidence in that story. Renaming the story does not reopen it. Older answers without a recorded evidence basis stay in the history and need to be checked once against the current evidence. An existing dispute for the same occurrence and field replaces the ordinary source question in the inbox; other exceptions and preflight checks remain separate.

## Choose a task and its permissions

Business view defaults to **先讨论** (read-only). Choose **生成第一版故事** to send the first story request or **提出修改** to propose changes to an existing story. Switching lenses (`Shift+D`) keeps your reading position and selected field without granting edit permission. Narration has no corresponding operation. Without AI you can still review assumptions, confirm evidence or report gaps manually.

If opening fails, copy the details, reopen the project or return home. Use **重试同步** to retry a failed sync. An explicitly rejected request can be retrieved without overwriting other input. If startup or write status is unknown, check the task and saved model before sending anything again.

1. Choose a story from **故事导航** and read it by scene. On an operation card, choose **查看依据** to inspect the resources, evidence and model verification through this step. Asking a question does not edit the story or replace **验证流程**.
2. Enter a question or supply facts in **业务场景**, then select **发送** (Send). For example, from a course-access confirmation, ask “Which receipt proves the platform received payment? How long after that was access granted?” The reply shows up to two cited sources. Select **全部来源** (All Sources) to inspect the other fields that were read. Follow a source to verify the amount, time and original record, then select **返回原选区** (Return to Original Selection). Do not assume a missing field means zero or no activity.
3. Follow progress while the assistant works, then read the answer and receipts. Expand **查看建模过程** or **查看核对过程** to review earlier corrections, fields and rules. Switch to engineering view for tool names, outcomes and timings. Numbers in the answer refer to the sources below. Copy takes only the answer text, not the history or the unverified **回答草稿** (draft). Stopping the task or losing the connection clears the draft without undoing saved changes.
4. When asked for facts, select an option, edit the reply and press **发送**. If the input already contains text, choose **保留原文** (Keep) or **替换原文** (Replace). Selecting an option never submits or approves a change. Changing the story, step or permission starts a new task on send; earlier messages are read-only. **新对话** resets the conversation but keeps unsubmitted EML. Return to the original story and step in this window and reopen **EML 工作稿** to resume. Preview again; earlier approvals do not carry over.
5. In **查看建模过程**, distinguish proposed edits from confirmed saves. Select **查看差异** to compare values. Check the affected stories and operations on the receipt. Queries are operations; missing counts do not imply zero changes. If the answer cuts off or verification fails, do not resubmit changes that already have a save receipt.

For example, a column lists for CNY 39 and Lin pays CNY 39 in a rehearsal. The first amount is the modeled price; the second is a simulated payment. Check the pricing basis for the former. Only a real payment record can establish that Lin actually paid. A due date on a simulated bill doesn't establish the platform's payment policy either.

You can start with a story that ends before a purchase. Browsing a public catalog is a domain query. Taking two days to decide is narration. Neither requires a request for proposals, a quote or an expiry date. Continue the same story when the reader subscribes. Saving narration does not verify an API.

In EML, start with `Story`. Use `Narrate` for the original account and `Create`, `Read`, `Update` or `Delete` for operations. Use `Call` to reuse another story. To continue, locate it with `FindStory`. Reuse an ID to refine narration or a call, use `ChangeStep` for an existing operation, and assign new IDs to additional steps. See `eml/scenes` in `read_guide` for signatures and examples.

When writing EML, you can name a receipt field with `paidAmount: {type: MoneyType("CNY"), label: "Amount paid"}`. The source shows **Amount paid**, while rehearsal values still use `paidAmount`.

## Move from discussion to editing

1. Say what should change: “Enterprise customers pay at month end. Add that exception to this story.” If the conversation offers a suggestion, choose **按这条修改故事**, check the original wording, story, step and revision, then choose **确认修改**. If you only want to explore what would happen, keep discussing it instead. Ordinary drafts, rules, pending assumptions, pending disputes and explicit local sample edits are saved together at the end of the turn without individual approval. Review the saved story and correct what doesn't match your business. Simulated examples are not historical evidence; verify original records before entering actual signers, payments or timestamps.
2. To write EML directly, use `Shift+D` to enter engineering view and switch to **编辑模型**, then pick **EML 工作稿** from the bottom **工具** menu. Choose **预检工作稿** and review the diff, impact and gaps. If a preview fails, expand **局部修正原工作稿** and make an exact replacement. **修正并重新预检** previews without writing. Review the revised diff before choosing **提交变更** or **申请提交**. If a submission failed instead, **修正并申请提交** requests another write. Preview, diagnostics and pending approval do not mean the model was saved.

   If a draft uses `Represent` without evidence of the authority to act, requesting a commit first shows the three parties and the applicable context. Choose **确认经办授权事实** (Confirm Authority to Act) only if the source supports it. Otherwise choose **否认授权并放弃修改** (Deny Authority and Discard Change). Confirming the fact does not save anything; separately approve the change. A new submission after rejection needs a fresh confirmation.

3. A deletion, a bulk overwrite or a change to confirmed terms or their supporting evidence pauses the task and shows a proposal. Check the old and new values, impacted objects and what needs rechecking, then select **批准本次修改** (Approve This Change) or **拒绝本次修改** (Reject This Change). Confirming a fact in chat does not approve a write. If the revision has changed, reread instead of accepting the stale proposal. The assistant can record pending assumptions and disputes, but only a person can decide them in the review inbox.
4. A successful preview or approval alone does not mean the change was saved. Check the receipt for that operation. When the committed revision is still current and its checkpoint is available, use **撤销本次修改** (Undo This Change).

If the save outcome is unknown, use **查证原操作** (Verify Original Operation) instead of resubmitting. After a revision change, **取回原请求** only restores the text to the composer. Review the current selection and request before sending. For an interrupted read, **重新查询** retries the query when the original scope is still available.

**验证流程** checks the current story in the model. **交付 · 模型检查通过** means the current revision passed model checks. Even when every step has an HTTP binding, check how many steps actually compiled. To assess a target service, inspect assertions run against that service, not results from the built-in stub.

## Compare a second example before abstracting

On the relevant card, open **还有其他情况 → 比较故事变体**. Choose a related variant or another story. Compare outcomes, responsible parties, proof of completion and the first difference. Comparison is read-only. If there is no second example, decide whether the sample, sequence or terms need to change.

- **Different sample**: Mark hypothetical inputs with `provenance: "simulation"`. A new quantity or billing period does not change the agreed pricing or settlement terms. To register an independent comparison in EML, write the second `Story` and use `Variation(FindStory("Original story title"), secondStory, {})`. The second example does not depend on or fork from the original.
- **Different channel**: If only negotiations change, describe inquiry and quotation separately. If two receipts can prove the same fulfillment, check that the recipient accepts the new one, review the impact and get business approval.
- **Different response**: Choose **补充分支** and describe the condition and who acts. Model a third party separately only if it has its own agreement, responsibilities and evidence. Reference the actual handoff. Verify both stories after saving.

To verify a result, not just demonstrate it, [record the independent expectation before running the comparison](./story-and-whatif#record-an-expectation-before-running-the-second-example). Keep an example held out until it is explicitly used for revision and becomes a regression case.

## Check replay, hypotheses and delivery separately

- Choose **验证流程** for the whole story. **查看依据** on an operation shows verification only through that occurrence. Check the execution range and first gap. Narration alone cannot pass.
- Under **还有其他情况**, choose **凭证缺失** to temporarily omit receipts, for example to compare settlement with only one platform payment. To keep the receipt and explore a delay, choose **超时与违约** and select an available hypothesis. Simulations do not change records, settlement or the story. Run them again after the model changes.
- Use `Shift+D` to inspect rules, field sources and negative cases for the selected step. Use `Cmd/Ctrl+E` to open the Delivery Center. Static checks, formal story replay and HTTP acceptance are [three independent gates](../concepts/three-gates). A save receipt confirms only that the model was written; strict contract verification still checks pending assumptions. A replay pass confirms only that the example ran on the model. Verify your deployed service with [HTTP acceptance against that target](./ci-gates), not with a built-in stub or simulation result.

The header (**待核实假设**) counts pending assumptions with a destination. **待确认** also includes unresolved disputes. **待讨论** excludes deferred and answered questions. Delivery preflight covers the whole project. Warnings do not block delivery. Use **查看并确认业务口径** even when no step is linked, then **返回交付并重新检查** to get a fresh result. Prefilling a single or bulk repair request neither sends it nor modifies the model.

**重新检查** only reruns diagnostics. When generation fails, resolve the reported problem and choose **重新生成交付产物** on the same saved revision with no pending conflicts. Wait for **交付产物已更新** before reviewing the output.

Check each chain request's target, caller and prerequisites. **运行筛选结果** runs the visible negative cases, each with its own prerequisites. After changing callers, **上次回执** identifies the previous caller. A failed prerequisite is not an assertion against the selected operation. If the result is unknown, check the service for side effects before reconnecting. Do not blindly rerun a batch.

Bring one brief at a time from the [ingestion playground](https://github.com/evidence-modeling/example-ingestion-playground). Older examples can show different menus and commands; use the modeling task workflow on this page instead of copying their tool calls. For the terminal equivalent, see [Modeling Workbench](../reference/cli#modeling-workbench).
