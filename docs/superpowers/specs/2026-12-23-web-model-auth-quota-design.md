# QuestionFlow Web 端模型接入、20 次免费额度与双模共存设计规格

- **日期**：2026-12-23
- **状态**：Implemented & Verified（已落代码并通过全部 20 项自动化测试）
- **适用范围**：QuestionFlow Web 独立部署（`scripts/`）+ 共享前端（`miniapp/client/`）+ 最小向后兼容核心透传（`miniapp/node/`）

---

## 1. 背景与目标

1. **Web 端模型分层与免费体验额度**：
   - 新用户在 Web 端默认使用站点配置的默认模型（如 StepFun），享有 **20 次免费对话额度**（主线或旁路成功完成各计 1 次；Squash 内部提炼、请求失败或手动中止不扣次）。
   - 额度耗尽时，在建卡前直接拦截并弹出 **额度用尽弹窗**：主视觉并列给出 **「升级」**（现阶段展示 *"Pro 套餐即将开放，可先通过 TokenDance 或自定义 API 继续使用"* 占位提示）与 **「接入 TokenDance」**（一键 S256 PKCE 授权），两者正下方以居中一行小字提供 **「接入自定义 API」** 入口。
   - 未用完 20 次之前，用户也可随时通过顶栏「额度/模型接入」胶囊主动接入 TokenDance 或添加 1～多组自定义 OpenAI 兼容 API，并在顶栏主线/小段模型下拉框中自由切换；使用自有 Key 不消耗免费额度。
2. **轻量账号体系（零第三方 npm 依赖）**：
   - 用户名/邮箱 + 密码注册登录，未登录游客可先浏览示例画布，发起提问或点击顶栏登录按钮时弹出轻量登录/注册框；已登录用户的画布数据按账号隔离。
3. **同仓兼容 MiniMax Code Mini App（零冲突）**：
   - 根 `package.json` 保持纯净零依赖（仅含 `mcode` 字段）。
   - 在 MiniMax Code 宿主下直接运行 `miniapp/node/server.mjs`，复用宿主 `context.agent` 对话机制与模型额度，不启用账号拦截、不计 20 次额度、不显示 Web 端额度与接入弹窗。

---

## 2. 系统架构与双模隔离（方案 A）

```text
浏览器 SPA (miniapp/client/: index.html · styles.css · app.mjs)
  │  启动探测 GET /api/runtime
  ├── [mode = 'host'] ──▶ MiniMax Code 宿主直连 miniapp/node/server.mjs
  │                        └── 复用宿主 context.agent（无登录、无额度限制、原目录存储）
  └── [mode = 'web']  ──▶ scripts/web-server.mjs (Web 网关层)
                           ├── /api/runtime, /api/auth/*, /api/account/status
                           ├── /auth/tokendance/start, /auth/tokendance/callback
                           ├── /api/user/providers*, /admin*, /healthz
                           ├── scripts/user-store.mjs       (账号、会话、额度账本、AES-256-GCM 密钥保险箱)
                           ├── scripts/tokendance-oauth.mjs (S256 PKCE 授权 + 模型目录缓存)
                           ├── scripts/provider-registry.mjs(站点 ENV/Admin 模型池 + 流式调用 + 恢复头解析)
                           └── 内部签名透传 (x-qf-bridge-secret + x-qf-actor-id)
                                 └──▶ miniapp/node/server.mjs (按 actorId 隔离用户画布与 SSE 广播)
```

### 2.1 双模零冲突约定
- **`GET /api/runtime`**：
  - `miniapp/node/server.mjs` 默认返回 `{ mode: 'host', authRequired: false, quotaEnabled: false, customApiEnabled: false, tokendanceEnabled: false }`。
  - `scripts/web-server.mjs` 拦截 `/api/runtime`，返回 `mode: 'web'` 及当前登录状态、剩余额度、TokenDance 绑定摘要与自定义 API 列表（不含明文 Key）。
