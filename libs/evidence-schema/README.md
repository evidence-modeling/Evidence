# @evidence/schema

FM 源模型与故事原稿的 AST 类型、Zod v4 结构校验与 JSON Schema 契约（`platform:universal`）。故事派生程序、操作语义、跨对象校验和只读领域查询从 [`@evidence/model-core`](../evidence-model-core/README.md) 导入。

完整文档：[`apps/docs/libraries/evidence-schema.md`](../../apps/docs/libraries/evidence-schema.md) · [English](../../apps/docs/en/libraries/evidence-schema.md)

Zod v4 为唯一实现：JSON 数据比较使用 `equalJsonData()`，FM 时间戳使用 `TimestampSchema`。不提供旧导出的别名。

修改契约后运行 `pnpm schemas:generate` 重新生成 `schemas/*.schema.json`（八份源契约与 model-core 定义的编译模型、属性追溯）；测试会检查生成产物是否同步。

```sh
pnpm nx run-many -t build,test,typecheck,lint -p evidence-schema
```
