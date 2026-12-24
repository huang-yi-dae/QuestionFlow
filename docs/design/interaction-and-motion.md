---
module: interaction-and-motion
parent: ../../design.md
status: verified
viewport:
  zoom_min: 0.2
  zoom_max: 2.5
  zoom_anchor: "pointer"
  pan_transition: "smooth-directed"
lasso:
  default_trigger: "right-drag"
  alt_mode_trigger: "left-drag (when tool=lasso)"
  quick_toggle_card: "right-click on branch card"
  render_space: "screen-space 1:1 (#lassoOverlay)"
merge_modes:
  default: "squash"
  available: ["squash", "raw"]
  fallback: "squash failure degrades to structured raw merge"
streaming_and_timings:
  sse_endpoint: "/api/events?boardId=..."
  draft_flush_interval_ms: 650
  viewport_save_mode: "debounced"
  card_border_transition_ms: 150
  toast_auto_hide_ms: 2800
accessibility:
  reduced_motion: "disable/shorten non-essential transitions under prefers-reduced-motion: reduce"
---

# 专项模块：前端交互与动效规范

> 所属主文档：[`design.md`](../../design.md) · 对应代码映射：[`docs/knowledge/code-to-ui-map.md`](../knowledge/code-to-ui-map.md)

---

## 1. 核心手势与指针状态机

| 操作 | 默认模式 (`tool = pan`) | 左键套索模式 (`tool = lasso`) |
|---|---|---|
| 左键拖动空白画布 | 平移视口 (`viewport.x/y`) | 绘制自由手绘套索多边形 |
| 右键拖动任意位置 | 绘制自由手绘套索多边形（屏蔽默认右键菜单） | 绘制自由手绘套索多边形 |
| 右键单击旁路小卡 | 快速切换该小卡的圈选状态 | 同左 |
| 鼠标滚轮 | 以指针位置为锚点平滑缩放 (`k ∈ [0.2, 2.5]`) | 同左 |
| 左键点击 `<kp>` 考点 | 在该节点旁派生（或聚焦）对应旁路追问小节点 | 同左 |
| 划选卡片正文任意文本 | 浮现「划词即追问」胶囊（`#selectionAskPopover`）：一键「追问选中」直接派生旁路，或「自定义追问」锚定该片段 | 同左 |
| 右下角交互式小地图（`#canvasMinimap`） | 实时渲染主线/旁路缩略拓扑与视口框，支持点击/拖拽平移视口、按 `M` 折叠/展开（`≤900px` 自动隐藏） | 同左 |
| `Ctrl/Cmd + K` 全局命令与搜索面板（`#cmdPaletteModal`） | 模糊搜索当前画布节点/考点、切换历史画布与执行快捷动作；跳转节点自动展开折叠分支并以 `1.6s` 高亮环定位 | 同左 |
| 结构化 Markdown 知识笔记导出（`markdown-export.mjs`） | 生成带 YAML Frontmatter、主线/旁路层级标题与清洗后 `<kp>` 考点的 `.md` 文件（适配 Obsidian / Notion），可从命令面板或分享弹窗一键下载 | 同左 |
| 代码块一键复制与换行切换（`.qf-code-head`） | 代码块顶部提供语言标签、「换行」切换与「复制」按钮（复制成功后 `1.8s` 变为绿色 `✓ 已复制`），主画布与 `/s/:code` 分享页共用 | 同左 |
| 左下角缩放控制条与全景适应（`#zoomHud`） | 实时显示缩放百分比，支持 `−` / `100%` / `+` / `全景适应 (Shift+1)` 一键缩放到全图可见，支持双皮肤与 `≤900px` 隐藏 | 同左 |
| 考点索引与闪卡自测抽屉（`#keypointDrawer`） | 聚合全画布 `<kp>` 考点（标记「已深挖/待深挖」并支持一键定位或深挖），内置零延迟 Anki 式翻转闪卡自测（快捷键 `G` 或点击顶栏统计胶囊打开） | 同左 |
| 卡片专注阅读模式（`#focusReaderModal`） | 点击卡片头部「阅读」进入 Readwise 式宽屏沉浸阅读页（支持上下节点切换、代码块复制与 `Esc` 退出） | 同左 |
| 快捷键速查面板（`#shortcutsModal`） | 按 `?` 或点击左下角 `?` 按钮呼出分组快捷键速查表（导航/搜索学习/画布操作），`Esc` 关闭 | 同左 |
| 矢量 SVG 思维导图导出（`compileBoardToSvg`） | 零依赖将当前画布主线/旁路拓扑与考点渲染为无损矢量 `.svg` 图片，可从 `Ctrl+K` 或分享弹窗一键下载 | 同左 |
| 空白画布起手式模板胶囊（`#starterPromptPills`） | 空白画布在主线输入框上方展示 4 个高频学习起手式胶囊，点击后自动填充提示词并将光标精准定位到 `「\|」` 占位符内 | 同左 |
| 卡片一键复制回答与星标收藏（`copy-answer` / `toggle-star`） | 每张完成卡片头部支持一键复制清洗后回答文本（`1.8s` 绿勾反馈）与 `☆/★` 星标收藏（持久化至后端并在 `Ctrl+K` 优先展示） | 同左 |
| 专注阅读语音朗读（Web Speech TTS `#btnFocusSpeak`） | 在专注阅读弹窗内一键调用浏览器原生语音合成朗读正文（自动识别中英文，切节或关闭自动停止） | 同左 |
| 画布无损 JSON 备份与导入（`POST /api/boards/import`） | 支持在 `Ctrl+K` 或设置弹窗导出/导入 `.qf.json` 完整拓扑备份（自动清洗私有会话 ID 并校验节点结构） | 同左 |
| 卡片行内个人批注（`userNote` / `.qf-card-note-box`） | 任意已生成卡片可点击「批注」写下个人心得，持久化至后端与 Neon，并在 Markdown 导出时自动以引用块输出 | 同左 |
| 历史画布抽屉实时搜索（`#boardSearchInput`） | 历史抽屉顶部支持实时关键字过滤历史画布列表（`Alt+H` 打开自动聚焦，支持一键清空） | 同左 |

