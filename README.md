# orca-bot-fleet

A lightweight, zero-dependency **Orca** plugin that renders your local Bots across **4 live interactive views**—**Command Deck**, **2.5D Office**, **3D Launchpad Gantry**, and **V1 Swiss Catalog Index Kanban**—with **inline `Needs you` decision replies** in every view and the Detail Drawer, frameless magnetic nested collaboration clusters, an Organize Mode zero-permission AI Grouping Assistant, 5 built-in optical themes (including v2 Apple Liquid Glass Light / Dark), and all 11 built-in Orca UI languages.

---

## Screenshots

> All screenshots below are rendered from the live `v0.11.0` plugin UI on a neutral weekday clock using **100% sanitized fictional open-source demo data** and inline geometric monogram avatars (zero real user or repo data).

### 1. Command Deck + Inline `Needs you` Expansion (Liquid Glass Dark)

![Command Deck with balanced 2-column masonry, inline Needs You decision options inside a Bot card, magnetic nested collab rails, and bottom Receipt Dock](docs/screenshots/overview-wide.png)

### 2. 2.5D Office View + Inline Bell Popover & Paper-Plane Dispatched Badge

![2.5D Office View showing grouped Bot rooms, active desks, inline Needs You Bell Popover, and cyan Paper-Plane Dispatched Badge](docs/screenshots/office-view.png)

### 3. 3D Launchpad Gantry (Daylight `Liquid Glass · Light`)

![3D Launchpad Gantry in Daylight Liquid Glass Light showing 4-column 3D truss towers, concrete plinth pedestals, bright concrete apron, flame trench, and unobstructed bottom T-HOLD inline clearance console](docs/screenshots/gantry-view.png)

### 4. V1 Swiss Catalog Index Kanban

![V1 Swiss Catalog Index Kanban showing left 20-bot Status Radar, Segmented Control, top Urgent inline Needs You reply, Active and Planned queues, and collapsible Done history](docs/screenshots/kanban-view.png)

### Built-In Theme Previews (`340px` Compact Sidebar)

| Follow Orca (Light) | Liquid Glass (Light) | Terminal (ANSI) | Color-Safe AAA (CVD) |
| :---: | :---: | :---: | :---: |
| ![Follow Orca Light](docs/screenshots/overview-follow-light.png) | ![Liquid Glass Light](docs/screenshots/overview-glass.png) | ![Terminal ANSI](docs/screenshots/overview-terminal.png) | ![Color-Safe AAA](docs/screenshots/overview-cvd.png) |

### Interactive Views (Magnetic Collab Spotlight, AI Grouping Assistant & Flat Detail Drawer Inline Reply)

| Magnetic Collab Spotlight | Organize · AI Grouping Assistant | Flat Detail Drawer (`[❐]` Inline Reply) |
| :---: | :---: | :---: |
| ![Magnetic Collab Spotlight](docs/screenshots/magnetic-collab-spotlight.png) | ![AI Grouping Assistant](docs/screenshots/ai-grouping-assistant.png) | ![Flat Detail Drawer](docs/screenshots/detail-drawer.png) |

---

## Highlights (`v0.11.0`)

- **4 Live Interactive Fleet Views (Persisted in `storage:own`)**
  - **Command Deck**: Balanced 2-column masonry at `>= 560px` (1-column in narrow sidebars) with sticky urgency-band ordering, direct single-click Main Chat jumps, auto-hiding Receipt Dock, and domain-neutral default grouping.
  - **2.5D Office View**: Grouped Bot rooms with live desks, cross-room guest-visit badges, hover resonance, blinking `Needs you` bell placards that open inline decision popovers, and cyan Paper-Plane Dispatched Badges once a decision is sent.
  - **3D Launchpad Gantry View**: Interactive 3D launch pads featuring 4-column unified-projection truss towers (drag horizontally to yaw in 3D), concrete plinth pedestals, bright concrete launch apron, flame trench, rocket stage telemetry (`S1`/`S2`), unobstructed bottom `T-HOLD` clearance console (`T-HOLD → RESUMING → IGNITION → ORBIT`), and strict 0-idle-rAF power guardrails.
  - **V1 Swiss Catalog Index Kanban**: Left 20-bot Status Radar, top Segmented Control (`All | Active | Planned | Done`), live task filter, pinned `Needs Attention` urgent band, scheduled automations, and 3-stage collapsible Done history (`Today / Yesterday / Earlier`).

