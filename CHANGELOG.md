# Changelog

All notable changes to QuestionFlow are documented in this file.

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
