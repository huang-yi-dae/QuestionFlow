# QuestionFlow Agent 协作规则

> 本文件保持极简，仅保留不可违背的铁律与文档入口。

## 1. 最重要规则：先改文档，再改代码（改代码必同步文档）

[`design.md`](./design.md) 是项目的设计事实源（按 `seed → draft → verified` 维护）。**凡是发现需要修改的设计/行为，或修改了代码、视觉参数、布局、交互、模型配置、接口与部署方式，须先更新对应文档再落代码（至少任务结束前完全同步）：**

- 全局视觉参数、布局不变量、冲突优先级或 `omitted` 项变化 → 更新 [`design.md`](./design.md)（严禁猜测 `omitted` 中的未确认项）
- 前端布局、主题、交互、动效或网关部署变化 → 更新 [`docs/design/`](./docs/design/) 对应次文档
- 代码文件、DOM ID、核心函数与前端区域对应关系变化 → 更新 [`docs/knowledge/code-to-ui-map.md`](./docs/knowledge/code-to-ui-map.md)
- 新增架构决策或踩坑经验 → 记录到 [`docs/knowledge/decisions-and-gotchas.md`](./docs/knowledge/decisions-and-gotchas.md)

## 2. 仓库硬约束

- **根 `package.json` 保持纯净零依赖**：必须满足 MiniMax Code Mini App `schemaVersion: 2` 规范，禁止向根 `package.json` 添加第三方依赖或额外字段。
- **核心与部署分层**：`miniapp/` 为多端共享核心（不引入宿主专有假设）；独立 Web 服务、环境变量自动发现与 `/admin` 后台位于 `scripts/`。
- **变更后必跑测试**：`node --test test/*.test.mjs` 全部通过后才算完成。

## 3. 文档导航

- 主设计文档（设计事实源）：[`design.md`](./design.md)
- 项目知识库与代码映射：[`docs/knowledge/README.md`](./docs/knowledge/README.md)
