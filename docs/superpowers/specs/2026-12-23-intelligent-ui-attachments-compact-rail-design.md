# QuestionFlow Intelligent UI、多模态附件上传与极简收起侧栏设计规格

- **日期**：2026-12-23
- **状态**：Implemented & Verified（已落代码并通过全部 24 项自动化测试）
- **适用范围**：共享核心与前端（`miniapp/`）+ Web 网关适配（`scripts/`）+ 测试套件（`test/`）
- **架构约束**：根 `package.json` 保持纯净零依赖（`mcode schemaVersion: 2`）；`miniapp/` 零第三方 npm 依赖且不引入宿主/Web 专有硬编码；严格遵守 `design.md` 纯亮色双皮肤、【零重叠铁律】与【零源码泄露铁律】。

---

## 1. 模块一：Intelligent UI（混合双层流式渲染）

借鉴 `thesysdev/open-intelligent-ui`（声明式主题原生组件）与 `CopilotKit/OpenIntelligentUI`（严格沙箱交互微应用 + 受控宿主桥接），通过**内联语义围栏协议**实现全模型通用（MiniMax Code 宿主、StepFun、DeepSeek、TokenDance、任意自定义 OpenAI API 均无需依赖 `tool_calls`）。

### 1.1 双层内联围栏协议
1. **层 1：原生声明式学习组件（```` ```qf-ui ````）**
   - 内容为紧凑 JSON，由 `miniapp/client/intelligent-ui.mjs` 纯原生 DOM/SVG 渲染，100% 跟随 `blueprint` / `marker` 纯亮色皮肤：
     - `type: "quiz"`：交互式单选/多选自测题（选项列表、正确答案、即时判分解析 + 「围绕错题/疑点派生旁路追问」按钮）；
     - `type: "compare"`：概念对比矩阵（列标题、多维度行数据、可选高亮列）；
     - `type: "steps"`：步骤演进播放器（步骤标题、说明、关键状态标签 + 上一步/下一步/步骤点选切换）；
     - `type: "chart"`：轻量纯 SVG 柱状/指标对比图（标题、数据项 label/value/unit/note）。
   - 解析容错：自动清洗尾逗号并截取 JSON 对象；若流式未闭合显示轻量占位骨架；若最终 JSON 损坏则降级为安全折叠代码块，绝不白屏或泄露裸标签。
2. **层 2：自由形态沙箱交互微应用（```` ```qf-widget ````）**
   - 内容为自包含 HTML/CSS/SVG/JS（无需外部 CDN，可离线与桌面端直跑），用于算法可视化、参数滑块、状态机演示、交互计算器等。
   - **流式零泄露**：围栏未闭合期间仅展示固定预留高度的动画骨架（*「正在构建交互式演示组件…」*），绝不闪现原始源码。
   - **安全沙箱**：闭合后挂载到 `<iframe sandbox="allow-scripts" referrerpolicy="no-referrer">`**（严禁 `allow-same-origin`**，彻底隔绝宿主 DOM、Cookie 与 `localStorage`）。
   - **皮肤 Token 与自适应高度**：外层自动向沙箱文档注入当前皮肤（`blueprint` / `marker`）CSS 变量与轻量基础排版，并内置 `ResizeObserver` 通过 `postMessage` 回传内容高度（钳位 `[140px, 560px]`），驱动卡片重排以遵守【零重叠铁律】。
   - **画布双向联动（`window.qfBridge`）**：沙箱内可通过 `window.qfBridge.askBranch({ topic, question })` 经受控 `postMessage` 触发对应节点的旁路追问草稿或直接派生旁路小卡；组件顶栏提供「放大全屏弹窗」与「查看源码」切换。
   - **防流式重挂载**：流式更新卡片时对已闭合且源码哈希未变的 `qf-widget` / `qf-ui` 复用现有 DOM/iframe，避免闪烁和丢失交互状态。

