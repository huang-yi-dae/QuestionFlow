# 代码 ↔ 前端区块映射表（Code-to-UI Map）

> 快速定位「前端这一块归哪段代码管」以及「改这段代码会影响前端哪一块」。
> 修改前端 DOM、交互函数或后端路由时，**必须同步更新本表**。

---

## 1. 主工作台（`/board`）前端区域映射

| 前端可视区域 | HTML 位置 (`miniapp/client/index.html`) | 核心前端逻辑 (`miniapp/client/app.mjs` 等) | 对应后端路由 (`miniapp/node/server.mjs`) |
|---|---|---|---|
| **顶栏左区**：侧栏折叠、画布标题、改名、主线/小段计数、分享按钮 | `.qf-topbar-left` (`#btnToggleSidebar`, `#boardTitleText`, `#btnRenameBoard`, `#statsSummary`, `#btnShareBoard`) | `renderSidebarBoards`、`openShareModal`、`bindEvents` | `PATCH /api/boards/:id`、`POST /api/boards/:id/share` |
| **顶栏中区**：视图切换（拓扑/星图/多栏）、横竖排、主题（制图/硬边）、指针模式、缩放/聚焦 | `.qf-topbar-center` (`#viewCanvas`, `#viewRadial`, `#viewColumns`, `#dirVertical`, `#dirHorizontal`, `#skinBlueprint`, `#skinMarker`, `#toolPan`, `#toolLasso`, `#btnZoomIn/Out/Reset`, `#btnFocusTrunk`) | `syncModeControls`、`applyLayoutAndEdges`、`zoomAroundScreenPoint`、`panToWorldBox` | `PATCH /api/boards/:id`（持久化 `viewMode` / `trunkDirection` / `theme` / `viewport`） |
| **顶栏右区**：主线模型 / 小段模型下拉框、推入主会话按钮 | `.qf-topbar-right` (`#selectTrunkModel`, `#selectBranchModel`, `#btnPushToHost`) | `renderModelSelects`、`encodeModelKey` / `decodeModelKey` | `GET /api/models`、`GET /api/bootstrap`、`PATCH /api/boards/:id` |
| **左侧边栏**：新建画布/示例、我的画布列表、我的案例列表、操作速查 | `.qf-sidebar` (`#btnNewBoard`, `#btnNewStarterBoard`, `#boardList`, `#caseList`) | `renderSidebarBoards`、`switchBoard`、`loadCases`、`renderCaseList` | `GET/POST/DELETE /api/boards`、`GET /api/cases`、`POST /api/cases/:code/import` |
| **无限画布视口 & 世界舞台**：主线引导头、SVG 连线、节点卡片层 | `#viewport` → `#worldStage` (`#spineHeader`, `#edgesSvg`, `#edgesGroup`, `#nodesLayer`) | `reconcileBoardDom`、`updateCardElement`、`patchSingleCardAnswer`、`applyLayoutAndEdges`；布局计算在 `miniapp/client/canvas-layout-lasso.mjs` | `GET /api/events?boardId=...` (SSE)、`DELETE /api/boards/:id/nodes/:nodeId` |
| **卡片内 `<kp>` 考点高亮与流式正文** | 动态渲染于 `#nodesLayer` 内卡片正文 | `miniapp/client/kp-parser.mjs` + `app.mjs` (`patchSingleCardAnswer`, `getBranchedKeypointsMap`, `submitBranchFork`) | `POST /api/boards/:id/ask` (`kind: 'branch'`) |
| **主线末尾提问框** | `#trunkComposer` (`#trunkForm`, `#trunkQuestionInput`, `#composerModeBadge`, `#composerMergePreview`) | `submitTrunkTurn`、`syncMergeUiAndComposer` | `POST /api/boards/:id/ask` (`kind: 'trunk'`) |
| **手绘套索层 & 浮动合并坞站** | `#lassoOverlay` (`#lassoPolygon`)、`#mergeDock` (`#btnMergeModeSquash`, `#btnMergeModeRaw`, `#mergeChipsList`, `#mergeDockForm`) | `canvas-layout-lasso.mjs`（多边形命中检测）+ `app.mjs` (`syncMergeUiAndComposer`, `bindEvents`) | `POST /api/boards/:id/ask` (`mergedFromIds`, `mergeMode: 'squash' \| 'raw'`) |
| **多栏目录视图（三栏级联）** | `#columnsShell` (`#colTrunkList`, `#colL1List`, `#colL2List`) | `app.mjs` (`renderColumnsView`) | 复用当前 `board` 状态 |
| **分享弹窗 & 独立案例展示页** | `#shareModal` (`index.html`)；独立页在 `miniapp/client/share.html` + `miniapp/client/share-view.mjs`（规范路径 `/s/:code`，长别名 `/share/:code`，两者同一个壳） | `publishShare`、`renderShareModal`、`share-view.mjs` 的 `render` / `buildBranchForest` | `POST /api/boards/:id/share`、`GET /api/cases/:code(?view=1)`、`POST /api/cases/:code/import`、`DELETE /api/shares/:code` |
| **重命名弹窗 & Toast 通知** | `#renameModal`、`#toastBanner` | `showToast`、`bindEvents` | `PATCH /api/boards/:id` |

---

## 2. 后端核心与 Web 网关模块映射

| 领域 / 能力 | 核心文件 | 关键导出 / 职责 |
|---|---|---|
| **共享 HTTP & SSE 路由** | `miniapp/node/server.mjs` | `start(context)`：托管静态前端、SSE 推送、Board CRUD、提问/重试/取消、分享接口 |
| **模型回合调度与流式落盘** | `miniapp/node/turn-runner.mjs` | `createTurnRunner`：Squash 前置提炼、流式防抖落盘、权限/问卷中断恢复、错误中文翻译 |
| **上下文编译与隔离** | `miniapp/node/context-compiler.mjs` | `compileTurnPlan`、`extractKeypointsFromText`：主线纯净编译、旁路独立上下文、孤立孙节点面包屑 |
| **画布持久化存储** | `miniapp/node/store.mjs` | `createBoardStore`：原子写入画布 JSON、管理 activeBoard 与 starter 模板 |
| **分享码与案例库** | `miniapp/node/share.mjs` | HMAC-SHA256 幂等分享码派生、案例快照发布/导入/取消 |
| **多模型环境变量自动发现与持久化** | `scripts/provider-registry.mjs` | `loadDotEnvFile`、`discoverProvidersFromEnv`、`createProviderRegistry`、`streamOpenAiCompatible` |
| **独立可部署 Web 网关** | `scripts/web-server.mjs` | `startWebServer`：挂载 `/healthz`、`/admin`、`/admin/api/*`，并透明反代 `/board`、`/s/:code`、`/share/:code`、案例静态资源与 SSE |
| **后台模型管理页面** | `scripts/admin-ui.html` | `/admin` 单页管理台：查看 ENV 自动发现、切换默认主线/小段模型、增改供应商、测试连通性 |
| **本地预览入口** | `scripts/standalone-dev.mjs` | 调用 `startWebServer({ host: '127.0.0.1' })` 启动本地工作台 |

---

## 3. 测试文件映射

| 测试文件 | 覆盖范围 |
|---|---|
| `test/question-flow.test.mjs` | MiniApp manifest 校验、`kp-parser`、`context-compiler`、`canvas-layout-lasso`（含星图）、`server.mjs` 端到端 |
| `test/provider-registry.test.mjs` | `.env` 解析、`<PREFIX>_API_KEY` 自动发现、StepFun 默认优先级、后台配置持久化、`/admin` 鉴权与 `/healthz` |
