---
module: frontend-layout-and-theme
parent: ../../design.md
status: verified
shell:
  viewport: "100vh (no outer page scroll; case page overrides to vertical scroll)"
  topbar_height: "52px"
  sidebar_width: "236px"
  topbar_right_max_width: "46%"
  z_index:
    canvas_stage: 0
    sidebar: 20
    topbar: 30
    merge_dock_and_modal: "40-50"
breakpoints:
  sidebar_overlay_max: "900px"
  case_single_column_max: "720px"
skins:
  default: "blueprint"
  available: ["blueprint", "marker"]
  color_scheme: "light-only"
views:
  default: "canvas"
  available: ["canvas", "radial", "columns"]
  directions: ["vertical", "horizontal"]
---

# 专项模块：前端布局、色彩主题与组件状态规范

> 所属主文档：[`design.md`](../../design.md) · 对应代码映射：[`docs/knowledge/code-to-ui-map.md`](../knowledge/code-to-ui-map.md)

---

## 1. 页面骨架分区（App Shell）

整体为全屏 `100vh` 工作台（`.qf-app`），无外层页面滚动条，由四大固定区域构成：

1. **顶部工作栏（`.qf-topbar`，高 `52px`，`z-index: 30`）**
   - **左区（`.qf-topbar-left`）**：画布标题（点击直接原地行内编辑改名，无独立「改名」与侧栏折叠按钮）、节点统计胶囊（主线数 / 小段数）、分享按钮。
   - **中区（`.qf-topbar-center`）**：精简保留视图切换（`拓扑` / `星图`）与「聚焦主线」按钮（横竖排、主题皮肤与多栏目录均统一收口在主页设置弹窗 `#settingsModal`；缩放通过滚轮完成）。内部 `overflow-x: auto` 隐藏滚动条。
   - **右区（`.qf-topbar-right`，`max-width: 46%`）**：统一模型选择器（默认主线与小段共用同一模型，可在主页设置弹窗单独覆盖小段模型）、（Web 模式下显示）额度/API 接入胶囊 `#btnModelHub` 与登录/账号按钮 `#btnOpenAuth` / `#btnUserMenu`、（宿主环境下显示）推入主会话按钮 `#btnPushToHost`。内部 `overflow-x: auto`，确保不被挤出视口。
2. **左侧极简快捷轨（`#quickRail`，`z-index: 29`）与可滑出历史抽屉（`.qf-sidebar`，宽 `236px`，`z-index: 32`）**
   - 默认收起 `.qf-sidebar`（`hidden`），在画布视口左侧垂直居中位置（`top: 50%; left: 14px`）默认竖排显示三个极简小图标：**新建（`+`）**、**消息**、**设置**。
   - 鼠标滑入或聚焦 `#quickRail` 时平滑展开文字与快捷键提示（`新建 Alt+N` / `消息 Alt+H` / `设置 Alt+,`）。
   - 点击「消息」滑出 `.qf-sidebar` 历史抽屉，点击遮罩/外部或 `Esc` 收回。
3. **主画布视口（`.qf-viewport`）**
   - 无限世界舞台（`#worldStage`）：极简主线引导胶囊（`#spineHeader`：蓝点 + 「主线」）、SVG 连线层（`#edgesSvg`）、节点卡片层（`#nodesLayer`，主线卡采用纯净边框、右侧外沿附带「收起/展开」「追问」快捷小钮，底部按钮文案为「发送」；已有节点时自动隐藏独立的 `#trunkComposer` 大框，仅在空白新画布时显示初始提问框）。
   - 屏幕空间套索层（`#lassoOverlay`）：独立于世界缩放，始终 1:1 跟随鼠标绘制。
   - 多栏目录视图容器（`#columnsShell`）：`viewMode === 'columns'` 时替代画布舞台显示。
   - 浮动合并坞站（`#mergeDock`）：当圈选 ≥ 1 个旁路小节点时在视口底部浮现。
4. **轻量模态层（`.qf-modal-backdrop`）**
   - 主页设置弹窗（`#settingsModal`，最大宽 `520px`：视图/方向/皮肤/智能 UI 开关/模型与 Web 账号 API 快捷入口）
   - 交互演示全屏放大弹窗（`#widgetExpandModal`，最大宽 `min(960px, calc(100% - 32px))`）
   - 保存并分享弹窗（`#shareModal`，最大宽 `470px`）
   - 重命名画布弹窗（`#renameModal`，最大宽 `400px`）
   - Web 端登录/注册弹窗（`#authModal`，最大宽 `420px`，宿主模式下隐藏）
   - Web 端额度用尽弹窗（`#quotaModal`，最大宽 `460px`：并列「升级」占位提示与主推「接入 TokenDance」，两者正下方居中一行 `12px` 小字入口「接入自定义 API」）
   - Web 端模型与 API 接入中心弹窗（`#apiConfigModal`，最大宽 `560px`：默认免费额度进度、TokenDance 一键 PKCE 授权/管理、自定义 OpenAI 兼容 API 多组列表与测试表单）

---

## 2. 三种交互视图与横竖排规则