- **All-View + Detail Drawer Inline `Needs you` Decision & Reply**
  - **Zero-Context-Switch Decisions**: Expand and answer pending `Needs you` prompts directly inside Command Deck cards, 2.5D Office Bell Popovers, 3D Gantry `T-HOLD` clearance consoles, Kanban Urgent rows, and the Detail Drawer `Tasks` tab—powered by on-demand `fleet.itemDetail` (versioned cache invalidation) and safe `fleet.replyNeedsYou` RPCs with **0 new permissions**.
  - **Complete Prompt Fidelity & Guardrails**: Supports single- and multi-select options, recommended badges, multi-question steppers, custom overrides, optional attached notes, free-text mode, 2-step attachment confirmation, single-open gating, cross-view draft/status sync, and honest dispatched receipts.

- **Frameless Magnetic Nested Collab Clusters & Bidirectional Spotlight**
  - **Mode 1 — Dedicated Magnetic Subcards**: Single-lead helper Bots (including collab-derived workers) dock directly beneath their Lead card along a crisp L-elbow rail without redundant nested boxes.
  - **Mode 2 — Shared Multi-Lead Coupling Ports**: Helpers supporting multiple Leads render as dashed coupling port pills with bidirectional hover spotlight (illuminating both ends and sibling port pills), layer-by-layer depth overflow peeling, and off-screen viewport edge beacons (`▲` / `▼`).

- **Flat Detail Drawer (`[❐]`), Organize Mode AI Grouping & 5 Optical Themes**
  - **Flat Detail Drawer (`Tasks | Chats N`)**: Inspect full task queues, answer inline `Needs you` items, switch directly to any open chat window, close individual idle chats, or run one-click oldest-100 pure-idle chat cleanup (`orca bot chats close`).
  - **Organize Mode Built-In AI Grouping Assistant (Zero Permissions)**: Copy a minimal-disclosure sanitized prompt, paste any external LLM's JSON reply, inspect the deterministic live preview (preserving locked groups under the 12-group cap), and apply atomically with one-click Undo and 0-Bot-loss guarantee.
  - **5 Optical Themes & 11 Auto-Following Locales**: Switch between `Follow Orca`, `Liquid Glass · Light`, `Liquid Glass · Dark`, `Terminal` (ANSI monospace), and `Color-Safe AAA` (WCAG AAA `>= 7.0:1`), localized across all 11 built-in Orca UI languages (`en`, `zh-CN`, `zh-TW`, `ja`, `ko`, `es`, `fr`, `pt`, `ru`, `tr`, `de`).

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
   - Tracks active visible panel heartbeats: **when `0` panels are open, background polling and event-triggered CLI calls drop to `0`**.

---

## Permissions & Security Model

