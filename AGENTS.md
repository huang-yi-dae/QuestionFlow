# QuestionFlow Agent 协作规则

> 本文件保持极简，仅保留不可违背的铁律与文档入口。

## 1. 最重要规则：改代码必同步文档

**凡是在本仓库中发现了需要修改的内容，或修改了代码、布局、交互、模型配置、接口与部署方式，任务结束前必须同步更新对应的文档：**

- 全局架构 / 布局不变量变化 → 更新 [`design.md`](./design.md)
- 前端布局、主题、交互、动效变化 → 更新 [`docs/design/`](./docs/design/) 对应次文档
- 代码文件、DOM ID、核心函数与前端区域对应关系变化 → 更新 [`docs/knowledge/code-to-ui-map.md`](./docs/knowledge/code-to-ui-map.md)
- 新增架构决策或踩坑经验 → 记录到 [`docs/knowledge/decisions-and-gotchas.md`](./docs/knowledge/decisions-and-gotchas.md)

## 2. 仓库硬约束

- **根 `package.json` 保持纯净零依赖**：必须满足 MiniMax Code Mini App `schemaVersion: 2` 规范，禁止向根 `package.json` 添加第三方依赖或额外字段。
- **核心与部署分层**：`miniapp/` 为多端共享核心（不引入宿主专有假设）；独立 Web 服务、环境变量自动发现与 `/admin` 后台位于 `scripts/`。
- **变更后必跑测试**：`node --test test/*.test.mjs` 全部通过后才算完成。

## 3. 文档导航

- 主设计文档：[`design.md`](./design.md)
- 项目知识库与代码映射：[`docs/knowledge/README.md`](./docs/knowledge/README.md)
