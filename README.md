# orca-bot-fleet

A lightweight, zero-dependency **Orca** plugin that brings all your local Bots into one unified **Flow-Top / List-Bottom** command panel—combining an interactive **CNC lifecycle status flow** on top (the single visual filter), a **draggable 38:62 chamfered split seam**, and a full-width **3-track Swiss task catalog** below with **inline `Needs you` decision replies**, **real-time cross-bot ball ownership (`Initiator → Holding · Jump`)**, a **main-window bottom status bar capsule**, a **Flat Detail Drawer (`Tasks | Chats`)**, 5 built-in optical themes (including Apple Liquid Glass Light / Dark), and all 11 built-in Orca UI languages.

---

## Screenshots

> All screenshots below are rendered from the single unified view (visually unchanged in `v0.13.4`) on a neutral weekday clock using **100% sanitized fictional demo data** (zero real user, repository, or Bot data).

### 1. Unified Flow-Top / List-Bottom View (`Liquid Glass · Dark`)

![Unified Flow-Top / List-Bottom view in Liquid Glass Dark showing ambient top deck light field, explicit topbar theme icon, draggable 38:62 chamfer seam, expanded inline Needs You decision card, sticky state group headers, and R3 5-entity wireframe task badges](docs/screenshots/unified-flow-dark.png)

### 2. Cross-Bot Live Ball Ownership & Optical Station Detent (`Liquid Glass · Dark`)

![Unified Flow-Top / List-Bottom view focused on Working station with ambient light field, downward optical detent, R3 5-entity wireframe badges, one-click task row jumps, and 3-track Task/Initiator/Holding catalog with live multi-bot jump pills](docs/screenshots/unified-flow-collab.png)

### 3. Daylight `Liquid Glass · Light` & R3 Flat Detail Drawer (`Tasks | Chats`)

| Daylight `Liquid Glass · Light` (Zero Dark Blocks) | R3 Flat Detail Drawer (`Tasks \| Chats`) |
| :---: | :---: |
| ![Unified Flow-Top / List-Bottom view in Daylight Liquid Glass Light showing multi-source porcelain ambient light field, explicit theme icon, CNC lifecycle flow, inline Needs You reply, and solid white R3 sticky task groups](docs/screenshots/unified-flow-light.png) | ![R3 Flat Detail Drawer open over the unified view showing header main-chat shortcut, 5-entity wireframe Tasks & Chats alignment, protected active channels, and one-click idle chat cleanup](docs/screenshots/detail-drawer.png) |

### 4. Built-In Optical Themes (`340px` Compact Sidebar)

| Follow Orca (Light) | Liquid Glass (Light) | Terminal (ANSI) | Color-Safe AAA (CVD) |
| :---: | :---: | :---: | :---: |
| ![Follow Orca Light](docs/screenshots/theme-follow-light.png) | ![Liquid Glass Light](docs/screenshots/theme-glass-light.png) | ![Terminal ANSI](docs/screenshots/theme-terminal.png) | ![Color-Safe AAA](docs/screenshots/theme-cvd.png) |

---

## Highlights (`v0.13.4`)

