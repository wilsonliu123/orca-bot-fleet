# orca-bot-fleet

A lightweight, zero-dependency **Orca** plugin that renders your local Bots as a real-time, single-screen topology command map—featuring Precision Bus Node group cards, under-card cross-bot collaboration arcs, hero-portrait 3D flippable Bot cards, a Solar System Squad collaboration view, 5 built-in themes (including v2 Apple Liquid Glass Light / Dark), and all 11 built-in Orca UI languages.

---

## Screenshots

> All screenshots below are rendered from the real plugin UI using **100% sanitized fictional open-source demo data**.

### Wide Viewport — Symmetrical Precision Bus Topology (Liquid Glass)

![Wide viewport overview with Precision Bus Node group cards and member micro-rails](docs/screenshots/overview-wide.png)

### Built-In Theme Previews (`340px` Compact Sidebar)

| Follow Orca (Light) | Liquid Glass | Terminal (ANSI) | Color-Safe AAA (CVD) |
| :---: | :---: | :---: | :---: |
| ![Follow Orca Light](docs/screenshots/overview-follow-light.png) | ![Liquid Glass](docs/screenshots/overview-glass.png) | ![Terminal ANSI](docs/screenshots/overview-terminal.png) | ![Color-Safe AAA](docs/screenshots/overview-cvd.png) |

### Interactive Views (3D Flip Detail, Solar System Squad & 2-Line Task Popover)

| 3D Flip Detail Back Card | Solar System Squad Stage | 2-Line Task Stack Popover |
| :---: | :---: | :---: |
| ![3D Flip Detail Card](docs/screenshots/card-flip-back.png) | ![Solar System Squad Stage](docs/screenshots/squad-stage.png) | ![2-Line Task Stack Popover](docs/screenshots/tasks-popover-2line.png) |

---

## Highlights (`v0.9.1`)

- **Windows `bun-aot` Runtime CLI & Portable Mascot Resolution (`v0.9.1`)**
  - **Normalized `resources` Root under `bun-aot`**: Fixes `ENOENT` errors on Windows under `resources\runtime\bun-aot\orca-runtime.exe` by normalizing `resolveOrcaExecutable` and portable built-in mascot avatar lookup back to the parent `resources` directory.
  - **`ORCA_CLI_COMMAND` Precedence & Safe Cross-Platform Fallback**: Respects `ORCA_CLI_COMMAND` by default (after `ORCA_BIN`) and falls back across existence-checked CLI candidates on `ENOENT` (safely excluding Linux `/usr/bin/orca` and `/bin/orca`), backed by **204 automated tests across 18 suites** with zero new permissions.

- **Grounded 3-Zone Command Deck, Waist Standby Shelf & Uncapped Layouts (`v0.9.0`)**
  - **Three-Zone Viewport-Anchored Skeleton**: Grounds the Overview canvas into a top active topology stage, a collapsible waist Standby Shelf (grouped standby Bots with one-click window/tab launch triggers), and a Receipt Dock that stays permanently anchored to the bottom across all fleet states.
  - **Explicit Topbar `Needs you` Filter & One-Click Bell Jump**: Adds a dedicated topbar `Needs you` filter pill to isolate pending-decision Bots in one click, paired with direct bell jumps into awaiting items.
  - **Calm 1–2 Track Collaboration Corridor & Non-Crossing Active Queue**: Streamlines Overview cross-bot collaboration arcs into a low-noise 1–2 track persistent corridor alongside a non-crossing remaining active queue.
  - **Slim 3D Detail Card (`<= 560px`) & Uncapped Squad Stage**: Vertically centers the 3D detail back card up to `560px` with counters folded into the segmented tab bar and bottom-anchored history sections, and lifts the `336px` height cap on the Squad stage so the summary strip anchors cleanly to the bottom.

- **UI/UX Polish, 5-Theme Optical Craft & Short-Viewport Ergonomics (`v0.8.0`)**
  - **Organize-Mode Standby Click-to-Reassign & Undoable Receipt Clear**: Standby Bot cards in Organize Mode open the group reassignment menu on click (WCAG 2.5.7) with an inline lock badge, and clearing the upward Receipt Tray offers one-click undo across all 11 locales.
  - **Live 3D Card Focus/Selection Preservation & Task-Page Density**: Incoming `fleet.patch` updates preserve keyboard focus and defer cleanly during active text selection while refreshing viewport/Chats state; the 3D Task page prioritizes `Needs you` first (`Needs you | Working | Waiting/Planned`), hides all-zero standby Stat Strips, collapses role copy to a 1-line toggle when `>= 3` active tasks exist, and renders a zero-blur `14px` bottom scroll fade.
  - **5-Theme Optical Consistency, Short-Viewport `30px` Command Bar & 11-Locale Narrow Guards**: Raises light-theme `Needs you` bell contrast to `#c2410c` (`>= 4.5:1`), preserves solid 6-state semantic fills under `prefers-reduced-transparency`, sharpens `Terminal` corners to `3px`, shields multi-track collaboration hit areas from stealing focus, compresses the `YOU` command bar to `30px` on short viewports, and adds Korean `word-break: keep-all` plus 11-locale narrow-column overflow guards.

