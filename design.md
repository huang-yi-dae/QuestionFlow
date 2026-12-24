---
version: "alpha" # 对齐 Google DESIGN.md alpha 规范 · 生命周期：verified (seed -> draft -> verified)
name: "QuestionFlow"
description: "面向深度学习与复杂问题探索的分支对话画布：纯亮色双皮肤（制图 Blueprint / 硬边 Marker）、主线脊柱与隔离旁路小节点、Git 式套索合并。"
omitted:
  - "dark-mode-palette: 当前锁定纯亮色模式，[data-theme='dark'] 亦映射为亮色，尚未规划暗黑配色"
  - "public-landing-page: 尚未确认独立产品落地页版式与视觉方向，立项须先走三方向探索流程"
  - "mobile-touch-gestures: 移动端双指缩放、长按套索与触屏手势尚未定稿"
  - "pro-billing-checkout: Pro 付费升级套餐与支付结算页尚未立项，当前在额度弹窗中仅作占位提示"
  - "custom-icon-system: 尚未引入专用图标库，当前以轻量内联 SVG 与简洁文本为主"
  - "admin-ui-skin-binding: /admin 后台管理页目前独立内联样式，尚未强制绑定画布双皮肤 token"

colors:
  # 基础语义纯亮色板（对应 styles.css :root --mcode-* / --qf-*）
  canvas: "#f4f7fc"
  canvas-secondary: "#eef2f9"
  surface: "#ffffff"
  surface-muted: "#f7f9fd"
  text-primary: "#161c2d"
  text-secondary: "#55607a"
  text-subtle: "#8b96ae"
  border-subtle: "#dce3f0"
  border-strong: "#b8c4dc"
  primary: "#3a4ce0"
  primary-hover: "#2d3ec7"
  primary-soft: "#ebefff"
  primary-border: "#b8c2ff"
  secondary: "#7a5af5"
  secondary-hover: "#6746e3"
  secondary-soft: "#f2eeff"
  secondary-border: "#c9baff"
  success: "#08a652"
  warning: "#e66a12"
  danger: "#df3b53"
  danger-soft: "#fdedf0"
  # 皮肤 1：制图 Blueprint（默认 data-skin="blueprint"）
  blueprint:
    canvas: "#f6f8fc"
    primary: "#1d4ed8"
    primary-hover: "#1e40af"
    primary-soft: "#eff6ff"
    primary-border: "#93c5fd"
    branch-accent: "#d97706"
    branch-surface: "#f9fbff"
    branch-selected-surface: "#fffdf7"
    kp-highlight: "rgba(245, 158, 11, 0.24)"
  # 皮肤 2：瑞士硬边 Marker（data-skin="marker"）
  marker:
    canvas: "#b4c6e4"
    border: "#111318"
    primary: "#1d3587"
    branch-accent: "#6d28d9"
    branch-surface: "#fff8cc"
    branch-selected-surface: "#f0e7ff"
    kp-highlight: "#ffe033"

typography:
  case-hero:
    fontFamily: "ui-sans-serif, -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Segoe UI', sans-serif"
    fontSize: "25px"
    fontWeight: "700"
    lineHeight: "1.3"
  share-code:
    fontFamily: "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
    fontSize: "20px"
    fontWeight: "700"
    lineHeight: "1.3"
    letterSpacing: "0.04em"
  modal-title:
    fontFamily: "ui-sans-serif, -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Segoe UI', sans-serif"
    fontSize: "16px"
    fontWeight: "650"
    lineHeight: "1.4"
  body:
    fontFamily: "ui-sans-serif, -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Segoe UI', sans-serif"
    fontSize: "14px"
    fontWeight: "400"
    lineHeight: "1.6"
  section-label:
    fontFamily: "ui-sans-serif, -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Segoe UI', sans-serif"
    fontSize: "11.5px"
    fontWeight: "700"
    lineHeight: "1.4"
  mono:
    fontFamily: "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
    fontSize: "13px"
    fontWeight: "400"
    lineHeight: "1.5"

rounded:
  kp-marker: "2px"
  marker-card: "4px"
  blueprint-branch: "7px"
  blueprint-trunk: "8px"
  card: "14px"
  modal: "14px"
  pill: "9999px"

