# 分享与案例库：底子设计说明

> 对应实现：`miniapp/node/share.mjs`、`miniapp/node/server.mjs`（路由）、`miniapp/client/share.html`、`miniapp/client/share-view.mjs`、`miniapp/client/app.mjs`（保存并分享弹窗 + 我的案例）、`test/share.test.mjs`。

## 1. 为什么需要「唯一分享码」

分享场景里最容易被忽略的是**身份**：一条链接如果只是 `board_19ef6e7af4`，它既不能证明是谁发的，也不能保证同一个人的同一份成果多次分享能指向同一条内容（用户会得到一堆重复链接）。

所以本项目把分享码定义成**账号 × 任务的哈希**，而不是随机 ID：

```
code     = BASE32_Crockford( HMAC-SHA256( accountSecret, accountId + "\u0000" + taskKey ) )[0..60bit]
taskKey  = boardId                     # 整份画布（默认）
         = boardId + "#" + sorted(nodeIds)   # 仅精选若干节点
format   = QF-XXXX-XXXX-XXXX          # 18 字符，Crockford 字母表（去掉 I/L/O/U）
```

由此得到三条硬性质：

1. **幂等**：同一账号对同一份画布点一百次「保存并分享」，永远是同一个码，只会刷新快照。重复分享不会产生重复案例。
2. **不可枚举**：60 bit ≈ 1.15×10¹⁸ 空间，且由本地密钥 HMAC 得出；改 URL 无法猜出别人的码。密钥只存 `dataDir/identity.json`，不上传、不写日志、不进快照。
3. **可口头传递**：Crockford Base32 去掉了 I/L/O/U，截图、口述、手打都不容易错。

> 注意：分享码是**内容定位符**，不是权限令牌。它的安全性来自「不可枚举 + 不泄露账号维度」，不承担「仅指定人可见」的鉴权职责（见 §7）。

## 2. 账号从哪来

Mini App 运行时 `context` 不提供宿主账号字段，因此账号是**本机首次启动时生成并落盘的稳定身份**：

```jsonc
// <dataDir>/identity.json
{
  "accountId": "u_e82458c931a1",   // 对外可见的账号标识（不进快照以外的地方）
  "accountSecret": "<64 hex>",     // 仅本机，用于 HMAC
  "createdAtMs": 1797940571267
}
```

- 同一台机器、同一个 `dataDir`：账号稳定，分享码稳定。
- 换机器或清空 `dataDir`：视为新账号（新码）。这是有意的——本地应用没有服务端账号中心，不做跨设备伪造身份。
- 未来接入宿主真实账号时，只需把 `accountId/accountSecret` 的来源换成宿主注入，`deriveShareCode` 与全部存储格式无需改动。

## 3. 存储布局

```
<dataDir>/
├── identity.json            # 账号 + 密钥（不随分享导出）
└── shares/
    └── QF-7K3M-9XQ2-YT4B.json   # 一个码一个文件：元信息 + 脱敏快照
```

单个分享文件：

```jsonc
{
  "schemaVersion": 1,
  "code": "QF-7K3M-9XQ2-YT4B",
  "accountId": "u_e82458c931a1",
  "taskKey": "board_starter_recursion",
  "boardId": "board_starter_recursion",
  "scope": "board",              // board | selection
  "title": "深入理解递归与调用栈（示例）",
  "summary": "帮我讲讲什么是递归？为什么写不好就会栈溢出？",
  "tags": ["调用栈帧", "终止条件", "…"],   // 按考点出现频次排序，最多 8 个
  "stats": { "trunks": 1, "branches": 3, "keypoints": 9, "merges": 0 },
  "cover": { "theme": "blueprint", "viewMode": "canvas", "trunkDirection": "vertical" },
  "publisher": { "accountId": "u_e82458c931a1", "handle": "u_e82458c931a1" },
  "createdAtMs": 0, "updatedAtMs": 0, "publishedAtMs": 0,
  "views": 0, "imports": 0,
  "snapshot": { "title": "…", "cover": {…}, "nodes": [ … ] }
}
```

### 脱敏规则（`buildShareSnapshot`）

进快照的节点字段只有：`id / kind / parentId / trunkRootId / anchorKeypoint / mergedFromIds / mergeMode / mergedSummary / question / answerRaw / keypoints / createdAtMs`。

**绝不进快照**：`mainSessionId`、`branchSessionId`、`branchSessionTurn`、`models.*`、`modelUsed`、`viewport`、运行期字段（`status: streaming`、`errorText`、`pendingQuestion`）。

供应链说明：本次改造把 `assertSafeId`、`writeTextAtomic` 复用自 `store.mjs`，写盘仍是「临时文件 → rename」原子写，Windows 下带 EPERM/EBUSY 重试。

## 4. HTTP 接口