- **3D Flip Card `Chats` Tab — Single Close, Batch Idle Cleanup & Direct Jump (`v0.7.0` / `v0.7.1`)**
  - **Single-Chat Close & One-Click Oldest-100 Pure-Idle Cleanup**: Integrates `orca bot chats close` directly into the 3D flip card `Chats` tab so you can close individual idle side chats or clear up to the oldest 100 purely idle chat windows in one click—with **zero new permissions** (`engines.orca: ">=1.4.259"`, same 4 capabilities) and graceful backward compatibility on older Orca versions.
  - **Strict Protection & Plain-Language Reasons**: Strictly excludes unread chats, Bot Home chats, and active/running chats from batch cleanup, surfacing 4 plain-language protection reason categories across all 11 built-in Orca UI languages.
  - **Zero-Blur Bottom Feedback Bar, Lightweight Undo & Elevated Toast**: Displays a zero-`backdrop-filter` bottom feedback bar with a lightweight undo/reopen button after closing windows, elevates global Toasts above the 3D flip card to prevent occlusion, and meets WCAG 2.2 AA/AAA contrast across all 5 themes.
  - **On-Demand Inspection, Standby Auto-Land & Reliable Direct Jump**: Dual segmented `Tasks | Chats N` tabs backed by non-blocking on-demand RPCs (`0` background polling, `0` settings), Standby Auto-Land for idle Bots, 6-tier priority sorting with conditional quick filter (`>= 12` chats) and `6 + 15` pagination, auto-flip back after jumping, collapsed closed history with `↺` reopen, Home fallback Toast, and `ev.paneKey` Orca Chat UUID extraction.

- **Architectural Shared-Trunk Rounded Bus & P0/P1 Visual Craft (`v0.5.0`)**
  - **Shared-Trunk Rounded Bus & Zero-Burr Clearance**: Connects `YOU` → groups → active Bots → `1.5px` leaf stems along a clean architectural shared-trunk rounded bus, replacing solder dots and protruding lugs with a crisp `2px` breathing micro-gap and an inset top-edge light band.
  - **Whole-Chain Hover Highlighting**: Hovering any node highlights its full upstream/downstream path while preserving live SVG transition and animation phase.
  - **Refined Surface, Portrait & Leaf Craft**: Uses sans-serif `tabular-nums` status typography, cool-mist denoised `glass-light` surfaces with a pure-white directional refraction edge, center-of-gravity balanced group cards, full-bleed feathered Bot portraits with solid circular state seals, and a lighter subordinate leaf layer with duplicate spinning gears removed.

- **Overview Cross-Bot Collaboration Arc Rail & Data Reliability**
  - **Under-Card Collaboration Arc Rail (Scheme A)**: Renders a persistent bottom-edge dashed collaboration arc rail directly beneath Tier 3 active Bot cards in Overview, complete with hover Spotlight highlighting, off-page relay tags for collaborations spanning pages or groups, direct collab-thread jumps, and a subtle Topbar cool-gray indicator dot for recent collaborations.
  - **Accurate Edge Settlement, Anti-Resurrection & Runtime Attribution**: Raises orchestration inbox fetch limits from `40` to `150` with a message age cap, separates a 15-second handoff stillness debounce window across the send-to-wake gap, parses snake-case timestamps with a bounded FIFO settled-thread table to prevent Home Chat reuse from resurrecting closed threads, eliminates 0–25s expiration tail latency with a single authoritative expiry timer, settles older pending asks when a newer answered exchange lands in the same conversation, and prioritizes runtime `parentPaneKey` for child-worker and shared-worktree attribution.

