<p align="center">
  <img src="./icon.svg" alt="QuestionFlow Logo" width="96" height="96" />
</p>

<h1 align="center">QuestionFlow</h1>

<p align="center">
  A branching learning conversation canvas — highlight keypoints inline, fork isolated side inquiries, and merge selected insights back to the main trunk with a right-click freehand lasso.
</p>

<p align="center">
  <a href="./README.md">中文说明</a> · <a href="./CHANGELOG.md">Changelog</a> · <a href="./LICENSE">MIT License</a>
</p>

## Why QuestionFlow?

When learning a complex topic in a linear chat, asking follow-up questions about unfamiliar terms quickly clutters and derails your main conversation context. **QuestionFlow** keeps your main learning thread clean while letting you branch off side inquiries freely and merge back only what matters — just like Git branches for your brain.

## Features

- **Main Trunk Keypoints & Hybrid Intelligent UI**: AI replies highlight key concepts inline (`<kp>`) and optionally render declarative learning components (`quiz`, `compare`, `steps`, `chart`) plus strictly sandboxed interactive HTML/SVG/JS widgets (`sandbox="allow-scripts"`, no `allow-same-origin`) that can fork branch cards via `qfBridge.askBranch()`.
- **Multimodal & Document Attachments (StepFun / DeepSeek Ready)**: Supports image uploads (`PNG/JPG/GIF/WebP` via picker, drag-and-drop, or `Ctrl+V`), rich documents (`PDF/DOCX/PPTX/XLSX`), and text/code files. Routes images as OpenAI `image_url`, prefers DeepSeek `/files` & StepFun `file-extract` for rich docs, and includes a zero-dependency local ZIP+XML / PDF fallback.
- **Git-Style Merge (Right-Click Lasso)**: Left-drag to pan; hold **Right-Click** to draw a freehand lasso around branch nodes and merge selected insights back into the main trunk via **Squash** or **Raw** mode.
- **Highlight-to-Ask, Inline Marginalia Notes & Focus Reader**: Select any text inside a card answer to fork immediately (`✦ 追问选中` / `自定义追问`); star key nodes (`☆/★`), copy clean Markdown, attach persistent personal marginalia notes, or open Readwise-style Focus Reader with native Web Speech TTS and Claude-style code block Copy/Wrap controls.
- **Spatial Navigation & Study Toolkit**: Bottom-right interactive Minimap (`M`), bottom-left Zoom HUD with Fit-to-Screen (`Shift+1`), `Ctrl/Cmd+K` Command & Node Jump Palette, `G` Keypoint Glossary & zero-latency Anki Flashcard drawer, `?` Keyboard Shortcuts modal, blank-board starter prompt pills, sidebar history instant search, plus 1-click Obsidian Markdown (`.md`), vector SVG mindmap (`.svg`), and lossless JSON backup/import (`.qf.json`).
- **Compact Hover Rail, 10s Undo & First-Visit Onboarding**: History sidebar starts collapsed; a left-center 4-icon rail (`Alt+N` New / `Alt+H` History / `Ctrl+K` Search / `Alt+,` Settings) expands on hover; layout/direction switches offer a 10-second Gmail-style Undo bar; first visit launches a 4-step spotlight onboarding tour (replayable in Settings).
- **Dual Light Themes & Three Views**: `blueprint` and `marker` light skins with `canvas` (`vertical` / `horizontal`), `radial`, and `columns` views.
- **Host Mode + Web Multi-Model / Quota / BYOK Coexistence**:
  - **MiniMax Code Host**: Zero-dependency `package.json`, directly reuses `context.agent` models and quotas with no Web auth/quota UI.
  - **Standalone Web**: Zero-dependency lightweight accounts (`scrypt` + HttpOnly cookies), 5-turn Guest trial (`POST /api/auth/guest`), 20 welcome turns on registration + automatic **10 daily turns** after exhaustion, **TokenDance S256 PKCE** quick-connect, **Custom OpenAI-compatible APIs** (AES-256-GCM at rest), plus `/admin` with auto `/models` discovery and optional Vercel env sync.
- **Deterministic Share & Case Library**: One-click sharing derives a deterministic `QF-XXXX-XXXX-XXXX` code via HMAC-SHA256 (`account + board`) and publishes a redacted read-only case page at `/s/<code>` (alias `/share/<code>`) with Intelligent UI rendering and one-click clone back into a live board.

## Tested environment

- **Host**: MiniMax Code `3.1.20` (Mini App schema v2, `engines.mcode: ">=3.1.20"`)
- **Standalone preview & tests**: Node.js `>=20` on Windows 11 (`node scripts/standalone-dev.mjs`, `node --test test/*.test.mjs`)

## Data & access

- **Permissions requested**: `agent: ["run"]` in `miniapp/miniapp.json` to execute isolated Trunk and Branch turns using the user's configured host models.
- **Local storage**: Board documents and layout preferences (`trunkDirection`, `theme`, `viewMode`) are persisted atomically inside the host-provided `context.dataDir`.
- **Network access**: No external analytics, telemetry, or third-party servers are contacted by this Mini App. Standalone preview stores temporary demo data in the OS temp directory (`os.tmpdir()`).

## Multi-Target Deployment (Single Repository)

All targets share the exact same `miniapp/node/` backend and `miniapp/client/` frontend inside one repository:

| Target | Entry / Artifact | Notes |
|---|---|---|
| **MiniMax Code Mini App** | Root `package.json` + `.minimax-plugin/plugin.json` + `miniapp/` | Schema v2, zero `node_modules`, syncs host models automatically |
| **Windows Desktop `.exe`** | `scripts/build-exe.ps1` → `dist/QuestionFlow.exe` | Zero-console native WinForms tray launcher opening Edge/Chrome in standalone `--app` window mode |
| **Vercel + Neon Serverless** | `vercel.json` + `api/index.mjs` + `scripts/neon-kv.mjs` | Zero-dependency Neon HTTP SQL (`DATABASE_URL`), co-located `sin1` ↔ `aws-ap-southeast-1`; live demo at https://questionflow-seven.vercel.app |
| **Standalone Web & Docker** | `scripts/standalone-dev.mjs` · `scripts/web-server.mjs` · `Dockerfile` · `render.yaml` | Serves `/board`, `/s/<code>`, `/healthz`, and `ADMIN_TOKEN`-protected `/admin`; auto-discovers `<PREFIX>_API_KEY` from `.env` (see [`.env.example`](./.env.example)) or falls back to the built-in streaming demo tutor |
| **DSH Plugin** | `adapters/dsh/` (`cordis.patch.yml`, `index.js`, `client.js`) | Mounts same-origin `/dsh-question-flow/board` via `ctx.llm` / `ctx.sessions` / `ctx.webServer`; data under `~/.dsh/dsh-question-flow/` |

## Development

```bash
# Run all unit & HTTP lifecycle tests (layout, multi-provider gateway, share & case library)
node --test test/*.test.mjs

# Launch standalone browser preview (copy .env.example to .env to connect StepFun / DeepSeek / etc.)
node scripts/standalone-dev.mjs

# Launch deployable Web server (0.0.0.0:$PORT)
node scripts/web-server.mjs
```

## License

MIT — see [LICENSE](./LICENSE).