- **Unified Flow-Top / List-Bottom Single View (`5 → 1` Convergence) & R3 Minimalist Task List**
  - **Top CNC Lifecycle Status Flow (Single Visual Filter), 1:1 Station Counts & Liquid Glass Light Field**: Row 1 traces the primary spine (`Planned → Working → Done | Standby`), while Row 2 surfaces live exception detours (`Needs You`, `Waiting`, `Error`) enforcing **1 Bot = 1 Token** (`running_needs_you` docks in `Needs You` with an active running indicator). All 6 task-filter station badges (wide and narrow) match clickable list row counts 1:1 (`done = recentCompletions + unmatchedJustFinished`), and the calm-day dimple row checks both Bot buckets and task rows so hidden `waiting`/`error` tasks on active Bots are never swallowed. `Liquid Glass · Light` and `Liquid Glass · Dark` feature a multi-source pure-CSS ambient light field on the top deck (keeping the lower task catalog 100% solid and degrading cleanly under `prefers-reduced-transparency: reduce`). Clicking any station or Bot token locks the bottom list with an optical downward detent—eliminating duplicate topbar filter chips and secondary tab bars.
  - **Draggable 38:62 CNC Chamfer Seam**: Drag via pointer or adjust with keyboard arrows (`20%–56%`, persisted in `storage:own` under `fleet.flowSplitRatio.v1`), or double-click to reset to `38:62`.
  - **R3 Minimalist 5-Entity Wireframe Badges, 1-Click Jumps & Humanized Subtitles**: Replaces raw status dots with pure rounded wireframe entity badges (`Worker`, `Work item`, `Bot chat`, `Event trigger`, `Scheduled run`), organizes rows under 5 fixed-order sticky group headers (`Error → Working → Waiting → Planned items → Automations & schedules`) with unified `Working` heartbeat, enables 1-click primary task row jumps, clickable `Initiator` origin links, `+N` overflow popovers, and a conditional single-bot idle-chat action button (`Chats`), formats worker branches cleanly (`⎇ <branch>`) and humanizes cron/webhook/one-time automation schedules across all 11 built-in Orca UI locales, and labels failed `Done` deliveries with a non-color `Failed` pill.
  - **Full-Width 3-Track Swiss Task Catalog (`Task | Initiator | Holding · Jump`)**: Uses strong-evidence originator attribution (`sourceChatId` / `sourceDispatchId`) to separate task origin from real-time ball holders, exposing live `↗` jump pills and `+N ▾` overflow popovers for parallel cross-bot handoffs alongside a top `Cross-Bot` filter toggle.
  - **Inline `Needs you` Decision Replies**: Pending owner decisions expand directly inside the lower pane (and inside the Detail Drawer `Tasks` tab) with single/multi-select options, recommended badges, multi-question progress, custom override, optional attached notes, free-text mode, universal `Cmd/Ctrl+Enter` submission, unread dot on unviewed attachment capsules, 2-step attachment confirmation, optimistic `dispatched_waiting` lock, and lit `Needs You → Working` return grooves—powered by on-demand `fleet.itemDetail` and safe `fleet.replyNeedsYou` RPCs with **0 new permissions**.
  - **Completed Deliveries & Standby Ready Index**: Merges 30-second `just_finished` highlights into the `Done` station with a live countdown ring while retaining delivered items in the collapsible `Done` list (with built-in `Mark all read`, blank-row fallback protection, cross-chat isolation, and same-chat turn deduplication). Selecting `Standby` opens a ready index sorted by 24-hour completions with direct Chat and Detail triggers.
  - **Ultra-Clean 38px Topbar, Hanyu Pinyin Search & Explicit Theme Icon**: Displays `Bot Fleet`, a cold-start-honest live state transition Whisper pill (`fleet.stateHistory`), and strictly 2 right icon controls (`Search` with zero-dependency Hanyu Pinyin full/initials/Simplified/Traditional/polyphone matching across Bot names, specialties, worker titles, and `Needs You` questions, plus an explicit active-theme icon switching all 5 optical themes).
  - **Same-Worktree Multi-Worker Precision, Settled-Chat Worker Recovery & Direct Bot Home Focus**: Keys concurrent workers in the same worktree independently (`dispatchId → orcaSessionId → worktreeId`), recovers live workers spawned from settled event Side Chats via in-memory normalized `item.dispatchRefs` reverse lookup (with conservative cross-bot disambiguation and shared-worktree anti-hijack), aligns `blocked`/`failed` worker state derivation across top flow and status bar, and passively caches `bot.homeChatId` so Bot Home jumps invoke `orca bot chats open --focus` with automatic `workspace.open` fallback (**0 new permissions**, **0 extra background polling**).