- **v2 Apple Liquid Glass (Light / Dark) & Unified 5-Theme Menu**
  - **True Optical Dual-Mode Liquid Glass**: Introduces `Liquid Glass · Light` (`glass-light`) and `Liquid Glass · Dark` (`glass-dark`) optical themes with specular highlights, soft fiber-prism accents, a `<= 3` Chromium refract guard, and automatic `prefers-reduced-transparency` / `prefers-reduced-motion` accessibility degradation.
  - **Unified 5-Item Flat Theme Menu & Seamless Migration**: Consolidates the topbar theme switcher into a unified 5-option flat menu (`Follow Orca`, `Liquid Glass · Light`, `Liquid Glass · Dark`, `Terminal`, `Color-Safe AAA`) persisted in `storage:own` (`fleet.theme.v1`), automatically migrating legacy `glass` preferences to `glass-dark` with full copy across all 11 built-in Orca UI languages.

- **Away-Completion Review — Bottom Receipt Dock & Upward Claim Tray**
  - **Settled Bottom Capsule Dock & Upward Tray**: Finished Bot work settles cleanly into a bottom receipt capsule dock that expands upward into a claim popover tray, preserving unread receipts for **24 hours** and read cool-gray retention traces for **2 hours** in `storage:own` (`fleet.recentCompletions.v1`).
  - **Same-Bot `+k` Collapsing & All-Standby Fusion**: Multiple finished receipts from the same Bot collapse under a crisp `+k` pill, and the dock fuses smoothly into the standby canvas when all Bots are idle.
  - **Orca Native Unread Sync & Full Topology Integration**: Syncs read/unread receipt state with Orca's native Bot chat read markers while isolating per-Bot signals to prevent cross-bot noise; wired directly into the 3D flipped detail back card and Group Drill-Down view across all 5 themes and all 11 built-in Orca UI languages.

- **Single-Screen Dual-Lens Topology & Precision Bus Node Group Cards**
  - **Overview Active Lens**: `YOU` → centered Precision Bus Node group row (`max 156px` on wide viewports, `124px` cap when `>= 5` groups scroll, compact `< 120px` mode for `340px` sidebars) → active Bots (`Needs you > Running > Waiting > Just finished > Planned > Error`; responsive `3` cards per row under `380px` and `2` under `300px` with inline paging) → `Needs you`-first / Worker leaf chips with ellipsis-clamped PR chips.
  - **Precision Bus Nodes**: Zero-burr `2px` breathing clearance with an inset top-edge status light band, center-of-gravity balanced layout, sans-serif `tabular-nums` count chips, inline organize-mode group menu (`⋯`) with monochrome `currentColor` SVG icons, and a pure-CSS member state micro-rail (geometric glyphs `▲ ● ◆ ✓ □ ✕ ○` in Color-Safe AAA mode).
  - **Group Drill-Down & Organize Mode**: Click any group card to inspect its active Bots and standby matrix (`Esc` or breadcrumb to return). Drag-and-drop Bots across groups, lock/unlock manual assignments, create/rename/delete custom groups with undo toast and zero Bot loss, or recompute unlocked Bots from `SOUL.md`.
- **3D Flippable Hero-Portrait Collectible Cards (`280ms`) & Copyable Details**
  - Click any Bot card to smoothly 3D-flip (`280ms`) into a centered detail card with **`Needs you` pinned first** (`needs_you → working → waiting → collab → planned`), a dynamic Stat Strip (`Working` / `Waiting` or `Planned` / `Needs you`), active tasks, waiting peers, collaborator links, selectable/copyable text (guarded against accidental clicks via `window.getSelection()`), and one-click actions (`Squad ✦` / `Open Home Chat ↗`). `Cmd/Ctrl+Click` or the subtle `0.55`-opacity quick-chat corner button jumps directly to Home Chat.
  - Three-layer anti-clipping card architecture with rAF-throttled 3D tilt, native Orca mascot & safe local avatar loading (symlink, realpath jail, 1 MiB cap, magic-bytes, and SVG checks), plus full `prefers-reduced-motion` degradation.
- **Solar System Squad Stage, Narrow Compact List Mode & Collaboration Spotlight**
  - Switch between `Fleet` and `Squad` in the topbar to visualize many-to-many Lead ↔ Helper cross-bot collaborations orbiting each Lead Bot, complete with Split-Ring shared helper arcs, 30-minute auto-expiry for completed cool-gray satellites, dynamic `orbitRadius`-clamped satellite labels, a compact **Orbit / List** toggle for narrow sidebars (`≤ 360px`), Orbital Pivot FLIP transitions, hover spotlight beams, and direct collab-thread jumps.
