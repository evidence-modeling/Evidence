---
type: architecture
title: "Desktop host and project lifecycle"
description: "How Electron launches the bundled CLI, isolates editor windows and handles project saves, credentials, conflicts and disconnects."
tags: [desktop, electron, ipc, workspace, persistence]
verified:
  - by: openwiki/0.10.1
    at: 2026-12-30T10:41:30.475Z
sources:
  - id: openwiki-source-50653d85dd136bcea03c759a
    resource: repo://apps/desktop/README.md
  - id: openwiki-source-6651f1ec072a303df17f1059
    resource: repo://apps/desktop/src/renderer/App.spec.tsx
  - id: openwiki-source-11fabacb6c2c8bcce85a2dd4
    resource: repo://apps/desktop/src/renderer/App.tsx
  - id: openwiki-source-18fab4844d8695b257bd644b
    resource: repo://docs/workspace-layout.md
generated: { by: "pi", at: "2026-12-30T10:41:30.475Z" }
---

# Desktop host and project lifecycle

Electron owns windows, authorized paths, keychain access, client registration and CLI supervision. The renderer has no filesystem, Node or raw IPC access. Only the shell reads `window.evidenceAPI`; features receive narrow typed ports.

## Launch and window ownership

The hash route `/editor?rootPath=…` decodes the workspace path. A missing path stays empty for the editor to explain. Other hashes open the dashboard.

Desktop launches the bundled CLI with `app-server --stdio` in Node mode and checks the host build and protocol. Each window gets an opaque handle. Edits include an expected revision and operation ID. Only Runtime holds the workspace write lock. Installing a newer terminal CLI does not change the embedded one.

Register MCP from the intended editor after previewing the configuration change. A connection is read-only and bound to the selected editor; reconnect after closure or expiry and register again after restarting Desktop.

## Saving, closing and recovery

`Cmd/Ctrl+S` flushes queued edits or regenerates artifacts for a saved revision. Normal close and quit drain writes. The runtime retains the lease until publication drains. Atomic replacement is per file, not a transaction across the tree. Unchanged bytes stay untouched.

Disk digests distinguish self-writes from outside edits. A conflict pauses writes and blocks retry. Reloading the external version discards queued local edits. If the host disconnects, the canvas locks; copy the draft and compare with disk before deciding to discard. Reconnection does not resend an uncertain write.

A structurally valid model can be saved with unfinished CEL. Failed checks or blocked projections do not roll back the save or make old HTTP evidence current.

## Settings

Project delivery and acceptance settings are saved together. Machine preferences and the default model have separate save actions. Unsaved groups remain marked across tab changes, and closing asks before discarding changes.

Pi settings live under `userData/pi-agent`. Electron `safeStorage` protects credentials; without a system keyring they remain in memory until exit. Removing a local key does not delete a provider key or clear an environment variable. Signing out does not activate environment credentials.

See [Renderer synchronization](../desktop/renderer-state.md), [MCP transport](../agents/mcp-integration.md), [Packaging](../operations/build-and-package.md).
