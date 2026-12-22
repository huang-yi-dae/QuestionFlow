# QuestionFlow 项目知识库

> 本目录用于沉淀项目的结构化知识、代码与前端区块的精确映射以及关键架构决策，确保后续开发（无论是人还是 AI Agent）都能快速定位、改而不乱。

## 目录索引

| 文档 | 用途 | 何时必须更新 |
|---|---|---|
| [`code-to-ui-map.md`](./code-to-ui-map.md) | **代码 ↔ 前端区域映射表**：每一块前端界面对应哪个 HTML 区块、CSS 样式、JS 函数与后端接口 | 增删改任何 UI 区域、DOM ID、交互逻辑或 API 路由时 |
| [`decisions-and-gotchas.md`](./decisions-and-gotchas.md) | **架构决策（ADR）与踩坑备忘**：记录“为什么这样设计”以及容易破坏的约束 | 做出新架构取舍、踩到新坑或变更部署/模型方案时 |

## 关联顶层文档

- Agent 协作规则：[`AGENTS.md`](../../AGENTS.md)
- 主设计文档：[`design.md`](../../design.md)
- 附属设计次文档：[`docs/design/`](../design/)
- 历史立项与宿主适配文档：[`docs/01-PRD.md`](../01-PRD.md)、[`docs/02-Architecture-and-Host-Adaptation.md`](../02-Architecture-and-Host-Adaptation.md)
