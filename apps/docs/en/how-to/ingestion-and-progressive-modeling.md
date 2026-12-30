---
title: Draft business and system stories from source material
description: Trace evidence, preview EML, decide on changes and rehearse stories in the desktop canvas AI conversation.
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

# Draft business and system stories from source material

Describe a transaction or import material on the dashboard. When online with [AI configured](./ai-and-mcp), **整理成业务故事** sends the text to AI and the workbench saves the first draft locally. When offline, unconfigured or unable to read configuration, **带入工作台** opens the text without sending it. You can configure AI or retry loading its settings. `Cmd/Ctrl+Enter` follows the displayed action and is inactive while settings load.

Use **填入示例原文** or **填入原文** to populate the input without sending. Under **业务模板**, **在浏览器中查看案例** opens a web page and **用模板新建项目** lets you name and save a local project. Use **打开本地项目** for an existing `.evidence/` workspace. Dashboard matches are suggestions only; check actual terms and records for amounts, deadlines, roles and acceptance results.

The dashboard and each project keep separate unsent text on this computer, outside the model. Reopening restores the text without sending it. Saving a temporary draft as a local project moves the text to that project. Windows on the same project share the text. If edits conflict, compare the two versions before keeping or replacing your input. Clearing or sending removes that local copy. If synchronization fails, copy the text before closing the window.

Import one file at a time (up to 20 MB). The combined text, including paragraph breaks, must fit within 65,536 characters after trimming leading and trailing whitespace. Oversized text stays editable. Keep a separate copy and send one step at a time.

## Review decisions in the story

Follow an item in **收件箱 → 待确认** (Inbox → Pending review) to the relevant step. Select **确认业务口径** to confirm the current choice, or adopt an alternative on the card. To ask about the impact first, select **继续讨论**. Asking “Would monthly billing affect equipment returns?” doesn't change the model. To apply a correction, enter “We return the equipment first and bill at month end” and select **按此修订**.

Check the affected steps, rules and decision after the save. If the revision fails, the assumption stays pending. If you switch targets or the model changes, locate the item again. To revisit a decision, locate it in the review history and select **重新审阅**.

### Comment on individual steps, then revise together

Select **添加修改意见** (Add Comment) on the relevant story step. Describe the correction and select **保存修改意见** (Save Comment). Review the batch in **故事工具 → 修改意见** (Story Tools → Comments), then select **生成 AI 修订草稿** (Prepare AI Revision Draft) and **发送** (Send) in the conversation. The batch uses the model revision, exact story and step, and original wording captured when you prepared it. Editing the message does not edit the original comments.

If the story, model revision or included comments change, generate a fresh draft from **修改意见**; the old one cannot be sent. A failed revision leaves the comments in the list. Only a confirmed save removes the submitted originals. If disconnected or unsure of the outcome, use **查证原操作** (Verify Original Operation) before resending.

### Question a field or supplement dispute evidence

- In **字段审阅** (Field Review), select a field. **询问此字段** (Ask About This Field) uses **仅发送问题** (Send Question Only) to check a source or calculation without changing the model. **发起争议质询** (Challenge This Field) opens the existing dispute on that field and story step, or starts an AI review immediately. The assistant can record a pending dispute using verifiable existing evidence, but does not change the field or decide the dispute.
- Review the proof chain on the dispute card. When evidence is missing, select **报告缺口** (Report Gap), then **补充凭证** (Supplement Evidence). You can add a lead in **事实或凭证来源（选填）** (Fact or Evidence Source, Optional), then select **授权 AI 补证** (Authorize AI to Supplement). Verifiable new evidence updates that dispute and returns it to pending review, without rewriting the source records or confirming the dispute. If no new proof is available, the gap remains. Check the chain again. Select **确认举证** (Confirm Evidence) when complete, or **重新审阅** (Reopen Review) to revisit an already confirmed dispute.

### Handle open business questions

Choose a question under **收件箱 → 待讨论** (Inbox → Business questions) in the navigator. Select **回答** (Answer), enter the business answer and select **记录回答** (Record Answer). Use **查看回答** (View Answer) to read it again. If you aren't ready, use **稍后讨论** (Defer) and return with **继续回答** (Resume). **向 AI 核对** (Check with AI) is read-only and stays on the same gap or object. Answers and deferrals are local to the workspace and apply only while the gap is unchanged. They don't change the model or evidence, approve a proposal or clear a model-check blocker.

## Choose a task and its permissions

Business view defaults to **先讨论** (read-only). Choose **生成第一版故事** to send the first story request or **提出修改** to propose changes to an existing story. Switching lenses (`Shift+D`) keeps your reading position and selected field without granting edit permission. Narration has no corresponding operation. Without AI you can still review assumptions, confirm evidence or report gaps manually.

If opening fails, copy the details, reopen the project or return home. Use **重试同步** to retry a failed sync. An explicitly rejected request can be retrieved without overwriting other input. If startup or write status is unknown, check the task and saved model before sending anything again.