- **内部签名桥接头**：
  - `scripts/web-server.mjs` 启动时生成进程内随机 32B 密钥 `internalBridgeSecret` 传给 `miniAppContext`。
  - 每次反代前先剥离外部客户端传入的任何 `x-qf-*` 请求头，再写入 `x-qf-bridge-secret` 与 `x-qf-actor-id`（已登录为 `usr_xxx`，未登录为 `guest`）。
  - `miniapp/node/server.mjs` 仅在 `context.internalBridgeSecret` 存在且常量时间校验通过时才读取 `x-qf-actor-id`：
    - `usr_xxx`：画布存储隔离至 `<dataDir>/users/<actorId>/`；SSE 广播按 `actorId` 隔离；分享发布/列表/撤销按 `ownerId = actorId` 绑定；调用 `context.agent.models({ actorId })` 和 `context.agent.run(input, { signal, onEvent, actorId, isInternalPrepass })`。
    - `guest`：允许只读预览示例画布与公开案例 `/s/:code`；所有写接口返回 `401 AUTH_REQUIRED`。
  - 在 MiniMax Code 宿主中 `context.internalBridgeSecret` 为 `undefined`，`server.mjs` 100% 沿用原始行为，且向 `context.agent.models()` / `context.agent.run()` 传递的参数与官方 `miniapp-api.ts` 契约完全一致（不附带额外键）。

---

## 3. 核心模块设计

### 3.1 `scripts/user-store.mjs`（轻量账号、额度账本、加密密钥保险箱）
- **零依赖实现**：仅使用 `node:crypto`、`node:fs/promises`、`node:path`。
- **账号与会话**：
  - 用户名/邮箱归一化去重（trim + lowercase 作为查找键，保留原始显示名），长度 3～64；密码最少 6 位，使用 `crypto.scryptSync` + 16B 随机盐存储，校验采用 `crypto.timingSafeEqual`。
  - 登录/注册生成 32B 随机 Session Token，写入 `HttpOnly; SameSite=Lax; Path=/` Cookie（`qf_session`，HTTPS 或 `X-Forwarded-Proto: https` 时附带 `Secure`）；服务端仅存 Token 的 SHA-256 哈希与 30 天过期时间。
- **AES-256-GCM 密钥保险箱（Vault）**：
  - 主密钥来源：优先 `SHA-256(AUTH_SECRET)`；未配置时首次启动自动生成 32B 随机密钥并原子写入 `<dataDir>/auth-secret.key`（权限 `0600`）。
  - 用户的 TokenDance API Key 与每组自定义 API Key 均以 `{ iv, tag, ct }` 密文持久化在 `<dataDir>/users-auth.json`。任何 HTTP 接口仅返回脱敏掩码（如 `sk-1••••abcd`），明文 Key 永不下发浏览器。
- **额度账本与并发安全**：
  - 每账号记录：`freeQuotaLimit`（默认 `Number(env.FREE_QUOTA_LIMIT || 20)`）、`freeQuotaUsed`（默认 `0`）、`plan`（`'free'`）。
  - 内存维护每个用户的异步写队列 + `tmp -> rename` 原子落盘，并维护 `inFlightFreeTurns` 计数，确保并发请求无法绕过最后一次免费额度。

### 3.2 `scripts/tokendance-oauth.mjs`（S256 PKCE 授权与模型同步）
- **授权启动（`GET /auth/tokendance/start`）**：
  - 必须已登录（否则返回提示登录页/401）。
  - 生成 32B 随机 `code_verifier`（base64url，43 字符）与 `code_challenge = base64url(SHA-256(code_verifier))`。
  - 创建短期事务 `txId`（10 分钟 TTL），服务端记录 `{ userId, codeVerifier, expiresAt }`，写短期 Cookie `qf_td_tx=<txId>; HttpOnly; SameSite=Lax; Path=/auth/tokendance; Max-Age=600`。
  - 计算 `callback_url`：优先 `${PUBLIC_BASE_URL}/auth/tokendance/callback`，未设置时按请求 `x-forwarded-proto` / `host` 自动推导（本地即 `http://127.0.0.1:<port>/auth/tokendance/callback`）。
  - 302 重定向到：`https://tokendance.space/auth?callback_url=...&code_challenge=...&code_challenge_method=S256&key_name=QuestionFlow`。
