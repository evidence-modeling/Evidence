---
title: Configure AI Assistants & External MCP Clients
description: Set up the built-in Pi agent with a cloud provider or local endpoint, and connect Cursor or Claude Desktop via MCP.
docType: how-to
nxProjects:
  - evidence-mcp
  - evidence-agent
nxTargets:
  - evidence-mcp:test
  - evidence-agent:test
covers:
  - libs/evidence-mcp/src/modeling.ts
  - libs/evidence-protocol/src/modeling.ts
---

# Configure AI Assistants & External MCP Clients

**Pi** is the built-in workbench assistant and runs short modeling tasks. External clients connect separately through an authorized MCP transport; they do not replace Pi or acquire the user’s approval permissions.

## Configure built-in Pi (cloud providers and local Ollama)

1. Click the AI badge in the desktop header to open **AI 模型服务** (AI Model Service) in Settings. You can also press `Cmd/Ctrl+,` and choose the tab.
2. **Cloud providers**: Choose a provider and an authentication method, then pick a model and thinking level.
   - **Subscription login**: Select OpenAI (ChatGPT), GitHub Copilot (github.com), or Kimi Code and authorize in your browser. Enter the device code if prompted. If ChatGPT doesn't return automatically, paste the full callback URL from the browser into Settings. Your provider determines model access and usage limits.
   - **API key**: Enter a key or use the provider's environment variable. API billing is separate from subscription usage. If authorization expires, sign in again. Signing out removes local authorization without cancelling the plan or switching to an API key.
3. **Local Ollama / OpenAI-Compatible Endpoints**:
   - Start Ollama locally and pull a model that supports tool calling.
   - Click **Add Custom Endpoint** and configure:
     - **Display Name**: e.g., `Local Ollama`
     - **Provider ID**: an unused identifier (e.g., `local-ollama`)
     - **Protocol**: `openai-completions`
     - **Base URL**: `http://127.0.0.1:11434/v1`
     - **Model ID**: exact pulled local model ID
   - Local endpoints may leave the API key blank.
4. Click **Test Connection** to exercise the draft configuration with a live streaming tool call. Save keys and endpoints separately with **保存密钥** and **保存端点**. **保存默认模型** saves only the model and thinking level. Configured does not mean tested. Closing Settings does not undo saved keys, endpoints or completed sign-ins.
5. Select a story or step and ask in **先讨论** or **仅讨论** for read-only help. For AI edits, choose **提出修改** or **编辑模型** and check the scope before sending. Authorizing a manual card correction leaves AI permissions unchanged.

::: info Credential & Config Storage
Pi configuration lives under `pi-agent/` in the Electron `userData` directory. The app encrypts API keys and subscription credentials with Electron `safeStorage`. Without an OS keyring, credentials stay in memory only until the app exits.

**清除本机密钥** removes only the local copy. It does not revoke a provider key or delete environment variables. **移除端点** removes the endpoint configuration and its saved key from this computer. Check the provider or endpoint before confirming. Cancel or press Esc to keep it.
:::

## Connect Cursor or Claude Desktop {#connect-mcp-clients}

1. Start the client once and open the intended project in Evidence. From that editor, choose **文件 → 注册或更新 MCP 客户端…**. Review the project, destination and requested access before confirming. Evidence updates only the managed `mcpServers.evidence-desktop` entry.
   - Cursor: `~/.cursor/mcp.json`
   - Claude Desktop (macOS): `~/Library/Application Support/Claude/claude_desktop_config.json`
   - Claude Desktop (Windows): `%APPDATA%\Claude\claude_desktop_config.json`
2. Use the generated registration. Cursor connects to the loopback `/modeling` endpoint over Streamable HTTP with a bearer token. Claude Desktop runs the packaged `mcp --stdio --bridge`, which tracks the remote HTTP session. For a custom stdio client using the bridge, set `EVIDENCE_MCP_HTTP_URL` and `EVIDENCE_MCP_BEARER_TOKEN` from the current registration and pass no `--workspace`, `--flow` or `--edit`. Keep credentials and client configurations private. After restarting Desktop, register again to get the current endpoint and token.
3. Focus the desired editor before connecting. Reload MCP, inspect `tools/list` and call `get_state` with `{}` to confirm the model, mode and selection. A desktop connection is read-only and bound to the editor chosen at connection time. Closing that editor revokes access, and sessions can expire. To switch projects or reopen an expired session, reconnect from the desired editor without reusing prior references. If there is no selection, use `inspect` to find the story or record. To edit or approve a proposal, use the [Canvas AI Conversation](./ingestion-and-progressive-modeling).

For a standalone client, run `evidence mcp --stdio --workspace .` at the workspace root. It opens read-only by default and does not inherit desktop selection or approvals. Use `--flow <id>` to select a saved story. For a trusted write client, close the project’s other writers first, then explicitly add `--edit`. The writable connection has no approval UI; for a change that needs consent, review and submit it through a trusted desktop or terminal host instead of resending it over MCP.

## Use the modeling tools {#use-modeling-tools}

After standard MCP initialization, use `tools/list` to discover the tools and input schemas for this grant. Call `get_state` to confirm the workspace. Use `read_guide({})` for the bundled index or pass one `path` to read a guide. See [MCP tools and boundaries](../reference/mcp-tools) for examples and the full tool list. If a submission loses its connection, inspect the original operation rather than resending.

When rehearsal cannot bind a rule to one record, inspect the step's bindings and sources. Compare instance IDs, source steps and reference paths. Multiple paths to the same receipt still identify one instance; two receipts for the same amount at the same time are not interchangeable. Correct the missing or ambiguous binding using business evidence before replaying.
