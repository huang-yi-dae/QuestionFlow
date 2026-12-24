<p align="center">
  <img src="./icon.svg" alt="QuestionFlow Logo" width="96" height="96" />
</p>

<h1 align="center">QuestionFlow 分支对话画布</h1>

<p align="center">
  面向深度学习的分支对话画布：主线自动划考点、旁路小节点复用上文追问不打乱主线、按住右键手绘套索画圈像 Git 分支一样并回主线。
</p>

<p align="center">
  <a href="./README.en.md">English</a> · <a href="./CHANGELOG.md">更新日志</a> · <a href="./LICENSE">MIT 协议</a>
</p>

## 解决什么问题？

在线性聊天里学东西时，只要遇到一个看不懂的概念继续追问，整条对话上下文很快就会乱掉。**QuestionFlow** 把对话拆成「纯净主线脊柱 + 隔离旁路追问」——平时遇到不懂的考点随时点开小节点追问，学明白后按住右键画圈套索，只把关键结论合并回主线，不污染主线上下文。

## 核心特性

- **主线划考点 & Intelligent UI 混合双层生成**：AI 回复自动高亮核心考点（`<kp>`），点击任意考点或卡片右侧「追问」即可派生隔离旁路小节点；默认开启按需触发的 **Intelligent UI**（原生声明式自测题/对比矩阵/步骤演进/图表 + 无同源权限隔离沙箱交互演示，支持组件内一键派生旁路追问）。
- **多模态与文档附件上传（对齐 StepFun / DeepSeek）**：支持点击选择、拖拽与 `Ctrl+V` 粘贴截图，支持图片（PNG/JPG/GIF/WebP）、富文档（PDF/DOCX/PPTX/XLSX）与常见文本/代码；Web 端自动适配 OpenAI `image_url` 及 DeepSeek `/files`、StepFun `file-extract`，并内置零依赖本地 ZIP+XML / PDF 文本提取兜底。
- **左键平移、右键套索合并**：默认左键拖动平移画布；按住**右键拖动**手绘套索圈选多个小节点，支持 `Squash 精简提炼` 或 `原文完整拼接` 并回主线；不圈选直接发问则保持主线纯净。
- **划词即追问、侧栏批注与专注阅读**：划选卡片正文任意片段即浮现「✦ 追问选中 / 自定义追问」；任意卡片支持星标收藏（`☆/★`）、一键复制 Markdown、行内个人批注（`📝`）以及 Readwise 式宽屏专注阅读（含浏览器原生语音朗读 TTS 与代码块一键复制/自动换行）。
- **空间导航与深度学习工具链**：右下角交互式画布小地图（`M` 折叠）、左下角缩放 HUD + 全景适应（`Shift+1`）、`Ctrl+K` 全局搜索与节点瞬移面板、`G` 考点索引与零延迟 Anki 翻转闪卡自测、`?` 快捷键速查、空白画布起手式模板、历史画布实时搜索，以及一键导出 Obsidian Markdown（`.md`）、矢量思维导图（`.svg`）与无损 JSON 备份/导入（`.qf.json`）。
- **极简左侧悬浮轨 & 10 秒撤回 & 新手引导**：历史侧栏默认收起，左侧垂直居中仅保留「新建 `Alt+N` / 消息 `Alt+H` / 搜索 `Ctrl+K` / 设置 `Alt+,`」四图标浮条；切换视图/横竖排支持类 Gmail 的 10 秒倒计时一键撤回；首次访问自动播放 4 步聚光灯微动效新手引导（可在设置中随时重播）。
- **双纯亮色主题 & 三视图**：`制图` / `硬边` 纯亮色皮肤，`拓扑`（竖排/横排）/ `星图` / `多栏` 三视图切换。
- **双模共存（MiniMax Code 宿主 + Web 多模型/额度/BYOK）**：
  - **MiniMax Code 宿主模式**：直接复用宿主 `context.agent` 模型与额度，零登录弹窗、零额度限制、根 `package.json` 纯净零依赖。
  - **Web 独立部署模式**：零依赖轻量账号（`scrypt` + HttpOnly Cookie），支持「以游客身份登录」享 **5 次** 免费对话，注册账号赠送 **20 次** 初始免费对话且用完后**每日自动再送 10 次**（失败/取消/Squash 提炼不扣次）；额度用尽引导升级 / **TokenDance S256 PKCE 一键授权** / **自定义 OpenAI 兼容 API**（AES-256-GCM 加密存储）；内置 `/admin` 管理台支持 `<PREFIX>_API_KEY` 自动发现、自动拉取 `/models` 及可选 Vercel 环境变量同步。