- **授权回调（`GET /auth/tokendance/callback`）**：
  - 若 `error=access_denied`：渲染取消反馈页并通知父窗口。
  - 校验登录会话与 `qf_td_tx` 事务归属一致，立即消费并删除该事务（防重放）。
  - 服务端向 `POST https://tokendance.space/portal/api/v1/auth/keys` 提交 `{ code, code_verifier, code_challenge_method: 'S256' }` 换取 `{ key }`。
  - 加密写入 `user-store.mjs`，触发刷新 TokenDance 模型列表，返回极简 HTML：若存在 `window.opener` 则 `postMessage({ type: 'qf.tokendance.connected' }, origin)` 后自动关窗，否则跳转 `/board?td=connected`。
- **模型目录拉取与兜底**：
  - 调用 `GET https://tokendance.space/gateway/v1/models`（无需鉴权），筛选 `supported_protocols` 包含 `openai:chat-completions` 的模型，内存缓存 10 分钟；网络不可达时回退到预设模型列表。
- **手动兜底**：`POST /api/user/providers/tokendance/manual` 允许已登录用户在无回调环境下直接粘贴 TokenDance API Key 绑定。
- **异常恢复头解析**：在 `streamOpenAiCompatible` 中解析响应头 `TokenDance-Recovery-Action`：
  - `top_up_balance` → 错误码 `TOKENDANCE_TOP_UP`（提示前往 TokenDance 充值，保留原 Key）
  - `reauthorize_api_key` → 错误码 `TOKENDANCE_REAUTH`（提示重新一键授权 TokenDance）
  - `api_key_quota` → 错误码 `TOKENDANCE_QUOTA`（提示已达限额，等待重置或重新授权）

### 3.3 计费、路由与自定义 API 安全边界
- **模型来源命名空间**：
  - 站点免费模型：`source: 'site'`（沿用 `provider-registry.mjs` 的 `providerId`，如 `stepfun`）。
  - 用户 TokenDance：`source: 'tokendance'`，`providerId: 'user-tokendance'`。
  - 用户自定义 API：`source: 'custom'`，`providerId: 'user-custom:<id>'`。
- **默认模型解析（Web 端）**：
  - 未显式选择模型时，默认选中站点默认免费模型；若 20 次免费额度已用尽且用户已接入 TokenDance 或自定义 API，则自动切换到用户的第一个自有模型。
- **精准扣次**：
  - `POST /api/boards/:id/ask` 网关前置预检：未登录返回 `401 AUTH_REQUIRED`；命中站点免费模型且 `freeQuotaUsed + inFlightFreeTurns >= freeQuotaLimit` 时返回 `402 QUOTA_EXCEEDED`（附带最新 `quota`），不建空卡。
  - 实际执行阶段：仅当 `source === 'site'`、`!options.isInternalPrepass`（Squash 前置提炼不计次）且最终 `status === 'finished'` 时，原子 `freeQuotaUsed += 1` 落盘，并通过 SSE 推送 `quota.updated` 事件刷新前端显示。
- **自定义 OpenAI 兼容 API（多组）**：
  - `GET /api/user/providers`、`POST /api/user/providers/custom`、`POST /api/user/providers/custom/test`、`DELETE /api/user/providers/custom/:id`。
  - 仅允许 `http:` / `https:` 协议；默认拦截云元数据地址（`169.254.169.254`、`metadata.google.internal` 等）与非公开回环地址（本地测试/开发可通过 `ALLOW_LOCAL_CUSTOM_API=1` 显式放开）。

---

## 4. 前端交互与视觉设计

严格遵守 `design.md` 纯亮色双皮肤（Blueprint / Marker）Token、`:focus-visible` 2px 轮廓、Esc/遮罩关闭与顶栏零溢出规范。

1. **顶栏右侧 Web 状态控件（Host 模式下 `hidden`）**：
   - 未登录：`#btnOpenAuth`（「登录 / 注册」）。
   - 已登录：`#btnModelHub` 紧凑胶囊（如 `免费 18/20 · 接入API`；剩余 ≤3 次淡橙，0 次淡红；已切自有通道时显示 `TokenDance` / `自定义 API`）+ `#btnUserMenu`（显示用户名，点击支持退出登录）。
   - 模型下拉框 `#selectTrunkModel` / `#selectBranchModel` 使用 `<optgroup>` 分组呈现「默认免费模型」「TokenDance」「自定义 API」。