- **5-Theme Visual System (v2 Apple Liquid Glass, Scheme A AA & Color-Safe AAA)**
  - Switch themes instantly from the topbar (`Follow Orca`, `Liquid Glass · Light`, `Liquid Glass · Dark`, `Terminal`, `Color-Safe AAA`), persisted privately in `storage:own` (`fleet.theme.v1`, with legacy `glass` auto-migrated to `glass-dark`).
  - Scheme A WCAG 2.2 AA (`≥ 4.5:1`) verified light palette, full WCAG AAA (`≥ 7.0:1`) non-color triple encoding in Color-Safe mode, reduced ambient motion (decorative loops settle after 1–2 entrance plays or trigger on hover/focus), 0 SMIL, 0 `feGaussianBlur`, 0 `drop-shadow`, bounded `<= 3` Chromium refract guards, and `prefers-reduced-transparency` degradation preserving state borders.
- **ARIA 1.2 Accessibility, Keyboard Navigation & Per-Locale CJK Typography**
  - Semantic `<main>` shell (zero `role="application"`), non-nested sibling stretched `<button>` card triggers with `keydown` target guards, popover focus-in with `ArrowUp`/`ArrowDown`/`Escape` focus restoration across re-renders, `ArrowLeft`/`ArrowRight` tablist switching, and a persistent `aria-live="polite"` status announcer.
  - Live `<html lang>` synchronization with per-locale CJK font stacks (`zh-TW`/`zh-HK`, `zh-CN`, `ja`, `ko`) for both sans-serif and Terminal monospace themes, plus `line-break: strict` and `line-height: 1.5` on multi-line copy.
- **Fiber-Optic Connectors, 5-State Seals, 30s Auto Fade-Out & 2-Line Popover**
  - Dual-track fiber-optic connectors with 8-state directional motion grammar (capped at `<= 12` animated comets).
  - Mutual-exclusion 5-state seals (`Needs you` bell, `Running` gear, `Waiting` hourglass, `Just finished` emerald check, `Planned` inset blueprint, plus static crimson `Error` alert).
  - Transient `Just finished` Bots automatically fade out after a 30-second TTL timer.
  - Clicking `+N` on any Bot opens a viewport-clamped 2-line task & item stack popover with deduplicated branch/question sublabels.
- **All 11 Built-In Orca UI Languages (Auto-Following)**
  - Supports every built-in Orca UI language out of the box: `en`, `zh-CN`, `zh-TW`, `ja`, `ko`, `es`, `fr`, `pt`, `ru`, `tr`, and `de` (with unified `zh-TW`「待拍板」terminology and full-width `…`, plus zero system emojis in menus).
  - Automatically follows Orca's live `window.orca.locale` (including `system`, regional/script subtags, and `plugin:<id>/<lang>` packs), safely falls back unknown third-party language packs to `en`, and preserves user-created or renamed custom group names verbatim.

---

## Installation

### Install from GitHub or Orca Community Catalog

```sh
orca plugin install wilsonliu123/orca-bot-fleet
```

Once indexed, install via `orca plugin install wilsonliu123.bot-fleet` (plugin ID: `bot-fleet`).

### Run from Local Source (Development Mode)

```sh
git clone https://github.com/wilsonliu123/orca-bot-fleet.git
cd orca-bot-fleet
orca plugin dev load .
```

Local development installs register under `local.bot-fleet`. When prompted for first-time approval of a `trusted-worker` plugin, review the requested capabilities and approve with the fingerprint printed by Orca:

```sh
orca plugin dev load . --approve <fingerprint>
```

---

## Architecture

`orca-bot-fleet` follows an **Official Host API-first** design and uses a **3-layer real-time data pipeline** with zero runtime dependencies and zero build step (pure TypeScript / ESM + native SVG + HTML/CSS):

1. **Layer 0 — Fast Path (`< 250ms` target, `0` CLI spawns)**
   - Subscribes directly to `agent.status.changed`, `workspace.created`, `workspace.removed`, and `workspace.changed`, paired with Host IPC `workspace.list({ includeStatus: true })` and `agents.list`.
   - Updates in-memory indices immediately and broadcasts debounced incremental `fleet.patch` deltas (`~100ms` coalescing) to open panels.
2. **Layer 1 — Dirty-Signal Local CLI Reconciliation (Bounded `<= 3` Concurrency)**
   - Uses a single-flight per-lane scheduler (`BoundedCliRunner`, concurrency `<= 3`, `4s` timeout + `AbortController`) strictly scoped to `--environment local`.
   - Refreshes Bot open items, cross-bot handoffs, worktree/worker links, and Bot chat focus only on demand or dirty signals.
   - Optional read-only filename-only `fs.watch` doorbell on Orca's WAL files (never opens or reads SQLite databases; degrades safely if absent).
   - Monotonic stale-write-back guards ensure slow CLI snapshots never overwrite newer Layer 0 native events.