1. In business view, read the business story by scene. Select a sentence and choose **查看依据** to check its domain resources and fulfillment evidence. Plain narration may have no corresponding operation. Asking a question below the story neither edits it nor runs a replay.
2. Enter a question or supply facts in **业务场景**, then select **发送** (Send). For example, from a course-access confirmation, ask “Which receipt proves the platform received payment? How long after that was access granted?” The reply shows up to two cited sources. Select **全部来源** (All Sources) to inspect the other fields that were read. Follow a source to verify the amount, time and original record, then select **返回原选区** (Return to Original Selection). Do not assume a missing field means zero or no activity.
3. Follow progress while the assistant works, then read the answer and receipts. Expand **查看建模过程** or **查看核对过程** to review earlier corrections, fields and rules. Switch to engineering view for tool names, outcomes and timings. Numbers in the answer refer to the sources below. Copy takes only the answer text, not the history or the unverified **回答草稿** (draft). Stopping the task or losing the connection clears the draft without undoing saved changes.
4. When asked for facts, select an option, edit the reply and press **发送**. If the input already contains text, choose **保留原文** (Keep) or **替换原文** (Replace). Selecting an option never submits or approves a change. Changing the story, step or permission starts a new task on send; earlier messages are read-only. **新对话** resets the conversation but keeps unsubmitted EML. Return to the original story and step in this window and reopen **EML 工作稿** to resume. Preview again; earlier approvals do not carry over.
5. In **查看建模过程**, distinguish proposed edits from confirmed saves. Select **查看差异** to compare values. When available, a save receipt counts changed business, domain and fulfillment stories and system operations. Queries count as operations; scenes reusing them do not count again. Missing counts do not imply zero changes. If the answer cuts off or replay fails, do not resubmit changes that already have a save receipt.

For example, a column lists for CNY 39 and Lin pays CNY 39 in a rehearsal. The first amount is the modeled price; the second is a simulated payment. Check the pricing basis for the former. Only a real payment record can establish that Lin actually paid. A due date on a simulated bill doesn't establish the platform's payment policy either.

You can start with a story that ends before a purchase. Browsing a public catalog is a domain query. Taking two days to decide is narration. Neither requires a request for proposals, a quote or an expiry date. Continue the same story when the reader subscribes. Saving narration does not verify an API.

In EML, organize the experience with `BusinessStory`. Use `Narrate` for the original account and `Scene` to reference a `DomainStory` or `FulfillmentStory`. To continue, use `FindBusinessStory` and reuse the scene ID to refine it or choose a new ID to append. See `eml/scenes` in `read_guide` for signatures and examples.

When writing EML, you can name a receipt field with `paidAmount: {type: MoneyType("CNY"), label: "Amount paid"}`. The source shows **Amount paid**, while rehearsal values still use `paidAmount`.

## Move from discussion to editing

1. Say what should change: “Enterprise customers pay at month end. Add that exception to this story.” Review the original wording, story and step before confirming the proposed edit. If you only want to explore what would happen, keep discussing it instead. Ordinary drafts, rules, pending assumptions, pending disputes and explicit local sample edits are saved together at the end of the turn without individual approval. Review the saved story and correct what doesn't match your business. Simulated examples are not historical evidence; verify original records before entering actual signers, payments or timestamps.
2. To write EML directly, use `Shift+D` to enter engineering view and switch to **编辑模型**, then pick **EML 工作稿** from the bottom **工具** menu. Choose **预检（未保存）** and review the diff, impact and gaps. If a preview fails, expand **局部修正原工作稿** and make an exact replacement. **修正并重新预检** previews without writing. Review the revised diff before choosing **提交变更** or **申请提交**. If a submission failed instead, **修正并申请提交** requests another write. Preview, diagnostics and pending approval do not mean the model was saved.

   If a draft uses `Represent` without evidence of the authority to act, requesting a commit first shows the three parties and the applicable context. Choose **确认经办授权事实** (Confirm Authority to Act) only if the source supports it. Otherwise choose **否认授权并放弃修改** (Deny Authority and Discard Change). Confirming the fact does not save anything; separately approve the change. A new submission after rejection needs a fresh confirmation.

3. A deletion, a bulk overwrite or a change to confirmed terms or their supporting evidence pauses the task and shows a proposal. Check the old and new values, impacted objects and what needs rechecking, then select **批准本次修改** (Approve This Change) or **拒绝本次修改** (Reject This Change). Confirming a fact in chat does not approve a write. If the revision has changed, reread instead of accepting the stale proposal. The assistant can record pending assumptions and disputes, but only a person can decide them in the review inbox.
4. A successful preview or approval alone does not mean the change was saved. Check the receipt for that operation. When the committed revision is still current and its checkpoint is available, use **撤销本次修改** (Undo This Change).

If the save outcome is unknown, use **查证原操作** (Verify Original Operation) instead of resubmitting. After a revision change, **取回原请求** only restores the text to the composer. Review the current selection and request before sending. For an interrupted read, **重新查询** retries the query when the original scope is still available.

