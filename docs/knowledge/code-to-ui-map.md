# 代码 ↔ 前端区块映射表（Code-to-UI Map）

> 快速定位「前端这一块归哪段代码管」以及「改这段代码会影响前端哪一块」。
> 修改前端 DOM、交互函数或后端路由时，**必须同步更新本表**。

---

## 1. 主工作台（`/board`）前端区域映射

| 前端可视区域 | HTML 位置 (`miniapp/client/index.html`) | 核心前端逻辑 (`miniapp/client/app.mjs` 等) | 对应后端路由 (`miniapp/node/server.mjs`) |
|---|---|---|---|
| **顶栏左区**：画布标题（点击原地行内改名）、主线/小段计数、分享按钮 | `.qf-topbar-left` (`#boardTitleText`, `#boardTitleInput`, `#statsSummary`, `#btnShareBoard`) | `renderSidebarBoards`、`startInlineRename`、`openShareModal`、`bindEvents` | `PATCH /api/boards/:id`、`POST /api/boards/:id/share` |
| **顶栏中区**：视图切换（拓扑/星图）、聚焦主线 | `.qf-topbar-center` (`#viewCanvas`, `#viewRadial`, `#btnFocusTrunk`) | `syncModeControls`、`applyLayoutAndEdges`、`panToWorldBox` | `PATCH /api/boards/:id`（持久化 `viewMode` / `viewport`） |
| **顶栏右区**：统一模型下拉框（主线与小段始终共用）、Web 额度与 API 接入胶囊、登录/账号按钮、推入主会话按钮 | `.qf-topbar-right` (`#selectTrunkModel`, `#btnModelHub`, `#btnOpenAuth`, `#btnUserMenu`, `#btnPushToHost`) | `renderModelSelects`、`renderWebRuntimeControls`、`openAuthModal`、`openApiConfigModal` | `GET /api/runtime`、`GET /api/account/status`、`GET /api/models`、`PATCH /api/boards/:id` |
| **左侧极简快捷轨 & 历史抽屉** | `#quickRail`（默认竖排显示三图标：`#btnRailNew`, `#btnRailHistory`, `#btnRailSettings`）、`#sidebarBackdrop`、`.qf-sidebar`（`#btnNewBoard`, `#btnNewStarterBoard`, `#boardList`, `#caseList`） | `setHistoryDrawerOpen`、`openSettingsModal`、`renderSidebarBoards`、`switchBoard`、`loadCases` | `GET/POST/DELETE /api/boards`、`GET /api/cases`、`POST /api/cases/:code/import` |
| **无限画布视口 & 世界舞台**：主线引导头、SVG 连线、节点卡片层 | `#viewport` → `#worldStage` (`#spineHeader`, `#edgesSvg`, `#edgesGroup`, `#nodesLayer`) | `reconcileBoardDom`、`updateCardElement`、`patchSingleCardAnswer`、`applyLayoutAndEdges`；布局计算在 `miniapp/client/canvas-layout-lasso.mjs` | `GET /api/events?boardId=...` (SSE)、`DELETE /api/boards/:id/nodes/:nodeId` |
| **卡片内 `<kp>` 考点高亮与 Intelligent UI 交互组件** | 动态渲染于 `#nodesLayer` 内卡片正文；全屏预览弹窗 `#widgetExpandModal` | `miniapp/client/kp-parser.mjs`、`miniapp/client/intelligent-ui.mjs` + `app.mjs` (`patchSingleCardAnswer`, `hydrateCardIntelligentUi`) | `POST /api/boards/:id/ask`（`intelligentUi`）、`GET /intelligent-ui.mjs` |
| **主线末尾提问框 & 附件上传栏** | `#trunkComposer` (`#trunkForm`, `#trunkQuestionInput`, `#btnToggleIntelligentUi`, `#btnAttachFile`, `#trunkFileInput`, `#trunkAttachmentsBar`) | `submitTrunkTurn`、`handleFilesUpload`、`renderComposerAttachments` | `POST /api/attachments`、`GET /api/attachments/:attId`、`POST /api/boards/:id/ask` (`attachmentIds`) |
| **手绘套索层 & 浮动合并坞站** | `#lassoOverlay` (`#lassoPolygon`)、`#mergeDock` (`#btnMergeModeSquash`, `#btnMergeModeRaw`, `#mergeChipsList`, `#mergeDockForm`) | `canvas-layout-lasso.mjs`（多边形命中检测）+ `app.mjs` (`syncMergeUiAndComposer`, `bindEvents`) | `POST /api/boards/:id/ask` (`mergedFromIds`, `mergeMode: 'squash' \| 'raw'`) |
| **划词即追问浮条 & 右下角交互式小地图** | `#selectionAskPopover` (`#btnSelAskDirect`, `#btnSelAskCustom`)、`#canvasMinimap` (`#btnToggleMinimap`, `#minimapSvg`) | `app.mjs` (`bindSelectionAskPopover`, `renderMinimap`, `bindMinimapEvents`) | 复用 `POST /api/boards/:id/ask` (`kind: 'branch'`) 与视口平移 |
| **全局命令面板 (`Ctrl/Cmd+K`) & Markdown 导出** | `#cmdPaletteModal` (`#cmdPaletteInput`, `#cmdPaletteList`)、`#btnRailSearch`、`#btnDownloadBoardMd` | `app.mjs` (`bindCommandPalette`, `jumpToNodeById`, `downloadBoardMarkdown`) + `miniapp/client/markdown-export.mjs` | 纯前端计算与 `GET /markdown-export.mjs`（加入 `STATIC_CLIENT_ALLOWLIST`） |
| **代码块复制/换行条 & 左下角缩放 HUD** | `.qf-code-head`（由 `kp-parser.mjs` 渲染）、`#zoomHud`（`#btnZoomOut`, `#btnZoomReset`, `#btnZoomIn`, `#btnZoomFit`） | `kp-parser.mjs` + `app.mjs` (`fitAllNodesToViewport`, `bindZoomHud`) + `share-view.mjs` | 纯前端交互 |
| **考点索引/闪卡抽屉 & 卡片专注阅读模式** | `#keypointDrawer`（`#tabKpIndex`, `#tabKpFlashcard`, `#kpDrawerBody`）、`#focusReaderModal`（`#focusReaderBody`, `#btnFocusPrev`, `#btnFocusNext`） | `app.mjs` (`bindKeypointDrawer`, `openFocusReader`) + `miniapp/client/study-tools.mjs` | 纯前端计算与 `GET /study-tools.mjs`（加入 `STATIC_CLIENT_ALLOWLIST`） |
| **快捷键速查弹窗 (`?`) & SVG 导图导出** | `#shortcutsModal`、`#btnZoomHelp`、`#btnDownloadBoardSvg` | `app.mjs` (`bindShortcutsModal`, `downloadBoardSvg`) + `markdown-export.mjs` (`compileBoardToSvg`) | 纯前端导出与交互 |
| **空白画布起手式胶囊 & 卡片复制/星标收藏** | `#starterPromptPills`、卡片头部 `data-action="copy-answer"` / `data-action="toggle-star"` | `app.mjs` (`bindStarterPromptPills`, `updateCardElement`, `bindCommandPalette`) | `PATCH /api/boards/:id` (`nodeUpdates[].starred`) |
| **专注阅读语音朗读 & JSON 备份导入** | `#btnFocusSpeak`、`#btnExportBoardJson`、`#btnImportBoardJson`、`#boardJsonFileInput` | `app.mjs` (`downloadBoardJson`, `importBoardJsonFile`, `bindFocusReader`) | `POST /api/boards/import` |
| **卡片行内个人批注 & 历史画布实时搜索** | `.qf-card-note-slot`、`#boardSearchInput` | `app.mjs` (`updateCardElement`, `renderSidebarBoards`, `bindBoardSearch`) + `markdown-export.mjs` | `PATCH /api/boards/:id` (`nodeUpdates[].userNote`) |
| **多栏目录视图（三栏级联）** | `#columnsShell` (`#colTrunkList`, `#colL1List`, `#colL2List`) | `app.mjs` (`renderColumnsView`) | 复用当前 `board` 状态 |
| **分享弹窗 & 独立案例展示页** | `#shareModal` (`index.html`)；独立页在 `miniapp/client/share.html` + `miniapp/client/share-view.mjs`（规范路径 `/s/:code`，长别名 `/share/:code`，两者同一个壳） | `publishShare`、`renderShareModal`、`share-view.mjs` 的 `render` / `buildBranchForest` | `POST /api/boards/:id/share`、`GET /api/cases/:code(?view=1)`、`POST /api/cases/:code/import`、`DELETE /api/shares/:code` |
| **主页设置弹窗、新手引导动画、10s 撤回提示条 & Web 登录/额度/API 接入弹窗** | `#settingsModal`（含 `#btnReplayOnboarding`）、`#onboardingOverlay`、`#undoToast`、`#authModal`、`#quotaModal`、`#apiConfigModal` | `onboarding.mjs` (`createOnboardingController`)、`web-account-ui.mjs` (`createWebAccountController`)、`app.mjs` (`openSettingsModal`, `showUndoToast`) | `POST /api/auth/*`、`GET /auth/tokendance/*`、`GET/POST/DELETE /api/user/providers*` |
| **重命名弹窗 & Toast 通知** | `#renameModal`、`#toastBanner` | `showToast`、`bindEvents` | `PATCH /api/boards/:id` |

