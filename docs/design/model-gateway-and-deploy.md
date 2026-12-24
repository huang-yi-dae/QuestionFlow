# 次文档：多模型网关、后台管理与部署架构

> 所属主文档：[`design.md`](../../design.md) · 核心实现：[`scripts/provider-registry.mjs`](../../scripts/provider-registry.mjs)、[`scripts/web-server.mjs`](../../scripts/web-server.mjs)

---

## 1. 环境变量自动发现协议

`scripts/provider-registry.mjs` 启动时自动加载 `.env.local` → `.env`（不覆盖系统已注入的环境变量），并扫描所有符合 `^([A-Z0-9][A-Z0-9_]*)_API_KEY$` 的环境变量（自动跳过 `ADMIN_`、`SESSION_`、`HMAC_` 等内部前缀）：

| 环境变量 | 是否必填 | 说明 |
|---|---|---|
| `<PREFIX>_API_KEY` | 必填 | 触发自动发现；如 `STEPFUN_API_KEY`、`DEEPSEEK_API_KEY`、`GLM_API_KEY`、`GEMINI_API_KEY` |
| `<PREFIX>_BASE_URL` | 可选 | OpenAI 兼容网关地址；常见厂商（StepFun / DeepSeek / GLM / OpenAI / Kimi / MiniMax / Qwen / Gemini / TokenDance）内置默认地址 |
| `<PREFIX>_MODEL` / `<PREFIX>_MODELS` | 可选 | 单模型或逗号分隔多模型列表；未填时使用内置预设列表 |
| `<PREFIX>_DISPLAY_NAME` | 可选 | 前端下拉框和后台管理页的显示名称 |
| `<PREFIX>_ENABLED` | 可选 | `false` / `0` 时启动默认停用 |

### 默认模型解析优先级

1. 后台管理页保存的 `defaultTrunk`（持久化在 `<dataDir>/provider-admin.json`）
2. 全局环境变量 `DEFAULT_PROVIDER` / `DEFAULT_MODEL`
3. 若已配置 `STEPFUN_API_KEY`，**默认优先选择 StepFun**
4. 其余已启用供应商的第一个可用模型
5. 均未配置时，自动降级为内置流式演示导师（Demo-Tutor）

---

## 2. Web 端轻量账号、20 次免费额度、TokenDance PKCE 与自定义 API

> 仅在独立 Web 网关（`scripts/web-server.mjs`）模式下启用；在 MiniMax Code 宿主下运行 `miniapp/node/server.mjs` 时，`GET /api/runtime` 返回 `mode: 'host'`，直接复用宿主 `context.agent` 模型与额度，不启用任何登录、计数或弹窗。

### 2.1 轻量账号与加密密钥保险箱（`scripts/user-store.mjs`）

- 零依赖实现（`node:crypto` + `node:fs/promises`）：用户名/邮箱 + 密码（`scrypt` 随机盐哈希 + `timingSafeEqual`）；登录签发 `HttpOnly; SameSite=Lax` Cookie（`qf_session`），服务端仅存 Token SHA-256 哈希。
- 用户绑定的 TokenDance Key 与自定义 API Key 使用 **AES-256-GCM** 加密保存于 `<dataDir>/users-auth.json`（主密钥取自 `AUTH_SECRET` 或自动生成的 `<dataDir>/auth-secret.key`），任何接口永不回传明文 Key。
- Web 端通过内部进程签名头（`x-qf-bridge-secret` + `x-qf-actor-id`）将登录用户透传给核心服务，实现按账号隔离 `<dataDir>/users/<userId>/` 画布数据与 SSE 广播；未登录游客可只读浏览示例画布与 `/s/:code` 分享页，发起写操作/提问返回 `401 AUTH_REQUIRED`。

### 2.2 游客 5 次体验、注册 20 次免费额度与每日 10 次自动补充

- **游客模式（`POST /api/auth/guest`）**：点击「以游客身份登录」签发隔离的游客会话（`gst_*`），默认赠送 **5 次** 站点模型免费对话（可通过 `GUEST_QUOTA_LIMIT` 覆盖）；用完后返回 `402 QUOTA_EXCEEDED` 并引导注册正式账号。
- **注册账号初始额度**：站点默认模型（`source: 'site'`）向每个新注册账号赠送 **20 次** 免费对话（可通过 `FREE_QUOTA_LIMIT` 覆盖）。
- **每日 10 次自动补充**：当注册账号的 20 次初始额度全部用完后，从次日起每天（按 UTC+8 自然日 0 点重置）自动获得 **10 次** 免费对话额度（可通过 `DAILY_QUOTA_LIMIT` 覆盖）。
- 计费规则：主线与旁路成功完成（`status === 'finished'`）各计 1 次；Squash 内部前置提炼、生成报错或手动中止不扣次；内存维护 `inFlightFreeTurns` 防止并发超发；达上限时 `POST /api/boards/:id/ask` 直接返回 `402 QUOTA_EXCEEDED`。
- 用户接入的 **TokenDance（`providerId: 'user-tokendance'`）** 与 **自定义 OpenAI 兼容 API（`providerId: 'user-custom:<id>'`）** 完全不消耗站点免费额度，且在顶栏主线/小段下拉框分组展示、支持自由混搭。