**模型回放通过** means the flow ran successfully in the model. **交付 · 模型检查通过** means the current revision passed model checks. Even when every step has an HTTP binding, check how many steps actually compiled. To assess a target service, inspect assertions run against that service, not results from the built-in stub.

## Compare a second example before abstracting

In **故事工具 → 双例同屏对照** (Story Tools → Side-by-Side Comparison), choose a comparison story. Check **只看差异** (Show Differences Only) or filter by step classification, then follow the sources to verify roles, receipts and field values. Select **讨论差异** (Discuss Differences) to draft a read-only discussion of both examples. To ask about one step, select it under **聚焦步骤** (Focus Step), then select **讨论这一步** (Discuss This Step). Select **全部差异** (All Differences) to clear the focus. After sending, start with what each example achieves, who's responsible, what counts as completion and what actually differs. Ask a follow-up about any affected rules or other steps. The discussion doesn't change the model. If there is no suitable example, select **补写第二例** (Draft a Second Example), say what should vary and send the draft.

With the keyboard, use `Tab` to reach the controls and `Space` to toggle **只看差异**. Press `Enter` to open **聚焦步骤** or **起草方案** (Draft a Proposal), use the arrow keys to move, and press `Enter` to select. Press `Esc` to dismiss an open menu; with no menu open, press `Esc` or use the close button to exit the comparison.

The second example is a new story that can run on its own. It preserves the original without using it as a prerequisite or fork. In EML, author the new `FulfillmentStory` first, then register the comparison with `Variation(FindFulfillmentStory("Original story title"), secondStory, {})`. For hypothetical inputs, mark the story or step with `provenance: "simulation"`. A different sample quantity or billing period doesn't change the pricing or billing terms and doesn't prove what happened. If the parties actually changed their agreement, state the new term separately.

- If only the sample, condition or sequence differs, keep both examples without drafting a proposal.
- If the negotiation channel changes but signing and fulfillment stay the same, use **起草方案 → 拆分签约前的步骤** (Draft a Proposal → Separate Pre-Signing Steps) to describe steps such as inquiry and quotation separately. Use **起草方案 → 共用履约凭证** (Draft a Proposal → Share Fulfillment Evidence) to check whether different receipts can prove the same fulfillment. Even if the original confirmation still counts, verify that the existing recipient accepts the new evidence, check its impact, and obtain approval from an authorized business decision-maker.
- If a third party has a separate agreement with its own obligations and evidence, model it independently and compose the real handoff into the business story. Don't split a contract just to create a comparison.

Selecting a proposal option only puts an unsent task into the conversation. It neither changes the model nor grants approval. Review the draft before sending. Check the save receipt for ordinary changes; changes to confirmed decisions or other protected content still require the approval described above. Reopen the comparison and replay both stories after saving.

## Check replay, hypotheses and delivery separately

- Choose a business or standalone system story with a saved example and select **回放当前选区** (Replay selection). Selecting a system step replays through that specific occurrence, inclusive. Use **回放全流程** (Replay whole flow) to include later steps. Check the actual execution range and first gap. Narration alone has no executable steps.
- Choose **假设推演** (What-If) from the story actions, select which in-scope evidence issuance steps to omit temporarily in the conversation, and run the simulation. For example, keep only one platform receipt and compare the settlement. This does not change the original records, settlement or story. Rerun when the model revision changes.
- Use `Shift+D` to inspect rules, field sources and negative cases for the selected step. Use `Cmd/Ctrl+E` to open the Delivery Center. Static checks, formal story replay and HTTP acceptance are [three independent gates](../concepts/three-gates). A save receipt confirms only that the model was written; strict contract verification still checks pending assumptions. A replay pass confirms only that the example ran on the model. Verify your deployed service with [HTTP acceptance against that target](./ci-gates), not with a built-in stub or simulation result.

The header (**待核实假设**) counts pending assumptions with a destination. **待确认** also includes unresolved disputes. **待讨论** excludes deferred and answered questions. Delivery preflight covers the whole project. Warnings do not block delivery. Use **查看并确认业务口径** even when no step is linked, then **返回交付并重新检查** to get a fresh result. Prefilling a single or bulk repair request neither sends it nor modifies the model.

**重新检查** only reruns diagnostics. When generation fails, resolve the reported problem and choose **重新生成交付产物** on the same saved revision with no pending conflicts. Wait for **交付产物已更新** before reviewing the output.

Check each chain request's target, caller and prerequisites. **运行筛选结果** runs the visible negative cases, each with its own prerequisites. After changing callers, **上次回执** identifies the previous caller. A failed prerequisite is not an assertion against the selected operation. If the result is unknown, check the service for side effects before reconnecting. Do not blindly rerun a batch.

Bring one brief at a time from the [ingestion playground](https://github.com/evidence-modeling/example-ingestion-playground). Older examples can show different menus and commands; use the modeling task workflow on this page instead of copying their tool calls. For the terminal equivalent, see [Modeling Workbench](../reference/cli#modeling-workbench).
