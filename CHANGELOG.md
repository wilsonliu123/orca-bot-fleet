# Changelog

All notable changes to `orca-bot-fleet` are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.2.3] - 2026-12-21

### Fixed

- Prevented row compression and text overlap in the `Tasks & items` stack popover (`.bf-popover--stack`) when overflowing `max-height` by adding `flex-shrink: 0` to `.bf-stack-row`, `.bf-menu-item`, `.bf-popover-title`, and `.bf-inline-form`, keeping multi-line titles and sublabels cleanly separated across all themes.
- Applied matching `flex-shrink: 0` protection to sibling scrollable column-flex lists and controls (Squad popover items, card-back detail sections/rows/cards, and search overlay input), backed by automated CSS guardrail regression tests.

## [0.2.2] - 2026-12-18

### Fixed

- Retained open-item dirty generations and checked SQLite/WAL file fingerprints on panel reconnect/reconcile so `Needs you` (and `Waiting`/`Planned`) updates arriving while the sidebar is hidden appear promptly when reopened instead of waiting on low-frequency idle rotation.
- Expanded open-panel WAL doorbell refreshes with prioritized, cooldown-guarded idle sweeps and synced open items on manual force-refresh and `visibilitychange` reconnects (preserving zero background CLI polling when hidden and `maxConcurrency <= 3`).
- Parsed object-shaped `{ eventId, text }` item questions (with safe truncation) so `Needs you` prompts render cleanly on leaf cards and detail views.

## [0.2.1] - 2026-12-17

### Changed

- Renamed plugin manifest `id` from `orca-bot-fleet` to `bot-fleet` (avoiding Orca's reserved `orca-` prefix for community catalog listing; note that local dev installs now register under `local.bot-fleet` and existing plugin-private storage does not carry over automatically).

### Added

- Added MIT `LICENSE` file and Orca Community Directory listing assets (`assets/icon.png`, `16:10` `cover`, and `1600×1000` light/dark `screenshots`).

## [0.2.0] - 2026-12-17

### Added

- **Precision Bus Node Tier 2 Group Cards**: Redesigned Overview group cards with width-capped centered layout (`max 156px` on wide viewports, `124px` cap when `>= 5` groups scroll, compact `< 120px` mode for narrow sidebars), concentric top/bottom optical bus lugs, active top `2px` status micro-rail, count chips, inline organize-mode group action menu (`⋯`), and a pure-CSS member state micro-rail (with grayscale-safe geometric glyphs in Color-Safe AAA mode).
- **4-Theme Visual System**: Added topbar theme switcher (`Follow Orca`, `Liquid Glass`, `Terminal`, and `Color-Safe AAA`) persisted in `storage:own` (`fleet.theme.v1`) with strict theme isolation, zero card `backdrop-filter` blur, `prefers-reduced-transparency` degradation preserving state border colors, and WCAG AAA non-color triple encoding (border style, silhouette seal, explicit short capsule, and geometric micro-rail).
- **3D Flip Bot Detail Card**: Click any Bot card (active or standby) to flip smoothly into a centered aspect-preserved detail card showing dynamic Stat Strip (`Working` / `Waiting` or `Planned` / `Needs you`), active tasks, waiting peers, pending decisions, collaborator links, and one-click jumps to Squad View or Home Chat (`Cmd/Ctrl+Click` still jumps directly to Home Chat).
- **Solar System Squad Stage & Layer 0 Collaboration Spotlight**: Added topbar `Fleet | Squad` mode switcher visualizing many-to-many Lead ↔ Helper cross-bot collaborations in orbital geometry with Split-Ring shared helper arcs, Orbital Pivot FLIP transitions, hover spotlight beams, and direct collab-thread jumps.
- **Full 11 Built-In Orca UI Languages**: Expanded zero-dependency ESM localization (`src/panel/locales/*.ts`) from 3 to all 11 built-in Orca UI languages (`en`, `zh-CN`, `zh-TW`, `ja`, `ko`, `es`, `fr`, `pt`, `ru`, `tr`, `de`) with `plugin:<id>/<lang>` prefix stripping, regional/script subtag normalization, `system` pass-through, safe `en` fallback for unknown third-party language packs, live `window.orca.locale` syncing, and `340px` narrow-pane overflow verification across all 11 locales.
- **Fiber-Optic Connectors & 5-State Seal Family**: Upgraded edges to dual-track fiber-optic paths with 8-state directional motion grammar (capped at `<= 12` animated comets, 0 SMIL, 0 SVG blur filters) and unified 5-state mutual-exclusion seals (`Needs you` bell, `Running` gear, `Waiting` hourglass, `Just finished` emerald check, `Planned` inset blueprint, plus static crimson `Error` alert).
- **30-Second Auto Fade-Out for `Just finished` Bots**: Automatically fades out and clears transient `Just finished` Bot highlights after a single authoritative 30-second TTL timer (pausing smoothly while inspecting that Bot's 3D detail card).
- **2-Line Task Stack Popover**: Upgraded the `+N` task & item stack popover to render crisp 2-line wrapped titles with deduplicated branch/question sublabels and viewport-clamped `maxHeight` to prevent bottom clipping.
- **Expanded Automated Test Suite**: 83 unit, layout, collaboration, 3D card-detail, i18n, and pipeline guardrail tests (`orca plugin test .`).

### Fixed

- Preserved 3D flip back-card aspect ratio and FLIP invert geometry across narrow and wide panes while ignoring bubbled child `transitionend` events.
- Scoped `Liquid Glass` aurora backdrop strictly to `html[data-bf-theme="glass"] .bf-shell` so non-glass themes never leak background effects.
- Clamped stack popover `maxHeight` against its final vertical anchor position to prevent bottom edge clipping on short panes.
- Guarded `normalizeLocale` primary-language lookups with a `Map` and `Object.hasOwn` to eliminate prototype-key collisions.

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
