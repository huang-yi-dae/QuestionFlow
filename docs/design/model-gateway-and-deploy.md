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

## 2. 后台管理（`/admin` 与 `/admin/api/*`）

- **访问保护**：
  - 配置了 `ADMIN_TOKEN` 时，所有 `/admin/api/*` 必须携带 `Authorization: Bearer <ADMIN_TOKEN>`（常量时间比对）。
  - 未配置 `ADMIN_TOKEN` 时，仅允许本机回环地址（`127.0.0.1` / `::1`）访问，公网访问直接返回 `403`。
- **安全脱敏**：接口永不向浏览器返回完整 API Key，仅返回脱敏摘要（如 `sk-1••••abcd`）。
- **核心接口**：
  - `GET /admin/api/providers`：查看自动发现的 ENV 供应商 + 运行时覆盖 + 当前默认模型
  - `POST /admin/api/providers`：启用/停用、修改模型列表/BaseURL，或新增运行时供应商
  - `DELETE /admin/api/providers/:id`：删除运行时供应商，或还原 ENV 供应商的默认配置
  - `POST /admin/api/defaults`：设置主线与旁路默认模型
  - `POST /admin/api/providers/test`：发起真实最小请求测试连通性与延迟

---

## 3. 部署形态

| 方式 | 启动方式 | 适用平台 |
|---|---|---|
| **本地开发** | `node scripts/standalone-dev.mjs`（绑定 `127.0.0.1:4320`） | 本地预览、联调 |
| **Node 直接部署** | `node scripts/web-server.mjs`（默认 `0.0.0.0:4320`，支持 `PORT`） | Render (`render.yaml`)、Railway、VPS |
| **Docker 部署** | 根目录 `Dockerfile`（默认 `PORT=7860`，挂载 `/data`） | Hugging Face Spaces、Fly.io、Zeabur、ClawCloud、自有容器 |

健康检查端点：`GET /healthz`，返回 `{ ok, live, modelCount, defaultModel }`。

### 公开案例路径（分享面）

| 路径 | 行为 | 说明 |
|---|---|---|
| `GET /s/:code` | 反代到核心，返回只读案例阅读页 | **规范路径**，前端「打开案例页」与 `shareRes.url` 均使用它 |
| `GET /share/:code` | 同页面的长别名 | 与 `/s/` 同源同壳，避免部署文档与实际路由不一致 |
| `GET /styles.css`、`/share-view.mjs`、`/share.html` | 反代到核心静态白名单 | 阅读页使用绝对路径，正因为页面位于 `/s/` 子路径下 |
| `POST /api/cases/:code/import` | 反代到核心 | 导入后在同一 `dataDir` 里成为可继续对话的新画布 |

网关与 MiniApp 核心共用同一 `dataDir`，因此同一个分享码在 Mini App、`/board` 与 Web 部署三处指向同一条案例；取消分享对三者同时生效。
