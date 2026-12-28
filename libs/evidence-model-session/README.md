# @evidence/model-session

用 `createModelSession` 打开不可变编辑会话。`dispatch` 将手工算子规划为变更，`preparePlan` 预检已有计划。两者在同一隔离草稿上执行各自的整批指令，成功发布后可整批撤销。会话不读写文件，不依赖 EML 编译器。

`@evidence/model-session/view` 提供只读投影。`@evidence/model-session/tool-recovery` 只加载 Zod，用于解析操作失败的位置和恢复建议。外部建模请求由运行时检查权限，不直接调度手工算子。

文档：[中文](../../apps/docs/libraries/evidence-model-session.md) · [English](../../apps/docs/en/libraries/evidence-model-session.md)
