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

- **主线划考点**：AI 主线回复自动高亮核心考点（`<kp>`），点击任意考点即可派生旁路追问小节点（支持多级孙节点）。
- **左键平移、右键套索合并**：默认左键拖动平移画布与点击考点；按住**右键拖动**手绘套索圈选多个小节点，支持 `Squash 精简提炼` 或 `原文完整拼接` 并回主线。
- **纯净继续主线**：不圈选旁路小节点直接提问，则自动忽略枝节问答，保持主线干净。
- **双纯亮色主题**：`制图`（方向二：冷瓷白十字网格 + 钴蓝/琥珀母线）与 `硬边`（方向三：石板蓝格 + 硬投影便利贴 + 柠檬黄考点）。
- **三种交互视图与横竖排切换**：
  - `拓扑`：无限二维分支画布，支持**竖排 / 横排**主线切换。
  - `星图`：同心圆知识星图——**新增一环追问永远位于主轴最右侧，旧追问自动向左推移**。
  - `多栏`：三栏级联目录（主线 / 一级追问 / 二级深挖），无需缩放即可高速扫读。
- **同步宿主双模型**：读取 MiniMax Code 宿主模型列表，支持为主线与旁路小段分别选择模型。
- **保存并分享（唯一分享码）**：点顶栏「分享」即保存并发布，分享码由 `HMAC(账号密钥, 账号 ID + 画布 ID)` 派生（`QF-XXXX-XXXX-XXXX`）——同一份画布反复分享永远是同一个码，只会刷新快照。
- **案例阅读页与导入闭环**：`/s/<code>`（长别名 `/share/<code>`）是只读案例长页（主线脊柱 + 旁路追问森林 + 考点标签），可一键「导入到我的画布」克隆成可继续对话的新画布；侧栏「我的案例」管理已发布的案例。独立 Web 部署（`scripts/web-server.mjs`）与 Mini App 共用同一 `dataDir`，同一条分享码在三端指向同一份案例。

## 分享与案例库

- 设计说明（编码推导、存储布局、接口、脱敏规则、验收）：[`docs/05-Share-and-Case-Library.md`](./docs/05-Share-and-Case-Library.md)
- 增长打法参考（为什么这么做）：[`docs/04-Higgsfield-Growth-Playbook.md`](./docs/04-Higgsfield-Growth-Playbook.md)

## 单仓库多端部署形态

以下四个形态共用同一套 `miniapp/node/` 后端与 `miniapp/client/` 前端核心，可直接放在**同一个 GitHub 仓库**中发布：

| 形态 | 入口 / 产物 | 说明 |
|---|---|---|
| **MiniMax Code Mini App** | 根目录 `package.json` + `.minimax-plugin/plugin.json` + `miniapp/` | 严格保持根 `package.json` 纯净零依赖，直接复用宿主模型 |
| **Windows 桌面 `.exe`** | `scripts/build-exe.ps1` → `dist/QuestionFlow.exe` | 零黑框原生托盘启动器，双击即拉起本地服务并以独立桌面窗口模式打开，右键托盘可完整退出 |
| **独立前后端 / Web UI** | `node scripts/standalone-dev.mjs` | 启动于 `http://127.0.0.1:4320/board`，支持环境变量接入 OpenAI 兼容接口或内置演示导师 |
| **DSH 插件** | `adapters/dsh/`（`cordis.patch.yml`、`index.js`、`client.js`） | 通过 `ctx.llm` / `ctx.sessions` / `ctx.webServer` 挂载同源 `/dsh-question-flow/board`，数据隔离于 `~/.dsh/dsh-question-flow/` |

## 本地预览与测试

```bash
# 运行核心布局、套索、上下文编译、生命周期与分享/案例库测试
node --test test/question-flow.test.mjs test/share.test.mjs

# 启动独立浏览器预览（数据自动存于系统临时目录）
node scripts/standalone-dev.mjs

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