### 1.2 触发控制与分享面复用
- 主线提问框底部提供轻量开关 `#btnToggleIntelligentUi`（**智能 UI：开 / 纯文本**，默认开启，持久化到画布元数据 `board.intelligentUi`）。
- 开启时 `context-compiler.mjs` 注入紧凑协议提示：由模型自主按需触发（普通概念问答保持清爽 Markdown + `<kp>`，遇到对比/步骤/自测/交互演示时自然生成；旁路 344px 窄卡默认克制优先轻量组件）。
- `miniapp/node/server.mjs` 将 `intelligent-ui.mjs` 加入 `STATIC_CLIENT_ALLOWLIST`；`/s/:code` 分享页（`share-view.mjs`）复用同一渲染与沙箱水合引擎，仅关闭派生追问按钮以保持只读安全。
- `scripts/web-server.mjs` 本地 Demo 模式在开启智能 UI 时也生成示例 `qf-ui` 步骤/自测块，无 Key 也可直接体验。

---

## 2. 模块二：多模态与文档附件上传（对齐 StepFun & DeepSeek）

### 2.1 支持的文件类型与大小上限
| 类别 | 扩展名 / MIME | 单文件上限 | 处理策略 |
|---|---|---|---|
| **图片** | `.png`, `.jpg`, `.jpeg`, `.gif`, `.webp` | 10 MB（单轮最多 4 个附件） | 前端支持点击选择、拖拽上传、`Ctrl+V` 粘贴截图；Web 网关转为 OpenAI 标准 `image_url`（base64 data URL）发送给 StepFun / DeepSeek / TokenDance / 自定义视觉模型 |
| **文本与代码** | `.txt`, `.md`, `.csv`, `.tsv`, `.json`, `.yaml`, `.yml`, `.xml`, `.html`, `.css`, `.js`, `.mjs`, `.ts`, `.tsx`, `.py`, `.java`, `.go`, `.rs`, `.c`, `.cpp`, `.sql`, `.sh` | 5 MB | 零依赖 UTF-8 解码提取文本（单文件上限 24,000 字符安全截断），注入 `<attached_files>` 上下文块，全模型与宿主 100% 通用 |
| **富文档** | `.pdf`, `.docx`, `.pptx`, `.xlsx` | 15 MB | **Web 网关优先供应商原生 `/files` 通道**：DeepSeek 调 `POST {baseUrl}/files`（`rich_layout_recognition` / `user_data`）拿 `file_id`；StepFun 调 `POST {baseUrl}/files`（`purpose=file-extract`）+ `GET /files/{id}/content` 取文本；若当前供应商不支持 `/files` 或失败，自动降级至零依赖本地提取（`node:zlib` 解压 `.docx/.pptx/.xlsx` XML 文本 & PDF 基础文本流提取） |

### 2.2 零依赖存储、接口与隐私脱敏
- **新增 `miniapp/node/attachments.mjs`**：
  - 实现文件类型校验、零依赖 ZIP+XML（`.docx/.pptx/.xlsx`）与基础 PDF 文本提取、`<actorDataDir>/uploads/` 原子落盘与元数据管理。
- **新增 `scripts/provider-attachments.mjs`**：
  - 实现 DeepSeek `/files` 与 StepFun `file-extract` 零依赖 `FormData` 上传适配器，以及将附件与提问编译为 OpenAI 多模态 `content[]`（文本 + `image_url` + `file`）的统一路由器；同步扩展 `scripts/provider-registry.mjs` 的 `streamOpenAiCompatible` 支持多模态 `content` 数组。
- **HTTP 接口（`miniapp/node/server.mjs` + `scripts/web-server.mjs` 反代）**：
  - `POST /api/attachments`：接收 JSON `{ name, mimeType, dataBase64 }`（上传路由单独放宽请求体至 20 MB，Web 模式下要求已登录，Host 模式直通），返回 `{ attachment: { id, name, kind, mimeType, sizeBytes, previewUrl, hasExtractedText } }`。
  - `GET /api/attachments/:attId`：按当前 `actorId` 隔离读取图片缩略图/原文件（设置 `X-Content-Type-Options: nosniff`）。
  - `POST /api/boards/:id/ask`：支持新增可选字段 `attachmentIds: string[]` 与 `intelligentUi?: boolean`；节点持久化 `attachments` 轻量元信息数组（不含大二进制 base64），分享快照 `buildShareSnapshot` 仅保留 `{ name, kind, sizeBytes }` 以防快照膨胀与泄露。