`orca-bot-fleet` requests only **4 minimal capabilities**, declares **`0` plugin settings**, ships **`0` external npm dependencies**, and operates **strictly `--environment local`** (never calls `orchestration send`, only dispatches sanitized inline replies into a mounted Bot chat on explicit owner confirmation, and never makes outbound network requests—including in Organize Mode's AI Grouping Assistant).

| Capability | Purpose |
| :--- | :--- |
| `workspace:read` | Read local workspaces (`workspace.list`), active agents (`agents.list`), and workspace lifecycle events (`workspace.created` / `workspace.removed` / `workspace.changed`). |
| `workspace:write` | Jump to a Bot Home or Worker workspace (`workspace.open`) and focus PTY worker terminals (`terminal.focus`) on explicit user click. |
| `agent:read` | Receive real-time `agent.status.changed` events for sub-second status updates. |
| `storage:own` | Persist group overrides/locks (`fleet.groups.v1`), theme choice (`fleet.theme.v1`), active view mode (`fleet.viewMode.v1`), and recent completion receipts (`fleet.recentCompletions.v1`) in the plugin's private store. |

---

## Development & Testing

### Commands

```sh
# Validate manifest and capability declarations
orca plugin validate .

# Run static checks
orca plugin check .

# Run all 391 unit & integration tests across 35 suites (386 Node + 5 Bun)
orca plugin test . && bun test src/grounded-command-deck-952.test.ts

# Hot-reload the running local development plugin
orca plugin dev reload .
```

### Project Structure

```text
orca-plugin.json          # Manifest v2 (id: bot-fleet, trusted-worker, 4 capabilities, 0 settings)
LICENSE                   # MIT License
assets/                   # Orca Community Directory listing assets (icon, cover, 4-view 1600×1000 showcases)
docs/screenshots/         # Sanitized v0.11.0 showcase screenshots for README
src/
  worker.ts               # FleetEngine: 3-layer pipeline, IPC handlers, focus routing, sticky ordering, 30s TTL
  orca-cli.ts             # BoundedCliRunner (<=3 concurrency, single-flight, --environment local, cross-platform CLI resolution)
  bot-chats.ts            # On-demand Bot chat discovery, 6-tier sorting, close/batch-idle guardrails & paneKey UUID extraction
  collab.ts               # Pure cross-bot collaboration graph, pending peer ask detection & anti-resurrection settlement
  completions.ts          # Away-completion receipt store, 24h/2h TTL, +k collapsing & per-item unread sync
  grouping.ts             # Domain-neutral default grouping, manual locks, zero-loss group CRUD & AI grouping parser/validator
  kanban-model.ts         # Kanban task aggregation, automations cache & dedup model
  needs-you-reply.ts      # On-demand itemDetail parser, versioned cache & safe replyNeedsYou backend logic
  avatars.ts              # Safe local avatar & native Orca mascot loader (jail/size/magic-bytes/SVG)
  protocol.ts             # Shared types, theme/viewMode validation & RPC contracts
  *.test.ts               # 391 unit & integration tests across 35 suites
  panel/
    index.html            # Standalone panel entry
    app.ts                # Command Deck renderer, persistent stageHost, view switcher, AI Grouping modal, theme menu
    office-stage.ts/.css  # 2.5D Office View (rooms, desks, guest badges, Bell Popover, Paper-Plane Dispatched Badges)
    gantry-stage.ts/.css  # 3D Launchpad Gantry View (4-column prism tower yaw, plinth, flame trench, T-HOLD console)
    kanban-stage.ts/.css  # V1 Swiss Catalog Index Kanban (20-bot Status Radar, Segmented Control, collapsible Done)
    needs-you-reply.ts/.css # Shared inline Needs You decision store & panel across all 4 views + Detail Drawer
    collab-cluster.ts     # Magnetic nested collab cluster engine (Mode 1 subcards, Mode 2 coupling ports, sticky layout)
    card-detail.ts        # Flat Detail Drawer controller (Tasks | Chats tabs, inline reply, single close, Clean idle)
    layout.ts             # Pure responsive geometry & visible worker helpers
    i18n.ts               # Host-following locale normalizer & group-name localizer
    locales/*.ts          # All 11 built-in Orca UI language packs (en, zh-CN, zh-TW, ja, ko, es, fr, pt, ru, tr, de)
    svg-icons.ts          # Pure inline SVG icon builders (0 external assets)
    styles.css            # 5-theme tokens, v2 Liquid Glass, magnetic L-elbows, enlarged avatars, 60fps guardrails
```

## License

MIT
