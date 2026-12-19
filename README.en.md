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

- **Main Trunk & Inline Keypoints**: AI replies automatically highlight key concepts inline (`<kp>`). Click any keypoint to fork an isolated micro-node without polluting the main trunk context.
- **Git-Style Merge (Right-Click Lasso)**: Left-drag to pan and click; hold **Right-Click** to draw a freehand lasso around branch nodes (or toggle individual cards) and merge them back into the next trunk node via **Squash** summary or **Raw** concatenation.
- **Pure Fast-Forward**: Skip side branches and continue the main trunk cleanly.
- **Dual Light Themes**: Switch between `blueprint` (Spatial Drafting) and `marker` (Swiss Hard-Edge Sticky Notes).
- **Three View Modes & Dual Orientation**:
  - `canvas`: Infinite branching canvas (`vertical` or `horizontal` main trunk).
  - `radial`: Concentric knowledge atlas where newly added 1st-ring branches always appear on the rightmost side while older branches automatically shift left.
  - `columns`: Three-column Miller Columns directory view.
- **Host Model Sync**: Reads the host's configured models via `context.agent.models()` with separate Trunk and Branch model selectors.

## Tested environment

- **Host**: MiniMax Code `3.1.20` (Mini App schema v2, `engines.mcode: ">=3.1.20"`)
- **Standalone preview & tests**: Node.js `>=20` on Windows 11 (`node scripts/standalone-dev.mjs`, `node --test test/question-flow.test.mjs`)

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
| **Standalone Web (FE+BE)** | `node scripts/standalone-dev.mjs` | Runs on `http://127.0.0.1:4320/board` with `OPENAI_API_KEY` or built-in streaming demo tutor |
| **DSH Plugin** | `adapters/dsh/` (`cordis.patch.yml`, `index.js`, `client.js`) | Mounts same-origin `/dsh-question-flow/board` via `ctx.llm` / `ctx.sessions` / `ctx.webServer`; data under `~/.dsh/dsh-question-flow/` |

## Development

```bash
# Run unit & HTTP lifecycle tests
node --test test/question-flow.test.mjs

# Launch standalone browser preview (uses temp data dir + built-in demo tutor)
node scripts/standalone-dev.mjs
```

## License

MIT — see [LICENSE](./LICENSE).