spacing:
  topbar-height: "52px"
  sidebar-width: "236px"
  trunk-width: "620px"
  trunk-default-height: "256px"
  branch-width: "344px"
  branch-default-height: "176px"
  corridor-gap-x: "92px"
  corridor-gap-y: "88px"
  trunk-gap-y: "64px"
  trunk-gap-x: "88px"
  branch-gap-x: "64px"
  branch-gap-y: "22px"
  branch-h-gap-x: "28px"
  branch-h-gap-y: "56px"
  composer-gap-y: "42px"
  composer-gap-x: "64px"
  blueprint-grid: "28px"
  marker-grid: "32px"

motion:
  card-border-transition: "150ms ease"
  viewport-pan: "smooth-directed"
  sse-draft-flush: "650ms"
  toast-duration: "2800ms"
  reduced-motion: "respect prefers-reduced-motion: reduce"

components:
  trunk-card:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text-primary}"
    borderColor: "{colors.border-subtle}"
    accentBorderColor: "{colors.primary}"
    typography: "{typography.body}"
    rounded: "{rounded.card}"
    width: "{spacing.trunk-width}"
    padding: "16px 18px 14px"
  branch-card:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text-primary}"
    borderColor: "{colors.secondary-border}"
    selectedBorderColor: "{colors.secondary}"
    typography: "{typography.body}"
    rounded: "{rounded.card}"
    width: "{spacing.branch-width}"
    padding: "13px 15px 12px"
  modal-card:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text-primary}"
    borderColor: "{colors.border-subtle}"
    typography: "{typography.body}"
    rounded: "{rounded.modal}"
    padding: "18px 20px"
  share-code-box:
    backgroundColor: "{colors.primary-soft}"
    textColor: "{colors.primary}"
    borderColor: "{colors.primary-border}"
    typography: "{typography.share-code}"
    rounded: "{rounded.blueprint-trunk}"
---

# QuestionFlow 主设计文档（Design Source of Truth）

> 本文档对齐 **Google `DESIGN.md`（`version: alpha`）** 规范：YAML 头部定义可量化、可校验的规范 token（支持 `{category.token}` 交叉引用与 `omitted` 显式留白），正文定义设计意图、冲突优先级、边界法则与验收标准。各专项维度（布局/色彩、交互/动效、网关/部署）按需拆分在 [`docs/design/`](./docs/design/) 子文档中，各子文档自带局部 YAML 参数块。

---

## 1. 设计意图、拨盘与命名法则

- **姿态与成熟度**：`original-system` · `verified`（`seed → draft → verified`）
- **创意北极星**：**精密制图台上的分支思考纸面**——主线如建筑脊柱沿单轴推进，旁路追问像可圈选归并的批注卡片在走廊中展开，信息密度高但视觉克制、零花哨干扰。
- **风格拨盘**：`Variance 4/10`（强系统一致性） · `Motion 3/10`（克制指向性） · `Density 7/10`（信息工具型高可读工作台）
- **首屏 3 秒契约**：进入 `/board` 3 秒内必须看清「当前主线提问入口 + 已有主线/旁路拓扑关系 + 当前所选对话模型」，无需强制全屏登录墙即可先浏览示例画布（MiniMax Code 宿主直接复用宿主对话；Web 端发起提问时再轻量登录并赠送 20 次默认免费额度）。
- **命名法则（不可违背的具名铁律）**：
  - **【零重叠铁律】**：`canvas-layout-lasso.mjs` 计算出的任意两张卡片包围盒不得相交，三视图（拓扑/星图/多栏）与横竖排切换均受单元测试锁定。
  - **【零源码泄露铁律】**：SSE 流式任意字节切片下的 `<kp>` 考点标签与 Intelligent UI 围栏（`qf-ui` / `qf-widget`），必须经 `kp-parser.mjs` 状态机解析，禁止向用户闪现半截原始标签或未闭合组件源码。
  - **【纯亮色高对比铁律】**：全站锁定纯亮色工作台（`color-scheme: light`），正文与背景对比度满足 WCAG AA，交互控件必须具备 `2px solid` `:focus-visible` 轮廓。

### 复刻与风格迁移边界（引入外部参考时必填）

