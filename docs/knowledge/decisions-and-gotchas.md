# 架构决策记录（ADR）与踩坑备忘

> 记录关键技术取舍的原因与项目中的硬约束，避免后续迭代重复踩坑或推翻已有前提。

---

## ADR-001：保持根 `package.json` 纯净零依赖

- **背景**：QuestionFlow 同时作为 MiniMax Code Mini App 发布，官方校验与 `test/question-flow.test.mjs` 严格要求根 `package.json` 仅包含 `mcode` 字段且零第三方 npm 依赖。
- **决策**：所有新增能力（`.env` 加载、多模型网关、HTTP 反向代理、后台管理台）均使用 Node.js 内置模块实现，不向根目录引入 `dependencies`。

## ADR-002：采用 `<PREFIX>_API_KEY` 环境变量自动发现 + StepFun 优先默认

- **背景**：希望同时兼容 StepFun、DeepSeek、GLM、Gemini 等多个 OpenAI 兼容对话模型，部署时只需填入环境变量即可自动识别，且默认进入画布即可开聊（无需用户先注册第三方聚合平台，避免供应商绑定与首屏高门槛）。
- **决策**：
  - `scripts/provider-registry.mjs` 扫描所有 `<PREFIX>_API_KEY`，自动匹配内置预设 Base URL / 模型列表或读取 `<PREFIX>_BASE_URL` / `<PREFIX>_MODELS`。
  - 未显式指定 `DEFAULT_PROVIDER` 时，默认优先使用 `stepfun`。
  - 通过 `/admin`（受 `ADMIN_TOKEN` 保护）支持运行时开关、修改默认模型、新增自定义供应商与连通性测试，持久化到 `<dataDir>/provider-admin.json`。
  - TokenDance 同样作为标准预设项（`TOKENDANCE_API_KEY`）保留，未来需要时随时可配，不强制绑定。

## ADR-003：Web 网关与核心 MiniApp 分层（反向代理模式）

- **背景**：`miniapp/node/server.mjs` 需要保持对 MiniMax Code 宿主的纯粹兼容，不能掺杂 `/admin` 鉴权逻辑。
- **决策**：`scripts/web-server.mjs` 在内部回环随机端口拉起 `miniapp/node/server.mjs`，外层统一监听 `HOST:PORT`，负责 `/healthz`、`/admin`、`/admin/api/*`，其余请求（含 `/api/events` SSE 长连接）流式透传到核心服务。

---

## ADR-004：分享码用 HMAC 派生（账号 × 任务），而不是随机 ID

- **背景**：分享既要「同一份成果重复分享指向同一条内容」，又要「别人无法枚举别人的内容」。随机 ID 满足不了前者，自增序列/画布 ID 直接暴露满足不了后者。
- **决策**：`code = Crockford-Base32(HMAC-SHA256(accountSecret, accountId + "\u0000" + taskKey))` 取 60 bit，格式 `QF-XXXX-XXXX-XXXX`；`taskKey` 默认是 `boardId`，只分享圈选节点时是 `boardId#排序后的节点ID`。账号密钥只在 `dataDir/identity.json`，永不导出。
- **代价与边界**：换机器/清空 `dataDir` 即视为新账号（码会变），这是刻意的——本地应用没有账号中心，不做跨端身份伪造；分享码是**内容定位符**，不承担「仅指定人可见」的鉴权职责。

## ADR-005：`design.md` 作为可执行、可验收的设计事实源

- **背景**：纯形容词式设计文档无法约束 AI 生成质量，而整包抓取 CSS 又丢失决策逻辑；同时未确认的设计项容易被模型私自补默认值。
- **决策**：
  - `design.md` 严格对齐 **Google `DESIGN.md`（`version: alpha`）** 规范：YAML 头部使用标准顶级字段（`version` / `name` / `description` / `omitted` / `colors` / `typography` / `rounded` / `spacing` / `motion` / `components`）及 `{category.token}` 交叉引用语法，正文融合 Vercel 的冲突裁决优先级与 Levision 模板的创意北极星、风格拨盘、命名法则、Keep/Change/Do Not Copy 边界表与空间层叠表，按 `seed → draft → verified` 推进。
  - 专项维度（布局/皮肤/组件状态、交互/动效、多模型网关/部署）拆分到 `docs/design/` 子文档，每个子文档自带局部 YAML 参数块，避免主文件膨胀。
  - 确立「先改文档，再改代码」与减法原则，并将外部参考源沉淀在 `design.md` 末尾供方向探索使用。

---

## ADR-006：Web 多账号/20 次额度/TokenDance PKCE 与 MiniMax Code 宿主双模零冲突

