# Changelog

All notable changes to `orca-bot-fleet` are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.13.4] - 2027-01-02

### Fixed

- **Live Worker Attribution via In-Memory `item.dispatchRefs` & Unified Flow Station Counts (PR #59)**: Eliminated silent live-worker attribution loss after event-triggered Side Chats settle and unified top-station counts 1:1 with clickable list rows (`src/collab.ts`, `src/worker.ts`, `src/panel/unified-flow-stage.ts`) with **0 new permissions** (`needsReconsent: false`), **0 extra background CLI polling**, and preserved `engines.orca: ">=1.4.259"` compatibility:
  - **Fix A — Live Worker Ownership Recovery & Shared-Worktree Anti-Hijack**: Built an in-memory normalized `dispatchOwnerLookup` in `applyWorktreePsSnapshot` from synced Bot open items (`inProgressItems`, `needsYouFullItems`, `waitingItems`, `plannedItems`), normalizing `dispatch:` prefixes and case/whitespace while conservatively dropping cross-bot duplicate refs. Enforced `live parentPaneKey > dispatchRefs > static worktree.botName` across `resolveWorktreeWorkerOwnerBot`, `applyWorktreePsSnapshot`, and `buildWorkerOwnerLookup`, passing explicit `primaryAgent: null` for unpaired `dispatchId` candidates so shared-worktree sibling agents cannot hijack ownership or `originChatId`.
  - **Fix B1 — 1:1 Top Workflow Station Counts & Calm-Row Anti-Swallowing Guard**: Aligned all 6 task-filter station badges across both wide and narrow flow bars (`planned`, `running`, `needs_you`, `waiting`, `error`, and `done = recentCompletions + unmatchedJustFinished`) to match the exact row count rendered when clicked, while preserving strict **1 Bot = 1 Token** avatar uniqueness, guarding `allDetoursCalm` and `isEmptyDetour` on both Bot buckets and task rows so hidden `waiting`/`error` tasks on busy Bots never collapse into `0` dimples, and keeping R3 rows free of extra explanatory subtitles.
  - **`deriveBotState` Alignment & Regression Coverage**: Aligned `deriveBotState` with `kanban-model.ts` and `status-bar.ts` so `blocked` workers derive `needs_you`/`running_needs_you` and `failed` workers derive `error` with priority strictly above `waiting`/`just_finished`/`planned`; added `src/worker-owner-station-counts.test.ts` (9 tests), expanding automated coverage from 401 to **410 unit and integration tests** across **36 test files** (`orca plugin test .`).

## [0.13.3] - 2027-01-01

### Added

- **Hanyu Pinyin Bot Search (PR #56)**: Added zero-dependency Hanyu Pinyin matching (`src/panel/pinyin.ts`, `src/panel/app.ts`) to the Bot Fleet search box across Bot name, specialty, `Needs You` title/question, and active worker name/task title—supporting full pinyin, initials, mixed prefixes, Simplified and Traditional Han characters, and polyphones with bounded caching (4,000 entries) while keeping pure English search behavior unchanged, **0 new permissions** (`needsReconsent: false`), and preserved `engines.orca: ">=1.4.259"` compatibility.

### Fixed

- **Same-Worktree Multi-Worker Precision & Direct Bot Home Focus (PR #57)**: Hardened worker identity, sibling event isolation, and jump routing (`src/worker.ts`, `src/orca-cli.ts`, `src/protocol.ts`, `src/panel/unified-flow-stage.ts`) with **0 new permissions** and **0 extra background polling**:
  - **Independent Multi-Worker Keying & Overflow Disambiguation**: Replaced path-keyed worker maps with `dispatchId → orcaSessionId → worktreeId` keying and 1-to-1 `worktree ps` / `orchestration worker-list` pairing so concurrent workers in the same worktree stay as separate rows across both the Task List and Bot Detail Drawer `Tasks` tab, route `agent.status.changed` events without sibling cross-contamination, focus PTY workers to their exact `terminalId`, and disambiguate duplicate worktree names in the task-list jump/overflow menu (chat workers in child worktrees still open their worktree pending upstream `stablyai/orca#69992`).
  - **Direct Bot Home Focus via `orca bot chats open --focus`**: Passively cached `bot.homeChatId` from `worktree ps` (`Home` activity) and on-demand `bot chats`, routing Bot Home jumps (and Bot-Home-hosted workers) through `orca bot chats open <homeChatId> --focus` with automatic fallback to `workspace.open` on failure.
  - **Expanded Automated Regression Coverage**: Added `src/pinyin-search.test.ts` (9 tests) and `src/worker-jump-precision.test.ts` (9 tests), expanding automated coverage from 383 to **401 unit and integration tests** across **35 test files** (`orca plugin test .`).

## [0.13.2] - 2026-12-31

### Added

- **4 Click-Reduction Refinements, Glass Deck Pure-CSS Light Field & Explicit Topbar Theme Icon (PR #53)**: Streamlined daily task/idle/reply interactions and restored subtle ambient depth on Liquid Glass themes (`src/panel/unified-flow-stage.ts`, `src/panel/unified-flow-stage.css`, `src/panel/app.ts`, `src/panel/needs-you-reply.ts`, `src/panel/needs-you-reply.css`, `src/panel/i18n.ts`, and all 11 locale packs) with **0 new permissions** (`needsReconsent: false`) and preserved `engines.orca: ">=1.4.259"` compatibility:
  - **4 Single-Step Click Reductions**: Enabled direct 1-click primary jump on task rows, clickable `Initiator` origin links, interactive `+N` overflow holder/worker popovers, and a conditional single-bot idle-chat action button (`flowIdleChatsBtn`, localized across all 11 locales) that opens directly to the Detail Drawer `Chats` tab when closable idle chats exist.
  - **Liquid Glass Multi-Source Pure-CSS Light Field & `prefers-reduced-transparency` Fallback**: Restored multi-source radial-gradient ambient light fields on the upper CNC deck chassis for both `Liquid Glass · Light` (zero dark surface blocks) and `Liquid Glass · Dark` while keeping `.bf-list-pane` 100% solid `var(--uf-l1)`, degrading cleanly to solid `#eef2f7` / `#090e1a` under `prefers-reduced-transparency: reduce`.
  - **Explicit Topbar Theme Icon & `Needs You` Reply Polish**: Replaced the generic `⋯` ellipsis button with an explicit active-theme SVG icon and localized tooltip while keeping strictly 2 topbar-right buttons, added universal `Cmd/Ctrl+Enter` submission across `NeedsYouReplyPanel` (preserving 2-step anti-misclick guardrails), and added an unread dot on unviewed attachment capsules that clears once opened.

### Fixed

- **Detail Drawer Residual Hourglass Elimination, 0-CLI Background Automations Warmup & 100% R3 Tasks/Chats Alignment (PR #54)**: Hardened `src/collab.ts`, `src/worker.ts`, `src/panel/card-detail.ts`, `src/panel/styles.css`, `src/panel/svg-icons.ts`, `src/panel/app.ts`, `src/panel/unified-flow-stage.ts`, and `src/protocol.ts` with **0 new permissions**:
  - **Eliminated Residual Flipping Hourglass & Ghost Collaborations**: Tightened collaboration state settlement in `src/collab.ts` so settled peer edges and finished collaborations no longer leave lingering hourglass badges or ghost waiting states in the Detail Drawer.
  - **0-Extra-CLI Cold Automations Warmup**: Marked matching Bots dirty after cold automations cache warmup in `src/worker.ts` so newly warmed scheduled/event automations appear promptly in the Detail Drawer without extra CLI polling.
  - **100% R3 Tasks/Chats Alignment, Header Main-Chat Shortcut & CVD Solid Scrim**: Aligned both Detail Drawer `Tasks` and `Chats` tabs to the R3 5-entity wireframe badge and grouped hierarchy (`home`, `worker`, `item`, `chat`, `event`, `schedule`), added a direct Header main-chat shortcut button, enforced zero-blur solid `#000000` backdrop scrims (`backdrop-filter: none`) in `Color-Safe AAA` (CVD), and expanded automated coverage from 343 to **383 unit and integration tests** across **33 test files** (`orca plugin test .`, adding `src/ux-clicks-glass-b1.test.ts` and `src/detail-drawer-r3-b1.test.ts`).

### Changed

- **Refreshed Sanitized `v0.13.2` Showcase & Documentation Screenshots**: Regenerated all 4 Orca Community Directory listing images (`assets/bot-fleet-cover.png`, `assets/bot-fleet-overview-dark.png`, `assets/bot-fleet-overview-light.png`, `assets/bot-fleet-features-dark.png` at `1600×1000`) and all 8 `docs/screenshots/*.png` README visuals from the live `v0.13.2` UI showcasing the restored Glass top deck light fields, explicit topbar theme icon, and R3 Detail Drawer using 100% synthetic fictional fleet data and zero dark surface blocks in light themes.

## [0.13.1] - 2026-12-31

### Changed

- **Task List R3 — Essential Minimalist 5-Entity Badges, Sticky Group Headers & Humanized Subtitles (PR #51)**: Refined the unified 3-track task catalog (`src/panel/unified-flow-stage.ts`, `src/panel/unified-flow-stage.css`, `src/panel/svg-icons.ts`, `src/panel/i18n.ts`, and all 11 locale packs) with **0 new permissions** (`needsReconsent: false`) and preserved `engines.orca: ">=1.4.259"` compatibility:
  - **5 Pure Single-Layer Wireframe Entity Badges**: Replaced generic status dots (`◉`/`○`) with 5 rounded `16×16` single-stroke wireframe badges (`worker`, `item`, `chat`, `event`, `schedule`) carrying semantic visual states (`running`, `waiting`, `error`, `needs_you`, `planned`, `armed`, `done_unread`, `done_read`, `done_failed`) across all 5 optical themes including Color-Safe AAA.
  - **5-Order Sticky Group Headers & Unified Group Heartbeat**: Grouped active and planned rows under sticky state headers in fixed priority order (`Error` → `Working` → `Waiting` → `Planned items` → `Automations & schedules`) with a single group-level heartbeat on `Working` and CNC-matched geometric status icons (`createFlowStatusGeoSvg`) matching the top flow spine.
  - **Branch & 11-Locale Humanized Automation Subtitles**: Standardized worker branch subtitles (`⎇ <branch>`, preserving raw refs in `title` hover tooltips) and humanized cron, webhook, and one-time automation schedules (`Hourly :MM`, `Daily HH:MM`, `One-time · ...`, `Webhook event`, etc.) across all 11 built-in Orca UI locales (`en`, `zh-CN`, `zh-TW`, `ja`, `ko`, `es`, `fr`, `pt`, `ru`, `tr`, `de`).
  - **Non-Color `Failed` Badge in `Done` & Expanded Regression Coverage**: Added an explicit non-color `Failed` pill with error-triangle geometry for failed deliveries in `Done` and added `src/task-list-r3-b1.test.ts`, expanding automated coverage from 330 to **343 unit and integration tests** across **31 test files** (`orca plugin test .`).
- **Refreshed Showcase & Documentation Screenshots for `v0.13.1`**: Regenerated all 4 Orca Community Directory listing images (`assets/bot-fleet-cover.png`, `assets/bot-fleet-overview-dark.png`, `assets/bot-fleet-overview-light.png`, `assets/bot-fleet-features-dark.png` at `1600×1000`) and all 8 `docs/screenshots/*.png` README visuals from the live `v0.13.1` R3 UI using 100% synthetic fictional fleet data and zero dark surface blocks in light themes.

## [0.13.0] - 2026-12-31

### Added

- **5→1 Unified Flow-Top / List-Bottom Single View (PR #48)**: Converged Bot Fleet into one cohesive Flow-Top / List-Bottom workspace (`src/panel/unified-flow-stage.ts`, `src/panel/unified-flow-stage.css`, `src/panel/squad-graph.ts`, `src/panel/app.ts`) with **0 new permissions** (`needsReconsent: false`) and preserved `engines.orca: ">=1.4.259"` compatibility:
  - **Top CNC Lifecycle Status Flow**: Row 1 traces `Planned → Working → Done | Standby` and Row 2 surfaces `Needs You`, `Waiting`, and `Error` detours enforcing **1 Bot = 1 Token** (`running_needs_you` docks in `Needs You` with an active running indicator), collapsing smoothly into a calm-day dimple row when exceptions are `0`. Clicking any station or Bot token serves as the sole visual filter with an optical downward detent.
  - **Draggable 38:62 CNC Chamfer Seam**: Resizable horizontal split (`20%–56%`, default `38%`) supporting pointer drag, keyboard arrows, double-click reset, and `storage:own` persistence via `fleet.getFlowSplitRatio` / `fleet.setFlowSplitRatio` (`fleet.flowSplitRatio.v1`).
  - **Full-Width 3-Track Swiss Task Catalog & Inline `Needs you` Replies**: Combines inline `NeedsYouReplyPanel` decision cards (with per-item optimistic `dispatched_waiting` locking and lit `Needs You → Working` return grooves), a 3-track `Task | Initiator | Holding · Jump` catalog preserving cross-bot parallel ball ownership, a collapsible `Done` section with built-in `Mark all read`, a `Standby` ready index sorted by 24h completions, and an ultra-clean 38px topbar carrying the cold-start-honest Whisper transition pill plus strictly 2 right controls (`Search` and `⋯` Theme switcher).
  - **5 Optical Themes, `<620px` Narrow Sidebar & 11-Locale Parity**: Full parity across `Follow Orca`, `Liquid Glass · Light` (zero dark surface blocks), `Liquid Glass · Dark`, `Terminal`, and `Color-Safe AAA` (pure `#000` canvas + distinct SVG `stroke-dasharray` grooves), responsive down to `340px` across all 11 built-in Orca UI languages.

### Fixed

- **Completed Deliveries Reliability — Zero Blank Rows, Cross-Chat Isolation & Multi-Turn Deduplication (PR #49)**: Hardened `src/completions.ts`, `src/worker.ts`, and `src/panel/unified-flow-stage.ts` so empty completion summaries fall back cleanly to localized `receiptFallbackSummary` (eliminating blank Done rows), `worktree_ps` and `handleAgentStatusChanged` snapshots strictly isolate per-`chatId` and worker origins to prevent cross-chat title misattribution, and repeated turns in the same `(botId, chatId)` merge cleanly without duplicate entries.
- **Unified Flow Concurrency & Multi-Item Edge Cases (PR #48)**: Caught up queued `seq` updates during in-flight `kanbanData`/`stateHistory` hydration, scoped urgent card dispatched states per `(botId, itemNumber)` so multi-item Bot tokens wait until all items are answered, and tracked all concurrently open flow cards in `NeedsYouReplyStore.isOpenAnywhere` for automatic stale-question refreshes.

### Removed

- **Retired Legacy Multi-View Stages & Obsolete UI**: Completed the PR 2 cleanup removing the retired multi-view surfaces (`office-stage.*`, `gantry-stage.*`, `kanban-stage.*`, `state-machine-stage.*`, `squad-stage.ts`, `collab-cluster.ts`, `layout.ts`), legacy Command Deck rendering, view-mode switcher, duplicate topbar alert chips, Organize Mode / AI Grouping modal, bottom Receipt Dock, seasonal festive micro-elements, obsolete multi-view screenshots, and 16 retired-view-only test files. Retained the harmless `fleet.setViewMode` compatibility stub, silent `fleet.groups.v1` retention, and all **330 unit and integration tests** across **30 test files** (`orca plugin test .`).

### Changed

- **Refreshed All Marketplace & Documentation Screenshots for Single View**: Replaced all 4 Orca Community Directory listing images (`assets/bot-fleet-cover.png`, `assets/bot-fleet-overview-dark.png`, `assets/bot-fleet-overview-light.png`, `assets/bot-fleet-features-dark.png` at `1600×1000`) and all 8 `docs/screenshots/*.png` README visuals with freshly rendered `v0.13.0` single-view captures using 100% synthetic fictional fleet data and zero personal or real workspace information, and updated `orca-plugin.json` metadata and `README.md`.

## [0.12.0] - 2026-12-30

### Added

- **Bottom Status Bar Capsule, Click Routing & Hidden-Period Power Guardrails (PR #43)**: Added `contributes.statusBarItems` (`fleet-status`) and `contributes.commands` (`bot-fleet.statusBarClick`) backed by `src/status-bar.ts` and `src/worker.ts` with **0 new capabilities** (`needsReconsent: false`). Renders a semantic priority capsule (P0–P8 ranking with coexisting micro-counts, all 11 built-in Orca locales, low-key always-on standby state, and paused-Bot state propagation). Clicking routes urgent states directly into the most urgent `Needs you` Bot conversation and idempotently opens/focuses the Bot Fleet panel when idle (never accidentally closing the right sidebar). Enforces a 3-layer hidden-period power architecture when no panel is open (0 periodic 25s polling, single-concurrency exponential backoff, and targeted refreshes only for changed Bots).
- **Kanban In-Place Upgrade — Real-Time Ball Ownership & Cross-Bot Direct Jump (v2) (PR #44)**: Upgraded the Swiss Catalog Index Kanban in place (`src/collab.ts`, `src/kanban-model.ts`, `src/orca-cli.ts`, `src/protocol.ts`, `src/panel/kanban-stage.ts`, `src/panel/kanban-stage.css`, `src/panel/app.ts`, and all 11 locales) with **0 new views, 0 new permissions, and 0 extra background polling**. Backend introduces strong-evidence originator attribution (`sourceChatId` / `sourceDispatchId` via `dispatchRefs` → unique non-Home `sourceChatId`, retiring legacy `targetChatId` and `peerBotName` string-guessing), preserves all concurrent parallel ball holders ranked by urgency, separates Home-chat and orphan edges into `unattributed`, and adds short-format `owner/repo#N` PR parsing. Frontend delivers the fixed 3-track Swiss catalog layout (`Task | Origin | Ball · Jump`), pinned L2 `Needs Attention` rows (without heavy left accent bars), sticky 3-column micro-header, quiet origin chips paired with live `↗` ball-holder jump pills and `+N ▾` overflow popovers wired to `onFocusPeerCollab` with auto-dismissing Toast feedback, a top `Cross-bot only` toggle, `<740px` narrow/medium `↳` two-line wrapping, a collapsed-by-default bottom `Unattributed Activity` drawer, and bidirectional (`Origin + Ball`) left Bot Radar filtering and counts across all 5 themes (zero dark blocks in light themes) and 11 locales.
- **Orca `1.4.327` (Host API `1.10`) Zero-Permission Alignment & Resilience Upgrades (PR #42)**: Aligned `src/orca-cli.ts`, `src/worker.ts`, `src/bot-chats.ts`, `src/collab.ts`, `src/panel/app.ts`, `src/panel/card-detail.ts`, and all 11 locales with Orca `1.4.327` while preserving `engines.orca: ">=1.4.259"` compatibility: single-hop `bot item show --after` using `question.eventId` with bounded pagination and Path B fail-closed fallback (eliminating silent degradation beyond 50 events), `worker-list --terminal-state active` payload reduction (95%+ smaller, preventing truncation), `api.minor >= 10` compatibility gate around `agents.list({ workspaceId })`, external bridged-tab `tab-closed` recognition in `bot chats close` (11 locales), `bot item list --limit 100` with future `snoozedUntil` downgraded to calm waiting, `worktree ps` `truncated` automatic follow-up fetch, and zero-extra-CLI `lastTurn` parsing paired with 60s single-flight `bot list` synchronization of `paused` and `chats.count`.
- **Expanded Automated Test Suite**: Added `src/cli-api-14327-sync.test.ts`, `src/status-bar.unit.test.ts`, `src/status-bar.b1.test.ts`, `src/kanban-ball-ownership.test.ts`, `src/kanban-ball-ownership-ui.test.ts`, and `src/kanban-ball-ownership-r2.test.ts`, expanding automated coverage from 391 to **464 unit and integration tests** across **41 test files** (459 Node tests across 40 files + 5 Bun tests in `src/grounded-command-deck-952.test.ts`), maintaining `engines.orca: ">=1.4.259"`, the same 4 capabilities, and zero new permissions or settings.

### Changed

- **Refreshed Sanitized `v0.12.0` Kanban v2 Showcase Screenshots**: Updated `docs/screenshots/kanban-view.png` (Liquid Glass Dark) and added `docs/screenshots/kanban-view-light.png` (Daylight Light with `+N ▾` popover and expanded `Unattributed Activity`) from the live `v0.12.0` Kanban v2 UI using 100% synthetic fictional fleet data and zero personal, repository, or real Bot information.

## [0.11.0] - 2026-12-28

### Added

- **Inline `Needs you` Decision & Reply Across All 4 Views & Detail Drawer (PR #39, #40)**: Added on-demand `fleet.itemDetail` (with versioned cache invalidation) and safe `fleet.replyNeedsYou` backend RPCs (`src/needs-you-reply.ts`) paired with a shared `NeedsYouReplyStore` and `NeedsYouReplyPanel` (`src/panel/needs-you-reply.ts`, `src/panel/needs-you-reply.css`) wired across every surface—Command Deck (flat zero-nesting inline card expansion), 2.5D Office (inline Bell Popover that morphs into a cyan Paper-Plane Dispatched Badge), 3D Launchpad Gantry (unobstructed bottom `T-HOLD` clearance console transitioning `T-HOLD → RESUMING`), V1 Swiss Catalog Index Kanban (top Urgent inline expansion), and the Detail Drawer `Tasks` tab—supporting single/multi-select, multi-question progress, custom override, optional attached notes, free-text replies, 2-step attachment confirmation, single-open gating, cross-view sync, and honest dispatched receipts with **0 new permissions**.
- **V1 Swiss Catalog Index Bot Task Kanban — 4th Live View (PR #35, #36, #38)**: Added backend `fleet.kanbanData` and `fleet.botDoneHistory` RPCs, automations cache, and deduplication model (`src/kanban-model.ts`), paired with the V1 Swiss Catalog Index Kanban UI (`src/panel/kanban-stage.ts`, `src/panel/kanban-stage.css`) featuring a left 20-bot Status Radar, Segmented Control (`All | Active | Planned | Done`), top Urgent attention band, live task filter, 3-stage Collapsible Done (`Today / Yesterday / Earlier`), and complete 5-theme and 11-locale parity.
- **2.5D Office View & Persistent Stage Host (PR #33)**: Added a persistent `stageHost`, `viewMode` preference persistence in `storage:own`, and an interactive 2.5D Office View (`src/panel/office-stage.ts`, `src/panel/office-stage.css`) rendering grouped Bot rooms, active desks, cross-room guest-visit badges, blinking `Needs you` bell placards, hover resonance, and WCAG 2.2 AA/AAA contrast across all 5 themes.
- **Photorealistic 3D Rocket Launchpad Gantry View (PR #34)**: Added an interactive 3D Launchpad Gantry view (`src/panel/gantry-stage.ts`, `src/panel/gantry-stage.css`) featuring 3D concrete plinth pedestals, bright concrete launch apron, flame trench, 4-column truss tower with drag-to-orbit 3D yaw rotation, rocket stage telemetry (`S1`/`S2`), umbilical arm ignition/liftoff choreography, and strict zero-idle-rAF power guardrails.
- **Expanded Automated Test Suite**: Added `src/collab-worker-subcard.test.ts`, `src/office-view.acceptance.test.ts`, `src/gantry-view.acceptance.test.ts`, `src/gantry-tower-projection.test.ts`, `src/kanban-backend.test.ts`, `src/kanban-view.acceptance.test.ts`, `src/kanban-v1-regression.test.ts`, `src/needs-you-reply-b1.test.ts`, `src/needs-you-reply.unit.test.ts`, and `src/needs-you-reply-ui-b1.test.ts`, expanding automated coverage from 247 to **391 unit and integration tests** across **35 test files** (maintaining `engines.orca: ">=1.4.259"`, the same 4 capabilities, and zero new permissions or settings).

### Changed

- **Refreshed 15 Sanitized `v0.11.0` Showcase Screenshots**: Regenerated all showcase screenshots across `assets/` (4 `1600×1000` Community Directory views covering Command Deck, V1 Swiss Catalog Index Kanban, 2.5D Office, and Daylight 3D Launchpad Gantry) and `docs/screenshots/` (11 README views covering all 4 wide views, 4 compact sidebar themes, Magnetic Collab Spotlight, Organize Mode AI Grouping Assistant, and Detail Drawer inline `Needs you` reply) from the live `v0.11.0` UI on a neutral weekday clock using 100% synthetic fictional fleet data and zero personal information.

### Fixed

- **Unified 4-Column 3D Launch Tower Prism Projection & Anchor Bindings (PR #37)**: Unified 3D prism projection geometry and anchor bindings in `src/panel/gantry-stage.ts` so all 4 truss tower columns, diagonal cross-bracing, concrete plinth pedestals, umbilical arms, and spotlights remain geometrically locked across arbitrary 3D yaw angles.
- **Collab-Derived Worker Subcard Docking (PR #32)**: Docked collaboration-derived workers directly inside their parent Bot's magnetic subcard instead of rendering orphan worker rows.
- **Inline Reply & Kanban Resilience Hardening (PR #38, #39, #40)**: Guarded `pendingReply` pruning with `cliStartedAt`, versioned `itemDetail` cache invalidation, preserved Kanban strip/header DOM nodes and keyboard guards, handled empty history banners and narrow overlay cleanup, and synchronized visibility and uncertain reply states across all views and the Detail Drawer.

## [0.10.0] - 2026-12-25

### Added

- **Task-First Single-Page Command Panel**: Replaced the legacy `YOU` org-tree bus, hanging leaf chips, Solar System Squad stage, and 3D flip card with a clean single-page command deck—single-column in narrow sidebars and balanced 2-column masonry at `>= 560px`—featuring front-card 2-line pending decision questions, direct single-click jumps into Main Chat, a `[❐]` flat Detail Drawer (`Tasks | Chats`), auto-hiding Receipt Dock when unread count drops to zero (with per-item read sync), and domain-neutral default grouping.
- **Frameless Magnetic Nested Collab Clusters & Bidirectional Spotlight (`src/panel/collab-cluster.ts`)**: Dedicated single-lead helpers now dock magnetically beneath their Lead card on an L-elbow rail without extra wrapper boxes; multi-lead shared helpers render as dashed coupling port pills with bidirectional hover spotlight, sibling port illumination, layer-by-layer depth overflow peeling, and off-screen viewport edge beacons.
- **Organize Mode Zero-Permission AI Grouping Assistant**: Added an inline `AI` assistant inside Organize Mode (zero new permissions, zero settings, zero direct network calls): copy a minimal-disclosure sanitized prompt (with clipboard fallback), paste any external LLM reply for fault-tolerant JSON extraction and live group preview (with `Keep locked` preservation and 12-group cap protection), and apply atomically with a one-click Undo toast and 0-Bot-loss guarantee.
- **Local-Timezone Seasonal Accents**: Added subtle Christmas micro-elements that activate automatically on December 24–25 in the user's local system timezone and unload cleanly at December 26 `00:00` local time with zero menu entries, zero settings, and zero idle background power draw.
- **Expanded Automated Test Suite**: Added `src/task-first-command-deck-981.test.ts`, `src/icon-language-spotlight-983.test.ts`, `src/magnetic-collab-cluster-985.test.ts`, `src/christmas-festive-987.test.ts`, `src/worker-and-chat-focus-991.test.ts`, `src/ai-group-suggestion-993.test.ts`, and `src/avatar-scale-994.test.ts`, expanding automated coverage from 204 to **247 unit and integration tests** across **25 suites** (maintaining `engines.orca: ">=1.4.259"`, the same 4 capabilities, and zero new permissions or settings).

### Changed

- **Icon-as-Language Telemetry & Plan A Avatar Scale-Up**: Stripped noisy standby role blurbs and redundant text unit labels in favor of high-signal monochrome icon chips, and enlarged Bot avatars across every slot (`46px` active primary cards, `34px` magnetic collab subcards and Standby tiles, `50px` Detail Drawer) with global `object-fit: cover` scaling and concentric inner-radius clipping to eliminate corner leaks on square photos.
- **Refreshed 12 Sanitized `v0.10.0` Showcase Screenshots**: Regenerated all showcase screenshots across `assets/` (4 Community Directory graphics) and `docs/screenshots/` (8 README views including Magnetic Collab Spotlight, Organize Mode AI Grouping Assistant, and Flat Detail Drawer) from the live `v0.10.0` UI on a weekday clock (`2026-11-15`, 100% synthetic demo data, built-in Orca vector mascots, zero personal information), and removed obsolete `card-flip-back.png`, `squad-stage.png`, and `tasks-popover-2line.png`.

### Fixed

- **Sticky Zero-Jump Deck Layout & Anti-Resurrection Guards**: Added `StickyDeckLayoutState` (sticky urgency bands, first-seen ordering, and 2-column slot pinning) plus sticky subcard/worker ordering to stop card jumping during live refreshes, and restricted magnetic clustering of settled `recent` collab edges to the helper's `<= 30s` `just_finished` window while the lead is live so idle or unrelated helpers never resurrect on new turns.
- **Main-Branch Historical PR Leak Prevention**: Hardened `extractPrLinkFromWorktree` and worker patch merging so historical `linkedItems` or merged/closed PRs on `main`/`master` worktrees never attach unless explicitly referenced by the active task or session origin.
- **Worker & Chat Jump Routing Hardening**: Fixed path-selector disambiguation with `path:` fallback in `activateWorktreeLocal`, hardened Worker/Chat focus routing, guarded Organize Mode click bubbling, More-menu keyboard focus rings, `/` shortcut suppression inside the AI modal, and async Detail Drawer close races.

## [0.9.1] - 2026-12-25

### Fixed

- **Windows `bun-aot` Runtime `orca.exe` & Mascot `resources` Root Resolution**: Added `resolveWin32OrcaResourcesDir` in `src/orca-cli.ts` and shared it with `src/avatars.ts` so plugins running under Windows `resources\runtime\bun-aot\orca-runtime.exe` resolve back to the `resources` root instead of constructing a nonexistent nested path that caused `ENOENT` failures in `resolveOrcaExecutable` and portable built-in mascot avatar loading.
- **`ORCA_CLI_COMMAND` Default Precedence & Cross-Platform `ENOENT` Fallback**: Honored `ORCA_CLI_COMMAND` by default (after `ORCA_BIN`) in `resolveOrcaExecutable` and added existence-checked multi-candidate `ENOENT` fallback resolution across platforms (`getOrcaExecutableFallbackCandidates`, while excluding Linux `/usr/bin/orca` and `/bin/orca`).
- **Expanded Automated Regression Coverage**: Added Windows `bun-aot` runtime and cross-platform `ENOENT` fallback tests across `src/orca-cli.test.ts` and `src/avatars.test.ts`, expanding automated coverage from 199 to **204 unit and integration tests** across **18 suites** (maintaining `engines.orca: ">=1.4.259"` and the same 4 capabilities, with zero new permissions).

## [0.9.0] - 2026-12-24

### Added

- **Grounded 3-Zone Flex Command Deck & Collapsible Waist Standby Shelf**: Re-architected the Overview viewport into a grounded three-zone flex layout—active topology stage on top, a collapsible grouped Standby Shelf in the waist with one-click window/tab launch triggers, and a permanently bottom-anchored Receipt Dock across every view state (eliminating empty lower-viewport dead space).
- **Explicit Topbar `Needs you` Filter & One-Click Bell Jump**: Added an explicit topbar `Needs you` filter pill to isolate Bots awaiting owner decisions immediately, paired with one-click bell jumps directly to pending decision items.
- **Expanded Automated Regression Coverage**: Added `src/grounded-command-deck-952.test.ts` and updated 11-locale copy across all built-in Orca UI languages, expanding automated coverage from 194 to **199 unit and integration tests** across **18 suites** (maintaining `engines.orca: ">=1.4.259"` and the same 4 capabilities, with zero new permissions).

### Changed

- **Low-Noise 1–2 Track Collaboration Corridor & Non-Crossing Remaining Active Queue**: Consolidated Overview under-card collaboration arcs into a calm 1–2 track persistent collaboration corridor paired with a clean non-crossing remaining active queue so dense fleets stay readable without overlapping wires.
- **Slimmer Vertically-Centered 3D Detail Card (`<= 560px`)**: Tightened and vertically centered the 3D flipped detail back card up to `560px`, integrated task status counters directly into the segmented tab bar, and anchored completed history sections cleanly to the bottom of the card.
- **Uncapped Solar System Squad Stage**: Removed the `336px` vertical height cap on the Solar System Squad stage so the orbital workspace fills the panel naturally and the active collaboration summary strip sits cleanly anchored at the bottom.
- **Refreshed 12 Sanitized Showcase Screenshots**: Regenerated all 12 fully sanitized showcase screenshots across `assets/` and `docs/screenshots/` from the live `v0.9.0` UI (100% synthetic demo data, zero personal information).

## [0.8.0] - 2026-12-24

### Added

- **Organize-Mode Standby Card Click-to-Reassign & Lock Badge (WCAG 2.5.7)**: Enabled clicking standby Bot cards in Organize Mode to open the group reassignment context menu without requiring drag-and-drop, paired with an inline lock/unlock badge and hidden quick-chat triggers to prevent accidental navigation.
- **Undoable Receipt-Tray Clear**: Added an undo action after clearing the upward Away-Completion Receipt Tray so accidentally dismissed completion receipts can be restored in one click across all 11 built-in Orca UI locales.
- **Short-Viewport `30px` Compact Command Bar**: Compressed the `YOU` hub command bar to `30px` on short viewports to reclaim vertical topology breathing room (`>= 28px` freed) without sacrificing legibility or hit targets.
- **Expanded Automated Regression Coverage**: Added `src/uiux-polish-946.test.ts`, expanding automated coverage from 189 to **194 unit and integration tests** across **17 suites** (maintaining `engines.orca: ">=1.4.259"` and the same 4 capabilities, with zero new permissions).

### Changed

- **3D Detail Card Live Refresh — Focus Preservation, Selection Guard & Viewport/Chats Sync**: Preserved keyboard focus (including the role toggle button) across incoming `fleet.patch` updates, deferred DOM replacement while text is actively selected (clearing stale deferred refreshes cleanly), and synchronized viewport and `Chats` tab refreshes seamlessly.
- **3D Detail Task Page Information Hierarchy**: Reordered the 3D card Stat Strip to lead with `Needs you` (`Needs you | Working | Waiting/Planned`), hid the Stat Strip when all counters are zero on empty standby Bots, collapsed role descriptions to a single-line toggle when `>= 3` active tasks are present, and added a zero-blur `14px` bottom scroll fade indicator.
- **5-Theme Optical Consistency & Micro-Interaction Refinements**: Tuned light-theme `Needs you` bell contrast to `#c2410c` (`>= 4.5:1`), preserved solid 6-state semantic surfaces under `prefers-reduced-transparency`, applied crisp `3px` corners in the `Terminal` theme, prevented multi-track collaboration arc hit areas from stealing focus on adjacent targets, and merged compact off-page relay pills cleanly.
- **Korean `keep-all` Typography & 11-Locale Narrow-Column Overflow Protection**: Applied `word-break: keep-all` for Korean (`:lang(ko)`), reinforced narrow-column text clamping and overflow guards across all 11 built-in Orca UI languages, and tightened keyboard focus loops and `24px` spotlight capsule targets.
- **Refreshed 12 Sanitized Showcase Screenshots**: Regenerated all 12 sanitized showcase screenshots across `assets/` (`bot-fleet-cover.png`, `bot-fleet-overview-dark.png`, `bot-fleet-features-dark.png`, `bot-fleet-overview-light.png`) and `docs/screenshots/` (8 views) from the live `v0.8.0` UI, updating `orca-plugin.json` light-theme screenshot metadata to match.

## [0.7.1] - 2026-12-24

### Fixed

- **Orca CLI `1.4.321` Structured Error & `chatId` Parsing for `bot chats close`**: Updated `detectBotChatsCloseSupport` and `closeBotChatsLocal` in `src/orca-cli.ts` to unwrap structured CLI error objects (`{ code, message }`) and parse `chatId` (alongside `id` / `chat_id`) from close result entries, resolving runtime `canCloseChats` misdetection as `false` (which hid chat close buttons) and preventing closed/refused chat results from being dropped.
- **Expanded Automated Regression Coverage**: Added `src/orca-cli.test.ts`, expanding automated coverage from 183 to **189 unit and integration tests** across **16 suites** (with zero new permissions; `engines.orca: ">=1.4.259"` and the same 4 capabilities).

## [0.7.0] - 2026-12-24

### Added

- **Single-Chat Close & One-Click Batch Idle Cleanup (`orca bot chats close`)**: Integrated `orca bot chats close` into the 3D flip card `Chats` tab to support closing individual idle side chats and one-click batch cleanup of up to the oldest 100 purely idle chat windows on demand (`--environment local`), with **zero new permissions** (`engines.orca: ">=1.4.259"`, same 4 capabilities) and graceful backward compatibility on older Orca builds.
- **Strict Protection Guardrails & 4 Plain-Language Protection Reasons**: Batch cleanup strictly excludes unread chats, Home chats, and active/running chats, explaining protected windows with 4 plain-language reason categories localized across all 11 built-in Orca UI languages.
- **Zero-Blur Bottom Feedback Bar & Lightweight Undo**: Added a bottom feedback bar (zero `backdrop-filter`) with a lightweight undo/reopen button after closing single or batched idle windows, keeping closed-history caches and async refresh state consistent.
- **Expanded Automated Test Suite**: Expanded automated coverage from 162 to **183 unit and integration tests** across **15 suites** (adding `src/bot-chats-close.acceptance.test.ts` and expanding `src/bot-chats.unit.test.ts`).

### Fixed

- **Global Toast Layer Elevation Above 3D Flip Card**: Elevated global Toast z-index above the 3D flipped detail card so close/undo/fallback notifications are never occluded while inspecting a Bot card.
- **5-Theme Contrast & WCAG 2.2 AA/AAA Refinements**: Tuned chat close controls, feedback bar, and status badge contrast across all 5 built-in themes (`Follow Orca`, `Liquid Glass · Light`, `Liquid Glass · Dark`, `Terminal`, `Color-Safe AAA`) to meet WCAG 2.2 AA/AAA targets.

## [0.6.0] - 2026-12-23

### Added

- **3D Flip Card Dual Segmented Tabs (`Tasks | Chats N`)**: Added a dual segmented `Tasks | Chats N` tab bar on the 3D flipped Bot detail back card so users can inspect and jump directly to each Bot's independent Orca Chat windows (Home + Side Chats) on demand via parallel `fleet.botChats` and `fleet.focusBotChat` RPCs (zero background polling, zero new permissions or settings, zero `backdrop-filter`).
- **Standby Auto-Land, 6-Tier Sorting & Conditional Quick Filter**: Idle Bots with zero active tasks default directly to the `Chats` tab; chat entries are ranked by 6-tier priority with a conditional quick filter (`>= 12` chats) and `6 + 15` pagination.
- **Auto-Flip Back, Collapsed Closed History & Fallback Handling**: Automatically flips the detail card back after jumping to a chat, collapses closed chat history behind an expandable section with direct reopen (`↺`) and an inline reopen notice, and automatically falls back to Bot Home with a Toast notice if opening a chat fails.
- **11-Locale Support & Expanded Automated Test Suite**: Localized all new chat tab, filter, reopen, and fallback strings across all 11 built-in Orca UI languages, expanding automated coverage from 140 to **162 unit and integration tests** across **14 suites** (`src/bot-chats.acceptance.test.ts` and `src/bot-chats.unit.test.ts`).

### Fixed

- **Active-Chat Direct Jump ID Mismatch**: Extracted the Orca Chat UUID from `ev.paneKey` instead of the raw underlying CLI `ev.sessionId`, fixing direct-jump targeting for active Bot chats.

## [0.5.0] - 2026-12-23

### Added

- **Architectural Shared-Trunk Rounded Bus Connector System (Plan A)**: Redesigned Overview topology connectors into an architectural shared-trunk rounded bus with clean `1.5px` leaf stems for clear structural hierarchy from `YOU` through groups to active Bots and leaf chips.
- **Whole-Chain Hover Path Highlighting**: Hovering a node highlights its entire connected topology chain while preserving active SVG transition and animation phase without flicker or resets.
- **Expanded Automated Visual Craft Coverage**: Expanded the test suite from 135 to **140 unit and integration tests** across **12 suites** (adding `src/topology-bus-craft.test.ts` and updating `src/liquid-glass.test.ts`).

### Changed

- **Zero-Burr 2px Breathing Micro-Gap & Inset Top Light-Bar**: Removed protruding optical bus lugs and connector solder dots in favor of a crisp `2px` breathing clearance and an inset top-edge light band.
- **Sans-Serif `tabular-nums` Status Typography**: Switched card and bus status counters to crisp sans-serif `tabular-nums` numerals for aligned, high-legibility telemetry across all themes.
- **Light-Mode Liquid Glass Cool-Mist Denoising & Pure-White Refraction Edge**: Refined `glass-light` surface layering with cool-mist denoising and a pure-white directional refraction rim for stronger clarity and edge definition.
- **Balanced Group Card Center of Gravity**: Rebalanced internal padding, header alignment, and micro-rail proportions on Tier 2 group cards for calm visual weight across narrow and wide viewports.
- **Full-Bleed Feathered Portraits & Solid Circular State Seals**: Upgraded Bot character portraits to full-bleed soft-feathered framing paired with crisp solid circular state seals.
- **Airy Subordinate Leaf Layer (Duplicate Gear Removed)**: Lightened Tier 4 worker/`Needs you` leaf chips into a clean subordinate visual layer and removed the redundant duplicate spinning gear indicator.

## [0.4.2] - 2026-12-23

### Fixed

- **15-Second Handoff Stillness Debounce Window**: Separated the 15-second handoff stillness grace window and protected steady-state untimestamped handoffs across the send-to-wake gap so active cross-bot handoff edges do not flap prematurely.
- **Snake-Case Timestamp Parsing & Bounded FIFO Anti-Resurrection Settlement**: Added snake-case timestamp parsing and a bounded FIFO settled-thread table so reusing a Bot Home Chat never resurrects previously settled collaborations.
- **Single Authoritative Expiry Timer**: Replaced coarse periodic tail sweeps with a single authoritative expiry timer, eliminating 0–25s tail latency on collaboration expiration.
- **Expanded Automated Regression Coverage**: Expanded the test suite from 126 to **135 unit and integration tests** across **11 suites** (`src/collab.test.ts` and `src/overview-collab-arcs.test.ts`).

## [0.4.1] - 2026-12-23

### Fixed

- **Same-Conversation Pending Edge Settlement**: Settled older unanswered peer questions when a newer answered exchange arrives in the same conversation, while preserving the newest `recent.updatedAt` timestamp across out-of-order replies in `upsertEdge`.
- **Child-Worker Active Detection & Replyless Exit Convergence**: Recognized active dispatched child workers via runtime `parentPaneKey` and converged collaboration edges cleanly when a child worker terminates without sending a reply.
- **Solar System 30-Minute Satellite Auto-Expiry**: Automatically retired completed cool-gray recent satellites in the Solar System Squad stage after 30 minutes.
- **Shared-Worktree Worker Attribution**: Prioritized runtime `parentPaneKey` over shared-worktree path matching so workers running in shared worktrees are accurately attributed to their parent Bot.
- **Expanded Automated Regression Coverage**: Expanded the test suite from 116 to **126 unit and integration tests** across **11 suites** (`src/collab.test.ts`, `src/overview-collab-arcs.test.ts`, and `src/squad-stage.test.ts`).

## [0.4.0] - 2026-12-22

### Added

- **Overview Tier 3 Under-Card Collaboration Arc Rail**: Added a persistent Scheme A bottom-edge dashed collaboration arc rail beneath Tier 3 Bot cards in Overview, complete with hover Spotlight highlighting, off-page cross-page relay tags (with rightmost overflow collision protection), direct collab-thread jumps, and a Topbar recent cool-gray indicator dot.
- **v2 Apple Liquid Glass Dual Mode (`glass-light` / `glass-dark`) & Unified 5-Theme Menu**: Upgraded Liquid Glass to true optical Apple Liquid Glass in both Light and Dark modes, paired with a unified 5-item flat theme menu (`Follow Orca`, `Liquid Glass · Light`, `Liquid Glass · Dark`, `Terminal`, `Color-Safe AAA`), `<= 3` Chromium refract guards, and `prefers-reduced-transparency` / `prefers-reduced-motion` accessibility degradation.
- **11-Locale Coverage & Expanded Automated Test Suite**: Added localized strings for the collaboration arc rail and dual-mode Liquid Glass theme labels across all 11 built-in Orca UI languages, and expanded the test suite to **116 unit and integration tests** across **11 suites** (`src/overview-collab-arcs.test.ts` and `src/liquid-glass.test.ts`).

### Changed

- **Seamless Legacy Theme Migration**: Automatically migrates previously saved `glass` preferences in `storage:own` (`fleet.theme.v1`) to `glass-dark` without resetting user settings.

### Fixed

- **Cross-Bot Collaboration Data Loss & Stale Resurrection**: Raised orchestration inbox fetch limits from `40` to `150` with a message age cap to prevent stale thread resurrection, and added worker direct-connection owner reverse lookup so active cross-bot handoffs are reliably surfaced.

## [0.3.0] - 2026-12-22

### Added

- **Away-Completion Review — Bottom Receipt Dock & Upward Claim Tray**: Added a Scheme A bottom settled receipt capsule dock with an upward-floating claim popover tray so users returning after leaving Orca can review finished Bot work at a glance without cluttering active topology cards.
- **24h Unread / 2h Read Cool-Gray Retention & Same-Bot `+k` Collapsing**: Persisted recent completion receipts in `storage:own` (`fleet.recentCompletions.v1`) with a 24-hour unread TTL, 2-hour read cool-gray retention trace, same-Bot `+k` pill collapsing, and seamless all-standby canvas fusion when no Bots are active.
- **Orca Native Unread Sync (Anti-Cross-Bot Noise)**: Synchronized receipt read/unread states with Orca native Bot chat read markers while strictly isolating per-Bot signals to prevent cross-bot unread noise.
- **3D Detail Back Card, Group Drill-Down, 4-Theme & 11-Locale Support**: Integrated recent completion receipts into the 3D flipped Bot detail back card and Group Drill-Down view, with full token coverage across all 4 themes (`Follow Orca`, `Liquid Glass`, `Terminal`, `Color-Safe AAA`) and localized copy across all 11 built-in Orca UI languages.
- **Expanded Automated Test Suite**: Expanded test coverage to 103 unit and integration tests across 9 suites (`src/completions.test.ts` covering receipt lifecycle, TTL, native unread sync, collapsing, and UI guardrails).

## [0.2.4] - 2026-12-21

### Changed

- **Top-Pinned `Needs you` Priority & Narrow-Sidebar Density**: Pinned `Needs you` to the first section of the 3D detail back card (`needs_you → working → waiting → collab → planned`) and prioritized `Needs you` leaf chips whenever `needsYouCount > 0` (including composite `running_needs_you` bots) so pending decisions are never hidden behind `+N`. Adjusted active row capacity to `3` cards below `380px` (`2` cards below `300px`) for crisp narrow-sidebar legibility, and clamped `.bf-pr-chip` with `min-width: 0; max-width: 100%; overflow: hidden; text-overflow: ellipsis`.
- **Per-Locale CJK Typography & Copyable Details**: Synced `document.documentElement.lang` on startup and locale switches, replaced hardcoded Traditional Chinese font stacks with `:lang(zh-TW|zh-HK)`, `:lang(zh-CN)`, `:lang(ja)`, and `:lang(ko)` sans-serif and Terminal monospace CJK fallbacks, added `line-break: strict` and `line-height: 1.5` to multi-line text regions, and enabled `user-select: text` on detail/stack text with `window.getSelection()` click guards so copying branch names or task titles never triggers unintended card flips or closes.
- **Scheme A WCAG 2.2 AA / CVD AAA Contrast & Reduced Ambient Motion**: Aligned Follow Orca Light text tokens to Scheme A (`≥ 4.5:1` WCAG AA across all 6 states), closed two Color-Safe AAA contrast gaps (`--bf-danger-fg: #ff9a85` at `8.74:1`, `.bf-micro-dot--idle: #9fb0c7` at `8.57:1`), raised `.bf-detail-retry-btn` to `min-height: 24px` (WCAG 2.5.8), replaced hardcoded `#ffffff` and CVD swatch colors with shared tokens, converged purely decorative infinite loops (orbital rings, sparkle breath, scan bar, hourglass arc, accent bars, bells) to 1–2 entrance plays or hover/focus triggers, tightened 3D card flip duration from `460ms` to `280ms`, and raised `.bf-quick-chat-btn` default opacity to `0.55`.
- **Monochrome SVG Menus, Narrow Squad Mode & Traditional Chinese Copy**: Replaced mixed system emojis (`🔓`, `✏️`, `🗑`, `🔒`) across all 11 locales with `currentColor` monochrome SVGs, removed redundant `border-left: 3px` bars from `.bf-stack-row` and `.bf-detail-lead-row`, added dynamic `orbitRadius`-based satellite label clamping plus an Orbit/List toggle on narrow sidebars (`≤ 360px`), and unified `zh-TW` copy around「待拍板」and full-width ellipsis `…`.

### Fixed

- **ARIA 1.2 Accessibility & Keyboard Navigation**: Removed `role="application"` in favor of semantic `<main>`, refactored cards into sibling stretched `<button class="bf-card-hit">` triggers with zero nested interactive controls and `e.target === hitBtn` `keydown` guards, added popover focus-in with `ArrowUp`/`ArrowDown`/`Escape` selector-based focus restoration across `replaceChildren()` re-renders, added `ArrowLeft`/`ArrowRight` tablist switching on Squad/Mode bars, added `data-bot-id` / Ghost Slot support for the compact Squad Lead button, and mounted a persistent visually hidden `aria-live="polite"` status announcer.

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