| 边界维度 | 约束范围（`reproduce` 写复刻范围；`style-transfer` 写迁移取舍） |
|---|---|
| **Keep（保留）** | 留白节奏、色温层级、字阶对比、表面质感与动效克制度 |
| **Change（替换）** | 业务语义、主线/旁路信息架构、自有中文文案与 QuestionFlow 品牌标识 |
| **Do Not Copy（禁抄）** | 外部参考站的业务文案、受版权保护的插画/摄影/Logo、第三方埋点与无关脚本 |

---

## 2. 规则冲突优先级（Conflict Priority Order）

当美观、动效、空间与功能发生冲突时，严格按以下顺序裁决（高优先级绝对压倒低优先级）：

1. **事实准确与核心任务可达**：主线/旁路上下文隔离、`<kp>` 流式标签安全、落盘优先于终态广播、分享码 HMAC 确定性派生且不泄露会话密钥。
2. **宿主基建与无障碍（WCAG AA）**：根 `package.json` 零依赖与多端核心兼容、纯亮色可读对比度、`:focus-visible` 轮廓、`prefers-reduced-motion` 尊重。
3. **空间层级与零横向溢出**：卡片零重叠、顶栏中/右区内部横向滚动不挤出右侧按钮、工作台无外层滚动条、案例页 `≤720px` 降级单列。
4. **品牌一致性与减法原则**：严格复用 YAML 中声明的 `colors` / `typography` / `rounded` / `spacing` / `components` token，遵守双皮肤体系。
5. **局部动效与装饰细节**：克制、指向性强，绝不为过渡动画牺牲流式渲染性能或扫读效率。

---

## 3. 系统分层与空间壳层概览

```text
前端 SPA (miniapp/client/: index.html · share.html · styles.css · app.mjs · canvas-layout-lasso.mjs)
  ↕ HTTP JSON + SSE (/api/events)
共享核心后端 (miniapp/node/: server.mjs · turn-runner.mjs · context-compiler.mjs · store · share)
  ├── MiniMax Code Host (context.agent, 根 package.json 零依赖)
  └── Web Gateway (scripts/: web-server.mjs · provider-registry.mjs · admin-ui.html)
```

| 空间层级 | 选择器 | `z-index` | 滚动归属与指针策略 | 窄屏重排（`≤900px` / `≤720px`） |
|---|---|---|---|---|
| 无限画布舞台 | `.qf-viewport` / `#worldStage` | `0–10` | 无原生滚动条，靠平移/缩放驱动 | 保持全屏视口，隐藏统计胶囊与缩放控件 |
| 左侧极简快捷轨 & 历史抽屉 | `#quickRail` / `.qf-sidebar` | `29–32` | 默认收起为 `36px` 小按钮，悬停展开「新建/历史消息/设置」；点击「历史消息」滑出浮层抽屉 | 全尺寸统一采用浮层抽屉，默认零常驻占宽 |
| 顶部工作栏 | `.qf-topbar` | `30` | 整体 `overflow: hidden`，中/右区内部 `overflow-x: auto` | 右侧模型选择器永不被挤出视口 |
| 浮动合并坞站 / 模态层 | `#mergeDock` / `.qf-modal-backdrop` | `40–50` | 模态锁背景交互，Esc/点击遮罩关闭 | 宽度 `min(400px~470px, calc(100% - 32px))` |

---

## 4. Do's & Don'ts（禁止项与减法原则）

- **Do（必须做）**：
  - 修改任何视觉参数、布局尺寸或交互规则前，**先改 `design.md` 及对应专项次文档，再改代码**。
  - 所有组件样式优先引用 YAML 中定义的 token 与 CSS 变量（`--mcode-*` / `--qf-*`）。
  - 遇到未确认的需求或参数，显式登记到 YAML `omitted` 中并向用户确认。
- **Don't（严禁做）**：
  - 禁止堆砌无意义英文小标签、解释性副标题、卡片套卡片、假占位数据与空洞口号。
  - 禁止私自猜测 `omitted` 中的未确认项并补默认值。
  - 禁止在独立 Web 部署首屏强制阻断示例画布或要求先注册第三方网关（默认直入站点免费模型 20 次体验，额度用完后再引导升级、TokenDance PKCE 快速接入或接入自定义 API）。

---

## 5. 新页面与重大改版工作流

