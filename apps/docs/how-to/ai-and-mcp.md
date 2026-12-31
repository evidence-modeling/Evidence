---
title: 配置 AI 建模助手与外部 MCP 客户端
description: 为桌面内置 Pi 配置云端模型或本地端点，并通过 MCP 接入 Cursor 或 Claude Desktop。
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

# 配置 AI 建模助手与外部 MCP 客户端

**Pi** 是工作台内置助手，按短任务运行。外部客户端另走授权 MCP 连接，不替换 Pi，也不获得用户批准修改的权限。

## 配置内置 Pi（云端模型与本地 Ollama）

1. 点击桌面顶栏的 AI 状态徽标，直接打开「设置」中的「AI 模型服务」。也可以按 `Cmd/Ctrl+,` 打开设置，再选中该页。
2. **使用远端模型服务**：选择提供商和认证方式，再选模型与思考级别。
   - **订阅登录**：选择 OpenAI（ChatGPT）、GitHub Copilot（github.com）或 Kimi Code，在系统浏览器中授权。若出现设备码，按页面提示输入；若 ChatGPT 授权后没有自动返回，复制浏览器地址栏里的完整回调地址，在设置中提交。可用模型和额度以提供商的账户权限为准。
   - **API Key**：输入密钥，或使用启动环境中的对应变量。订阅与 API Key 分开计费。登录失效时请重新登录；退出登录只移除本机授权，不会取消订阅，也不会自动改用 API Key。
3. **使用本地 Ollama / OpenAI 兼容端点**：
   - 先在本机启动 Ollama，并拉取支持工具调用（Tool Calling）的模型。
   - 在配置界面点击「添加自定义端点」，填写：
     - **显示名称**：如 `Local Ollama`
     - **提供商 ID**：未被占用的标识（如 `local-ollama`）
     - **协议**：`openai-completions`
     - **接口地址**：`http://127.0.0.1:11434/v1`
     - **模型 ID**：本机已拉取的实际模型名
   - 本地端点允许将 API Key 留空。
4. 点击 **「测试连接」**：工作台会用当前草稿执行一次真实的流式工具调用。密钥和自定义端点分别用「保存密钥」和「保存端点」保存。选好模型与思考深度后，点「保存默认模型」。已配置不代表连接测试通过。关闭设置不会撤销已保存的密钥、端点或已完成的登录操作。
5. 选中故事或步骤，在「先讨论」或「仅讨论」下只读提问。要让 AI 改模型，选「提出修改」或「编辑模型」，核对范围后再发送。手工纠正卡片的授权不会改变 AI 权限。

::: info 凭据与配置存储位置
Pi 的配置保存在应用数据目录下的 `pi-agent/`。桌面端使用 Electron `safeStorage` 加密保存 API Key 和订阅凭据；若系统密钥环不可用，凭据只保留在内存中，退出应用后需重新配置。

「清除本机密钥」不会撤销提供商处的密钥，也不删除环境变量。「移除端点」会同时移除该端点的本机配置和已保存的密钥。确认前请核对提供商名称或端点地址；点「取消」或按 Esc 不会删除。
:::

## 通过 MCP 连接 Cursor 或 Claude Desktop {#connect-mcp-clients}

1. 先启动一次客户端，再在 Evidence 中打开要授权的项目。从该编辑窗口选择「文件 → 注册或更新 MCP 客户端…」，核对项目、目标文件与权限再确认。Evidence 只更新客户端配置中的 `mcpServers.evidence-desktop` 条目。
   - Cursor：`~/.cursor/mcp.json`
   - Claude Desktop（macOS）：`~/Library/Application Support/Claude/claude_desktop_config.json`
   - Claude Desktop（Windows）：`%APPDATA%\Claude\claude_desktop_config.json`
2. 使用生成的连接配置。Cursor 通过 Streamable HTTP 连接本机 `/modeling` 端点，使用 Bearer 令牌。Claude Desktop 启动随包的 `mcp --stdio --bridge`，由桥接跟踪远端 HTTP 会话。自定义 stdio 客户端使用桥接时，从本次注册设置 `EVIDENCE_MCP_HTTP_URL` 和 `EVIDENCE_MCP_BEARER_TOKEN`，不传 `--workspace`、`--flow` 或 `--edit`。不要公开凭据和客户端配置。桌面重启后重新注册，以更新地址和令牌。
3. 聚焦目标编辑器再连接。重载后查看 `tools/list`，用 `{}` 调用 `get_state` 核对模型、模式和选区。桌面连接只读，绑定连接时选中的编辑器；关闭窗口会撤销权限，会话也会过期。换项目或会话过期时从目标编辑器重连，不沿用旧引用。没有选区就用 `inspect` 查目标故事或凭证。要编辑或批准提案，请用[画布 AI 对话](./ingestion-and-progressive-modeling)。

独立客户端可在工作区根目录运行 `evidence mcp --stdio --workspace .`，默认只读，不继承桌面选区或批准。用 `--flow <id>` 选定已保存的故事。仅对可信写客户端，在关闭此项目的其他写入进程后显式添加 `--edit`。该写连接没有审批入口；遇到需要批准的变更，请在可信桌面或交互终端里核对并提交，不要在 MCP 上重发。

## 使用建模工具 {#use-modeling-tools}

完成标准 MCP 初始化后，用 `tools/list` 查看本次授权的工具和输入 Schema，再用 `get_state` 核对工作区。用 `read_guide({})` 打开内置指南索引，也可传入一个 `path` 读取指定条目。工具清单和示例见 [MCP 工具清单与边界](../reference/mcp-tools)。提交后若断线，先查证原操作，不要重发。

演练无法唯一绑定凭证时，用步骤的绑定和来源查看实例 ID、来源步骤与引用路径。同一原单通过多条路径传入仍是一个实例；金额和时点相同的两张原单不能合并。用业务原件纠正歧义或缺项后再重放。
