# QuestionFlow 主设计文档（Master Design）

> 本文档定义 QuestionFlow 的顶层产品模型、架构边界与不可破坏的布局/交互不变量。细节规范拆分在 [`docs/design/`](./docs/design/) 附属次文档中，代码与前端区块的精确映射见 [`docs/knowledge/code-to-ui-map.md`](./docs/knowledge/code-to-ui-map.md)。

---

## 1. 产品心智模型

QuestionFlow 是面向深度学习与复杂问题探索的**分支对话画布**，核心由三部分组成：

1. **纯净主线脊柱（Trunk Spine）**：主对话沿单轴推进，AI 回复中自动以 `<kp>考点</kp>` 标注核心概念。不圈选旁路直接提问时，主线上下文保持纯净，不被枝节追问污染。
2. **隔离旁路小节点（Branch Nodes）**：点击任意 `<kp>` 考点派生旁路追问，支持多级深挖（孙节点），每个旁路拥有独立会话上下文。
3. **Git 式套索合并（Lasso Merge）**：按住右键（或切换左键套索模式）画圈选中一个或多个旁路小节点，按 `Squash 精简提炼` 或 `原文完整拼接` 合并回下一轮主线上下文。

---

## 2. 系统分层架构

```text
┌──────────────────────────────────────────────────────────────────────┐
│  前端 SPA (miniapp/client/)                                          │
│  index.html · styles.css · app.mjs · canvas-layout-lasso.mjs · kp    │
└───────────────────────────────┬──────────────────────────────────────┘
                                │ HTTP JSON + SSE (/api/events)
┌───────────────────────────────┴──────────────────────────────────────┐
│  共享核心后端 (miniapp/node/)                                         │
│  server.mjs · turn-runner.mjs · context-compiler.mjs · store · share │
└───────────────┬──────────────────────────────────┬───────────────────┘
                │ MiniMax Code Host (context.agent)│ Web Gateway (scripts/)
┌───────────────┴──────────────┐    ┌──────────────┴───────────────────┐
│  MiniMax Code Mini App       │    │  web-server.mjs + admin-ui.html  │
│  (根 package.json 零依赖)      │    │  provider-registry.mjs (ENV自动) │
└──────────────────────────────┘    └──────────────────────────────────┘
```

- **单一核心，多端复用**：MiniMax Code Mini App、Windows `.exe`、独立 Web 部署、DSH 插件共用同一套 `miniapp/node/` 与 `miniapp/client/`。
- **Web 网关外置**：多模型环境变量自动发现（`STEPFUN_API_KEY` / `DEEPSEEK_API_KEY` / `GLM_API_KEY` 等）、后台管理 `/admin`、健康检查 `/healthz` 全部封装在 `scripts/` 层，不侵入 `miniapp/` 宿主规范。

---

## 3. 核心设计不变量（防回归红线）

1. **布局防重叠**：主线节点与旁路节点坐标由 `canvas-layout-lasso.mjs` 统一计算，任何视图（拓扑/星图/多栏）与方向（竖排/横排）切换不得出现卡片重叠或连线断链。
2. **流式标签安全**：`<kp>` 考点标签在 SSE 任意字节切片下不得向用户泄露半截原始标签，必须经过 `kp-parser.mjs` 状态机渲染。
3. **落盘优先于终态广播**：节点创建、流式落盘、终态切换必须先经 `store.mjs` 持久化，再通过 SSE 广播给前端。
4. **默认即用、不强绑单一供应商**：独立 Web 部署进入 `/board` 默认即走已配置的 OpenAI 兼容对话模型（优先 StepFun，支持多厂商环境变量自动发现与 `/admin` 动态切换），不强制用户先注册第三方网关。
5. **文档与代码同步**：改动上述任何设计或前端结构后，必须按 [`AGENTS.md`](./AGENTS.md) 同步更新对应次文档与知识库映射。
6. **分享码即身份指纹**：分享码必须是 `Crockford-Base32(HMAC-SHA256(账号密钥, 账号ID + \u0000 + 任务ID))` 取 60 bit 的确定性派生值（`QF-XXXX-XXXX-XXXX`），不得改为随机 ID；同一账号对同一份画布重复保存分享必须返回同一个码（只刷新快照）。快照必须剔除会话 ID、模型选型、视口与运行期状态。案例页规范路径 `/s/:code`，长别名 `/share/:code` 必须同时可用（Web 网关如实透传）。

---

## 4. 附属次文档索引

| 次文档 | 职责范围 |
|---|---|
| [`docs/design/frontend-layout-and-theme.md`](./docs/design/frontend-layout-and-theme.md) | 顶栏/侧栏/画布/底部输入区的空间结构、三视图（拓扑/星图/多栏）、横竖排与双主题规范 |
| [`docs/design/interaction-and-motion.md`](./docs/design/interaction-and-motion.md) | 左键平移与考点派生、右键套索、合并坞站（Squash/Raw）、动效节奏与 SSE 增量渲染 |
| [`docs/design/model-gateway-and-deploy.md`](./docs/design/model-gateway-and-deploy.md) | `<PREFIX>_API_KEY` 环境变量自动发现、StepFun 默认接入、`/admin` 后台与 Docker/Render 部署 |

## 5. 项目知识库索引

- 总目录：[`docs/knowledge/README.md`](./docs/knowledge/README.md)
- 代码 ↔ 前端区块映射表：[`docs/knowledge/code-to-ui-map.md`](./docs/knowledge/code-to-ui-map.md)
- 架构决策与踩坑记录：[`docs/knowledge/decisions-and-gotchas.md`](./docs/knowledge/decisions-and-gotchas.md)