### 2.3 TokenDance S256 PKCE 快速接入（`scripts/tokendance-oauth.mjs`）

- `GET /auth/tokendance/start`：校验登录态，生成 S256 PKCE `code_verifier`/`code_challenge` 并绑定短期 `HttpOnly` 事务 Cookie `qf_td_tx`（10 分钟过期），重定向至 `https://tokendance.space/auth?callback_url=...&code_challenge=...&code_challenge_method=S256&key_name=QuestionFlow`（`callback_url` 优先取 `PUBLIC_BASE_URL`）。
- `GET /auth/tokendance/callback`：校验会话与事务一致性后调用 `POST https://tokendance.space/portal/api/v1/auth/keys` 换取用户专属 Key 并加密入库，同步拉取 `GET https://tokendance.space/gateway/v1/models`（筛选 `openai:chat-completions`，缓存 10 分钟），再通过 `postMessage` 通知画布完成切换。
- 兜底与恢复：提供 `POST /api/user/providers/tokendance/manual` 手动绑定 Key；运行时解析响应头 `TokenDance-Recovery-Action` 映射为 `TOKENDANCE_TOP_UP` / `TOKENDANCE_REAUTH` / `TOKENDANCE_QUOTA`。

### 2.4 用户级 API 路由与新增环境变量

- 认证：`GET /api/runtime`、`GET /api/account/status`、`POST /api/auth/register`、`POST /api/auth/login`、`POST /api/auth/guest`、`POST /api/auth/logout`
- 画布备份：`POST /api/boards/import`（导入 `.qf.json` 无损画布备份）
- 模型接入：`GET /api/user/providers`、`POST /api/user/providers/custom`、`POST /api/user/providers/custom/test`、`DELETE /api/user/providers/custom/:id`、`POST /api/user/providers/tokendance/manual`、`POST /api/user/providers/tokendance/refresh`、`DELETE /api/user/providers/tokendance`
- 新增环境变量：`GUEST_QUOTA_LIMIT`（默认 `5`）、`FREE_QUOTA_LIMIT`（默认 `20`）、`DAILY_QUOTA_LIMIT`（默认 `10`）、`AUTH_SECRET`（AES-256-GCM 主密钥）、`PUBLIC_BASE_URL`（公网 OAuth 回调根地址）、`ALLOW_LOCAL_CUSTOM_API`（默认关闭，设为 `1` 允许自定义 API 访问本机回环地址）。

### 2.5 多模态与文档附件适配（StepFun / DeepSeek）

- 上传与读取：`POST /api/attachments`（JSON base64 上传，图片 ≤10 MB、文档 ≤15 MB）、`GET /api/attachments/:attId`（按账号隔离读取）。
- 模型适配（`scripts/provider-attachments.mjs` + `miniapp/node/attachments.mjs`）：
  - 图片（PNG/JPG/GIF/WebP）：转为 OpenAI 标准 `image_url`（base64 data URL）多模态消息；
  - 文本与代码（TXT/MD/CSV/JSON/常见代码）：UTF-8 提取直入上下文；
  - 富文档（PDF/DOCX/PPTX/XLSX）：DeepSeek 优先 `POST /files` 获取 `file_id` 引用；StepFun 优先 `POST /files`（`purpose=file-extract`）+ `GET /files/{id}/content`；不支持 `/files` 的网关或本地模式自动降级至零依赖本地 ZIP+XML / PDF 文本提取。

---

## 3. 后台管理（`/admin` 与 `/admin/api/*`）

- **访问保护**：
  - 配置了 `ADMIN_TOKEN` 时，所有 `/admin/api/*` 必须携带 `Authorization: Bearer <ADMIN_TOKEN>`（常量时间比对）。
  - 未配置 `ADMIN_TOKEN` 时，仅允许本机回环地址（`127.0.0.1` / `::1`）访问，公网访问直接返回 `403`。