- **Main-Window Bottom Status Bar Capsule (`0` New Permissions)**
  - **Semantic Priority Capsule (P0–P8)**: Always-visible status bar capsule (`contributes.statusBarItems` + `contributes.commands`) showing the highest-priority fleet state with coexisting micro-counts, low-key standby presence, paused-Bot state sync, and full 11-locale localization.
  - **Smart One-Click Routing**: Clicking during urgent states jumps directly into the most urgent `Needs you` Bot conversation; clicking when idle idempotently opens or focuses the Bot Fleet panel without accidentally closing the right sidebar.
  - **3-Layer Hidden-Period Power Guardrails**: Drops periodic 25s polling to `0` while the panel is closed, enforces single-concurrency exponential backoff, and refreshes only changed target Bots.

- **R3 Flat Detail Drawer (`Tasks | Chats`) & Orca `1.4.327` Alignment**
  - **R3 Flat Detail Drawer**: 100% aligned with R3 5-entity wireframe badges (`Home`, `Worker`, `Work item`, `Bot chat`, `Event trigger`, `Scheduled run`) and grouped hierarchy across both `Tasks` and `Chats` tabs, featuring a direct Header main-chat shortcut, zero residual collab hourglasses or ghost waiting states after collaboration settlement, 0-extra-CLI cold automations cache warmup, inline `Needs you` replies, live Home/Side/Collab chat switching, single idle chat close, one-click oldest-100 pure-idle chat cleanup (`orca bot chats close`) with strict protection of active, unread, and Home chats, and a zero-blur pure `#000000` backdrop scrim in `Color-Safe AAA` (CVD).
  - **Orca `1.4.327` (Host API `1.10`) Compatibility**: Single-hop `bot item show --after` pagination, `worker-list --terminal-state active`, `api.minor >= 10` gate for `agents.list({ workspaceId })` preserving `>=1.4.259` compatibility, bridged-tab `tab-closed` recognition, and zero-extra-CLI `lastTurn` / `paused` / `chats.count` sync.

- **5 Optical Themes & 11 Auto-Following Locales**
  - Switch between `Follow Orca`, `Liquid Glass · Light`, `Liquid Glass · Dark`, `Terminal` (ANSI monospace), and `Color-Safe AAA` (WCAG AAA `>= 7.0:1` with crisp `#000` canvas and distinct SVG `stroke-dasharray` flow patterns), automatically localized across all 11 built-in Orca UI languages (`en`, `zh-CN`, `zh-TW`, `ja`, `ko`, `es`, `fr`, `pt`, `ru`, `tr`, `de`).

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
   - Uses a single-flight per-lane scheduler (`BoundedCliRunner`, concurrency `<= 3`, `4s` timeout + `AbortController`) strictly scoped to `--environment local`, with cross-platform `ORCA_BIN` / `ORCA_CLI_COMMAND` / Windows `bun-aot` `resources` root resolution.
   - Refreshes Bot open items, cross-bot handoffs, worktree/worker links, and Bot chat focus/close actions only on demand or dirty signals.
   - Optional read-only filename-only `fs.watch` doorbell on Orca's WAL files (never opens or reads SQLite databases; degrades safely if absent).
   - Monotonic stale-write-back guards ensure slow CLI snapshots never overwrite newer Layer 0 native events.
3. **Layer 2 — Static Metadata, Lazy Avatars & Zero Background Load**
   - Watches `~/.orca/bots` for Bot additions, removals, `bot.json`, and `SOUL.md` updates (reads only the first 2 KB for short specialty metadata).
   - Serves Bot avatars lazily via `fleet.avatar` IPC rather than embedding binary payloads in live patches.
   - Tracks active visible panel heartbeats: **when `0` panels are open, periodic 25s polling drops to `0`** and the bottom status bar capsule runs under strict single-concurrency, exponential-backoff, changed-target-only throttling.

---

## Permissions & Security Model

`orca-bot-fleet` requests only **4 minimal capabilities**, declares **`0` plugin settings**, ships **`0` external npm dependencies**, and operates **strictly `--environment local`** (never calls `orchestration send`, only dispatches sanitized inline replies into a mounted Bot chat on explicit owner confirmation, and never makes outbound network requests).

