# evidence-agent

- [`createPiModelingRunner`](src/harness/piModelingRunner.ts) 每轮开启新的内存 Pi 会话。宿主按权限提供建模工具和已核验的局部事实，支持按路径读取内置指南、取消、修补和结果查证。旧对话可供用户查阅，不作为下一轮推理输入；没有自动滚动摘要。
- `completion/` 为叙事和文档摄入提供单次补全。桌面端注入其隔离模型配置，独立调用使用提供商环境变量，也可用 `EVIDENCE_PI_AGENT_DIR` 指定模型配置目录。

建模工具及任务事件定义在 `@evidence/protocol/modeling`，授权和来源复核由 `@evidence/runtime/modeling` 执行。独立的 Node 传感器与阶段门禁引擎位于 `evidence-sensors`，诊断契约与索引位于 `evidence-model-core`。

```bash
pnpm exec nx test evidence-agent
```

测试用本地模型服务验证工具调用、取消与脱敏观测；真实模型评测另见[工作台评测](../evidence-evals/README.md)。