3. **Layer 2 — Static Metadata, Lazy Avatars & Zero Background Load**
   - Watches `~/.orca/bots` for Bot additions, removals, `bot.json`, and `SOUL.md` updates (reads only the first 2 KB for deterministic initial grouping).
   - Serves Bot avatars lazily via `fleet.avatar` IPC rather than embedding binary payloads in live patches.
   - Tracks active visible panel heartbeats: **when `0` panels are open, background polling and event-triggered CLI calls drop to `0`**.

---

## Permissions & Security Model

`orca-bot-fleet` requests only **4 minimal capabilities**, declares **`0` plugin settings**, ships **`0` external npm dependencies**, and operates **strictly read-only** with respect to external orchestration and messaging (never calls `orchestration send`, never mutates Bot items, and stays strictly `--environment local`).

| Capability | Purpose |
| :--- | :--- |
| `workspace:read` | Read local workspaces (`workspace.list`), active agents (`agents.list`), and workspace lifecycle events (`workspace.created` / `workspace.removed` / `workspace.changed`). |
| `workspace:write` | Jump to a Bot Home or Worker workspace (`workspace.open`) and focus PTY worker terminals (`terminal.focus`) on explicit user click. |
| `agent:read` | Receive real-time `agent.status.changed` events for sub-second status updates. |
| `storage:own` | Persist group overrides/locks (`fleet.groups.v1`), theme choice (`fleet.theme.v1`), recent completion receipts (`fleet.recentCompletions.v1`), and optional compressed `YOU` avatar (`fleet.ownerAvatar.v1`) in the plugin's private store. |

---

## Development & Testing

### Commands

```sh
# Validate manifest and capability declarations
orca plugin validate .

# Run static checks
orca plugin check .

# Run all unit & pipeline tests (node:test)
orca plugin test .

# Hot-reload the running local development plugin
orca plugin dev reload .
```

### Project Structure

```text
orca-plugin.json          # Manifest v2 (id: bot-fleet, trusted-worker, 4 capabilities, 0 settings)
LICENSE                   # MIT License
assets/                   # Orca Community Directory listing assets (icon, cover, light/dark screenshots)
docs/screenshots/         # Sanitized showcase screenshots for README
src/
  worker.ts               # FleetEngine: 3-layer pipeline, IPC handlers, focus routing, 30s TTL timer
  orca-cli.ts             # BoundedCliRunner (<=3 concurrency, single-flight, --environment local)
  bot-chats.ts            # On-demand Bot chat discovery, 6-tier sorting, close/batch-idle guardrails & paneKey UUID extraction
  collab.ts               # Pure cross-bot collaboration graph & pending peer ask detection
  completions.ts          # Away-completion receipt store, 24h/2h TTL, +k collapsing & unread sync
  grouping.ts             # Deterministic SOUL.md grouping, manual locks, zero-loss group CRUD
  avatars.ts              # Safe local avatar & native Orca mascot loader (jail/size/magic-bytes/SVG)
  protocol.ts             # Shared types, theme & avatar validation, strict JSON helpers
  *.test.ts               # 204 unit & integration tests across 18 suites (grounded-command-deck-952, uiux-polish-946, orca-cli, bot-chats-close acceptance, bot-chats acceptance/unit, avatars, card-detail, collab, completions, grouping, i18n, layout, liquid-glass, overview-collab-arcs, pipeline, squad-stage, topology-bus-craft)
  panel/
    index.html            # Standalone panel entry
    app.ts                # Topology renderer, bus-node group cards, 3D tilt, theme switcher, popovers
    card-detail.ts        # 3D flip detail card controller & FLIP geometry
    squad-stage.ts        # Solar System Squad stage, Split-Ring arcs, Orbital Pivot & spotlight
    layout.ts             # Pure responsive single-screen geometry & fiber-optic edge calculator
    i18n.ts               # Host-following locale normalizer & group-name localizer
    locales/*.ts          # All 11 built-in Orca UI language packs (en, zh-CN, zh-TW, ja, ko, es, fr, pt, ru, tr, de)
    svg-icons.ts          # Pure inline SVG icon builders (0 external assets)
    styles.css            # 5-theme tokens, v2 Liquid Glass, Precision Bus Nodes, 3D cards, collab arc rail, 5-state seals, 60fps guardrails
```

## License

MIT