| Capability | Purpose |
| :--- | :--- |
| `workspace:read` | Read local workspaces (`workspace.list`), active agents (`agents.list`), and workspace lifecycle events (`workspace.created` / `workspace.removed` / `workspace.changed`). |
| `workspace:write` | Jump to a Bot Home or Worker workspace (`workspace.open`) and focus PTY worker terminals (`terminal.focus`) on explicit user click. |
| `agent:read` | Receive real-time `agent.status.changed` events for sub-second status updates. |
| `storage:own` | Persist theme choice (`fleet.theme.v1`), split ratio (`fleet.flowSplitRatio.v1`), recent completion receipts (`fleet.recentCompletions.v1`), and backward-compatible state (`fleet.groups.v1` / `fleet.viewMode.v1`) in the plugin's private store. |

---

## Development & Testing

### Commands

```sh
# Validate manifest, assets, and capability declarations
orca plugin validate .

# Run static plugin checks
orca plugin check .

# Run all 410 unit & integration tests across 36 test files
orca plugin test .

# Hot-reload the running local development plugin
orca plugin dev reload .
```

### Project Structure

```text
orca-plugin.json                # Manifest v2 (id: bot-fleet, trusted-worker, 4 capabilities, statusBarItems, 0 settings)
LICENSE                         # MIT License
assets/                         # Orca Community Directory listing assets (icon + 1600×1000 single-view showcases)
docs/screenshots/               # Sanitized unified-view showcase screenshots for README
src/
  worker.ts                     # FleetEngine: 3-layer pipeline, IPC handlers, focus routing, status bar controller
  status-bar.ts                 # Bottom status bar capsule model (P0–P8 priority, 11 locales, click routing, hidden-period throttling)
  orca-cli.ts                   # BoundedCliRunner (<=3 concurrency, single-flight, --environment local, Orca 1.4.327 CLI alignment)
  bot-chats.ts                  # On-demand Bot chat discovery, 6-tier sorting, close/batch-idle guardrails & bridged tab-closed handling
  collab.ts                     # Pure cross-bot collaboration graph, strong-evidence source attribution & anti-resurrection settlement
  completions.ts                # Completion store, 24h/2h TTL, cross-chat isolation & same-chat turn deduplication
  grouping.ts                   # Silent backward-compatible group store retention
  kanban-model.ts               # Task catalog aggregation, parallel ball-ownership attribution & automations cache
  state-machine-model.ts        # Cold-start-honest 200-event state transition tracker powering the Whisper pill
  needs-you-reply.ts            # On-demand itemDetail parser, versioned cache & safe replyNeedsYou backend logic
  avatars.ts                    # Safe local avatar & native Orca mascot loader (jail/size/magic-bytes/SVG)
  protocol.ts                   # Shared types, theme/split-ratio validation & RPC contracts
  *.test.ts                     # 410 unit & integration tests across 36 test files
  panel/
    index.html                  # Standalone panel entry
    app.ts                      # Topbar (Whisper pill, Search, 5-theme menu), UnifiedFlowStage host, Detail Drawer & Toast
    pinyin.ts                   # Zero-dependency Hanyu Pinyin matcher (full, initials, Simplified/Traditional, polyphones)
    unified-flow-stage.ts/.css  # Unified Flow-Top / List-Bottom view (CNC lifecycle flow, draggable 38:62 seam, 3-track Swiss list)
    needs-you-reply.ts/.css     # Shared inline Needs You decision store & panel (Unified Flow + Detail Drawer)
    card-detail.ts              # Flat Detail Drawer controller (Tasks | Chats tabs, inline reply, single close, Clean idle)
    squad-graph.ts              # Decoupled collaboration graph & CVD slot helpers
    i18n.ts                     # Host-following locale normalizer & message lookup
    locales/*.ts                # All 11 built-in Orca UI language packs (en, zh-CN, zh-TW, ja, ko, es, fr, pt, ru, tr, de)
    svg-icons.ts                # Pure inline SVG icon builders (0 external assets)
    styles.css                  # 5-theme tokens, Apple Liquid Glass, topbar, detail drawer, search overlay & 60fps guardrails
```

## License

MIT
