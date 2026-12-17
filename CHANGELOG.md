# Changelog

All notable changes to `orca-bot-fleet` are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - 2026-12-17

### Added

- **Single-Screen Dual-Lens Bot Topology Panel**: Overview Active Lens (`YOU` → grouped bus → active Bots → Worker / `Needs you` leaf chips) and Group Drill-Down Lens (active Bots + responsive standby character matrix) with full `ResizeObserver` adaptation (`340×540` through wide sidebars, zero scrollbars, zero overlaps).
- **Hero-Portrait 3D Collectible Character Cards**: Three-layer anti-clipping card structure with rAF-throttled 3D tilt, dual-layer specular/holographic sheen, dark/light WCAG 2.2 AA theme tokens, and `prefers-reduced-motion` degradation.
- **Native Orca Mascot & Local Avatar Loading**: Runtime read-only loading of uploaded Bot avatars (`~/.orca/bots`) and native Orca built-in mascot assets (`.webp`/`.svg`) with symlink rejection, realpath jail, 1 MiB cap, magic-bytes check, SVG sanitization, and colored-initials fallback.
- **`YOU` Commander Hub & Custom Avatar**: `40px` pill hub combining one-click `Needs you` filtering with an independent avatar uploader (`128×128` canvas crop, `≤ 64 KiB` persisted in `storage:own`).
- **Raised Top-Right Notification Seals**: Mutual-exclusion single-slot seals featuring an intermittent damped ringing bell for `Needs you` (numeric capsule `[🔔 N]` for multiple items) and an emerald checkmark + breathing sparkle for `Just finished`.
- **Automatic Host-Following Localization**: Complete `en`, `zh-TW`, and `zh-CN` UI copy with dynamic default group labels and verbatim preservation of custom/renamed groups.
- **3-Layer Real-Time Data Pipeline**: Sub-second Layer 0 `agent.status.changed` fast path (`fleet.patch` deltas), bounded `<= 3` concurrency single-flight Layer 1 local CLI refresh with stale-write-back guards and read-only WAL doorbell, and zero background CLI load when the panel is closed.
- **Dual-Layer Precision Navigation**: Click Bot cards to open Bot Home (or active Side Chat via `orca bot chats open --focus`), click Worker chips to focus PTY terminals via `terminal.focus` or worktree workspaces via `workspace.open`, and click `Needs you` chips to open their originating chat.
- **Organize Mode & Group Management**: Deterministic `SOUL.md` initial grouping, drag-and-drop group reassignment with manual locks, group create/rename/delete with zero Bot loss and undo toast, plus instant search overlay.
- **Automated Test Suite**: 46 unit and integration tests covering avatars, grouping, localization, responsive layout geometry, real-time pipeline invariants, and focus routing (`orca plugin test .`).
