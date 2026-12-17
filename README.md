# orca-bot-fleet

A lightweight, zero-dependency **Orca** right-sidebar plugin that renders your local Bots as a real-time, single-screen grouped topology map—with hero-portrait 3D collectible cards, intermittent notification seals, and instant click-to-jump navigation to Bot Home Chats and active Workers.

---

## Highlights

- **Single-Screen Dual-Lens Topology (Zero Scroll, Zero Zoom/Pan)**
  - **Overview Active Lens**: Shows `YOU` → grouped horizontal bus → currently active Bots (`Needs you > Running > Just finished > Waiting`) → Worker / `Needs you` leaf chips with inline pagination when needed.
  - **Group Drill-Down Lens**: Click any group card to inspect its active Bots on top and a compact standby character grid below, with `Esc` or breadcrumb return.
  - **Organize Mode**: Drag-and-drop Bots between groups, lock/unlock manual assignments, create/rename/delete custom groups (with undo toast and zero Bot loss), or recompute unlocked Bots from `SOUL.md`.
- **Hero-Portrait 3D Collectible Character Cards**
  - Three-layer architecture (`overflow: visible` outer layout anchor, inner `preserve-3d` tilt carrier, clipped chrome frame) so hover 3D tilt (`±8.5°` active / `±6°` standby) and dual-layer holographic glare never disturb SVG connector anchors or clip badges.
  - Loads uploaded Bot avatars from `~/.orca/bots/<bot>/` and reads Orca's native built-in mascot assets read-only at runtime (with strict symlink, realpath jail, 1 MiB size, magic-bytes, and SVG safety checks), falling back cleanly to colored initials.
- **`YOU` Commander Hub + Custom Avatar**
  - Compact `40px` pill hub: click the main body to toggle `Needs you`-only filtering; click the left avatar button (or right-click) to upload a custom `128×128` compressed avatar (`≤ 64 KiB`, stored in plugin-private `storage:own`) or reset to default.
- **Raised Top-Right Notification Seals**
  - **`Needs you` Bell Seal**: High-contrast amber badge with intermittent damped bell swing (`2.6s` cycle, staggered across cards; numeric capsule `[🔔 N]` shakes only the bell icon).
  - **`Just finished` Done Seal**: Emerald checkmark seal with entrance animation and gentle sparkle breathing; fades cleanly when you open the Bot.
  - Full `prefers-reduced-motion: reduce` degradation (static icons, 3D tilt and holographic layers disabled).
- **Automatic Host-Following Localization (`en` / `zh-TW` / `zh-CN`)**
  - Follows Orca's active UI language automatically with zero extra toolbar clutter. Built-in group labels localize dynamically while user-created or renamed group names stay untouched.
- **Dual-Layer Precision Navigation**
  - Click a Bot card to jump to its Home workspace (or directly to its active working/waiting Side Chat tab when applicable).
  - Click a Worker leaf chip to focus its PTY terminal via `terminal.focus`, or open its worktree workspace via `workspace.open` for structured chat workers.
  - Click a `Needs you` leaf chip to focus the corresponding Bot chat directly.
- **Full-Viewport Responsive Layout**
  - Driven by `ResizeObserver` and pure geometry (`src/panel/layout.ts`). Adapts cleanly from compact `340×540` sidebars up to wide `560px+` panels with zero scrollbars, zero overlaps, and readable `≥ 11px` typography (no `transform: scale()` text squashing).

---

## Installation

### Install from GitHub

```sh
orca plugin install wilsonliu123/orca-bot-fleet
```

### Run from Local Source (Development Mode)

```sh
git clone https://github.com/wilsonliu123/orca-bot-fleet.git
cd orca-bot-fleet
orca plugin dev load .
```

When prompted for first-time approval of a `trusted-worker` plugin, review the requested capabilities and approve with the fingerprint printed by Orca:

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
   - Refreshes Bot `Needs you` items (`orca bot item list --status needs-you`), worktree/worker links (`orca worktree ps`, `orca orchestration worker-list`), and Bot chat focus (`orca bot chats open --focus`) only when needed.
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
| `storage:own` | Persist group overrides/locks (`fleet.groups.v1`) and optional compressed `YOU` avatar (`fleet.ownerAvatar.v1`) in the plugin's private store. |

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
orca-plugin.json          # Manifest v2 (trusted-worker, 4 capabilities, 0 settings)
src/
  worker.ts               # FleetEngine: 3-layer pipeline, IPC handlers, focus routing
  orca-cli.ts             # BoundedCliRunner (<=3 concurrency, single-flight, --environment local)
  grouping.ts             # Deterministic SOUL.md grouping, manual locks, zero-loss group CRUD
  avatars.ts              # Safe local avatar & native Orca mascot loader (jail/size/magic-bytes/SVG)
  protocol.ts             # Shared types, strict JSON helpers, owner avatar data URL validation
  *.test.ts               # Unit & integration tests (avatars, grouping, i18n, layout, pipeline)
  panel/
    index.html            # Standalone panel entry
    app.ts                # Topology renderer, 3D tilt, interactions, organize mode, search & popovers
    layout.ts             # Pure responsive single-screen geometry & Bezier edge calculator
    i18n.ts               # Host-following en / zh-TW / zh-CN localization
    styles.css            # Dark/Light theme tokens, collectible cards, seals, reduced-motion rules
```

## License

MIT