---

## 2. 上下文合并策略（Git 式分支并回）

当用户圈选 ≥ 1 个旁路小节点时，底部浮动合并坞站 `#mergeDock` 出现：

- **Squash 精简提炼（默认）**：后端 `turn-runner.mjs` 先用旁路/轻模型执行一次前置提炼（将多条枝节问答浓缩为 3～5 条高密度认知要点），再注入下一轮主线 Prompt；若前置提炼失败，自动降级为结构化原文拼接。
- **原文完整拼接（Raw）**：按拓扑顺序将所选小节点问答完整拼入下一轮主线上下文；若选中了孤立孙节点，自动补充父节点面包屑（由 `context-compiler.mjs` 保障）。
- **不圈选直接提问**：完全忽略旁路问答，保持主线上下文纯净。

---

## 3. 流式输出与渲染节奏

1. **SSE 事件通道**：前端连接 `/api/events?boardId=...`，监听 `node.created`、`run.started`、`run.squashing`、`node.delta`、`node.updated`、`run.settled`、`board.synced`、`quota.updated`（Web 端免费额度实时扣减刷新）。
2. **增量局部更新**：收到 `node.delta` 时，仅通过 `patchSingleCardAnswer(node)` 局部更新对应卡片正文，避免整棵 DOM 树重绘导致闪烁或丢失选区。
3. **防抖落盘**：后端流式接收每 `~650ms` 落盘一次草稿；前端视口平移/缩放通过 `scheduleViewportSave` 防抖写入，避免高频 PATCH。
4. **流式 `<kp>` 与 Intelligent UI 解析**：`kp-parser.mjs` + `intelligent-ui.mjs` 保证 `<kp>` 标签与 `qf-ui` / `qf-widget` 围栏在流式任意分片下绝不闪现原始源码；沙箱 `iframe` 使用 `sandbox="allow-scripts"`（无同源权限）并通过 `postMessage` 回传高度与 `qfBridge.askBranch` 派生追问。
5. **左侧极简快捷轨与全局快捷键**：`#quickRail` 默认收缩为 `36px` 小按钮，悬停/聚焦展开「新建（`Alt+N`）」「历史消息（`Alt+H`）」「设置（`Alt+,`）」，历史侧栏抽屉支持点外部与 `Esc` 收起。
6. **附件上传交互**：主线提问框支持按钮选文件、拖拽放入、`Ctrl+V` 粘贴图片，发送前展示缩略图/文档胶囊并支持单项移除。
7. **首次访问新手引导动画（`#onboardingOverlay`）**：首次进入 `/board` 后延迟 `~450ms` 自动触发 4 步聚光灯引导（1. 点击考点/右侧「追问」派生旁路 → 2. 右键画圈套索并回主线 → 3. 左侧三图标快捷轨 → 4. 底部「发送」推进主线与模型切换），每步附轻量循环 SVG 微动效与平滑滑移聚光灯框，支持 `Esc` / 「跳过」，完成后记录至 `localStorage`（`qf_onboarding_v1_done`），并可在主页设置 `#settingsModal` 点击「重播新手引导」随时回看；在 `prefers-reduced-motion: reduce` 下自动关闭过渡与循环关键帧。

---

## 4. 动效与反馈原则

- **克制、指向性强**：聚焦主线/定位新派生节点时使用平滑视口平移（`panToWorldBox` / `ensureWorldBoxVisible`），不做浮夸弹性动画；卡片边框与阴影过渡限制在 `150ms ease`。
- **尊重无障碍偏好**：在 `@media (prefers-reduced-motion: reduce)` 下关闭或极大缩短非必要过渡动画。
- **状态可见**：生成中卡片显示流式状态与停止按钮；Squash 阶段明确提示正在提炼；出错/中止节点提供一键重试，不丢失已生成的部分文本。
- **Toast 轻量提示**：分享复制、模型切换、错误反馈通过 `#toastBanner` 展示（默认 `2800ms` 自动收起）。
