# Changelog

All notable changes to QuestionFlow are documented in this file.

## [0.4.0] - 2026-12-24

### Added
- **Vercel Serverless + Zero-Dependency Neon PostgreSQL**: Added `vercel.json`, `api/index.mjs`, and `scripts/neon-kv.mjs` (native `fetch` to Neon HTTPS `/sql`, auto-creating `qf_kv_store`), keeping root `package.json` 100% dependency-free. Added `/healthz?db=1` live DB ping latency and Serverless `awaitTurnCompletion`.
- **Guest 5-Turn Trial + 20 Welcome Turns + 10/Day Daily Refill**: Added `POST /api/auth/guest` (`GUEST_QUOTA_LIMIT=5`), auto-registration prompt when login gets `USER_NOT_FOUND`, and automatic UTC+8 daily 10-turn refill (`DAILY_QUOTA_LIMIT=10`) after the 20 welcome turns are exhausted.
- **Redesigned Q-Spine Brand Logo**: Replaced `icon.svg` and 256×256 `icon.png`, added `/icon.svg` & `/favicon.ico` routes, and wired the new vector mark into `/board` and `/s/:code` topbars.
- **Spatial Canvas & Learning Power-User Suite**:
  - Highlight-to-Ask floating popover (`#selectionAskPopover`) on any card text selection.
  - Interactive bottom-right Spatial Minimap (`#canvasMinimap`, `M` toggle) and bottom-left Miro/Figma-style Zoom HUD (`#zoomHud`, Fit All `Shift+1`, `?` Shortcuts Modal).
  - `Ctrl/Cmd+K` Global Command & Node Jump Palette (`#cmdPaletteModal`) with 1.6s arrival highlight ring.
  - Keypoint Glossary & zero-latency Anki Flashcard drawer (`#keypointDrawer`, `G`, `Space` to flip) via `miniapp/client/study-tools.mjs`.
  - Readwise-style Card Focus Reader (`#focusReaderModal`) with native Web Speech TTS (`#btnFocusSpeak`) and Claude-style code block Copy/Wrap toolbar.
  - Blank-board starter prompt pills, card Copy Answer & Starred bookmarking (`starred`), inline personal marginalia notes (`userNote`), sidebar history instant search, plus Obsidian Markdown (`.md`), vector SVG mindmap (`.svg`), and lossless JSON backup/import (`POST /api/boards/import`).

### Tests
- Expanded test suite to 33 passing tests across `test/neon-vercel.test.mjs`, `test/markdown-export.test.mjs`, `test/study-tools.test.mjs`, and `test/web-auth-quota-byok.test.mjs`.

## [0.3.0] - 2026-12-22

### Added
- **保存并分享 · 唯一分享码**: One click on the topbar 分享 button saves the board and publishes it. The code is derived, never random — `QF-XXXX-XXXX-XXXX` = Crockford Base32 of `HMAC-SHA256(accountSecret, accountId + "\u0000" + taskKey)` (60 bit). Re-sharing the same board is idempotent: same code, refreshed snapshot.
- **案例阅读页 (`/s/<code>`)**: A read-only case page that reflows the snapshot into 主线 chapters + nested 旁路追问 cards with keypoint highlighting, code badge, stats and copy actions. View counting is deduped per browser session.
- **导入到我的画布**: The case page clones a snapshot into a fresh, continue-able board (sets it active) and bumps the case `imports` counter — the activation hook of the sharing loop.
- **我的案例 sidebar**: Lists published cases with code, views and imports; open the case page or jump back to the source board.
- **Server-side share/case store** (`miniapp/node/share.mjs` + routes): `POST /api/boards/:id/share`, `GET /api/cases`, `GET /api/cases/:code`, `POST /api/cases/:code/import`, `DELETE /api/shares/:code`. Snapshots are redacted: session ids, model selections, viewports and runtime status never leave the machine.
- **Docs**: `docs/05-Share-and-Case-Library.md` (share code spec, storage, API, redaction, acceptance) and `docs/04-Higgsfield-Growth-Playbook.md` (the growth playbook this loop is modelled on).

### Changed
- **Merged into the deployable Web stack**: `/share/:code` (the path `scripts/web-server.mjs` documents) is now a real alias of `/s/:code` in the core server and in the reader script, so share links behave identically for the Mini App, `/board` and Docker/Render deployments sharing one `dataDir`.
- Topbar no longer overflows: the center tool strip and the right model group scroll internally, so the share action stays reachable on narrow windows.
- Case page uses absolute asset paths (`/styles.css`, `/share-view.mjs`) because it is served from `/s/<code>`.

### Tests
- New `test/share.test.mjs`: code derivation (deterministic, account/task scoped, Crockford alphabet), publish idempotency, snapshot redaction, import clone, cross-account unpublish rejection, full HTTP flow, and a DOM-id contract check for the share UI.

## [0.2.0] - 2026-12-19

### Added
- **Dual Light-Mode Themes (`theme`)**: Switch freely between `blueprint` (Direction 2: cold-white spatial drafting grid with cobalt trunk and amber merge curves) and `marker` (Direction 3: Swiss hard-edge slate board with lemon-yellow highlighter keypoints and electric-violet lasso).
- **Three Switchable Interaction Modes (`viewMode`)**:
  - `canvas`: Infinite 2D branching canvas supporting Left-drag pan and Right-drag freehand lasso merge.
  - `radial`: Concentric knowledge atlas where **newly added 1st-ring branches always appear on the rightmost side while older branches automatically shift left**.
  - `columns`: Three-column Miller Columns cascading directory (Trunk / Level-1 / Level-2+) with click-to-drill-down and checkbox merge.
- **Orientation Toggle (`trunkDirection`)**: Switch main trunk flow between `vertical` (top-to-bottom) and `horizontal` (left-to-right), persisted per board on the Node runtime.
- **Pre-release Readiness**: Added MIT `LICENSE`, bilingual `README.md` / `README.zh-CN.md`, `catalog.json`, `VERSION`, and sanitized local preview storage out of the package root.

## [0.1.0] - 2026-12-17

### Added
- Initial MiniMax Code Mini App (`mcode.schemaVersion: 2`, `engines.mcode >=3.1.20`) with inline `<kp>` keypoint extraction, dual-tier session isolation, Squash/Raw Git-style branch merge, Right-click freehand lasso selection, and standalone dev launcher.
