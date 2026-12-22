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

---

## 常见踩坑备忘

1. **公网部署忘记配 `ADMIN_TOKEN`**：未配置 `ADMIN_TOKEN` 时，`/admin/api/*` 仅允许 `127.0.0.1` / `::1` 访问，公网请求会返回 `403` 以防裸奔。
2. **修改 `index.html` DOM ID 导致事件失效**：`miniapp/client/app.mjs` 强依赖元素 ID，修改时必须同步检查 `app.mjs` 与 `docs/knowledge/code-to-ui-map.md`。
3. **新增模型预设忘记验证 OpenAI 兼容路径**：`streamOpenAiCompatible` 拼接 `${baseUrl}/chat/completions`，`baseUrl` 末尾斜杠会自动去除，但不要重复拼 `/chat/completions`。
4. **案例页在 `/s/<code>` 下用相对资源路径会 404**：页面 URL 是子路径，`./styles.css` 会解析成 `/s/styles.css`。`share.html` 必须写绝对路径（`/styles.css`、`/share-view.mjs`）；新增阅读页资源时同样要进 `server.mjs` 的 `STATIC_CLIENT_ALLOWLIST`。
5. **`/share/:code` 与 `/s/:code` 必须成对存在**：Web 网关文档与部署说明写的是 `/share/:code`，核心规范路径是 `/s/:code`；改任一处都要保证两条路径都返回同一个阅读页（`test/share.test.mjs` 已锁定）。
6. **顶栏控件增多导致右侧按钮被挤出窗口**：`.qf-topbar` 必须裁切溢出，中区与右区各自 `overflow-x: auto`；否则点击被挤出的按钮时，浏览器会连带横向滚动整个页面，侧栏跟着被裁掉。
7. **分享反向操作要按账号校验**：`DELETE /api/shares/:code` 只允许发布者账号（`403 PERMISSION_DENIED`）；把案例文件复制到别的 dataDir 后仍不能撤销，避免「换机器就删得掉」。