- **背景**：Web 公网部署需要 20 次免费默认模型额度、额度用尽后引导升级/TokenDance 快速接入/自定义 API，同时保留 MiniMax Code Mini App 版直接复用宿主 API 的纯净体验；且 MiniMax Code 宿主会拦截进程内外部回环请求（返回 401），不适合在宿主内承接 OAuth 回调。
- **决策**：
  - `miniapp/node/server.mjs` 默认输出 `GET /api/runtime -> { mode: 'host' }`，仅在 `context.internalBridgeSecret` 存在时才校验并接受网关签名头 `x-qf-actor-id`，对 MiniMax Code 宿主 100% 透明无感。
  - 所有 Web 专属能力（`scripts/user-store.mjs` 的 `scrypt` 轻量账号、HttpOnly 会话、AES-256-GCM 密钥保险箱、20 次额度账本；`scripts/tokendance-oauth.mjs` 的 S256 PKCE 授权与模型同步）完全收口在 `scripts/`，根 `package.json` 继续保持零依赖。
  - 免费额度仅针对站点默认模型（`source: 'site'`）且在主线/旁路成功完成时扣次（Squash 提炼、报错、取消与用户自有 Key 均不扣次），配合 `inFlightFreeTurns` 防并发超发。

---

## ADR-007：混合双层 Intelligent UI（内联围栏 + 无同源沙箱）与零依赖多模态附件适配

- **背景**：希望在画布生成中支持类似 CopilotKit OpenIntelligentUI / Thesys OpenUI 的交互式可视化组件，同时支持 StepFun / DeepSeek 兼容的图片与文档附件上传，并把默认常驻大侧栏收起为悬停 3 快捷键浮条；但必须保持根 `package.json` 零依赖、全模型通用且兼容 MiniMax Code 宿主。
- **决策**：
  - Intelligent UI 采用内联语义围栏（```` ```qf-ui ```` 声明式学习组件 + ```` ```qf-widget ```` 自由沙箱 HTML/CSS/SVG/JS），不依赖 `tool_calls`，流式阶段用占位骨架防源码泄露，闭合后沙箱使用 `<iframe sandbox="allow-scripts">`（严格禁用 `allow-same-origin`）并通过 `postMessage` 联动高度与旁路派生。
  - 附件上传统一通过 `POST /api/attachments` 落盘到 `<actorDataDir>/uploads/`，Web 端对图片自动编码 OpenAI `image_url`，对富文档针对 DeepSeek / StepFun 优先尝试原生 `/files` 接口并以零依赖本地 ZIP+XML / PDF 文本提取兜底。
  - 左侧历史面板默认收缩为左上角 `36px` 按钮，悬停/聚焦展开「新建（`Alt+N`）」「历史消息（`Alt+H`）」「设置（`Alt+,`）」，历史列表转为滑出浮层抽屉，释放主画布空间。

---

## ADR-008：响应速度优化与前后端模块化拆分（零依赖前提）

- **背景**：随着 Web 认证/额度、Intelligent UI、附件上传和新手引导落地，`app.mjs` 膨胀至 3,100+ 行、`web-server.mjs` 膨胀至 1,100+ 行；同时高频 SSE `node.delta` 逐字重建整段 DOM + 触发 `ResizeObserver` 布局重排，且静态大文件（`styles.css` / `app.mjs`）每次请求均未压缩直读磁盘。
- **决策**：
  - **静态资源 Gzip + Weak ETag (`304`) 内存缓存**：`miniapp/node/server.mjs` 按文件 `mtimeMs` + `size` 缓存原文与 `gzipSync` 缓冲（自动感知本地热改），配合 `If-None-Match` 返回 `304`，显著降低首屏传输体积与刷新延迟。
  - **回环代理 Keep-Alive 连接池**：`scripts/web-server.mjs` 复用 `http.Agent({ keepAlive: true, maxSockets: 32 })`（SSE 长连接除外，`dispose()` 同步销毁），消除每次反代回环 TCP 握手开销。
  - **前端 rAF 帧合并与考点索引缓存**：`miniapp/client/app.mjs` 将 `node.delta` 局部渲染与 `ResizeObserver` 重排合并到每帧至多执行一次（`requestAnimationFrame`），并缓存 `branchedKeypointsMap` 避免高频全表扫描。
  - **模块化拆分**：从 `app.mjs` 抽离 `onboarding.mjs` 与 `web-account-ui.mjs`（同步加入 `STATIC_CLIENT_ALLOWLIST`），从 `web-server.mjs` 抽离 `web-http-helpers.mjs`，保持每个模块职责单一、易测易维护。

---

## ADR-009：Vercel Serverless + Neon HTTP SQL 零依赖云部署

