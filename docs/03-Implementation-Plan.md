# QuestionFlow 自审记录与实施计划

## 一、PRD 与架构方案自审清单（已闭环修正）

在进入编码前，对照本机 MiniMax Code `miniapp-creator/references/`（`package-contract.md`、`api-versions.md`、`security-and-state.md`、`agent-interaction.md`、`acceptance.md`）完成了全量自审，共拦截并修正 5 项潜在隐患：

1. **`engines.mcode` 版本门禁补齐**：使用 3.1.20+ 的 `permissions` 与 `window.miniapp` API 时，`miniapp/miniapp.json` 必须声明 `"engines": { "mcode": ">=3.1.20" }`。
2. **根 `package.json` 纯净规范与 `icon.png` 必填项**：根 `package.json` 只写 `{ "mcode": { "schemaVersion": 2, "miniApp": "./miniapp/miniapp.json" } }`；补齐真实 PNG 格式 `icon.png`，确保可直接以 `miniapp.publish`（`sourcePath: "D:/Develop/QuestionFlow"`）一键发布到 MiniMax Code。
3. **委托子会话权限与问卷状态机**：`context.agent.reply` 严格使用事件携带的 `event.sessionId` / `event.requestId`；当回合出现 `pendingQuestion` 时在 `run` Promise 结束后方可发起 `answer`。
4. **先持久化后推送 & `visibilitychange` 恢复**：遵循 `security-and-state.md`，任何节点变更先原子写入 `context.dataDir`（`tmp -> rename`），前端在 `document.visibilityState === 'hidden'` 时即时同步视口坐标，SSE 断线通过快照路由自动对账。
5. **强制纯亮色主题（Light Mode Only）+ SVG 矢量图标**：不响应暗色模式切换，全部按钮使用清晰 SVG 图标与 `aria-label`（不使用 Emoji 充当 UI 图标），保证 `[hidden] { display: none !important; }` 防止浮层泄漏。

---

## 二、分步实施计划

1. **Step 1 — 包清单与官方契约文件就位**
   - 创建 `.minimax-plugin/plugin.json`、根 `package.json`、`miniapp/miniapp.json` 与纯代码生成的亮色高清 `icon.png`（靛蓝主线 + 紫罗兰分支节点图形）。
   - 从本机 `.builtin-skills/miniapp-creator/references/` 原样拷贝 `miniapp-api.ts` 至 `miniapp/node/`、`client-api.ts` 至 `miniapp/client/`。
2. **Step 2 — Node 后端核心层（`miniapp/node/`）**
   - `store.mjs`：画布列表、新建/读取/更新/删除画布，原子写盘（Windows 兼容重试 rename）与预置开箱体验示例画布。
   - `context-compiler.mjs`：
     - 主线提示词构造（带 `<kp>考点</kp>` 教学规范与防误调工具护栏 + 可选 `<merged_branch_notes>` 原文/Squash 拼装）；
     - 旁路分支提示词构造（提取截至所属 `trunkRootId` 的主线历史 + 父级分支链 + 锚定考点词条 + 孤儿节点拓扑祖先链补全）；
     - 双层会话路由判定（何时续用 `mainSessionId`、何时复用父 `branchSessionId`、何时因平行分叉新开 `branchSessionId`）。
   - `turn-runner.mjs`：对接 `context.agent.models()` 与 `context.agent.run()`，管理活跃 `CallRecord`、SSE 广播、取消（`AbortController`）、权限答复（`reply`）以及 Squash 浓缩调用。
   - `server.mjs`：基于 `node-entry.mjs` 生命周期契约的 `node:http` 服务器，提供静态文件服务（`/board` 及同源静态模块）与 `/api/*` REST/SSE 接口，2 秒内优雅 `dispose()`。
3. **Step 3 — 纯亮色画布前端层（`miniapp/client/`）**
   - `kp-parser.mjs`：流式增量解析 `<kp>...</kp>` 与轻量安全 Markdown 渲染（支持代码块、行内代码、列表、加粗、标题、XSS 转义、跨 chunk 截断标签缓冲）。
   - `canvas-layout-lasso.mjs`：点阵画布平移缩放矩阵、左脊柱（`620px`）+ `88px` 连线走廊 + 右侧多层分支树（`340px`）动态高度防重叠自动布局、SVG 三次贝塞尔派生边与合并汇流边、以及 `Shift + 拖拽` / 套索工具的多边形碰撞检测。
   - `index.html`、`styles.css`、`app.mjs`：完整工作台交互（画布侧栏、主线/旁路双模型选择器、悬停考点一键追问、节点侧边通用追问框、递归孙节点追问、浮动套索合并弹窗 [支持原文/Squash 切换与胶囊增删]、一键合并本节全部追问、纯净继续主线、一键回填宿主输入框）。
4. **Step 4 — 独立预览启动器与全链路验证（`scripts/` & `test/`）**
   - `scripts/standalone-dev.mjs`：支持在普通浏览器中直接启动体验（若配置了 `OPENAI_API_KEY` + `OPENAI_BASE_URL` 可直连真实大模型；未配置时自动挂载智能流式教学模拟引擎，真实模拟 `<kp>` 流式吐字、考点追问与 Squash 合并）。
   - `test/question-flow.test.mjs`：使用 Node 内置 `node:test` 覆盖解析器、DAG 上下文编译器、布局与套索几何算法、以及完整 HTTP+SSE 宿主模拟生命周期测试。
   - 启动 `standalone-dev.mjs` 并通过真实浏览器自动化执行端到端点击、追问、画圈套索合并与截图检查。