| 方法 | 路径 | 语义 |
|---|---|---|
| POST | `/api/boards/:boardId/share` | **保存并分享**（幂等 upsert），body 可带 `{ nodeIds: [] }` 做精选分享 |
| GET | `/api/cases` | 案例广场（本机已发布案例）+ 当前账号 |
| GET | `/api/cases/:code` | 案例详情（`?view=1` 计一次浏览）；返回元信息 + 快照 |
| POST | `/api/cases/:code/import` | **导入为我的画布**（克隆成新 board 并设为当前画布），同时给案例 `imports +1` |
| DELETE | `/api/shares/:code` | 取消分享（仅限发布者账号，否则 403 `PERMISSION_DENIED`） |
| GET | `/s/:code` | 公开案例阅读页（只读 HTML 外壳，页面自行读取 URL 中的码）——**规范路径** |
| GET | `/share/:code` | 同上，长别名（Web 网关部署文档使用的路径，与 `/s/:code` 同一个壳） |
| GET | `/share.html`、`/share-view.mjs`、`/styles.css` | 阅读页静态资源（在 `STATIC_CLIENT_ALLOWLIST` 白名单内） |

错误语义：非法码 → 400 `INVALID_ARGUMENTS`；码不存在或已取消 → 404 `case_not_found`；跨账号撤销 → 403 `PERMISSION_DENIED`。

## 5. 交互：一条「保存 → 分享」的最短路径

1. 工作台顶栏（标题/统计右侧）常驻 **分享** 按钮。
2. 点击即**先保存再分享**：`POST /api/boards/:id/share` → 弹窗直接显示分享码（`QF-••••-••••-••••` → 真实码）、`已发布 / 已发布 · 快照已刷新`、六个指标（主线/小段/考点/浏览/导入/发布者）、考点标签。
3. 弹窗内四个动作：`复制分享码`、`复制链接`、`复制 Markdown`、`打开案例页`；另有 `刷新快照`（画布继续生成后重发）、`取消分享`。
4. 侧栏新增 **我的案例**：每个案例显示码 + 浏览/导入，`打开` 新窗口看案例页，点条目回跳对应画布。
5. 案例页顶部：码胶囊（点击复制）、`复制链接`、**`导入到我的画布`**（一键克隆并跳到工作台）。

设计约定：分享弹窗打开即发布，不需要「再点一次确认」——用户的心智是「分享」，不是「发布工作流」。同一份画布重复分享零成本，因为码不变。

## 6. 案例阅读页（`/s/:code`）

- 只读、无画布交互层（不加载 `app.mjs` / 套索），任何浏览器可直接打开，便于外发截图与转发。
- 排版按「主线脊柱 + 旁路追问森林」：每章一个主线卡（含 `⎇ 已从 N 个小段并入` 徽标），其下按 `parentId` 递归渲染旁路卡片（多级孙节点缩进）。
- 考点用 `renderAnswerHtml(raw, { interactive: false })` 渲染：保留高亮，不可点击（阅读页没有派生能力）。
- 首屏信息：码、标题、起点问题、发布者、主线/小段/考点/并入/浏览/导入、更新时间、考点标签。
- 浏览计数按 `sessionStorage` 每码每次会话只计一次，避免刷刷新涨数字。

## 7. 边界与后续

| 现在是 | 后续可以怎么长 |
|---|---|
| 分享数据只在 `dataDir` 本地 | 接服务端后把 `shares/*.json` 作为上传源；`code` 已足够做路由主键 |
| 已与 Web 网关统一 | `scripts/web-server.mjs` 与 MiniApp 核心共用同一 `dataDir`，`/s/:code`、`/share/:code`、案例静态资源都经反向代理透传；取消分享对三端同时生效 |
| 码可被任何拿到链接的人阅读 | 需要「仅指定人可见」时加签名令牌（`code` 之外再带一次性 `sig`），不要靠码不可猜 |
| 账号=本机身份 | 宿主提供真实账号后替换 `identity` 来源，格式不变 |
| 无封面图 / OG 卡片 | 案例页可按 `cover` + 首问生成 SVG/OG 图；`llms.txt` + `/s/:code.md` 供 Agent 读取 |
| 只有浏览/导入两个计数器 | 加「导入后是否继续对话」作为激活率指标（增长侧最重要的一根线） |

## 8. 验收（`test/share.test.mjs`，共 4 组）

1. **编码**：同账号同任务稳定；账号/任务/密钥任一变化即变；精选集合与顺序无关；Crockford 字母表不含 I/L/O/U。
2. **存储**：重复发布只刷新快照不新增案例；快照不含会话 ID/模型/视口；导入生成新画布且 `imports+1`；跨账号撤销被拒；重启 `shareStore` 后码不变。
3. **HTTP**：分享 → 幂等复查 → 详情计数 → `/s/:code`、`/share/:code` 与静态资源 200 → 导入克隆并切换当前画布 → 未知码 404 → 取消分享后 404。
4. **Web 网关**：`startWebServer` 反代下重新跑一遍（`/s/` 与 `/share/` 同页、`/styles.css` 与 `/share-view.mjs` 200、详情计数、导入 201、取消分享后 404）。
4. **UI 契约**：`app.mjs` / `share-view.mjs` 里每个 `getElementById` 都必须在对应 HTML 中存在（防止改 DOM 时静默 null）。

```bash
node --test test/question-flow.test.mjs test/share.test.mjs
```
