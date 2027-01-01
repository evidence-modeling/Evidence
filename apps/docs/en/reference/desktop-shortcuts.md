---
title: Desktop Workbench & Keyboard Shortcuts
description: Keyboard shortcuts and direct-manipulation controls for view switching, AI turns, and canvas navigation in the desktop workbench.
docType: reference
nxProjects:
  - desktop
nxTargets:
  - desktop:typecheck
covers:
  - apps/desktop/src/renderer/state/useEditorShortcuts.ts
  - apps/desktop/src/renderer/state/commandRegistry.ts
---

# Desktop Workbench & Keyboard Shortcuts

In the tables below, `Cmd/Ctrl` refers to `Command (⌘)` on macOS and `Control (Ctrl)` on Windows and Linux. Canvas-local shortcuts require focus on the canvas pane.

Double-click a domain title to inspect the aggregate and its lifecycle. Press `Esc` or select the canvas breadcrumb to return to the workspace.

## Home

Use `Cmd/Ctrl+I` to focus the original text or `Cmd/Ctrl+N` to open New Project. When recent projects exist, use `Cmd/Ctrl+F` to search them, arrow keys to select and `Enter` to open.

## Global & View Switching

| Shortcut                    | Action                                | Notes                                                                                                                 |
| --------------------------- | ------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `Cmd/Ctrl+O`                | Open local project                    | Select a local workspace folder containing `.evidence/` from the start screen.                                        |
| `Cmd/Ctrl+1`                | Glossary                              | Open or close the Business Glossary. Use List to filter objects and export CSV.                                       |
| `Cmd/Ctrl+B` / `Cmd/Ctrl+3` | Toggle story navigation               | Show or hide **故事导航** on the left.                                                                                |
| `Shift+D`                   | Toggle business and engineering views | Read the same story with its supporting facts or inspect the operation bindings.                                      |
| `Cmd/Ctrl+E`                | Toggle the delivery center            | Review preflight checks, the OpenAPI contract, session changes, and Bruno acceptance.                                 |
| `Cmd/Ctrl+I` / `Cmd/Ctrl+\` | Toggle the companion graph            | Show or hide the graph on the right without leaving the central story.                                                |
| `Cmd/Ctrl+,`                | Open settings                         | Configure shared delivery and acceptance in a workspace. On the dashboard, configure AI models and local preferences. |
| `Cmd/Ctrl+K`                | Command palette                       | Find a flow, step or field directly, or run the search command to focus the left rail.                                |
| `←` / `→`                   | Previous or next step                 | Use in the story reading area. Trees and tab groups use their own arrow navigation.                                   |
| `Cmd/Ctrl+Enter`            | Run through the selected step         | Focus the positive run panel outside text fields and tabs. This sends requests to the selected environment.           |

In engineering view, choose **筛选故事** next to search to filter for breach branches or stories that are not ready. Delete the last search character or press `Esc` to clear the query while keeping the filters. **清除筛选** also resets those filters. Selecting a destination in a temporary pane moves focus to the story; canceling returns it to the opener.

Delivery and acceptance save together. Local preferences and the default model save separately. Closing checks all remaining drafts and does not roll back saved keys, endpoints or completed sign-ins.

## AI Collaboration, Review & Persistence

| Shortcut                                | Action                          | Notes                                                                              |
| --------------------------------------- | ------------------------------- | ---------------------------------------------------------------------------------- |
| `Cmd/Ctrl+L` / `/` / `Cmd/Ctrl+Shift+K` | Focus the bottom AI input       | Open the conversation and type in the context of the current selection or story.   |
| `Esc`                                   | Return to the current workspace | Close an active conversation or dialog, or clear the current canvas selection.     |
| `Cmd/Ctrl+S`                            | Flush edits and sync drafts     | Immediately drain pending disk writes and refresh delivery drafts.                 |
| `Cmd/Ctrl+Shift+R`                      | Rerun model checks              | Rerun model checks and refresh delivery readiness, just like the preflight action. |
| `Cmd/Ctrl+Z`                            | Undo saved edit                 | Undo the last saved AI change or manual model edit.                                |
| `Cmd/Ctrl+Shift+Z` / `Cmd/Ctrl+Y`       | Redo edit                       | Reapply the last undone AI turn or manual model edit.                              |

At the bottom of the editor, focus **业务场景** (Business Scenario) or select **展开对话** (Expand Conversation) in **AI 指令** (AI Instructions). Press `Enter` to send or `Shift+Enter` for a new line. Use **收起对话** (Collapse Conversation) in the header to return to the story.

Use the graph header to expand or restore it. Resume automatic follow there after panning or zooming.

## Canvas Navigation & Direct Manipulation

| Gesture / Key                            | Behavior                                                                                                                                                                                                                                      |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `Cmd/Ctrl+0` / `Shift+1` / `Shift+2`     | Reset zoom / Fit / Frame selection                                                                                                                                                                                                            | Reset zoom to 100% / fit the entire model / zoom to the selected object. |
| Drag empty canvas / `Space+drag` / Wheel | Pan the canvas (left, middle, or right drag and two-finger scroll).                                                                                                                                                                           |
| Pinch / `Cmd/Ctrl+wheel`                 | Zoom centered at the cursor.                                                                                                                                                                                                                  |
| Click card / `Cmd/Ctrl+click`            | Select an entity and highlight its causal chain; toggle multi-selection with `Cmd/Ctrl`.                                                                                                                                                      |
| Click a cardinality label                | Cycle relationship cardinality under Engineering Lens.                                                                                                                                                                                        |
| `Tab` / `Shift+Tab`                      | Move forward or backward through visible graph objects, relationships, and controls without moving the camera. Partially visible relationships are still selectable. Use `Shift+1` to fit the graph and reach items outside the current view. |
| `Delete` / `Backspace`                   | Delete a selected relationship when references allow it.                                                                                                                                                                                      |

In the dashboard text area, `Cmd/Ctrl+Enter` invokes the current primary button. **整理成业务故事** sends the text; **带入工作台** does not. Choose **先讨论** separately for a read-only discussion. Submission is disabled while configuration loads.

Business view defaults to read-only discussion. Explicitly choose to generate a first story or propose changes. Choose **验证流程** for offline replay. On a step card, use **查看依据** to inspect sources, **这里不对** to flag a mistake, or **还有其他情况** to explore alternatives. For manual EML, use `Shift+D` to enter engineering view. See [Tell and revise a story](../how-to/ingestion-and-progressive-modeling).