- **安全脱敏**：接口永不向浏览器返回完整 API Key，仅返回脱敏摘要（如 `sk-1••••abcd`）。
- **核心接口**：
  - `GET /admin/api/providers`：查看自动发现的 ENV 供应商 + 运行时覆盖 + 当前默认模型 + Vercel 同步配置状态
  - `POST /admin/api/providers`：启用/停用、修改模型列表/BaseURL，或新增运行时供应商（若配置了 `VERCEL_TOKEN` + `VERCEL_PROJECT_ID` 且开启同步，自动调用 Vercel REST API upsert 环境变量；否则保存到管理员本地配置 `<dataDir>/provider-admin.json`）
  - `POST /admin/api/providers/models`：请求供应商 OpenAI 兼容 `GET /models` 自动拉取可用模型列表
  - `DELETE /admin/api/providers/:id`：删除运行时供应商，或还原 ENV 供应商的默认配置
  - `POST /admin/api/defaults`：设置主线与旁路共用的默认模型
  - `POST /admin/api/providers/test`：发起真实最小请求测试连通性与延迟

---

## 4. 部署形态

| 方式 | 启动方式 | 适用平台 |
|---|---|---|
| **本地开发** | `node scripts/standalone-dev.mjs`（绑定 `127.0.0.1:4320`） | 本地预览、联调 |
| **Node 直接部署** | `node scripts/web-server.mjs`（默认 `0.0.0.0:4320`，支持 `PORT`） | Render (`render.yaml`)、Railway、VPS |
| **Docker 部署** | 根目录 `Dockerfile`（默认 `PORT=7860`，挂载 `/data`） | Hugging Face Spaces、Fly.io、Zeabur、ClawCloud、自有容器 |
| **Vercel + Neon 部署** | `vercel.json` + `api/index.mjs`（Serverless Function）+ `DATABASE_URL`（Neon HTTP SQL） | Vercel Serverless + Neon PostgreSQL |

健康检查端点：`GET /healthz`，返回 `{ ok, mode, storage, live, modelCount, defaultModel }`；携带 `?db=1` 时额外执行 Neon `SELECT 1` 探活并返回 `{ dbOk, dbLatencyMs }`。

### 4.1 Vercel Serverless + Neon PostgreSQL 架构（零依赖持久化）

- **零依赖原则**：根 `package.json` 保持 MiniMax Code Mini App `schemaVersion: 2` 纯净零依赖；`scripts/neon-kv.mjs` 通过 Node.js 22 内置 `fetch` 直接调用 Neon 官方 Serverless HTTP SQL API（`https://<neon-host>/sql` + `Neon-Connection-String`），自动建表 `qf_kv_store (key TEXT PRIMARY KEY, value JSONB, updated_at TIMESTAMPTZ)`。
- **持久化覆盖**：当环境变量存在 `DATABASE_URL`（或 `POSTGRES_URL` / `NEON_DATABASE_URL`）时，自动启用 Neon KV 后端，持久化用户账号/会话/额度/加密密钥（`auth/users-auth`）、后台模型覆盖（`admin/provider-admin`）、按用户隔离的画布与元数据（`boards/<actorId>/*`）以及公开分享案例（`shares/*`）。未配置 `DATABASE_URL` 时 100% 保持本地文件系统行为。
- **Serverless 请求入口**：`api/index.mjs` 通过 `scripts/web-server.mjs` 导出的 `createWebHandler()` 复用模块级暖实例直接分发 `(req, res)`（无需额外外层监听端口）；在 Vercel 环境（`VERCEL=1`）下，`POST /api/boards/:id/ask` 在响应前等待本回合完成并落库 Neon，避免 Serverless 实例提前冻结导致生成截断。
- **环境变量**：`DATABASE_URL`（Neon 连接串）、`AUTH_SECRET`（必填，防止多实例密钥漂移）、`ADMIN_TOKEN`（保护 `/admin`）、`PUBLIC_BASE_URL`（用于 TokenDance OAuth 回调）及模型 `<PREFIX>_API_KEY`。

### 公开案例路径（分享面）

| 路径 | 行为 | 说明 |
|---|---|---|
| `GET /s/:code` | 反代到核心，返回只读案例阅读页 | **规范路径**，前端「打开案例页」与 `shareRes.url` 均使用它 |
| `GET /share/:code` | 同页面的长别名 | 与 `/s/` 同源同壳，避免部署文档与实际路由不一致 |
| `GET /styles.css`、`/share-view.mjs`、`/share.html` | 反代到核心静态白名单 | 阅读页使用绝对路径，正因为页面位于 `/s/` 子路径下 |
| `POST /api/cases/:code/import` | 反代到核心 | 导入后在同一 `dataDir` 里成为可继续对话的新画布 |

网关与 MiniApp 核心共用同一 `dataDir`，因此同一个分享码在 Mini App、`/board` 与 Web 部署三处指向同一条案例；取消分享对三者同时生效。