1. **先反问补齐上下文**：明确目标用户、核心展示重点与风格偏好。
2. **三方向并行探索**：一次生成 3 个在**字体、版式、配色**三方面明显拉开差距的 HTML 方向，主动打破居中对称布局。
3. **沉淀进 `design.md`**：选定方向后，将最终参数与规则回写 YAML 与对应次文档（`seed → draft`），再落正式实现。
4. **验收并锁定**：通过下方验收清单后，将文档标记为 `verified` 并同步 [`docs/knowledge/code-to-ui-map.md`](./docs/knowledge/code-to-ui-map.md)。

---

## 6. 验收标准（Acceptance Criteria）

- [ ] `node --test test/*.test.mjs` 全部通过（覆盖布局零重叠、`<kp>` 流式解析、分享码派生、环境变量多模型发现）。
- [ ] `styles.css` 与 `canvas-layout-lasso.mjs` 中的颜色、字体、圆角、尺寸与本文件 YAML 头部完全一致。
- [ ] 宽屏与 `≤900px` 窄屏下，顶栏右侧操作不被挤出视口；案例阅读页 `≤720px` 正常单列展示。
- [ ] `blueprint` / `marker` 双皮肤与 `canvas` / `radial` / `columns` 三视图切换无破损。
- [ ] 相关专项次文档与 `docs/knowledge/code-to-ui-map.md` 已同步。

---

## 7. 专项次文档与知识库导航（主文档 + 专项模块分层）

| 专项次文档 | 负责维度 |
|---|---|
| [`docs/design/frontend-layout-and-theme.md`](./docs/design/frontend-layout-and-theme.md) | 布局骨架、三视图、横竖排、双皮肤色彩语义、组件状态与分享面视觉规范 |
| [`docs/design/interaction-and-motion.md`](./docs/design/interaction-and-motion.md) | 指针状态机、套索合并（Squash/Raw）、SSE 增量渲染、动效参数与反馈规范 |
| [`docs/design/model-gateway-and-deploy.md`](./docs/design/model-gateway-and-deploy.md) | `<PREFIX>_API_KEY` 自动发现、StepFun 默认接入、`/admin` 后台与部署架构 |

- 项目知识库总览：[`docs/knowledge/README.md`](./docs/knowledge/README.md)
- 代码 ↔ 前端区块映射：[`docs/knowledge/code-to-ui-map.md`](./docs/knowledge/code-to-ui-map.md)
- 架构决策与踩坑记录：[`docs/knowledge/decisions-and-gotchas.md`](./docs/knowledge/decisions-and-gotchas.md)

---

## 8. 外部对照与设计参考资源

| 资源 | 链接 | 用途与注意点 |
|---|---|---|
| Google `DESIGN.md` 规范 | `https://github.com/google-labs-code/design.md` | 官方 YAML token schema（`colors/typography/rounded/spacing/motion/components`、`{token}` 引用、`@google/design.md lint`） |
| Vercel Design Spec | `https://vercel.com/design.md` | 按交付媒介（Artifact/Canvas）区分密度与冲突优先级写法参考 |
| Awesome Design.md | `https://github.com/VoltAgent/awesome-design-md` | 社区 9 段式 `DESIGN.md` 模板与风格案例库 |
| 网站复刻 Skill | `https://github.com/tanglele110-hash/levision-website-reproduction` | 复刻/风格迁移模板（创意北极星、拨盘、Keep/Change/Do Not Copy、全谱系连续自适应、Z 轴层叠表） |
| DesignArena | `https://www.designarena.ai/leaderboard` | 查看模型网页/UI 盲测实时排名（不写死历史排名） |
| Minimal Gallery | `https://minimal.gallery/` | 极简克制排版与留白节奏参考 |
| Oil UI 实测画廊 | `https://ui.oiloil.org/` | 模型生成可交互网页与提示词参考（注意开源与 Pro 授权区分） |
| Scrolltide | `https://www.scrolltide.co/` | 滚动驱动与现代动效节奏参考（使用前核对授权与价格） |
| Designeer | `https://designeer.xyz/` | 精选数字产品界面与组件库参考 |
| Dribbble | `https://dribbble.com/` | 配色与视觉氛围发散参考（不直接照搬布局） |