---

## 2. 后端核心与 Web 网关模块映射

| 领域 / 能力 | 核心文件 | 关键导出 / 职责 |
|---|---|---|
| **共享 HTTP & SSE 路由** | `miniapp/node/server.mjs` | `start(context)`：静态前端内存 Gzip + Weak ETag (`304`) 缓存、SSE 推送、Board CRUD、附件上传、提问/重试/取消、分享接口 |
| **前端新手引导模块** | `miniapp/client/onboarding.mjs` | `createOnboardingController`：4 步聚光灯引导、4 套循环 SVG 微动效、`localStorage` 防重复与窗口自适应 |
| **前端 Web 账号/额度/API 接入模块** | `miniapp/client/web-account-ui.mjs` | `createWebAccountController`：登录/注册、20 次额度弹窗、TokenDance OAuth 联动、自定义 OpenAI API 表单与测试 |
| **Web 网关 HTTP/Demo 辅助模块** | `scripts/web-http-helpers.mjs` | `findFreePort`、`buildDemoReply`、`checkAdminAuth`、`renderOAuthCallbackHtml`、`readJsonBody`、`sendJson` |
| **模型回合调度与流式落盘** | `miniapp/node/turn-runner.mjs` | `createTurnRunner`：Squash 前置提炼、流式防抖落盘、权限/问卷中断恢复、错误中文翻译 |
| **上下文编译与隔离** | `miniapp/node/context-compiler.mjs` | `compileTurnPlan`、`extractKeypointsFromText`：主线纯净编译、旁路独立上下文、孤立孙节点面包屑 |
| **画布持久化存储** | `miniapp/node/store.mjs` | `createBoardStore`：原子写入画布 JSON、管理 activeBoard 与 starter 模板 |
| **分享码与案例库** | `miniapp/node/share.mjs` | HMAC-SHA256 幂等分享码派生、案例快照发布/导入/取消（自动脱敏大附件） |
| **零依赖附件存储与文档提取** | `miniapp/node/attachments.mjs` | `createAttachmentStore`：图片/文本/PDF/DOCX/PPTX/XLSX 校验、零依赖 ZIP+XML 与 PDF 文本提取、按账号隔离持久化 |
| **前端 Intelligent UI 组件与沙箱引擎** | `miniapp/client/intelligent-ui.mjs` | `renderDeclarativeUiBlock`、`renderSandboxedWidgetBlock`、`hydrateIntelligentUi`（`quiz`/`compare`/`steps`/`chart` 与 `sandbox="allow-scripts"` 桥接） |
| **供应商多模态与 Files API 适配** | `scripts/provider-attachments.mjs` | DeepSeek `/files`、StepFun `file-extract`、OpenAI `image_url` 多模态消息编译与本地降级兜底 |
| **多模型环境变量自动发现与持久化** | `scripts/provider-registry.mjs` | `loadDotEnvFile`、`discoverProvidersFromEnv`、`createProviderRegistry`、`streamOpenAiCompatible` |
| **独立可部署 Web 网关** | `scripts/web-server.mjs` | `startWebServer`：挂载 `/healthz`、`/admin`、`/api/runtime`、`/api/auth/*`、`/auth/tokendance/*`、`/api/user/providers*`，配额预检/扣次并签名透传 `actorId` 反代核心与 SSE |
| **Web 轻量账号与密钥保险箱** | `scripts/user-store.mjs` | `createUserStore`：`scrypt` 密码哈希、HttpOnly 会话、AES-256-GCM 密钥加解密、游客 5 次 + 注册 20 次 + 每日 10 次原子额度账本、多组自定义 API 管理 |
| **TokenDance PKCE 授权与模型同步** | `scripts/tokendance-oauth.mjs` | `createTokenDanceOAuth`：S256 PKCE 生成与防重放事务、授权码换 Key、`gateway/v1/models` 目录缓存 |
| **Neon HTTP SQL 零依赖持久化** | `scripts/neon-kv.mjs` | `createNeonKvStore`：通过 Node 原生 `fetch` 直连 Neon HTTPS `/sql`，自动建表 `qf_kv_store`（账号/后台/画布/分享统一持久化） |
| **Vercel Serverless 入口** | `api/index.mjs`、`vercel.json` | 复用 `createWebHandler()` 暖实例，全路径重写，区域 `sin1` 同城对齐 Neon `aws-ap-southeast-1`，`includeFiles` 打包前端/脚本/图标 |
| **后台模型管理页面** | `scripts/admin-ui.html` | `/admin` 单页管理台：查看 ENV 自动发现、切换默认主线/小段模型、增改供应商、测试连通性 |
| **本地预览入口** | `scripts/standalone-dev.mjs` | 调用 `startWebServer({ host: '127.0.0.1' })` 启动本地工作台 |

