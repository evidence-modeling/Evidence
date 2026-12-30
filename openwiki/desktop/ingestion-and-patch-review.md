---
type: workflow
title: "Drafting from source and reviewing turn checkpoints"
description: "How to carry source text without sending it, choose edit permission, preflight EML, approve changes and undo a current checkpoint."
tags: [desktop, source-material, agent, patch-review, model-session]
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

# Drafting from source and reviewing turn checkpoints

Paste business material on the dashboard or drop Markdown, plain text or a Word `.docx` file. **整理成业务故事** sends it to the configured AI for a temporary draft. **带入工作台** opens the material in the editor without sending it, including when offline or configuration is unavailable. Cmd/Ctrl+Enter follows the displayed action.

The dashboard and each workspace keep separate local copies of unsent input. Reopening never sends that text. Clear or send it to remove the copy. Files can be up to 20 MB; combined text above 65,536 trimmed characters stays editable but cannot be submitted. Copy it before closing if local sync fails.

## Choose the permission before sending

Business discussion is read-only. Use **生成第一版故事** for a new story or **提出修改** for a change. Changing the story, step or permission starts a new task. Prefilling a repair is not a submission.

For step comments, generate a revision draft and send it with the original wording and exact steps. A failed save retains the comments. Regenerate the draft if the revision or included comments change. Asking about a field is separate from opening a dispute or granting permission to supplement evidence.

## Preview, publish and undo

In engineering view open **编辑模型 → 工具 → EML 工作稿**. Preflight checks an unsaved candidate and replays affected stories. A failed preview followed by **修正并重新预检** is still only a preview. Review the new diff before submitting. A repair of an actual submission has its own **修正并申请提交** action.

```mermaid
flowchart TD
    T[Source material] --> U{Chosen action}
    U -->|Carry in| L[Unsent local text]
    U -->|Discuss| R[Read only]
    U -->|Edit| P[Candidate]
    P -->|Preview repair| P
    P -->|Explicit request| A[Authorization and change review]
    A -->|Approved and verified| C[Saved checkpoint]
```
Editing starts with explicit intent; preview and approval are separate.

Runtime verifies the save before adopting a workbench checkpoint. Check the receipt for the saved revision and use **撤销本次修改** only while its checkpoint is current. An unknown result calls for inspecting the original operation, not repeating it.

See [Pi sessions](../agents/pi-harness.md), [Model history](../model/commands-and-session.md), [Renderer state](../desktop/renderer-state.md).
