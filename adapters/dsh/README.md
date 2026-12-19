# dsh-question-flow (DSH Plugin Adapter)

已按本机 DSH 实测插件契约实现（对照 `dsh-ryo-config` 与 `dsh-qq-companion-next`）：

- **宿主半侧** (`index.js`)：
  - 声明 `export const inject = ['llm', 'sessions', 'webServer']`
  - 通过 `ctx.llm.resolveCallConfig` / `prepareCall` / `stream` 适配 QuestionFlow 后端（并兼容可选 `agentDefaultModel` / `modelDirectory`）
  - 通过 `ctx.webServer.register({ kind: 'prefix', path: '/dsh-question-flow' })` 挂载同源路由并代理到本地内部回环服务（不占用 `/api` 前缀）
  - 数据独立存放于 `~/.dsh/dsh-question-flow/`
- **客户端半侧** (`client.js`)：
  - 使用 `window.__ModuleLoader__.load({ id: 'dsh-question-flow', factory(require) { ... } })` 规范包装
  - 通过 `slots` 注册 `main` 画布面板（同源 iframe `/dsh-question-flow/board`）、`settings.section` 设置卡片与 `plugins.detail.actions`「打开画布」按钮
- **包清单** (`package.json`)：
  - 已声明 `dsh.bundle.patch: "./cordis.patch.yml"` 与 `dsh.client: { platform: "web", immediately: true }`