---

## 3. 测试文件映射

| 测试文件 | 覆盖范围 |
|---|---|
| `test/question-flow.test.mjs` | MiniApp manifest 校验、`kp-parser`、`context-compiler`、`canvas-layout-lasso`（含星图）、`server.mjs` 端到端 |
| `test/provider-registry.test.mjs` | `.env` 解析、`<PREFIX>_API_KEY` 自动发现、StepFun 默认优先级、后台配置持久化、`/admin` 鉴权与 `/healthz` |
| `test/share.test.mjs` | HMAC 分享码确定性派生、快照脱敏与幂等发布、案例导入克隆、跨账号撤销拦截、`/s/:code` & `/share/:code` 代理、DOM ID 契约 |
| `test/web-auth-quota-byok.test.mjs` | Web 轻量账号注册/登录、20 次免费额度精准扣次与 `402` 拦截、TokenDance S256 PKCE 模拟闭环与恢复头、自定义 API、账号画布隔离、Host 模式零回归 |
| `test/intelligent-ui-attachments.test.mjs` | Intelligent UI 流式零源码泄露、声明式组件与无同源沙箱隔离、附件零依赖解析与 StepFun/DeepSeek 多模态适配、极简侧栏与设置弹窗 DOM 契约 |
| `test/neon-vercel.test.mjs` | Neon HTTP SQL 适配器、无依赖 KV 持久化、`/healthz?db=1` 与 Serverless `awaitTurnCompletion` 契约测试 |
| `test/markdown-export.test.mjs` | Markdown 笔记导出（YAML Frontmatter、`<kp>`/批注/星标清洗）与矢量 SVG 思维导图导出 |
| `test/study-tools.test.mjs` | 考点索引聚合（已深挖/待深挖判定）与 Anki 翻转闪卡牌组生成 |
