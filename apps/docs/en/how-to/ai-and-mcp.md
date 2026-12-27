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
4. Click **Test Connection** to exercise the draft configuration with a live streaming tool call. Once verified, select your default model and click **Save & Apply**.
5. Select a story or step and ask in **业务场景** (Business Scenario) in the bottom **AI 指令** (AI Instructions). To draft changes, switch to **编辑模型** (Edit Model) before sending.

::: info Credential & Config Storage
Pi configuration lives under `pi-agent/` in the Electron `userData` directory. The app encrypts API keys and subscription credentials with Electron `safeStorage`. Without an OS keyring, credentials stay in memory only until the app exits.
:::

## Connect Cursor or Claude Desktop

1. Start the client once and open the intended project in Evidence. From that editor, choose **文件 → 注册或更新 MCP 客户端…**. Review the project, destination and requested access before confirming. Evidence updates only the managed `mcpServers.evidence-desktop` entry.
   - Cursor: `~/.cursor/mcp.json`
   - Claude Desktop (macOS): `~/Library/Application Support/Claude/claude_desktop_config.json`
   - Claude Desktop (Windows): `%APPDATA%\Claude\claude_desktop_config.json`
2. Use the generated registration rather than inventing a client capability setting. Cursor’s Streamable HTTP registration supplies `Evidence-Modeling-Version: 2` and `Authorization: Bearer …` for the loopback `/modeling` endpoint. Claude Desktop’s registration runs the packaged `mcp --stdio --bridge`; the bridge supplies missing v2 metadata and tracks the remote HTTP session. An explicit incompatible version still fails. Custom stdio clients using the bridge set `EVIDENCE_MCP_HTTP_URL` and `EVIDENCE_MCP_BEARER_TOKEN` from the current registration and pass no `--workspace`, `--flow` or `--edit`. Never publish credentials, client configurations or private backups. After a desktop restart, register again to get the current endpoint and credentials.
3. Focus the desired editor before connecting. Reload MCP, inspect `tools/list` and call `get_state` with `{}` to confirm the model, mode and selection. A desktop connection is read-only and bound to the editor chosen at connection time. Closing that editor revokes access, and sessions can expire. To switch projects or reopen an expired session, reconnect from the desired editor without reusing prior references. If there is no selection, use `inspect` to find the story or record. To edit or approve a proposal, use the [Canvas AI Conversation](./ingestion-and-progressive-modeling).

For a standalone client, launch `evidence mcp --stdio --workspace .` at the workspace root. It opens read-only by default and does not inherit desktop selection or approvals. A raw stdio client must advertise the [`evidence/modeling` v2 capability](../reference/mcp-tools) during initialization. Use `--flow <id>` to select a saved story or journey. For a trusted write client, close the project’s other writers first, then explicitly add `--edit`. The writable connection has no approval UI; for a change that needs consent, review and submit it through a trusted desktop or terminal host instead of resending it over MCP.

## Upgrade to modeling v2 {#upgrade-to-modeling-v2}

These instructions apply to matched builds that support modeling v2. They do not establish channel availability or sign-off for installers, existing-model preservation, desktop interactions, live HTTP acceptance or gateway performance. Check the installed version and discovered tools before connecting.

1. Preserve the workspace's `.evidence/model/`, settings and local material. Install the matching Desktop and bundled CLI as a pair; independently installed clients should point at the current CLI. A tool protocol change does not convert your stored model or your CEL rules.
2. Re-register managed connections, reload the client and rebuild custom calls from `tools/list`. Replace prompts and scripts built around bootstrap, full-model reads or per-operator writes. Use `get_state`, `inspect` and `read_guide` for bounded reads; `execute` for authorized EML; and `rehearse` for an actual replay or hypothesis. Removed tools, their payloads and in-progress legacy tasks are not accepted. The standard MCP transport version is separate from the modeling version.
3. Start a new task. Old transcripts, grants and proposals cannot authorize or resume work. If a submission loses its connection, inspect the original operation rather than resending. Review the saved model before doing any further editing.

When rehearsal cannot bind a rule to one record, inspect the step's bindings and sources. Compare instance IDs, source steps and reference paths. Multiple paths to the same receipt still identify one instance; two receipts for the same amount at the same time are not interchangeable. Correct the missing or ambiguous binding using business evidence before replaying.