- **MiniMax Code 宿主兼容**：
  - 文本/提取内容直接并入 `context.agent.run({ text })` 提示词；图片与二进制文件保存在 `context.dataDir/uploads/` 并附上路径/元信息说明，不破坏 `miniapp-api.ts` 契约。

---

## 3. 模块三：默认极简收起左侧栏 + 悬停 3 快捷键浮条 + 主页设置

### 3.1 默认收起与悬停展开体验
- **释放画布主视野**：进入 `/board` 默认收起原先常驻占宽 `236px` 的 `.qf-sidebar`（改为按需滑出的左侧悬浮历史抽屉，带轻阴影与点外部/Esc 关闭）。
- **左侧极简悬浮触发钮与 3 快捷键浮条（`#quickRail`）**：
  - 固定在画布视口左上角（`left: 14px; top: 14px; z-index: 29`），默认仅显示一个 `36px × 36px` 精致小按钮（`#btnQuickRailAnchor`），完全不遮挡画布主线与节点。
  - 当鼠标滑入（`:hover`）或键盘聚焦（`:focus-within`）该区域时，平滑展开 3 个带图标与快捷键提示的按钮：
    1. **新建**（`#btnRailNew`，快捷键 `Alt+N`）：直接新建空白学习画布并聚焦提问框；
    2. **历史消息**（`#btnRailHistory`，快捷键 `Alt+H`）：滑出完整 `#sidebar` 历史侧栏（包含「我的画布」「我的案例」「示例画布」与操作速查）；
    3. **设置**（`#btnRailSettings`，快捷键 `Alt+,`）：打开统一主页设置弹窗 `#settingsModal`。
- **主页设置弹窗（`#settingsModal`）**：
  - 汇总画布核心偏好：交互视图（拓扑 / 星图 / 多栏）、主线方向（竖排 / 横排）、主题皮肤（制图 / 硬边）、默认生成模式（智能 UI / 纯文本）、主线与小段模型选择；
  - 在 Web 模式下额外显示当前账号与免费额度概览，并提供一键直达「模型与 API 接入（TokenDance / 自定义 API）」与退出登录入口；在 MiniMax Code 宿主模式下仅显示画布与宿主模型偏好。
- **保留向后兼容**：顶栏既有 `#btnToggleSidebar` 仍作为历史侧栏抽屉的快捷切换按钮保留，所有既有 DOM ID 契约零破坏。

---

## 4. 验收测试计划

在现有 20 项测试基础上，新增 `test/intelligent-ui-attachments.test.mjs` 并确保 `node --test test/*.test.mjs` 全部通过：
1. **Intelligent UI 解析与零源码泄露**：测试 `qf-ui`（`quiz`/`compare`/`steps`/`chart`）与 `qf-widget` 在任意字符切片流式传输中绝不泄露裸 JSON / HTML / JS 源码；闭合后正确输出声明式 DOM 与 `sandbox="allow-scripts"`（绝不含 `allow-same-origin`）安全沙箱；损坏 JSON 优雅降级。
2. **附件零依赖解析与上传链路**：测试图片（PNG/JPEG/WebP）、文本/代码、零依赖构建的真实 `.docx` / `.xlsx` ZIP 文档提取；验证 Web 端 `POST /api/attachments` 认证保护、多账号附件隔离、图片按 OpenAI `image_url` 透传、DeepSeek `/files` 与 StepFun `file-extract` 模拟链路及失败降级兜底、分享快照脱敏。
3. **DOM ID 契约与极简侧栏/设置弹窗校验**：验证 `index.html` 默认收起 `#sidebar`、包含 `#quickRail`（新建/历史消息/设置）与 `#settingsModal`、`#btnToggleIntelligentUi`、`#btnAttachFile` 等全部新 ID 且与 `app.mjs` 100% 对齐。
4. **MiniMax Code 宿主模式零回归**与根 `package.json` 零依赖校验继续 100% 通过。