2. **额度用尽弹窗（`#quotaModal`）**：
   - 标题：`免费体验额度已用完（20 / 20）`。
   - 主操作区：左右并列两个卡片式主按钮：
     - **「升级」**（`#btnQuotaUpgrade`）：点击在弹窗内平滑展开占位提示——*「Pro 套餐即将开放，可先通过 TokenDance 或自定义 API 继续使用」*。
     - **「接入 TokenDance」**（`#btnQuotaTokenDance`，主推高亮）：一键打开 TokenDance S256 PKCE 授权小窗；授权成功后自动关闭弹窗、刷新模型并切至 TokenDance。
   - 底部居中一行小字入口（`12px` 柔和文字按钮 `#btnQuotaCustomApi`）：**`接入自定义 API`**，点击无缝打开 `#apiConfigModal` 并聚焦自定义 API 表单。
3. **模型与 API 接入中心（`#apiConfigModal`）**：
   - 区块 1：默认免费额度进度与剩余次数（一键切回默认模型）。
   - 区块 2：TokenDance 快速接入（一键 PKCE 授权 / 已连接状态脱敏 Key / 刷新模型 / 重新授权 / 解绑 + 折叠「手动粘贴 Key」）。
   - 区块 3：自定义 OpenAI 兼容 API（已保存配置卡片列表：测试 / 编辑 / 删除 + 新增/编辑表单：名称、Base URL、API Key、模型 ID 列表、测试连通性、保存）。
4. **轻量登录 / 注册弹窗（`#authModal`）**：
   - 登录 / 注册 Tab 切换，用户名或邮箱 + 密码；登录/注册成功后自动刷新画布与模型目录，并支持续接触发弹窗前的操作。

---

## 5. 新增环境变量

| 变量名 | 默认值 | 说明 |
|---|---|---|
| `FREE_QUOTA_LIMIT` | `20` | 每个 Web 注册账号使用站点默认模型的免费对话次数 |
| `AUTH_SECRET` | 自动生成 `<dataDir>/auth-secret.key` | 用于 AES-256-GCM 加密用户 API Key 的服务端主密钥 |
| `PUBLIC_BASE_URL` | 按请求 Host 自动推导 | 公网部署时的外部访问地址（用于拼装 TokenDance PKCE `callback_url`） |
| `ALLOW_LOCAL_CUSTOM_API` | `false` | 设为 `1`/`true` 时允许用户自定义 API 指向本机回环地址（如本地 Ollama） |

---

## 6. 测试验收清单

新增 `test/web-auth-quota-byok.test.mjs`，与既有 `test/question-flow.test.mjs`、`test/provider-registry.test.mjs`、`test/share.test.mjs` 一起通过 `node --test test/*.test.mjs`：
1. 游客只读拦截（`401 AUTH_REQUIRED`）+ 注册/登录/Cookie/登出 + 密码哈希与密钥 AES-256-GCM 加密校验（不落明文、不泄露响应）。
2. 20 次免费额度精准计数：主线/旁路成功扣 1 次；Squash 前置提炼、上游报错、手动取消不扣次；达上限返回 `402 QUOTA_EXCEEDED` 且不建空节点。
3. TokenDance S256 PKCE 完整闭环测试（模拟授权回调与换 Key 接口，校验 `code_verifier` 防重放与防跨用户劫持、`TokenDance-Recovery-Action` 响应头错误映射、调用 TokenDance 不耗免费额度）。
4. 自定义 OpenAI 兼容 API 增删改、连通性测试、SSRF 防护、调用不耗免费额度。
5. 多账号画布隔离与分享码跨账号可读/不可跨账号撤销。
6. MiniMax Code 宿主模式（直连 `miniapp/node/server.mjs`）零回归：`GET /api/runtime` 返回 `mode: 'host'`，全链路无认证与额度拦截。
