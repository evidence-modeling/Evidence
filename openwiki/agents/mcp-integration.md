---
type: integration
title: "MCP tools and the desktop bridge"
description: "How desktop clients bind a read-only MCP session to a selected editor, discover modeling tools and reconnect after revocation."
tags: [mcp, desktop, bridge, ipc, agent, security]
verified:
  - by: openwiki/0.10.1
    at: 2026-12-30T10:41:30.475Z
sources:
  - id: openwiki-source-10b0b4ecdf30456b84a71f93
    resource: repo://libs/desktop/native/src/mcp/bridgeRuntime.ts
  - id: openwiki-source-6bb5883bb128355e5a5d54e2
    resource: repo://libs/desktop/native/src/mcp/clientRegistration.ts
  - id: openwiki-source-9d848c4a0fd18169fa5ea97d
    resource: repo://libs/desktop/native/src/mcp/desktopMcpBridge.ts
  - id: openwiki-source-322c37af8e5d77d0e4c0fa63
    resource: repo://libs/evidence-mcp/src/modeling.spec.ts
  - id: openwiki-source-02bbed9ed3f5d7846b412610
    resource: repo://libs/evidence-mcp/src/modeling.ts
  - id: openwiki-source-1579d6940efa651159475191
    resource: repo://libs/evidence-protocol/src/modeling.ts
  - id: openwiki-source-242dff82eb8a81da6dded42b
    resource: repo://libs/evidence-runtime/src/modeling/mcpBinding.ts
generated: { by: "pi", at: "2026-12-30T10:41:30.475Z" }
---

# MCP tools and the desktop bridge

An MCP connection gives a client access to a **host-bound modeling port**, not the editor’s write authority. Desktop clients get a read-only grant. Only a standalone workspace explicitly opened for writing gets mode W. See [Pi sessions](pi-harness.md) for the in-app agent.

## Connect to an editor

The desktop listens on an ephemeral IPv4 loopback port at `/modeling`. Each request needs the expected Host and bearer and must omit Origin. The server rejects an unknown session ID with 404. Opening and initialized sessions share a limit of 64; initialization starts a 15-minute timer.

```sequenceDiagram
    participant C as MCP client
    participant H as Loopback server
    participant B as Desktop bridge
    participant W as Workspace
    C->>H: Initialize with bearer
    H->>B: Acquire modeling port
    B->>W: Bind selected editor for reads
    H-->>C: Session ID
    C->>H: Call with ID and bearer
    H->>B: Dispatch through bound port
    B->>W: Check current grant and call
    W-->>C: Tool result via bridge and server
```
The editor is chosen at initialization, not looked up again by focus on each call.

If the selection is ambiguous or the window has closed, select an open editor and reconnect. Destroying the sender releases its binding. The bridge checks for closure before and after each call; a revoked binding cannot silently switch to another editor.

## Discover the available tools

| Mode | Tools | Use |
| --- | --- | --- |
| R, W, A | `get_state`, `read_guide` | Obtain the bound target, goal and guide version, then follow bundled guide paths. |
| R, W, A | `inspect`, `rehearse` | Follow live references, search, replay or explore a What-If without saving. |
| W, A | `execute`, `review` | Preview or apply EML and inspect pending items or decisions. Only execute lacks the read-only hint. |

Use the receipt base and fresh references after a save. Do not resend a write with an unknown outcome. See [session transactions](../model/commands-and-session.md).

## Registration and diagnostics

Cursor can connect over HTTP. Claude Desktop uses the CLI proxy `mcp --stdio --bridge`. Registration accepts an authorization callback and writes private configuration files. Restore reports restored, skipped or failed per client. The connection count measures active POST requests, not registered clients; calls and errors are separate status fields.

The transport tests in `libs/evidence-mcp/src/modeling.spec.ts` cover the stdio path, invalid endpoints and rejection of mismatched hosts, foreign origins and missing credentials.
