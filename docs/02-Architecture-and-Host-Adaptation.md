# QuestionFlow 宿主能力盘点、代码复用清单与技术架构方案

- **对应需求**：[01-PRD.md](./01-PRD.md)
- **目标宿主**：MiniMax Code Desktop（`>= 3.1.20`，基于 `mcode.miniApp` 标准规范）+ 本地独立运行兼容层
- **实勘依据**：本机 `~\.minimax\.builtin-skills\miniapp-creator\`、`extension-creator\` 权威运行时契约及官方社区仓库 `MiniMax-AI/MiniMax-Code-MiniApps`（`plugins/antianqi/ai-node-canvas` v1.22.10，MIT 协议）

---

## 1. 宿主（MiniMax Code）本身能提供什么？画布能否复用？

### 1.1 关于「MiniMax Code 画布复用」的实勘结论

经核查 MiniMax Code 官方文档与本机运行时定义，MCode 生态中存在**两套名字带“画布”的东西**，可复用性截然不同：

| 画布名称 | 性质与源码形态 | 能否给 QuestionFlow 复用？ | 结论与取舍 |
|---|---|---|---|
| **① MCode 桌面端内置「无限画布（Infinite Canvas）」** | 宿主右侧面板内置的多媒体看板（用于把图片、视频、HTML 页面拖进去并排对比和框选批注，再发回普通聊天框）。 | **不可直接作为底座 API 复用** | 它属于宿主封闭业务视图，**没有暴露给插件/Mini App 的节点编程接口**，无法在里面自定义“划考点卡片、分支上下文隔离、套索合并边”。 |
| **② 官方社区仓库 `AI Node Canvas（节点画布）`**<br>(`plugins/antianqi/ai-node-canvas`，**MIT 协议**) | 跑在 MCode 里的原生 **Mini App 插件**。采用**零构建链、零 npm 运行时依赖**架构（`miniapp/client/*.mjs` 原生 ESM + `miniapp/node/*.mjs` 纯 Node 标准库）。 | **工程骨架与画布视口层可高度借鉴/裁剪复用** | 它的业务节点是“生图/生视频/ffmpeg 剪辑槽位”（不能照搬卡片 UI），但它的**MiniApp 宿主桥接、视口平移缩放矩阵、DOM 节点真实尺寸测量重排、撤销重做栈、原子文件存储、错误码处理**完全成熟且通过了官方仓库校验，可直接借鉴复用！ |

> **为什么选 `Mini App` 而不是 `Plugin Extension`（`extension-creator`）？**
> 本机同时核查了 MCode 的轻量扩展机制 `extension-creator`：它只允许在输入框上方状态条（`above-prompt`）或侧栏（`pane`）里用受限的 13 个声明式组件（`Box/Text/Button/Svg` 等，无 DOM、无自由指针事件）拼简单表单，**无法实现二维无限画布与鼠标手绘套索画圈**。而 **Mini App** 拥有完整的 Chromium 页面 DOM/SVG/Canvas 控制权 + 独立 Node 后端进程 + 弹出独立大窗口能力，是唯一且最佳的宿主形态。

---

### 1.2 MiniMax Code 宿主原生提供的 6 大能力清单（直接白嫖，无需自建）

在 `miniapp/miniapp.json` 声明对应权限后，宿主通过 Node 端 `start(context)` 与浏览器端 `window.miniapp` 直接注入以下能力：

| 序号 | 宿主提供能力 | 调用入口（Node / Client） | 对 QuestionFlow 的价值 | 所需 `permissions` |
|---|---|---|---|---|
| **1** | **本机全量可用模型目录同步** | `context.agent.models()` 或 `window.miniapp.agent.models()` | 直接返回宿主已登录套餐（如 `MiniMax-M4`、`MiniMax-M3.1-Flash`、`DeepSeek-V4.1-Flash`）+ 用户在宿主配好的全部 BYOK 模型列表，以及 `default` / `host` 默认选中项和 `thinking.efforts` 思考强度档位。**零 API Key 配置、额度与宿主完全打通。** | `agent: ["run"]` |
| **2** | **流式模型回合执行与并发控制** | `context.agent.run({ text, sessionId?, model? }, { signal, onEvent })` | 原生推送 `text.delta` 流式文本块；支持 `AbortSignal` 随时中止生成；支持 `agentConcurrency`（默认 4，最高可设 32），天然支持同时点开 4 个考点并行生成解释。 | `agent: ["run"]` |
| **3** | **安全 Loopback 鉴权与隔离存储** | `context.listen` (`127.0.0.1:port`) + `context.dataDir` | 宿主自动劫持 `http.Server` 注入进程级单次运行令牌（外部非法请求直接拦为 `401`，插件无需写一行鉴权代码）；分配专属本地持久化目录 `context.dataDir` 存放所有学习画布 JSON。 | 无需额外权限（内置） |
| **4** | **右侧面板内嵌 + 独立大窗口弹出** | `miniapp.json` → `surface.window` (`width: 1280, height: 840`) | 平时可挂在 MCode 右侧面板边看代码边学概念；点击面板右上角「弹出」即可变成 `1280×840` 独立桌面工作台窗口铺开整张分支画布。 | 无需额外权限（配置项） |
| **5** | **本机语音转写输入（P1 加分项）** | `window.miniapp.speech.transcribe({ audio, format })` | 配合官方自带的 16kHz PCM 采集脚本 `audio-capture.ts`，无需接第三方 ASR 就能在追问小框里实现「按住说话追问」。 | `device: ["microphone"]`（可选） |
| **6** | **一键回填主编码会话输入框（P1）** | `window.miniapp.host.composer.append(text)` | 在画布上把技术方案/知识点圈选理清后，一键经宿主确认框把整理好的结论塞进 MCode 主聊天输入框接着写代码。 | 无需额外权限（内置确认框） |

---

## 2. 需要使用哪些代码？（复用与自研清单）

遵循 MiniMax Code 官方 `miniapp-creator` 的核心工程铁律——**「优先使用 Node 标准库与原生 Browser API，零运行时 `node_modules` 依赖」**（这样免打包即可直接运行、`miniapp.publish` 秒过、后续提 PR 到 `MiniMax-Code-MiniApps` 零额外审核阻碍）：

### 2.1 直接拷贝使用的本机官方模板与类型声明（100% 现成）
以下文件已存在于你本机 `~\.minimax\.builtin-skills\miniapp-creator\references\` 中，规范明确要求直接拷入工程：

1. **`miniapp-api.ts`** → 拷入 `miniapp/node/miniapp-api.ts`
   - 用途：Node 端 `start(context)`、`context.agent`、`MiniAppAgentModelOption`、`MiniAppAgentRunEvent` 的官方完整 TypeScript/JSDoc 类型契约（仅作类型检查，运行时零依赖）。
2. **`client-api.ts`** → 拷入 `miniapp/client/client-api.ts`
   - 用途：前端 `window.miniapp`（`host`、`agent`、`speech`）的官方类型契约。
3. **`node-entry.mjs`** → 作为 `miniapp/node/server.mjs` 的生命周期骨架基座
   - 用途：严格符合宿主 Readiness 探针与 2 秒 `SIGTERM` `dispose()` 退出契约的 `node:http` 服务启动模板。
4. **`minimax-code-visual-ui.md` 亮色变量表** → 融入 `miniapp/client/styles.css`
   - 用途：对齐 `--mcode-*` 亮色基础语义 Token、字号阶梯与圆角规范（在此基础上锁定纯亮色并叠加画布点阵、主线靛蓝与分支紫罗兰语义色）。
5. **`audio-capture.ts`（P1 语音追问启用时拷贝）**
   - 用途：官方现成的 16kHz 单声道 `Int16Array` 录音重采样辅助模块，直连 `window.miniapp.speech.transcribe`。

### 2.2 从 MIT 开源 `ai-node-canvas` 借鉴/裁剪的设计模式
参考 `MiniMax-AI/MiniMax-Code-MiniApps/plugins/antianqi/ai-node-canvas`：
1. **画布视口矩阵控制器（Viewport Pan/Zoom）**：单容器 `transform: translate(x, y) scale(k)` + 鼠标滚轮以光标为中心缩放 + 空格/手抓工具拖拽平移 + 屏幕坐标与世界坐标互转函数 `screenToWorld(px, py)`。
2. **宿主错误码人性化映射表**：将 `402`（额度不足）、`BUSY`（`session_busy` / `rate_limited`）、`APPROVAL_REQUIRED`、`PERMISSION_DENIED`、`AGENT_OUTCOME_UNKNOWN` 翻译为卡片上清晰可操作的中文提示。
3. **原子持久化存储模式（Atomic JSON Store）**：每次状态变更写入 `context.dataDir/boards/<boardId>.json.tmp` 后 `rename` 覆盖目标文件，保证宿主随时强杀休眠不损坏画布文件。

### 2.3 需要专门自研的 4 个核心业务模块（QuestionFlow 的灵魂）

| 模块文件 | 核心职责 | 代码量预估 |
|---|---|---|
| **`miniapp/node/context-compiler.mjs`** | **DAG 上下文拼装与双层会话隔离引擎**：管理主线 `mainSessionId` 与旁路 `branchSessionId`，编译划考点 Prompt、分叉追问上下文快照、以及套索圈选合并块（支持原文拼入 & Squash 提炼）。 | ~280 行 |
| **`miniapp/node/turn-runner.mjs`** | **流式回合调度器**：封装 `context.agent.models()` 与 `context.agent.run()`，通过 SSE（Server-Sent Events）向前端实时推送流式 `text.delta`，拦截并转发 `permission.requested`，同时提供非 MCode 环境下的独立 OpenAI 兼容 HTTP Fallback。 | ~260 行 |
| **`miniapp/client/kp-parser.mjs`** | **流式 `<kp>` 考点增量解析与轻量 Markdown 渲染器**：在 `text.delta` 逐字到达时安全缓冲半截标签（如 `<k`、`</kp`），将 `<kp>终止条件</kp>` 实时渲染为可悬停点击 `＋ 追问` 的高亮考点组件。 | ~220 行 |
| **`miniapp/client/canvas-layout-lasso.mjs`** | **左脊柱 + 右分支树自动防重叠布局 & SVG 手绘多边形套索引擎**：测量 DOM 卡片真实高度后自动排布主轴与右侧多层分支树、绘制贝塞尔派生边/合并边、实现 `Shift+拖拽` 自由多边形套索相交检测与浮动合并面板。 | ~420 行 |

---

## 3. 核心架构与关键机制实现细节

### 3.1 整体分层架构图

```mermaid
flowchart LR
    subgraph Client["前端页面 (miniapp/client · 纯亮色画布)"]
        UI["顶部工具栏 & 模型选择器<br/>(主线模型 / 小段模型)"]
        Canvas["脊柱锚定画布视口<br/>左轴主线大卡片 + 右侧分支小卡片树"]
        Lasso["SVG 手绘套索层 &<br/>浮动合并对话框"]
        KP["流式 Markdown +<br/>&lt;kp&gt;考点高亮解析器"]
    end

    subgraph Node["MiniApp Node 服务 (miniapp/node · node:http)"]
        Router["业务路由 + SSE 流推送<br/>(/api/models, /api/boards, /api/ask)"]
        Compiler["DAG 上下文拼装引擎<br/>(context-compiler.mjs)"]
        Store["原子持久化存储<br/>(context.dataDir/boards/*.json)"]
        Adapter["LLM 执行适配层<br/>(turn-runner.mjs)"]
    end

    subgraph Host["MiniMax Code 宿主运行时"]
        AgentAPI["context.agent<br/>(models / create / run / reply)"]
        Fallback["Standalone Fallback<br/>(独立浏览器调试时走兼容 API)"]
    end

    UI <-->|REST| Router
    Canvas <-->|SSE 流式 delta| Router
    Lasso -->|圈选 nodeIds + 新问题| Router
    Router --> Compiler
    Router --> Store
    Compiler --> Adapter
    Adapter -->|MCode 内运行| AgentAPI
    Adapter -.->|脱离宿主独立运行| Fallback
```

---

### 3.2 核心机制一：如何在有状态的 `context.agent.run` 上实现「主线零污染 + 分支继承上下文」？

这是实勘宿主 `miniapp-api.ts` 后发现的**最关键架构设计点**：
宿主 `context.agent.run({ text, sessionId, model })` 的 `sessionId` 是**追加式有状态会话**（宿主未提供 `session.fork(sessionId)` 接口）。如果旁路小节点直接传主线的 `mainSessionId` 去跑，小节点的问答就会被宿主永久写进 `mainSessionId`，导致主线被污染！

为此，我们设计**「双层会话映射架构（Dual-Tier Session Isolation）」**，完美兼顾**主线 100% 纯净 + 主线前缀缓存 100% 命中 + 分支多轮深挖**：

#### 1) 主线大节点：独占一条持久 `mainSessionId`
- 画布首个主线大节点 `M1` 启动时：不传 `sessionId`（或调 `agent.create()`），拿到宿主的 `mainSessionId` 存入画布元数据。
- **场景 A（忽略所有小节点，直接建下一个大节点 `M2`）**：
  - 直接在 `mainSessionId` 上调用 `agent.run({ sessionId: mainSessionId, model: trunkModel, text: buildTrunkTurnText(userQuestion) })`。
  - **效果**：`mainSessionId` 里完全没有旁路小节点的任何记录，**主线上下文 100% 纯净，且完全命中宿主原生会话的前缀缓存**！
- **场景 B（套索圈选了小节点 `[C1.2, C1.4]` 并回主线建 `M2`）**：
  - 依然在同一个 `mainSessionId` 上继续回合，不篡改过去历史，而是在 `M2` 的输入前部拼入结构化合并块：
    ```xml
    <merged_branch_notes mode="raw|squash">
    以下是我在上一节旁路追问中已澄清的知识点，请将其纳入你的教学上下文继续推进主线：
    1. [围绕考点「调用栈」的追问] 问：为什么递归太深会爆栈？ → 结论：每次调用压入栈帧保存局部变量与返回地址，未触发终止条件前不释放……
    2. [围绕考点「尾递归」的追问] 问：JS 引擎做尾调用优化了吗？ → 结论：除 Safari (JavaScriptCore) 外主流 V8 未默认开启 TCO……
    </merged_branch_notes>

    【主线继续提问】：那在工程里怎么把递归安全地改写成显式栈迭代？
    ```
  - 若用户选择**「Squash 精简合并」**且圈选节点较多（例如圈了 6～8 个小节点），可先用旁路快模型（如 `DS-Flash`）在独立临时会话里将这 6～8 个节点浓缩成 3～5 条高密度要点后再注入 `M2`，让主线窗口始终精炼！

#### 2) 旁路小节点：每条线性追问链拥有独立的 `branchSessionId`
- **从主线大节点 `Mk` 首次分叉出小节点 `C1`**：
  - **不传 `mainSessionId`**！调用 `agent.run({ model: branchModel, text: buildBranchInitPrompt(...) })`，宿主自动分配一个全新的 `branchSessionId` 记录在 `C1` 上。
  - `buildBranchInitPrompt` 由 `context-compiler.mjs` 从本地画布 JSON 树中提取**截至 `Mk` 的主线问答上下文**（对早期超长轮次可只带摘要 + `Mk` 完整问答）+ **所点击的锚定考点 `<kp>` 原句** + **用户小问题**，一次性喂给新分支会话。
- **在小节点 `C1` 下继续单线追问孙节点 `C1.1`**：
  - 当 `C1` 还没有其他子节点时，`C1.1` **直接复用 `C1.branchSessionId`** 调用 `agent.run({ sessionId: C1.branchSessionId, text: subQuestion })` —— 零重复发送前缀，直接多轮顺滑深挖！
  - 当用户从同一个 `C1` 分叉出**第二个平行孙节点 `C1.b`** 时（即 `C1` 已经被 `C1.1` 续写过了），系统自动检测到 `C1` 的 `sessionTurnIndex` 已被推进，便为 `C1.b` 新开一个独立 `branchSessionId` 并注入 `[M1..Mk + C1]` 快照，确保平行孙分支之间也互不串味！

---

### 3.3 核心机制二：抑制 Coding Agent 误调工具 + 流式 `<kp>` 考点协议

1. **纯知识教学护栏（防止学习概念时乱调 Shell/文件工具）**：
   - 在注入主线与分支首轮的教学指令中明确约定：
     ```text
     你当前运行在 QuestionFlow 分支学习画布中，职责是清晰讲解知识并用 <kp>核心考点词</kp> 标出每段回复中的关键概念/考点（每段回复标 2~6 个精炼名词或短语，不要包裹整句长文）。除非用户明确要求查看工作区文件，否则请勿调用任何文件读写、终端命令或外部工具，直接用自然语言与 Markdown 回答。
     ```
   - **双重兜底**：在 `turn-runner.mjs` 的 `onEvent` 中监听 `permission.requested` 事件。一旦模型仍然尝试请求工具，前端对应卡片顶部立即弹出内联确认条：`模型请求调用工具 [toolName]：[允许一次] [拒绝并纯文本回答]`（用户点拒绝即调用 `context.agent.reply({ decision: 'deny' })`，宿主会自动告知模型无权限并让其直接用文字完成讲解，绝不卡死回合）。

2. **流式 `<kp>` 增量解析状态机（`kp-parser.mjs`）**：
   - `text.delta` 可能在任意字节切开（例如先收到 `"考点：<k"`，下一包收到 `"p>终止条件</k"`，再下一包收到 `"p>"`）。
   - 解析器维护一个最多 6 字符的尾部待定缓冲区：遇到未闭合的 `<` 前缀（匹配 `<`, `<k`, `<kp`, `</`, `</k`, `</kp`）时暂不吐出那几个字符，等后续 delta 确认闭合后再转换为带 `data-kp="终止条件"` 属性的高亮 `<mark class="qf-kp">` 节点；若后续字符不匹配 `<kp>` 语法（如数学不等号 `a < b`），立即原样吐出，做到**流式零闪烁、零裸标签外露**。

---

### 3.4 核心机制三：左脊柱 + 右分支树自动布局与手绘套索（Lasso）算法

#### 1) 脊柱锚定树自动布局（`canvas-layout-lasso.mjs`）
无需引入几百 KB 的 Dagre/ELK 图布局库，用 60 行确定性后序遍历树布局即可做到比通用有向图更契合阅读：
- **X 轴固定分列**：
  - 主线大节点固定在 `X = 0`（宽度 `620px`）；
  - 深度为 $d$（$d \ge 1$）的旁路小节点位于 `X = 620 + 88 + (d - 1) * (340 + 64)`。
- **Y 轴防重叠自适应高度**：
  - 利用 `ResizeObserver` 实时读取每张卡片渲染后的真实像素高度 `cardHeight`；
  - 对每个主线大节点 $M_i$，递归计算其右侧整棵追问子树所需的总包围高度 `subtreeHeight(M_i)`；
  - 下一个主线大节点 $M_{i+1}$ 的起始纵坐标为：
    $$Y(M_{i+1}) = Y(M_i) + \max\big(\text{height}(M_i),\ \text{subtreeHeight}(M_i)\big) + 56\text{px}$$
  - **效果**：无论你在 `M1` 右侧追问了多少层、展开了多少张小卡片，`M2` 都会平滑向下让出空间，**主线与分支子树永远不会发生任何卡片重叠或连线穿卡**！（同时支持一键「折叠 `M1` 的 N 个小节点」，折叠后 `M2` 自动优雅上移紧凑排列）。

#### 2) 手绘套索多边形碰撞检测（Lasso Hit-Testing）
- 用户按住 `Shift + 左键拖拽`（或处于套索工具模式）时，在顶层全屏透明 `<svg class="lasso-overlay">` 上采样鼠标世界坐标点序列 $P = [(x_1, y_1), \dots, (x_m, y_m)]$，实时绘制闭合紫罗兰虚线多边形（带 `rgba(122, 90, 245, 0.08)` 半透明填充）。
- **选中判定（兼顾圈住中心与擦边划过）**：遍历所有旁路小节点（自动排除主线大节点，防止误把主线自己圈进去），只要满足以下任一条件即判为圈中：
  1. 节点矩形中心点或任一四角顶点落在套索多边形内部（标准奇偶射线法 `pointInPolygon`）；
  2. 套索轨迹线段与节点矩形四条边相交（`segmentIntersectsRect`，即哪怕你随手画个扁圈扫过三四个小卡片也能灵敏命中）。

---

## 4. 工程目录结构与数据 Schema 规划

严格遵循 MiniMax Code `mcode.schemaVersion: 2` 规范，初始化后的标准包结构如下（可直接运行、直接 `miniapp.publish`、也可直接用于后续社区贡献 PR）：

```text
QuestionFlow/
├─ docs/
│  ├─ 01-PRD.md                                # 产品需求文档
│  ├─ 02-Architecture-and-Host-Adaptation.md   # 宿主适配与技术架构方案（本文档）
│  └─ 03-Implementation-Plan.md                # 自审记录与分步实施计划
├─ .minimax-plugin/
│  └─ plugin.json                              # MiniMax 插件主清单 (schemaVersion: 1, icon: "icon.png")
├─ icon.png                                    # 插件必填图标资源 (PNG)
├─ package.json                                # 严格纯净：{ "mcode": { "schemaVersion": 2, "miniApp": "./miniapp/miniapp.json" } }
├─ miniapp/
│  ├─ miniapp.json                             # Mini App 清单 (engines.mcode >=3.1.20, permissions.agent: ["run"], surface.window)
│  ├─ node/
│  │  ├─ miniapp-api.ts                        # [官方拷贝] Host Node API 类型契约
│  │  ├─ server.mjs                            # [基于 node-entry.mjs] HTTP 静态资源 + REST + SSE 路由与运行快照恢复入口
│  │  ├─ store.mjs                             # context.dataDir 下画布 JSON 原子读写 (tmp -> rename) 与索引
│  │  ├─ context-compiler.mjs                  # DAG 主线/分支双层会话拼装与圈选合并编译器
│  │  └─ turn-runner.mjs                       # context.agent 模型枚举、流式回合调度、权限/问卷处理与 Standalone 兼容层
│  └─ client/
│     ├─ client-api.ts                         # [官方拷贝] window.miniapp 类型契约
│     ├─ index.html                            # 语义化纯亮色工作台入口
│     ├─ styles.css                            # 纯亮色主题变量、点阵画布、主线/分支卡片与套索样式
│     ├─ app.mjs                               # 前端状态中枢、模型切换、SSE 断线快照恢复、主线推进与合并弹窗逻辑
│     ├─ kp-parser.mjs                         # 流式 Markdown 与 <kp> 考点高亮增量解析器
│     └─ canvas-layout-lasso.mjs               # 视口缩放平移、脊柱树自动防重叠布局(含 88px 连线走廊)、SVG 连线与手绘套索
├─ scripts/
│  └─ standalone-dev.mjs                       # 本地脱离 MCode 独立启动预览壳（内置交互式教学引擎 + 标准环境变量 API 接入）
└─ test/
   └─ question-flow.test.mjs                   # 基于 Node 内置 node:test 的全链路单元测试与宿主契约集成测试
```

### 4.1 宿主契约自审补丁说明（Self-Review Hardening）
1. **版本门禁绑定（`api-versions.md`）**：因使用 `permissions: { agent: ["run"] }` 与 `window.miniapp.host.composer.append`，`miniapp/miniapp.json` 必须同步声明 `"engines": { "mcode": ">=3.1.20" }`，避免旧客户端报模糊字段错误或官方仓库 `npm run check` 告警。
2. **根清单纯净性（`package-contract.md`）**：根目录 `package.json` 严格只保留 `mcode` 声明块，不写入 `dependencies` / `devDependencies` / `scripts`；测试直接通过 `node --test test/question-flow.test.mjs` 运行，必带真实 `icon.png`。
3. **子代理权限 ID 与问卷续跑（`agent-interaction.md`）**：处理 `permission.requested` 时必须透传事件自带的 `event.sessionId` 与 `event.requestId`（可能是委托子会话 ID，不可覆盖根 `sessionId`）；处理 `result.pendingQuestion` 时在原 `run` Promise 结算后再调用 `agent.answer`。
4. **先落盘后广播与断线快照恢复（`security-and-state.md`）**：每次节点创建、流式结算均先原子写入 `context.dataDir` 再推送 SSE；提供 `GET /api/runs/:runId` 快照接口，前端切换面板或 SSE 重连后可直接拉取最新状态并释放 `busy`。
5. **88px 连线垂直走廊**：主线左脊柱（`X ∈ [0, 620]`）与一级分支列（`X ≥ 708`）之间预留 `88px` 纯净通道，确保跨多层小节点汇入新主线大节点的紫罗兰合并贝塞尔曲线永不穿过主线正文卡片。

### 画布核心持久化数据结构（`BoardDocument` JSON）
```json
{
  "schemaVersion": 1,
  "id": "board_20261217_recursion",
  "title": "深入理解递归与调用栈",
  "createdAtMs": 1797515000000,
  "updatedAtMs": 1797515600000,
  "mainSessionId": "sess_trunk_xxx",
  "models": {
    "trunk": { "providerId": "minimax", "modelId": "MiniMax-M4" },
    "branch": { "providerId": "deepseek", "modelId": "DeepSeek-V4.1-Flash" }
  },
  "viewport": { "x": 96, "y": 64, "k": 1 },
  "nodes": [
    {
      "id": "m_1",
      "kind": "trunk",
      "parentId": null,
      "mergedFromIds": [],
      "mergeMode": null,
      "question": "帮我讲讲什么是递归",
      "answerRaw": "递归就是函数在定义中调用自身。核心要注意两个点：<kp>终止条件</kp>与<kp>调用栈消耗</kp>……",
      "keypoints": ["终止条件", "调用栈消耗"],
      "status": "finished",
      "modelUsed": "MiniMax-M4",
      "collapsedBranches": false,
      "createdAtMs": 1797515010000
    },
    {
      "id": "b_1",
      "kind": "branch",
      "trunkRootId": "m_1",
      "parentId": "m_1",
      "anchorKeypoint": "调用栈消耗",
      "branchSessionId": "sess_branch_aaa",
      "branchSessionTurn": 1,
      "question": "请结合上文详细解释一下「调用栈消耗」",
      "answerRaw": "每次函数还没返回就再次调用自己时，内存里的调用栈都要压入一帧……",
      "keypoints": ["栈帧 (Stack Frame)", "栈溢出 (Stack Overflow)"],
      "status": "finished",
      "modelUsed": "DeepSeek-V4.1-Flash",
      "offsetDelta": { "dx": 0, "dy": 0 },
      "createdAtMs": 1797515080000
    }
  ]
}
```