| 视图模式 (`data-view`) | 布局引擎函数 | 空间规则 |
|---|---|---|
| `canvas`（拓扑） | `computeCanvasLayout` | 支持 `vertical`（主线自上而下，旁路在右侧走廊，走廊宽 `92px`）与 `horizontal`（主线自左向右，旁路在下方走廊，走廊高 `88px`）。同源分支按层级错开，禁止重叠。 |
| `radial`（星图） | `computeRadialLayout` | 同心圆知识星图；**最新一级追问永远固定在主轴最右侧**，旧追问按角度向左推移，避免新节点遮挡视线。 |
| `columns`（多栏） | `renderColumnsView` | 三栏级联目录（第一栏主线目录 / 第二栏一级追问 / 第三栏二级深挖），独立滚动，适合快速扫读与复习。 |

---

## 3. 双纯亮色主题（`data-skin`）与色彩语义

| 主题值 | 名称 | 背景与网格 | 主色 / 旁路色 | 卡片与 `<kp>` 特征 |
|---|---|---|---|---|
| `blueprint` | 制图（默认） | `#f6f8fc` + `28px` 细网格 | 钴蓝 `#1d4ed8` / 琥珀 `#d97706` | 主线纯白卡片 + `#cbd5e1` 均匀细描边、`8px` 圆角（无蓝边条）；旁路 `#f9fbff` 底、`7px` 圆角；选中态 `#fffdf7` + 琥珀外光晕；`<kp>` 琥珀浅底高亮 |
| `marker` | 硬边 | `#b4c6e4` + `32px` 蓝格 | 深蓝 `#1d3587` / 紫罗兰 `#6d28d9` | 全 `2px solid #111318` 描边、`4px` 圆角、`4px 4px 0 #111318` 硬投影；旁路便利贴黄 `#fff8cc`；`<kp>` 荧光黄 `#ffe033` + `1.5px` 硬投影 |

---

## 4. 核心组件交互状态矩阵

| 组件 | Default | Hover | Focus-Visible | Selected / Active | Streaming / Error |
|---|---|---|---|---|---|
| **主线卡片 (`.qf-card.trunk`)** | 白底、左/顶主色标识边 | 保持稳定（文本可选） | — | 锚定主轴，显示合并来源徽标 | 显示生成中徽标 + 停止按钮；错误态保留已生成文本并提供重试 |
| **旁路卡片 (`.qf-card.branch`)** | 宽 `344px`，浅辅色边 | 边框加深为辅色主值 | — | 辅色高亮环（Marker 皮肤额外左上偏移 `2px` + `6px` 硬投影） | 同主线卡片 |
| **考点标签 (`.qf-kp`)** | 浅高亮底，可点击 | 高亮加深，指针手型 | `2px solid` 主色外框 | 点击派生或聚焦对应旁路节点 | 阅读页中 `interactive: false` 仅高亮不可点击 |
| **按钮 / 表单控件** | 清晰描边或主色填充 | 背景/边框加深 | `2px solid var(--qf-indigo)` 偏移 `2px` | 分段控件激活态反色/高对比底 | 禁用态降透明度、不可点击 |

---

## 5. 分享面视觉规范（保存并分享 + 案例阅读页）

### 5.1 保存并分享弹窗（`#shareModal`）

- 宽度 `min(470px, calc(100% - 32px))`，对齐 `.qf-modal-card`（白底、`14px` 圆角、`--qf-dock-shadow`）。
- 信息层级：标题「保存并分享」+ 状态胶囊（`已发布` / `已发布 · 快照已刷新` / `保存中…` / `分享失败`）→ 一句话算法说明 → **分享码大字块**（等宽 `20px`、靛蓝虚线框、`--qf-indigo-soft` 底、可点击复制）→ 六项指标 → 考点标签流 → 三列操作按钮 → 取消分享（仅 `--mcode-danger` 文字，防误触）与「完成」。

### 5.2 侧栏「我的案例」（`#caseList`）

- 位于「我的画布」与操作速查之间，标题右侧数量胶囊（`--qf-indigo-soft`）。
- 单条案例：标题单行省略 + 第二行「分享码（等宽靛蓝）· 浏览 N · 导入 N」，右侧「打开」按钮；空态显示引导文案。

### 5.3 案例阅读页（`/s/:code`，长别名 `/share/:code`）

- 复用纯亮色 token，不加载画布交互层：`html.qf-case-html` 恢复纵向滚动。
- 顶栏 sticky：品牌点 + 「QuestionFlow 学习案例」、分享码胶囊、`复制链接`、`导入到我的画布`（唯一主色按钮）。
- Hero 卡：码胶囊 + 算法说明 → `25px` 标题 → 起点问题 → 指标行 → 考点标签流。
- 正文：主线卡（顶部 `3px` 靛蓝边 + `主线 NN` 徽标 + 可选 `⎇ 已并入 N 段` 徽标）+ 递归旁路卡片网格（`auto-fill minmax(300px, 1fr)`，左侧 `3px` 紫罗兰边，二级/三级缩进 `16px`/`32px`）；`≤720px` 降级单列并取消缩进。
- 考点保持高亮但不可点击（`renderAnswerHtml(raw, { interactive: false })`）。

---

## 6. 布局防回归检查清单

- 新增顶栏控件时，确保窄屏不把右侧模型选择器挤出视口（`.qf-topbar` 裁切溢出，中区与右区各自内部横向滚动）。
- 修改卡片宽度、间距或字体行高后，同步核对 `design.md` YAML 参数与 `canvas-layout-lasso.mjs` 中的尺寸估算。
- `index.html` 任何 ID 重命名必须同步更新 `app.mjs` 与 `docs/knowledge/code-to-ui-map.md`。
