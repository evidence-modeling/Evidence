---
title: Draft stories and journeys from business material
description: Trace evidence, preview EML, decide on changes and rehearse stories in the desktop modeling workbench.
docType: how-to
nxProjects:
  - evidence-agent
  - evidence-runtime
  - desktop
covers:
  - apps/desktop/src/renderer/screens/editor/ModelingWorkbenchPanel.tsx
  - libs/evidence-runtime/src/modeling/workbench.ts
---

# Draft stories and journeys from business material

Create a blank project, use a business template, or open an existing `.evidence/` workspace. Dashboard patterns and material matching are suggestions only; check actual terms and records for amounts, deadlines, roles and acceptance results. Bring a piece of business material or choose a step in an existing story. Natural-language questions require [built-in Pi configuration](./ai-and-mcp); manual EML and rehearsal do not need a model service.

## Choose a task and its permissions

1. Open **建模任务** (Modeling Tasks) in the editor header or its overflow menu. Choose a story or composed journey, then choose a particular step if you want to focus on one record.
2. **任务权限** (Task Permissions) defaults to **仅讨论 / 只读** (Discussion Only / Read-only). Choose **业务问题** (Business Question), enter a question or supply facts, and select **提交问题** (Submit Question). For example, from a course-access confirmation, ask “Which receipt proves the platform received payment? How long after that was access granted?” Follow sources back to the story. Verify the amount, time and original record without assuming a missing field means zero or no activity.
3. Follow-up questions can reuse still-valid references in the same task. Changing the visible story or step does not retarget the task; choose **新建任务** (New Task) to use the current selection. You can read, move the selection, or select **取消任务** (Cancel Task) during execution. Cancellation does not automatically undo a change already saved.

## Move from discussion to editing

1. Select **新建任务**, then set **编辑模型** (Edit Model). Request a bounded change, such as recording an access request, completion receipt and 30-minute deadline from an agreed contract. If the material does not show who signed, whether payment arrived or when the clock starts, verify the missing fact first. Simulated examples are not payment receipts.
2. To write EML directly, select **EML 工作稿** (EML Draft). Choose **预检（未保存）** (Preview, Not Saved), review the diff, impact and gaps, then choose **申请提交** (Request Commit). If a diagnostic points to a location, use **局部修正原工作稿** (Repair Original Draft) to make an exact replacement. Preview, diagnostics and pending approval do not mean the model was saved.

   If a draft uses `Represent` without evidence of the authority to act, requesting a commit first shows the three parties and the applicable context. Choose **确认经办授权事实** (Confirm Authority to Act) only if the source supports it. Otherwise choose **否认授权并放弃修改** (Deny Authority and Discard Change). Confirming the fact does not save anything; separately approve the change. A new submission after rejection needs a fresh confirmation.

3. A high-impact change such as replacing an original payment receipt or changing a royalty percentage pauses execution. Check the old and new values, impacted objects and what needs rechecking, then select **批准本次修改** (Approve This Change) or **拒绝本次修改** (Reject This Change). Confirming a fact in chat does not approve a write. If the revision has changed, reread instead of accepting the stale proposal. The story's assumptions and disputes inbox still reviews business terms; approving a particular write is separate.
4. Read the result: **已保存** (Saved) means there is a durable receipt, and **正式回放通过** (Formal Replay Passed) means an actual replay passed in this turn. When the committed revision is still current and its checkpoint is available, use **撤销本次修改** (Undo This Change). On a disconnect or unknown result, use **查证原操作** (Verify Original Operation); do not resend a possibly saved write.

## Check replay, hypotheses and delivery separately

- Choose a story or journey with a saved example, then use **回放当前选区** (Replay Selection). With a step selected, **回放全流程** (Replay Whole Flow) is also available. Check the actual step count and first gap. An automatically inferred flow without a saved example is not a successful replay.
- Under **假设推演：移除本次输入凭证** (What-If: Omit Input Evidence), select the steps to exclude temporarily. For example, keep only one platform receipt and compare the settlement. This does not change the original records, settlement or story. Rerun when the model revision changes.
- Use `Shift+D` to inspect rules, field sources and negative cases for the selected step. Use `Cmd/Ctrl+E` to open the Delivery Center. A save or a passed formal replay does not substitute for [HTTP acceptance against your service](./ci-gates).

Bring one brief at a time from the [ingestion playground](https://github.com/evidence-modeling/example-ingestion-playground). Older examples can show different menus and commands; use the modeling task workflow on this page instead of copying their tool calls. For the terminal equivalent, see [Modeling Workbench](../reference/cli#modeling-workbench).
