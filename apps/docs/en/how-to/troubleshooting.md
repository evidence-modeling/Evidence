---
title: Troubleshooting & FAQ
description: Troubleshoot Evidence CLI builds, oasdiff setup, export --verify mismatches, local Ollama/MCP connections, and black-box HTTP acceptance failures.
docType: how-to
nxProjects:
  - cli
nxTargets:
  - cli:build
covers:
  - apps/cli/src/router.ts
---

# Troubleshooting & FAQ

Solutions to the most common issues with the Evidence CLI, desktop workbench, AI/MCP connections, and black-box HTTP acceptance runs.

## Installation & Build

### 1. `pnpm evidence ...` fails or runs stale code

`pnpm evidence` executes the compiled bundle at `apps/cli/dist/cli.js`. Rebuild it after cloning or pulling CLI/library updates:

```sh
pnpm nx build cli
```

### 2. `evidence diff` or workspace tests fail because `oasdiff` is missing

Reinstall with optional dependencies enabled. In a source checkout, run `pnpm install`. For a global CLI installation, run `npm install -g --include=optional @evidence-modeling/cli@<version>` with your CLI version.

If you manage a compatible `oasdiff` binary externally, set `EVIDENCE_OASDIFF_BIN=/path/to/oasdiff`.

### 3. Custom bundlers or tests load `dist/` instead of `src/`

Workspace libraries resolve from TypeScript `src/` via the `@evidence/source` export condition. Ensure custom Vite/Vitest configs include `@evidence/source` in `resolve.conditions`.

---

### Missing example workspace or unexpected revision

Clone a repository from the [example index](../guide/examples#open-an-example) and run `evidence check` in the directory containing `.evidence/`. If the workspace does not declare `storyFormat: 2` or its story sources have another format, select a revision with current-format sources. Changing the marker alone does not change the source format.

## Checks, Export Sync & Stories

### 4. `evidence export --verify` reports out-of-sync deliverables

Common causes:

1. **Model changed without re-exporting**: Run `pnpm evidence export --workspace <dir>` and review the Git diff.
2. **Hypermedia mismatch**. Run `evidence export` to refresh delivery and acceptance files. Verify that successful backend representations use `application/hal+json` and actions are described by `_links` and OpenAPI operations.
3. **Managed workflows are out of sync**. Check `delivery.githubWorkflows` and use the same export scope for verification. If only the YAML is stale, run `evidence export --github-only`. For `WORKFLOW_NOT_MANAGED`, back up and move the edited workflow before regenerating. See the [CI workflow upgrade guide](./ci-gates).
4. **Optional outputs differ from the selected scope**. Repeat any `--docs`, `--bruno` or `--all` flags with `--verify`. Use [shared settings](../reference/workspace-layout#shared-settings) for persistent choices. To retire an output, back up local changes and export with the new selection.

### 5. An example story report is out of date

In a [current-format working copy](../guide/examples#open-an-example), run `evidence story --export` at the workspace root to refresh the Markdown report alone. To synchronize `.evidence/stories/story.md`, `.evidence/stories/stories.json`, the contract and acceptance plan, run `evidence export` followed by `evidence export --verify` with matching options. Neither command tests a running service.

### 6. Model saves cleanly, but the API stage gate remains closed

Open **Delivery Center** (`Cmd/Ctrl+E`) to review blockers. In the **Business Glossary** (`Cmd/Ctrl+1`), open each flagged field and check whether its source still needs a decision. Also check for unpaired `fulfillment_request` records and missing `responsibleRoleRef` values. You can save an incomplete draft while these issues still block API delivery.

---

## AI Assistants & MCP Bridge

### 7. A modeling task is paused or the write result is unknown

From the bottom **AI 指令** (AI Instructions), expand **画布 AI 对话** (Canvas AI Conversation) to review pending items. Supply missing facts, repair the draft or decide on the exact proposal as shown. A revision change invalidates prior approval. After a disconnect, verify the original operation and inspect the saved model before doing anything else; do not resend a possibly committed edit.

### 8. Local Ollama model replies with text instead of calling modeling tools

- Pull a model with reliable **tool calling / function calling** support;
- Use protocol `openai-completions` with base URL `http://127.0.0.1:11434/v1`;
- Run **Test Connection** inside Settings to make a live streaming tool call. Save the key or endpoint separately from the default model.

### 9. Cursor or Claude Desktop does not list `evidence-desktop` tools

1. Launch the target client once so its configuration directory exists.
2. Open and focus the intended Evidence editor. Start a new connection from that editor after switching projects, closing an editor, or letting the session expire.
3. After restarting Desktop, select **文件 → 注册或更新 MCP 客户端…** to refresh the endpoint and token. If initialization fails, check that the client loaded the generated configuration. For custom connections see [MCP setup](./ai-and-mcp#connect-mcp-clients).
4. Reload MCP, look for four read-only tools in `tools/list`, and confirm the model with `get_state`. If the list differs, check which endpoint or command the client uses and compare the [tool reference](../reference/mcp-tools#permissions-and-tools). The client cannot enable writes from a tool call.

---

## HTTP Black-Box Acceptance

### 10. Running multiple stories back-to-back produces `409` or duplicate ID errors

Primary flows and breach branches (such as `on-time-settlement` and `late-settlement`) frequently reuse the same initial document IDs. **Reset your test service database/ledger before running each `--filter` flow**.

### 11. `evidence test` fails on a negative override step (e.g., returns `200` instead of `422`)

Check whether the backend accepts client-supplied derived fields such as `total_amount_minor`. Follow [Lock Server-Side Derivation & Capability Outputs](./cel-derivation) to compute these fields on the server and return the modeled status and problem type on a forbidden-field request. See `.evidence/delivery/implementation/triage.json` for common failures.

### 12. `evidence test` fails with `Missing primary/foreign auth profile for role ...`

Workspaces using Bearer/API Key auth or strict ownership (`acceptance.ownership.mode: "strict"`) require test subject credentials. Set `EVIDENCE_ACCEPTANCE_AUTH_PROFILES` or pass `--auth-profiles /path/to/local.json`. Use the credentials provisioned for your test deployment.

### 13. `evidence export --watch` or desktop autosync refuses to overwrite `.evidence/acceptance/`

See [review and republish](../reference/workspace-layout#review-and-republish) for reviewing conflicting files and rebuilding the publication. For a failed HTTP check, match its flow and occurrence to the card, then consult `.evidence/delivery/implementation/triage.json`.