- **背景**：需要将 QuestionFlow 一键部署到 Vercel（Serverless）并使用 Neon（Serverless PostgreSQL）做持久化，同时严守 ADR-001「根 `package.json` 纯净零依赖」以及 `miniapp/` 宿主无关约束。
- **决策**：
  - **零依赖 Neon HTTP SQL 适配器（`scripts/neon-kv.mjs`）**：直接使用 Node.js 内置 `fetch` 调用 Neon 官方 HTTPS SQL 接口（`https://<host>/sql` + `Neon-Connection-String`），自动建表 `qf_kv_store` 并提供通用 `{ get, set, del, list, ping }` KV 接口；不引入 `pg` 或 `@neondatabase/serverless` 到根 `package.json`。
  - **宿主无关的 `context.storage` 抽象**：`miniapp/node/store.mjs`、`miniapp/node/share.mjs` 与 `miniapp/node/server.mjs` 仅消费可选的通用 `storage` 回调，不感知 Neon；MiniMax Code 宿主与本地模式不传 `storage` 时 100% 沿用本地文件存储。
  - **Vercel 函数入口（`api/index.mjs` + `vercel.json`）**：`scripts/web-server.mjs` 拆分 `createWebHandler()` 供 `api/index.mjs` 直接复用暖实例；当检测到 `VERCEL=1` 时开启 `awaitTurnCompletion`，确保 `POST /api/boards/:id/ask` 在响应前完成生成并落库 Neon，防止 Serverless 函数响应后事件循环冻结。

---

## 常见踩坑备忘

1. **公网部署忘记配 `ADMIN_TOKEN`**：未配置 `ADMIN_TOKEN` 时，`/admin/api/*` 仅允许 `127.0.0.1` / `::1` 访问，公网请求会返回 `403` 以防裸奔。
2. **修改 `index.html` DOM ID 导致事件失效**：`miniapp/client/app.mjs` 强依赖元素 ID，修改时必须同步检查 `app.mjs` 与 `docs/knowledge/code-to-ui-map.md`。
3. **新增模型预设忘记验证 OpenAI 兼容路径**：`streamOpenAiCompatible` 拼接 `${baseUrl}/chat/completions`，`baseUrl` 末尾斜杠会自动去除，但不要重复拼 `/chat/completions`。
4. **案例页在 `/s/<code>` 下用相对资源路径会 404**：页面 URL 是子路径，`./styles.css` 会解析成 `/s/styles.css`。`share.html` 必须写绝对路径（`/styles.css`、`/share-view.mjs`）；新增阅读页资源时同样要进 `server.mjs` 的 `STATIC_CLIENT_ALLOWLIST`。
5. **`/share/:code` 与 `/s/:code` 必须成对存在**：Web 网关文档与部署说明写的是 `/share/:code`，核心规范路径是 `/s/:code`；改任一处都要保证两条路径都返回同一个阅读页（`test/share.test.mjs` 已锁定）。
6. **顶栏控件增多导致右侧按钮被挤出窗口**：`.qf-topbar` 必须裁切溢出，中区与右区各自 `overflow-x: auto`；否则点击被挤出的按钮时，浏览器会连带横向滚动整个页面，侧栏跟着被裁掉。
7. **分享反向操作要按账号校验**：`DELETE /api/shares/:code` 只允许发布者账号（`403 PERMISSION_DENIED`）；把案例文件复制到别的 dataDir 后仍不能撤销，避免「换机器就删得掉」。
8. **Web 网关内部桥接头必须先剥离再签名写入**：`scripts/web-server.mjs` 反代到内部 `server.mjs` 前必须删除客户端传入的任何 `x-qf-*` 头，再写入 `x-qf-bridge-secret` 与 `x-qf-actor-id`，严防访客伪造其他用户身份。
9. **TokenDance OAuth 事务 Cookie 必须绑定登录用户**：TokenDance 回调仅回传 `code` 或 `error`，服务端须同时校验 `qf_session` 与短期 `HttpOnly; SameSite=Lax` 的 `qf_td_tx` 事务归属并一次性销毁，防止 CSRF 与授权码重放。
10. **`qf-widget` 沙箱严禁加 `allow-same-origin`**：否则模型生成的脚本可以读取同源 `document.cookie` 或调用后端 API；所有宿主通信（高度同步、`qfBridge.askBranch`）只能经白名单校验的 `postMessage` 完成。
11. **新增前端 ESM 模块必须同步进 `STATIC_CLIENT_ALLOWLIST`**：如 `intelligent-ui.mjs`、`markdown-export.mjs`、`study-tools.mjs`、`onboarding.mjs`、`web-account-ui.mjs`，否则 `/board` 与 `/s/:code` 会 404。
12. **Windows 中文主机名运行 Vercel CLI 报 `ByteString` 错**：当系统 `COMPUTERNAME` 含中文时，`vercel login` / `vercel deploy` 会因非 ASCII HTTP 头崩溃；需在执行前通过 `NODE_OPTIONS="--require <ascii-hostname.cjs>"` 将 `os.hostname()` 覆写为纯 ASCII。