- **保存并分享（唯一分享码）**：点顶栏「分享」即保存并发布，分享码由 `HMAC(账号密钥, 账号 ID + 画布 ID)` 派生（`QF-XXXX-XXXX-XXXX`），`/s/<code>`（长别名 `/share/<code>`）只读阅读页同步支持 Intelligent UI 交互组件并自动脱敏大附件。

## 设计规范与知识库

- 主设计文档（Design Source of Truth）：[`design.md`](./design.md)（专项规范见 [`docs/design/`](./docs/design/)）
- 项目知识库与代码映射：[`docs/knowledge/README.md`](./docs/knowledge/README.md)
- 分享与案例库设计：[`docs/05-Share-and-Case-Library.md`](./docs/05-Share-and-Case-Library.md)（增长打法参考：[`docs/04-Higgsfield-Growth-Playbook.md`](./docs/04-Higgsfield-Growth-Playbook.md)）

## 单仓库多端部署形态

以下四个形态共用同一套 `miniapp/node/` 后端与 `miniapp/client/` 前端核心，可直接放在**同一个 GitHub 仓库**中发布：

| 形态 | 入口 / 产物 | 说明 |
|---|---|---|
| **MiniMax Code Mini App** | 根目录 `package.json` + `.minimax-plugin/plugin.json` + `miniapp/` | 严格保持根 `package.json` 纯净零依赖，直接复用宿主模型 |
| **Windows 桌面 `.exe`** | `scripts/build-exe.ps1` → `dist/QuestionFlow.exe` | 零黑框原生托盘启动器，双击即拉起本地服务并以独立桌面窗口模式打开，右键托盘可完整退出 |
| **本地独立预览** | `node scripts/standalone-dev.mjs` | 监听 `http://127.0.0.1:4320/board`，自动读取 `.env` 中 `<PREFIX>_API_KEY`（未配置则走内置演示导师），`/admin` 管理模型 |
| **Vercel + Neon 云部署** | `vercel.json` + `api/index.mjs` + `scripts/neon-kv.mjs` | 零依赖直连 Neon HTTP SQL API（`DATABASE_URL`），新加坡同城部署（`sin1` ↔ `aws-ap-southeast-1`），生产示例：https://questionflow-seven.vercel.app |
| **公网 Node / Docker 部署** | `node scripts/web-server.mjs` · `Dockerfile` · `render.yaml` | 监听 `0.0.0.0:$PORT`，含 `/healthz` 健康检查与 `ADMIN_TOKEN` 保护的 `/admin` 后台；详见 [`.env.example`](./.env.example) |
| **DSH 插件** | `adapters/dsh/`（`cordis.patch.yml`、`index.js`、`client.js`） | 通过 `ctx.llm` / `ctx.sessions` / `ctx.webServer` 挂载同源 `/dsh-question-flow/board`，数据隔离于 `~/.dsh/dsh-question-flow/` |

## 本地预览与测试

```bash
# 运行全部单元测试（布局、套索、上下文编译、多模型网关、分享/案例库）
node --test test/*.test.mjs

# 启动独立浏览器预览（复制 .env.example 为 .env 填入 STEPFUN_API_KEY 等即可直连）
node scripts/standalone-dev.mjs

# 生产 / 容器 Web 服务启动
node scripts/web-server.mjs

# 编译 Windows 桌面启动器 EXE（输出 dist/QuestionFlow.exe）
pwsh -File scripts/build-exe.ps1
```

## 数据与权限

- 仅申请 `agent: ["run"]` 宿主权限，用于调用用户在 MiniMax Code 中已配置的模型。
- 画布数据与视图偏好（`trunkDirection`、`theme`、`viewMode`）仅保存在宿主分配的 `context.dataDir` 本地目录中。
- 分享走本地：账号身份（`identity.json`）、案例快照与浏览/导入计数全部落在 `context.dataDir`，不上传任何第三方；快照会剔除会话 ID、模型选型与视口等运行期字段。
- 不包含任何第三方遥测或外部上传行为。

## 许可证

MIT — 详见 [LICENSE](./LICENSE)。
