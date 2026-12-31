# @evidence/desktop

Electron desktop workspace for Fulfillment Modeling (履约建模法). Open a local `<project>/.evidence/model` directory, inspect its interactive story and canvas, and edit through the workspace runtime. The same saved model is the source for Git, delivery checks and authorized modeling tools.

Current projects declare `storyFormat: 2` in `.evidence/model/model.json`. Before opening an older project, close its writers and run `evidence migrate --dry-run` in a copy. Resolve blockers and review the proposed changes before running `evidence migrate`. See [migration and rollback](../cli/README.md#migrate-an-older-model).

## Run

```bash
nx start desktop        # Electron Forge dev (Vite HMR for the renderer)
nx test desktop         # both Vitest groups
nx run desktop:test-unit # jsdom suites without staging the CLI
nx run desktop:test-host # Node integration suites against the staged CLI
nx typecheck desktop    # tsc for app and spec configs
nx build desktop        # cached host build for nx run-many
pnpm desktop:package    # unpacked app with bundled CLI host in apps/desktop/out/
pnpm desktop:verify-packaged     # run the packaged app and bundled MCP commands
pnpm desktop:make -- --skip-package   # make installers from the verified app
pnpm nx release --groups=desktop --skip-publish --dry-run  # preview the version, tag and changelog
```

Pass Vitest filters to the matching group, for example
`pnpm nx run desktop:test-unit --args="src/main/appPreferences.spec.ts"`.

`package`, `verify-packaged` and `make` accept `-- --arch=x64` or `-- --arch=arm64`.
Use a Node runtime matching the installer target so the CLI host stages that platform's native dependencies.
`make` stages the installers and their SHA-256 checksums under
`apps/desktop/out/release/<platform>-<arch>/`. The development app and the
packaged smoke test need a display. On Linux CI the smoke test runs under Xvfb.

See the [desktop release skill](../../.agents/skills/desktop-release/SKILL.md) for
the local installer, version preview and GitHub release commands.

## Editor navigation

The dashboard and each workspace restore unsent text separately on this computer. Restored text is not part of the model and is never sent on reopen. Clear the input or send it to remove the local copy. If syncing fails, copy your input before closing. Files can be up to 20 MB; combined text over 65,536 characters after trimming stays editable but cannot be submitted.

- Search for a story, step, role, field or money amount (such as `39.00`) in the left rail or with **Cmd/Ctrl+K**. Open a result to jump to its step. In either lens, open **收件箱 → 待确认** for assumptions and disputes or **待讨论** for optional business questions. **下一项** moves to the next item.
- Open a story under **故事导航 → 故事**. Both lenses use the same timeline. Each scene can combine narration, operations and calls to other stories. The same operation can appear more than once. Plain narration has no operation, receipt or HTTP request.
- Select **验证流程** above the story title for a full offline replay. On an operation card, **查看依据** shows the supporting facts and verification through that occurrence. Follow a gap to its step. A later failure does not invalidate an earlier successful prefix.
- Select **这里不对** to correct a story. Use **预览变更** to check which other stories would be affected, especially for a shared definition, then **确认修改并保存**. **还有其他情况** opens alternatives including missing evidence, deadlines, comparisons and new branches. Both actions are also available on narration.
- Select **确认业务口径** for local confirmation. To change a pending assumption, choose an alternative on its card or select **继续讨论**, describe the correction and select **按此修订**. Asking a question does not change the decision. A successful revision saves the model changes and the decision together. Use **重新审阅** to reopen a decision.
- **Shift+D** switches to **工程视角** without changing the story. Check the role, object, HTTP method, path and access conditions for each bound operation. Inspect HTTP coverage and compilation progress above the timeline. **Cmd/Ctrl+B** toggles the navigator and **Cmd/Ctrl+I** toggles the companion graph. The graph opens as an overlay below 1180 px and the navigator below 920 px. Opening chain debugging below 1360 px closes the navigator until you reopen it.
- Select a step that issues evidence to open its receipt. **查看核算依据** explains a calculated result with the values used in the rehearsal. **依据凭证** leads back to earlier steps. The companion graph starts with **整个故事** and highlights the selected evidence. Click a receipt or numbered path to return to the step. Manual pan and zoom keep the camera in place.
- **修改意见** collects step comments for the selected story. Use **生成 AI 修订草稿** and **发送** to submit the original wording and exact steps. A failed save keeps the comments. If the revision or included comments change, regenerate the draft from the list.
- In **字段审阅**, use **询问此字段** to ask without editing, or **发起争议质询** to open or start a dispute review on that step and field. Use **报告缺口 → 补充凭证 → 授权 AI 补证** to supplement a reported gap with verifiable evidence. Check the pending dispute again before choosing **确认举证**.
- Use **待讨论** to answer or defer business questions. **记录回答** saves the local answer; **向 AI 核对** only reads. Neither an answer nor a deferral changes the model or clears delivery blockers.
- In **双例同屏对照**, use **只看差异** to compare roles, receipts and field values. Follow a source and return to resume in the same position. Use **补写第二例** to draft an independent example, then discuss the change point before deciding whether to reuse fulfillment. See the [story-first modeling guide](../docs/en/how-to/ingestion-and-progressive-modeling.md) for review and comparison choices.
- In the bottom **AI 指令**, focus **业务场景** or select **展开对话** to open **画布 AI 对话**. Ordinary messages are read-only. Review the original request and target before confirming a single change. Sending after switching the story, step or permission starts a new task without carrying over prior approvals. **新对话** resets the conversation, not your unsubmitted EML. Return to the same story and step in this window and reopen **EML 工作稿** to preview it again. If a suggested reply or repair would replace your input, choose **保留原文** or **替换原文**. Legacy sessions are read-only.
- **变更与回归** compares the current model with the opening version or a turn checkpoint. A published OpenAPI baseline is available for contract comparison. In **如果违约或超时**, choose **保存业务反例** and specify an expected outcome. Run one or all saved cases against the current version in **业务回归集**.
- Step diagnostics show missing examples and rule errors where they occur, with repair or retry actions. In **工程视角**, **工程契约 X 光** also shows the route, exposure, roles, field sources and CEL rules. Delivery distinguishes static coverage, rehearsal, stub responses and backend HTTP receipts. Returning from debugging restores the selected acceptance case.
- In **链式联调**, check the resolved target, identity and prerequisite steps. **运行筛选结果** runs only the displayed negative cases. Each replays its own prerequisites. After switching identity, **上次回执** identifies the earlier caller. A prerequisite failure is not an assertion against the selected operation. If the result is unknown, check the service for side effects before reconnecting; do not blindly rerun the batch.
- **重新检查** refreshes diagnostics. If publication failed, fix the output problem, then use **重新生成交付产物** on the same saved revision. Resolve conflicts first. Wait for the updated artifact status rather than treating a scheduled retry as success.
- **概念词典** in the graph toolbar or **Cmd/Ctrl+1** opens the Business Glossary. Search by name or key and press Enter to read the first result. Follow links between objects, fields and rules. **辨析概念** compares two objects. **列表** filters objects by business boundary and route binding. **导出 CSV** includes every matching object, including rows outside the viewport. Direct canvas edits offer **撤回** for four seconds.
- **交付** or **Cmd/Ctrl+E** opens the delivery center. Its preflight lists blockers and links to their story steps or graph objects. **Cmd/Ctrl+Shift+R** reruns checks. The three tabs are **OpenAPI 3.1 契约** with context filtering and read-only JSON preview, **会话变更**, and **Bruno 黑盒验收**. In Bruno, select a story and compare positive and negative cases. Distinguish repeated operations by story, scene and step. Narrative steps do not generate requests.
- **Cmd/Ctrl+K** searches commands and business objects. Open **支撑域** to follow a service credential to the story. Choose a candidate field when the model links only the credential. Drag during playback to take over the camera, then choose **重新跟随** to resume tracking.
- The conversation keeps earlier turns available by scrolling and shows sources, pending items and rehearsal results. Follow a verified source to its receipt or field. The first two sources you can jump to are shown by default; select **全部来源** for the full list. Use **返回原选区** after checking a source. If the revision changed, reread the source. **取消任务** stops pending work; it does not undo a change already saved. On disconnect, check the original operation and persisted model instead of resending.
- On an operation card, choose **还有其他情况 → 凭证缺失** to explore the effect of an omitted receipt, or **超时与违约** to inspect modeled exceptions for a request. Depending on the request and its evidence, these can include missed delivery, late confirmation, shortfall, a failed result or missing proof. Check the affected steps and any recorded remedy. A dependency gap alone does not establish a breach. **比较故事变体** compares another story. **补充分支** creates a simulation branch only after **预览分支** and **确认添加分支**; it does not change the original story. A narrative branch adds no execution rule.
- Hypotheses are read-only. To record a remedy after confirming the applicable condition and obligations, start a separate edit task scoped to the corresponding story. Review the saved change and replay it; an unrelated successful replay is not acceptance of the remedy.
- Open **收件箱 → 完整清单** to review pending items, past decisions and business questions. Confirming the story's wording is not a decision on an assumption or approval of a protected change. A revision change invalidates an open proposal.
- Open **链式联调** from the command palette, **联调此步** from the central contract,
  or **在工程视角原位联调** from a step in delivery. Inspect the example before sending any requests. Use **运行当前步骤**, **运行至此** or **重跑当前步骤**, or press **Cmd/Ctrl+Enter** in the positive run panel to run
  just the unpassed prerequisites and stop after that node. If a prerequisite
  fails, the drawer shows its receipt and no further steps run. Requests still
  need matching HAL links or Location headers; enable optional routes in the
  delivery sheet when they are needed for navigation. **正向联调**
  shows the allowed roles, captures and OpenAPI checks. **负向用例** runs the
  compiled rule counterexamples and derived checks with a separate prerequisite
  replay. **查看中央契约 ↗** closes the drawer and returns to the contract for
  the same step.
- At the top of the chain debug drawer, use **内置 Stub** for an isolated
  model-backed run or **真实后端** for a test environment. Enter its base URL
  (click the displayed URL to edit it) and optionally map individual context UUIDs
  to alternate URLs or to `null` (use the built-in Stub). For authenticated test
  backends, launch the app with `EVIDENCE_ACCEPTANCE_AUTH_PROFILES`, the same
  JSON `primary` / `foreign` role profiles as the CLI. HTTP requests can change
  remote data; switching targets or stopping a session does not undo them.
  Transport checks such as ownership, idempotency and caching should be verified
  against the real test backend.
- Saved model changes synchronize the OpenAPI release and the compact HTTP
  plan under `.evidence/acceptance/`. The Bruno preview does not require a
  published collection. Set `delivery.bruno` or `delivery.docs` to `true` in
  `.evidence/config.json` to also sync Bruno replay files or offline Scalar docs.
  Review local edits and run `evidence export` once to upgrade older generated
  trees before autosync can replace them.
- **Cmd/Ctrl+Shift+R** reruns model checks. Automatic checks run after edits reach disk.

## Settings

Open **设置** from the gear in the header or press **Cmd/Ctrl+,**. With a project open, **保存项目设置** saves delivery and acceptance together in the shared settings in `.evidence/config.json`. The footer previews the pending JSON before saving. Saving schedules a refresh of the release contracts, acceptance suite, and enabled workflows from the latest saved model. The delivery sheet still owns optional API route selection. See the [workspace settings reference](../docs/en/reference/workspace-layout.md#shared-settings).

**保存本机偏好** affects only this computer. Unsaved groups remain marked when you switch tabs or save another group. Closing Settings asks before discarding any of them. **保存默认模型** saves only the model and thinking level. Key, endpoint and sign-in actions take effect separately and closing Settings cannot undo them. **工作台与通用** stores the startup workbench mode and automatic-update preference in `userData/preferences.json`. The startup mode applies when opening the editor. Automatic-update changes apply after restart on supported packaged builds. `EVIDENCE_DISABLE_AUTO_UPDATE` takes precedence when present.

### AI configuration

The AI badge opens **AI 模型服务** directly. The model and thinking level appear beside the canvas input.

- **AI 模型服务** manages subscription login (ChatGPT, GitHub Copilot and Kimi
  Code), API keys, custom endpoints, models and thinking levels. Evidence stores
  Pi settings in `userData/pi-agent` and encrypts credentials with Electron
  `safeStorage`. Without a system keyring, credentials stay in memory until exit.
  API key mode also supports provider environment variables. Signing out of a
  subscription never activates those keys. **测试连接** exercises the current draft
  with a streaming tool call before **保存默认模型**. Local endpoints such as
  Ollama can be used without entering a key.
- **清除本机密钥** removes the local API key, not an environment variable or the provider's key. **移除端点** removes the custom endpoint and its saved key. Check the named provider or endpoint before confirming; cancel to keep it.

Pi runs directly in the bundled CLI runtime. Each turn starts a fresh in-memory session with the selected model, current task and verified evidence, not the previous full inference history. Each story is saved in `.evidence/model/stories/story--<slug>.json`. Its `scenes[].steps[]` use `narrative`, `reference` or `operation`. The four operation actions are `create`, `read`, `update` and `delete`. Creating evidence issues a receipt; collection reads and full replacements use options on `read` and `update`.

## Bundled instructions, no interpreter

The sensors run in-process, so the installer works on a machine with no Python
and no checkout of this repository. Nothing is discovered from the project
either: an opened folder only has to hold its `.evidence/` sources.

The runtime bundles the modeling guides and EML compiler. Pi cannot discover workspace skills, extensions or context files, and receives no built-in file or Shell tools. Manual EML, offline story rehearsal and the deterministic diagnostics do not require a model endpoint.

See [ENVIRONMENT.md](../../ENVIRONMENT.md) for the workspace the checks and API
projection come from. The renderer composes native canvas, diagnostics, story and
delivery views from the feature libraries below.

## Layout

```text
apps/desktop/
├── src/
│   ├── main/          # windows, IPC, authorized paths, keychain,
│   │                  # MCP authorization and CLI supervision
│   ├── preload/       # the only `contextBridge` surface (index.ts)
│   └── renderer/      # editor shell and remaining screens; composes Feature libs
├── tests/             # integration tests against the product-procurement fixture
└── forge.config.mjs   # main and preload entries plus the staged CLI
```

The folder per process mirrors Electron's runtime boundaries: `main/` may import
`node:*`, `preload/` talks to `electron` and `desktop-contracts`, and `renderer/`
is plain DOM. Only the application shell reads `window.evidenceAPI`; feature hooks
receive narrow, typed API ports explicitly.
Forge names the preload bundle after its entry, so `vite.preload.config.mjs`
pins `preload.js` — the name `windows.ts` loads.

Renderer behavior is shared through Nx libraries:

| Renderer concern                                                   | Source of truth                                                              |
| ------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| read-only graph, story projections, diagnostic reports and indices | `@evidence/model-core` (universal)                                           |
| read-only projection, edit requests and selection                  | `@evidence/model-session/view` (universal)                                   |
| canonical delivery addressing and What-If evaluation               | `@evidence/fulfillment` (universal)                                          |
| IPC DTOs and channel constants                                     | `@evidence/desktop-contracts`                                                |
| layout, viewport                                                   | `@evidence/canvas-interaction`                                               |
| companion canvas and selection actions                             | `@evidence/desktop-feature-canvas`                                           |
| story, delivery, modeling agent UI/hooks                           | `desktop-feature-story`, `desktop-feature-delivery`, `desktop-feature-agent` |
| business glossary                                                  | `desktop-feature-ledger`                                                     |
| chat thread and message parts                                      | `desktop-ui-chat`                                                            |
| modeling task events, sources and decisions                        | `@evidence/protocol/modeling`                                                |
| story acceptance compilation                                       | `@evidence/acceptance-compiler`                                              |
| shared scripted API/renderer fixtures                              | `@evidence/desktop-testing` (tests only)                                     |

The feature libraries own their colocated tests. `EditorScreen` still coordinates
selection, layout and cross-feature behavior. Electron main owns windows, system authorization and IPC registration.

The editor assembles the five features through callbacks and slots. Story owns
navigation, comparisons and the review inbox. Delivery owns one chain session
per workspace and indexes findings by step. Canvas computes layout and displays
the session snapshot. Agent tracks the checkpoints for each turn. Ledger
owns row projection, filtering and CSV downloads.

Only main imports the four entries of `@evidence/desktop-native`. The project
catalog lives in `/projects`, local settings in `/config`, MCP bridge
management in `/mcp` and Pi provider settings in `/ai`. The
CLI session bound to each editor delegates model writes and publication to
Runtime.

No library imports application files. Node agent/acceptance implementations are never imported as
runtime code by a browser feature. Runtime coordinates `evidence-delivery-pipeline` and `evidence-sensors`. Renderer diagnostics consume `SensorReport` over the typed bridge.

## Module resolution

Workspace libraries are consumed **from source**, not from their built `dist`.
Each `libs/*/package.json` exports a `@evidence/source` condition and
`tsconfig.base.json` sets `customConditions` to the same value, so TypeScript,
the three Vite configs and the Vitest config all resolve a package to its
`src/index.ts`. Adding a library therefore means adding a path mapping nowhere —
only the package's own `exports` field.

Electron is strict about the two runtimes: the main and preload configs add the
`node` condition, the renderer config adds `browser`, and renderer code imports
a library's `/browser` entry whenever a Node-only adapter exists.

## Data flow

```text
Editor intent → preload → main window authorization → bundled CLI app-server
Terminal command ───────────────────────────────────→ @evidence/runtime
                                                       ├─ ModelSession and history
                                                       ├─ persistence and disk digest
                                                       └─ diagnostics and delivery
```

Electron starts the bundled `cli-host/dist/cli.js app-server --stdio` in Node mode. Desktop and CLI handshake using the paired build ID and app-server protocol 6.0 over Content-Length frames. Replace or restore both together.
Keep the RunAsNode fuse enabled. Startup verifies resources and negotiates a build
and protocol version. The desktop works without a separate installation of Node,
the CLI or oasdiff. Both development and packaged builds use the CLI host's
installed oasdiff package. Each window receives an opaque handle. Edits carry the expected
revision and an operation ID. Only the runtime holds the workspace write lock.

Choose **关于 Evidence Modeling** from the macOS application menu or press
**F1** on Windows/Linux for the desktop version, embedded CLI version, RPC
protocol and host build ID. Copy these details when reporting a difference with CI. The
terminal CLI is installed separately; updating it does not update the desktop.

Use `feat(desktop)` or `fix(desktop)` for desktop-only changelog entries.
See the [changelog rules](../../.github/cli-release.md#coordinating-a-desktop-release)
for shared changes and commits without a product scope.

Desktop `v…` and CLI `cli-v…` tags advance independently. A UI-only release can
reuse the same CLI. For a change to the shared engine or its resources, publish
the CLI first. Public desktop releases verify the exact version in
`apps/cli/package.json` against npm and the CLI release checksums, compare the
host and CLI on a common model, and require every installer to carry that build.
The desktop release notes record both commits, protocol, CLI archive checksum
and build ID. Stable desktop versions require a stable CLI; a desktop RC can use
an RC or stable CLI. Local builds and draft rehearsals use the workspace host.

If the host disconnects, the canvas stays locked and unconfirmed writes have an
unknown outcome. The View menu and its reload shortcuts cannot replace a
disconnected canvas. **重新加载** compares the canvas revision with a read-only copy
of the project on disk. Use **复制画布草稿** to keep the current model as JSON.
Cancel to stay on the canvas, or choose **放弃修改并重新加载** to adopt the
checked version. If the files change again, inspect them again. Reconnecting
never resubmits edits.
Reopen with a complete matching build. Never mix a different CLI into the app.
Preserve unsaved material and keep a separate copy before validating an upgrade. Do not mix builds or use old MCP registrations to continue a task.

- There is no Save button. `Cmd/Ctrl+S` flushes queued edits immediately or
  regenerates artifacts for an already persisted model. Normal close and quit
  drain writes. If saving fails, return to the editor, explicitly retry, save
  a separate copy, or discard. A conflict blocks retry. An unknown outcome
  allows only returning to the editor or explicitly discarding the draft.
- Writes use temporary files and per-file atomic replacement, not a transaction
  over the whole model tree. Unchanged file bytes stay unchanged. Disk digests
  distinguish self-writes from external changes. The status bar reports
  conflicts without interrupting typing. Writes pause until **重新加载** adopts
  the external version and discards queued local edits.
- Unfinished CEL in a structurally valid model can be written. Failed diagnostics
  or blocked API/acceptance projections do not roll back that model. Blocked
  context files and the previous HTTP plan are not marked current.
  A successful projection also refreshes the release contract. Run `evidence test` against a deployed service to execute HTTP acceptance.
- The renderer sees only the typed `window.evidenceAPI`; it has no `fs`, Node,
  or raw Electron IPC access.

## Interaction contract

- Context cards are containers: nested, titled, never selectable business
  objects; empty shells are dropped before drawing.
- Each request shares a row with its exclusive confirmations and proofs.
  Shared results sit to the right, centred between their upstream cards.
- Evidence is a rectangle, participants and roles are rounded cards, text is
  horizontally centred and vertically centred as a block, responsibility is a
  corner badge fed only by `responsibleRoleRef`.
- In the structure view, selecting a card highlights its immediate neighbours
  and the roles or evidence linked to it by responsibility. Requests,
  confirmations and evidence roles also highlight their fulfillment chain
  within the same Context.
- Hover over an edge to thicken it and read its relationship label or list of
  folded objects. In a business flow overview, hover over or focus a step card
  to preview that step.
- Edges are dashed across Context boundaries and arrowed only for
  `plays_role`. The engineering lens shows the cardinality at each endpoint.
- Drag empty canvas with the left, middle or right mouse button to pan. Left
  drag needs no modifier; Space+left drag also works. Wheel or two-finger scroll
  pans; pinch or Ctrl/Cmd+wheel zooms at the pointer.
- Click a card or press Enter or Space on a focused card to select it. Use
  **Cmd/Ctrl+click** to add or remove cards from the selection. Click a
  relationship to select it. Click empty canvas to clear the selection.
- In **工程视角**, the companion graph's selection bar lets you rename a node or
  relationship, set or clear endpoint cardinalities, and request AI role
  isolation for a direct cross-contract connection. A selected node can link
  to its aggregate, stories or glossary where applicable. Delete a node from
  its **更多操作** menu; **Delete** or **Backspace** on the canvas deletes a
  selected relationship when its references allow it. **Cmd/Ctrl+Z** undoes the edit.

Type a business example on an empty canvas to sketch evidence cards in
lifecycle order. Command search is available from the header or **Cmd/Ctrl+K**.
Paste material into the dashboard composer, or drop a Markdown, plain text or
Word (.docx) document. On a return visit, press **Cmd/Ctrl+I** to focus the
composer. Local matching suggests business patterns; you do not have to pick one.
**整理成业务故事** sends the material to the configured AI to create a temporary draft.
**带入工作台** brings it into the editor without sending, including when offline or
when configuration cannot be read. **Cmd/Ctrl+Enter** follows the displayed action.
In business view, **先讨论** is read-only. Use **生成第一版故事** for a new story
or **提出修改** for changes. A different story, step or permission requires a new task.

Switch lenses in the header or use **Shift+D**. The reading position and companion
view stay in place. **待确认** counts only pending assumptions with a destination.
The inbox also lists disputes. Delivery preflight covers the entire project,
including decisions without a step. After confirming, return and recheck.
Prefilling a repair request neither sends it nor changes the model.

Browse **业务模板** and select **用模板新建项目** to choose a name and location, or
prepare editable text with **填入原文**. Expand the catalog to filter by
one or more fulfillment patterns. **按所选模式填入原文** works even when no single
archetype covers the whole combination. **在浏览器中查看案例** opens the reference in the
system browser. **Cmd/Ctrl+N** opens **新建项目**. **填入示例原文** fills the input without sending or creating a project. **Cmd/Ctrl+F** searches recent projects. **从最近项目中移除** leaves files on disk.

The dashboard closes when the workbench opens by default. Reopen it from
**文件 → 打开首页** (**Cmd/Ctrl+Shift+H**). The **工作台与通用** settings include
the default project directory and whether to reopen the last project on launch.

Use **验证流程** on the saved story for a full run or **查看依据** on a card to check a prefix. A narrative-only story has no executable steps. Model verification and What-If simulations need neither an AI provider nor an HTTP service. Check the service separately in **链式联调** with **真实后端** or with `evidence test --target "$TEST_URL"`. See [Stories & What-If](../docs/en/how-to/story-and-whatif.md).

To work with EML, enter **工程视角** (`Shift+D`), select **编辑模型**, then **工具 → EML 工作稿**. Enter the draft in the conversation and choose **预检（未保存）**. **申请提交** requests a write and collapses the tool; switching tools or collapsing the conversation keeps the draft for the same selection. Review the exact changes in the conversation before approving or rejecting a high-impact proposal. Check the receipt for the saved version and use **撤销本次修改** when its checkpoint is still current.

After a failed preview, **修正并重新预检** only checks the revised EML. Review the new diff before choosing **提交变更**. A repair of an actual submission is labeled **修正并申请提交**. Neither preview nor approval is a save receipt.

Preview replays affected stories on the unsaved candidate. New gaps are distinguished from existing ones. If the assistant asks for a missing fact, such as the time a contract was signed, answer in the same conversation without changing the selection or edit mode. The assistant can then revise the draft and rehearse it again before requesting approval. A candidate replay is not a formal replay of the saved model.

## Agent and checks

The main process authorizes the project and privately supplies the selected model to the bundled CLI. The runtime verifies revisions and permissions and owns model writes. It emits structured events for validated sources, previews, commits, pauses and rehearsal results. The editor can reread a snapshot after a missed event without resubmitting edits. Saving can leave unresolved business gaps. Formal replay and target-service HTTP acceptance remain independent. In **查看建模过程**, proposed story changes are not saves. A confirmed save receipt can show counts of changed stories and operations (including queries). Scenes and repeated uses do not add operations. Do not infer missing counts when the receipt or grant omits them.

For isolated simulations only, the host can point `EVIDENCE_SIMULATION_READ_GRANT` at an absolute JSON file outside the project. The recording host pins the canonical `workspace` path, `modelId`, `storyId`, `actorRef`, actor slot (`actor`), and exact observed `target` and `entitlement` records. The grant is not saved in the model. It cannot authorize a real record, an HTTP request, a different reader or a changed resource. Without a matching grant or host policy, the protected read stays blocked. The `xiqiao` recording checks the payment, receipt and grant before allowing the final simulated read.

## Key data, CEL and fulfillment editing

- Key data in a request step's **工程契约 X 光** can be locked as caller input.
  Use the field's AI action to discuss the calculation and review a CEL derivation patch.
- Each key data row shows the provider the sensor engine classifies: contract
  term, domain source, negotiation source, result fact, request formation input,
  derived rule — or "decision owed". Nothing is stored for it; the badge is derived
  from the model, so it cannot drift from the glossary.
- The central step contract displays CEL invariants, fulfillment decisions and
  matching counterexamples. The sensor engine reports
  syntax and reference problems independently of model persistence.
- Update the story through an editing task if a negative example or end-to-end scenario is missing. Regenerate artifacts from the saved model, then run HTTP checks against an authorized service.
- A `fulfillment_request` exposes its completion condition, the confirming record and its breach conditions. Use a saved example to rehearse the consequences before deciding whether to model a remedy.

## MCP transport

From the intended editor, **文件 → 注册或更新 MCP 客户端…** previews changes
before updating the managed client entry. Cursor uses authenticated loopback
Streamable HTTP; Claude Desktop uses the packaged `mcp --stdio --bridge` command.
Focus the intended editor before connecting. The session is read-only and cannot
follow you to another workspace; reconnect from the intended editor after
expiry or closure. Register again after restarting Desktop. Do not share the
token or client configuration.

After standard MCP initialization, use `tools/list` and `get_state` to verify
the grant and workspace. For an independent workspace use
`evidence mcp --stdio --workspace .` (read-only by default). Explicit `--edit`
enables independent modeling; close other writers first. It does not inherit
desktop approvals or canvas state. Use `read_guide({})` for the bundled index
or pass one `path` for a guide. See [MCP configuration](../docs/en/how-to/ai-and-mcp.md#connect-mcp-clients).

## Application icons

After editing `build-assets/icon.svg`, run
`node apps/desktop/scripts/generate-icons.mjs` from the workspace root on macOS.
Commit the generated ICNS, ICO, and PNG alongside the SVG. The ICO contains
16, 24, 32, 48, and 256 px entries for the Windows app and installer.
Squirrel's Control Panel icon uses the public ICO on `main`, so land the icon
update there before making a release.

## Installer signing

The release runners enable signing and macOS notarization when the corresponding
credentials are configured. See [signing and release recovery](../../.agents/skills/desktop-release/references/signing-and-rollback.md).
