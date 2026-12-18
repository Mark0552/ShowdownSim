# MLB Showdown — Project State

This document describes the exact current state of the application for Claude Code context.

## Working with Mark

Mark is a senior developer building a complete digital recreation of the MLB Showdown 2004-2005 trading card game. Deep knowledge of the game rules, strong UX opinions, prefers concise responses and practical implementations.

**Workflow rules — do not violate:**
- **Do NOT auto-push.** Present proposed changes and wait for explicit approval. Past incidents involved untested or misunderstood code being pushed.
- **Understand each requirement before implementing.** When given a list of requirements, confirm understanding of each before writing code; ask clarifying questions if unsure.
- **Never show a dead-end UI with only a skip option.** If the only available action is "skip", auto-skip to the next phase — every phase entry should check whether there are meaningful options before rendering UI.
- **Check the data, don't make up numbers.** Card costs / onBase distributions / chart densities are all in `simulation/hitters.json` + `simulation/pitchers.json`. When discussing strategy or balance, query the actual data rather than guessing.

## Architecture Overview

The project has four main parts:

1. **`simulation/`** — Node.js Monte Carlo simulator (standalone, no UI framework)
2. **`game/`** — React/TypeScript web app (team builder + multiplayer game)
3. **`server/`** — Node game server (Express + `ws`). Holds the authoritative game and draft engines; deployed on Railway.
4. **`tools/`** — Puppeteer scrapers for card data and images. They load Puppeteer from `simulation/node_modules` (run `npm install` in `simulation/` first). The card-data and strategy scrapers write `*_scraped.json` intermediates, not the live JSON.

## Simulation (`simulation/`)

- `sim.js` — Main simulator. Runs every hitter (753) vs every pitcher (443) for N at-bats.
  Runs TWICE per execution: once with icons ON, once with icons OFF, both on the same seed (so they draw the same dice), and reports the seed it used.
  Outputs an HTML report with a top-level "With Icons / Without Icons" toggle. Runs from any working directory; `node sim.js --help` lists the CLI options (`--seed` among them).
  It does not model IP, fatigue or the CY icon, and gives the RP icon one inning in nine.
- `config.js` — Default config. `SEED: null` (random), 500 ABs per matchup.
- `test.js` — 55 tests (`node test.js` or `npm test`): parseRange, rollInRange, chart outcomes, hitter icons and icon limits, at-bat simulation against real cards, seeds, percentiles and role grouping, CLI parsing, data validation and loading.
- `hitters.json` — 753 hitter cards. Each has: #, Ed, Name, Team, Points, Yr., onBase, Speed, Position, H, Icons, chart fields (SO/GB/FB/W/S/SPlus/DB/TR/HR), expansion, imagePath.
- `pitchers.json` — 443 pitcher cards. Each has: #, Ed, Name, Team, Points, Yr., Control, IP, Position, H, Icons, chart fields (PU/SO/GB/FB/W/S/DB/HR), expansion, imagePath.
- `strategy_cards.json` — 175 strategy cards with #, Name, Type (Off/Def/Util), Yr., WhenPlayed, Description, expansion, imagePath.
- These JSON files are the single source of card data. The deploy and `npm run setup` copy them into `game/public/` (those copies are gitignored); `server/data/hitters.json` + `pitchers.json` must be byte-identical copies (CI and `server/test/draft-data.test.js` enforce it). Edit `simulation/` and copy over.
- `game/src/sim/` is the in-browser port behind the Simulation page (`simEngine.ts` run in `simWorker.ts`; `simStats.ts` holds the report tabs, columns and grouping shared by the page and its HTML export). `game/src/pricing/pricingRegression.ts` backs the Pricing page.

### Data sources
- Player card stats scraped from showdowncards.com via `tools/scrape_card_data.js`
- Card images downloaded from TCDB (tcdb.com) via `tools/scrape_images.js`
- Strategy card data from showdowncards.com via `tools/scrape_strategy_cards.js`

## Game (`game/`)

React 19 + TypeScript + Vite SPA. No react-router — `App.tsx` holds a `useState<Page>` and mirrors it in the URL hash (`#lobby`, `#game/<id>`, `#draft/<id>`, ...), so reload and Back/Forward restore the page. The team builder is never restored from a hash.

Running locally: `cd game && npm install && npm run setup && npm run dev` (Vite opens `localhost:5173/ShowdownSim/`). `npm run setup` (`scripts/setup-cards.cjs`) links `cards/` into `game/public/` and copies the card JSON there; the app fetches its card data from `game/public/`, so a fresh checkout has none until it runs. Re-run it after editing `simulation/*.json`. By default the dev client talks to the **production** game server and database. For a local server: `cd server && npm install && npm start` (port 3001; without `SUPABASE_SERVICE_KEY` nothing is saved and draft mode is unavailable), and set `VITE_WS_URL=ws://localhost:3001` in `game/.env.local`.

Client env (all optional, production defaults; put local overrides in `game/.env.local`): `VITE_WS_URL` (e.g. `ws://localhost:3001`), `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`.

### Backend: Supabase
- **URL:** `https://jdvgjiklswargnqrqiet.supabase.co`
- **Plan:** free. A free project is paused after a week of low activity (Supabase's guide: "a few user requests to the database each day") and has to be restored by hand from the dashboard; in December 2026 the first restore failed (`Restore_Failed`) and a later retry worked. The game server's keep-alive (`SUPABASE_KEEPALIVE_MS`, below) reads one row at start-up and then every hour, so the project never sits idle; `/health/db` answers 503 when it is not working, for an outside uptime monitor. The free plan has no daily backups: take one with `supabase db dump` (it needs Docker; use the Session pooler connection string if the direct `db.<ref>.supabase.co` host fails) before running a migration.
- **Auth:** Real email + username + password. Email confirmation required (6-digit OTP code, not magic link). Custom SMTP via Gmail App Password. Users can sign in with email **or** username. See "Auth Model" below.
- **Tables:**
  - `lineups` — id, user_id, name, data (JSONB), created_at, updated_at. RLS: users see only their own.
  - `games` — id, status, mode, home/away user IDs and usernames, lineup IDs/names, ready flags, ready-next flags, state (JSONB), password, winner, series_id, game_number. RLS: anyone can see waiting games, participants see their games, anyone can join a waiting game.
  - `series` — id, mode, home/away user IDs and usernames, best_of, home_wins/away_wins, lineup IDs/names, status, winner, starter_offset, reliever_history (JSONB). `home_*` is the series creator and `away_*` the opponent for the whole series: `home_wins` / `away_wins` count the creator's / opponent's wins, not the home side of any one game (GamePage maps them for display).
  - `game_player_stats` — per-card per-game batting + pitching stats, used for the StatsPage. Unique on (game_id, user_id, card_id).
- `games.status` values: `waiting` → `lineup_select` (lineup mode) OR `drafting` → `setting_lineup` (draft mode) → `in_progress` → `finished`.
- `games.mode` / `series.mode` values: `'lineup'` (existing flow, players pick saved lineups) or `'draft'` (snake-draft flow added April 2026).
- **Realtime:** Enabled on `games` table for live updates.
- **SQL:** all SQL is run by hand in the Supabase SQL editor (README "Database Setup"). New project: `supabase-migration-baseline.sql`, then `supabase-migration-guard-game-writes.sql`. Live project: every written migration is applied (the last three on 2026-12-18, through the Supabase Management API, after a data export and a rolled-back test of each client write against the live schema). Every other `game/supabase-*.sql` is history: do not run it, and never run `supabase-migration-usernames-table*.sql` again (they recreate a table that exposes user emails). The live database was edited by hand; the baseline is reconstructed from the repo and adds the hand-made policies and columns the client is known to need (marked "NOT IN ANY EARLIER FILE"). For an exact copy of live, use `supabase db dump --linked --schema public`.

### Page Flow
`LoginPage` → `MainMenu` → `LineupsPage` / `LobbyPage` / `StatsPage` / `SimulationPage` / `PricingPage` / `RulesPage` / `StrategyCardsPage`
- From LineupsPage: New/Edit → `TeamBuilder` → save to Supabase → back to LineupsPage
- From LobbyPage (lineup mode): Create/Join → lineup select → both ready → `GamePage`
- From LobbyPage (draft mode): Create/Join → both "Ready for Draft" → `DraftPage` (snake draft) → set-lineup screen → both submit → `GamePage`

**Routing rule (`targetForGame()` in LobbyPage):** drafted games go to `DraftPage` only during pre-play phases (`drafting` / `setting_lineup`, plus `lineup_select` once both ready). Once a drafted game reaches `in_progress` or `finished`, it always routes to `GamePage` — DraftPage doesn't carry lineup data and would hang the play-state restore.

### Team Builder
- `TeamBuilder.tsx` — Main page (`height: 100dvh`). Left: card catalog with filters. Bottom: lineup bar (9 positions). Right sidebar: starters, bullpen, bench. The header shows the player count, the `validateTeam()` issues behind an issues button, save errors inline, and an unsaved dot on Save (a lineup with issues saves as a draft). LineupsPage tags each saved lineup with `teamRules.lineupStatus()` (ready / incomplete / illegal). A tap-add, a drop that replaces a slot's occupant, and a removal show a toast with Undo. Leaving with unsaved changes asks first: the back arrow, browser Back (App's hashchange handler calls the builder's `leaveGuardRef`), and `beforeunload`.
- `CardCatalog.tsx` — Browsable card grid with search, combined position/type filter, sort. Tap a card to add it to the active slot, or drag it.
- `FilterBar.tsx` + `data/filters.ts` — shared filter engine used by **both** the Team Builder catalog and `DraftPage`. Beyond search / position-type / team / year / set / edition / sort, it has a **rule-builder** (`FilterState.rules`, ANDed): min–max stat ranges (Points for both; On-Base/Speed for hitters; Control/IP for pitchers) + "has icon" rules. A range rule on a type-specific field implicitly narrows to that type (`rangeValue()` returns null for the wrong type, so "Control ≥ 5" → pitchers only). `getFilterOptions()` returns `statBounds` (real data min/max, feeds input placeholders) + the sorted `icons` list. `positionLocked` locks the position filter to the slot being filled. On mobile the rule row folds into the "More filters" collapse. Filter state is ephemeral (not persisted).
- `LineupBar.tsx` — 9 lineup slots in batting order. The order is `Team.lineupOrder` (slot keys) in the team store, changed with `SET_SLOT_ORDER` (drag, or ←/→ on mobile). `battingOrder` on each slot is derived by `teamReducer` after every action; never set it directly.
- `RosterPanel.tsx` — Right sidebar: 4 starter slots, bullpen (RP/CL, multiple), rendered as card-sized images. Rotation moves use `SWAP_SLOTS` (the two slots trade occupants).
- `BenchPanel.tsx` — Bench players at 1/5 cost. Hitters only: pitchers can never go on the bench.
- `CardTooltip.tsx` — Fixed-center tooltip showing card at native size (251x350) with full stats. Desktop: mouse hover (400ms delay), `pointer-events: none`. ≤899px: tap to open, with a backdrop and × to close.
- `store/dragStore.ts` — `getEligibleSlots(card)` is the one eligibility test for drag targets and tap-to-add; `useDragStore` tracks the card being dragged. Dropping a roster card on the builder outside any slot removes it.
- Card sizes computed via CSS custom properties: `--card-w` is derived from the viewport width on desktop and fixed at 92px at ≤899px.

### Slot Keys
Field positions use unique slot keys: `C`, `1B`, `2B`, `3B`, `SS`, `LF-RF-1`, `LF-RF-2`, `CF`, `DH`.
Starters use: `Starter-1` through `Starter-4`.
Bullpen cards use: `Reliever` or `Closer` (not unique — multiple allowed).
Bench uses: `bench`.

### Draft Mode (added April 2026)
Snake-draft alternative to picking pre-built lineups. 20 picks per side, 40 picks total, home picks 1st overall.

- `game/src/types/draft.ts` — DraftState / DraftTeamState / buildSnakeOrder.
- `game/src/logic/draftConstraints.ts` — pure constraint engine: bipartite matching for the 9-hitter slate (Hall's theorem), budget lower bound for completing the roster (open lineup slots priced by position), and cap relief (`capRelaxed`) when a team has no legal pick under its cap. Both behaviours are awaiting owner confirmation (see below). Tests: `draftConstraints.test.ts`, and `draftConstraints.parity.test.ts`, which imports `server/engine/draftConstraints.js` and fails on any difference between the two engines.
- `game/src/pages/DraftPage.tsx` — draft picking UI (FilterBar, pool grid with ineligible cards hidden, hover tooltips on desktop, always-confirm modal, a banner when cap relief applies). Pool cards stay tappable on the opponent's turn (`aria-disabled`, not `disabled`) so a phone tap opens the card. Also hosts the post-draft `SetLineupScreen` (3 rows: position assignment, batting order, SP rotation, each drag-drop or tap-to-select; bullpen + bench read-only — starter/bench distinction is locked at draft time; errors and SUBMIT sit in the sticky `.setlineup-footer`). Connects to `GAME_SERVER_URL`, shows `action_rejected` as a notice that clears itself and a non-fatal `error` as a persistent one, and sends `SUBMIT_LINEUP` once. `DraftPage.test.tsx` has a fake-WebSocket harness.
- `server/cards.js` — loads the 1196-card pool from `server/data/*.json` (copies of `simulation/*.json`, see above). Required for draft mode; lineup mode doesn't need it.
- `server/engine/draft.js` + `server/engine/draftConstraints.js` — server-side port of the engine. WS actions: `READY_FOR_DRAFT`, `DRAFT_PICK`, `SUBMIT_LINEUP`. The server is authoritative — every pick is re-validated. `validateSubmittedLineup()` rebuilds a submitted lineup from the server's own cards and draft record; the client controls only positions, batting order and rotation order. A submission is final, and it is kept off the opponent's socket until play starts (`settingLineupView`).
- `supabase-migration-draft-mode.sql` — `games.mode` + `series.mode` columns plus the `drafting` / `setting_lineup` status values.

**Draft → play handoff:** server's `startPlayFromSubmittedLineups()` calls `initializeGame()` and writes `state.homeLineup` / `state.awayLineup` into the play state so series games 2+ can copy the drafted teams forward via the existing `ensureNextSeriesGame` path. Drafted teams are *not* saved to the lineups table.

**Lineup data on play state — always stamped:** the lineup-mode start (`initializeIfReady()` in `server/index.js`) also writes `state.homeLineup` / `state.awayLineup` after `initializeGame()`, mirroring the draft handoff. This means **every** play state in the DB carries the raw lineup data, regardless of mode or whether the lineups-table row still exists. Required because:
- Drafts have no lineups-table row at all (so `home_lineup_id` / `away_lineup_id` are null).
- Non-draft users can edit/delete the lineups-table row mid-series.
- `ensureNextSeriesGame` builds the next series game's row from them, and GamePage sends its own side's lineup from the row's state as `lineupData` when it is there (before falling back to the lineups table). The server also picks them up from a saved row itself.

**Joins (`joinRoom()` in `server/index.js`):** the games row is read only when the room has no state in memory; it sets the room's mode (draft only for `mode='draft'` rows in `waiting / lineup_select / drafting / setting_lineup`) and the seat check. A saved state is restored for the first player who comes back, alone, finished games included. Lineup data is only used when there is no saved state: a new game starts once both players have joined with lineups. In-progress and finished drafted games restore like lineup-mode games.

### Game Engine Architecture
- **Server (`server/engine/`)** — Single source of truth. `index.js` routes actions (`applyAction`, `processAction`, `whoseTurn`); `init.js`, `dice.js`, `fielding.js`, `defense.js`, `icons.js`, `stats.js`, `movements.js` and `phases/*.js` hold the rules.
- **Client (`game/src/engine/gameEngine.ts`)** — Types only, no game logic: the state/action types, the `RollType` and `GbChoice` unions, and pure read-only helpers (`getCurrentBatter`, `getCurrentPitcher`, `getPitcherFatigue`). Client copies of server rules exist only where the UI needs them. These have a parity test against the server code: `engine/movements.ts` and, in `lib/fielding.ts`, `penaltyForAssignment`, `validPossible`, `gIconEligible`, `stagedBattingSpots`. `lib/fielding.ts`'s `canBackupEnter` has none: it and the server's (`server/engine/defense.js`) are each tested only against the same fixed cases (`fielding.test.ts`, `server/test/support-defense.test.js`).
- **Server (`server/index.js`)** — Express + WebSocket. Validates turns, validates actions per phase, broadcasts state. The protocol is documented at the top of the file.

**Server engine implements full MLB Showdown Advanced rules:**
- Chart resolution (`parseRange`, `resolveChart`)
- Fielding data extracted from card positions via `getFieldingFromSlot()`
- Ground Ball Double Play: d20 + IF fielding vs batter Speed
- Extra Base Attempts: d20 + OF fielding vs runner Speed (+5 home, +5 two outs)
- S+ (Single Plus): see Rule Clarifications
- Pitcher Fatigue: -1 control per inning past effective IP = card IP − series `ipPenalty` − 1 per 3 runs charged to him (who is charged is awaiting confirmation, below) + `cyBonusInnings`
- Substitutions: pinch hit, pinch run, pitching change; every defensive change (bench in, position swaps) is one `DEFENSE_SETUP_COMMIT` carrying the whole alignment
- Icons: K, G, HR, V, SB, 20, CY, RP, S. Uses per card per game (`ICON_MAX_USES` in `icons.js`): V twice; K, G, HR, SB, RP, S once; 20 once per half-inning; CY unlimited.
- Sac Bunt: rolls on pitcher chart, PU = runners hold, else = runners advance

**Phase flow:**
```
sp_roll (game 1 only: home rolls one d20 that picks both starters)
  → [defense_setup if the defense has an out-of-position player in an alignment it has not accepted]
pre_atbat (offense: pinch hit / pinch run / steal / SB icon / skip)
  → defense_sub (defense: change pitcher / defensive sub / RP icon / intentional walk / roll pitch / skip)
    → [bunt_decision (offense) if < 2 outs, a runner on 1st or 2nd, 3rd empty]
      → pitch (defense rolls; the 20 icon is spent with ROLL_PITCH { useIcon20 })
        → swing (offense rolls)
          → [result_icons: defense K first, then offense HR / V / S]
            → applyResult
              → [gb_decision (defense): DP / hold / force home / let advance]
              → [extra_base_offer (offense) → extra_base (defense throws)]
                → next batter (enterPreAtBat)
  ↓ (3 outs)
  endHalfInning → enterDefenseSetupOrPreAtBat for the next half, or game_over
STEAL (pre_atbat) → [steal_sb | steal_trailing_decision] (offense)
  → [steal_resolve (defense throws) if a runner goes without the SB icon] → enterPreAtBat, or endHalfInning on a third out
```
A pitching change, a pinch hit and a pinch run all return through `enterPreAtBat()`. It gives the offense its menu only when it has a bench player who may enter now or a runner who may steal; otherwise play goes straight to `defense_sub`, which is always offered (the intentional walk is always an option). Series games 2+ skip `sp_roll`.

**`whoseTurn()` by phase:**
- `sp_roll` → home; `pre_atbat`, `bunt_decision`, `swing`, `steal_sb`, `steal_trailing_decision`, `extra_base_offer` → offense
- `defense_setup`, `defense_sub`, `pitch`, `gb_decision`, `steal_resolve`, `extra_base` → defense
- `result_icons` → from `iconPrompt.team`

**Key implementation details:**
- Refusing an action: a handler returns the state it was given, or calls `refuse(reason)` (`server/engine/refusal.js`). `applyAction(state, action)` returns `{ state, refusal }`. A refusal never changes the state or the game log.
- `state.lastRollType` contract: `'sp' | 'pitch' | 'swing' | 'fielding'` (ground-ball play) `| 'extra_base' | 'steal' | 'bunt'`; `lastRoll` is that d20. A popped-up bunt sets `lastOutcome: 'PU'`, a successful one `'SAC'`. An intentional walk rolls nothing and clears `lastRoll` / `lastRollType`. `rollSequence` counts this game's dice-rolling actions (stamped by `applyAction`) and is what the client keys its dice animation on.
- Pending results (`pendingDpResult`, `pendingExtraBaseResult`, `pendingStealResult`): at most one is set at a time. They survive the half-inning flip so the client can show the play that ended it, and are cleared by the next pitch (also by a sac bunt or an intentional walk, which throw no pitch).
- `state.runnerResponsiblePitcher` (`{ runnerCardId: pitcherCardId }` for runners on base): `scoreRuns()` charges each run, and the loss, through it (rules awaiting confirmation, below). Pinch runners inherit the entry; it is emptied at each half-inning.
- `team.pitcherEntryInning` / `team.pitcherEntryLead` (his team's lead when he entered, 0 for a starter) are stamped on a pitching change.
- G (Gold Glove): the defense chooses to spend it (+10) on a ground-ball decision, an extra-base throw or a steal throw (catcher's G only). The fielder must be at a native position (`gIconEligible`), never the DH.
- CY: at `endHalfInning()`, a clean half-inning in which the pitcher on the mound recorded all three outs adds 1 to `team.cyBonusInnings` (the all-three-outs condition is awaiting confirmation, below).
- V (Veteran) icon re-enters swing phase for a reroll
- RP: from the 7th inning on, +3 control (`controlModifier`) for the pitcher on the mound until he leaves or the half-inning ends. Spending it in `defense_sub` ends that menu like SKIP_SUB, so the bunt decision still comes.
- SB icon in `pre_atbat`: the runner takes the next base with no throw, and it counts as that pre-at-bat's steal. One steal per pre-at-bat, one per runner per trip on base (an S+ arrival counts).
- Pinch-hitting for a player who is on base is carried out as a pinch run.
- Backups (`isBackup` bench players) may enter from the top of the 7th, or the bottom of the 6th for the home team.
- Starter can't be removed before inning 5 unless the opponent has scored 10+ runs
- A caught stealing that makes the third out keeps the batter's turn: he leads off the next inning.
- `icon20UsedThisInning` and `rpActivePitcherId` track per-inning icon state
- Game log lines are parsed by the client (`classifyLogEntry` in `GameLogOverlay.tsx` for log colours and toasts, `parseRolls` in `DiceRollsOverlay.tsx` for the dice stats). Changing a log line's wording on the server can break them, so keep their patterns in step.

**Multiplayer sync:**
- WebSocket server on Railway (`wss://showdownsim-production.up.railway.app`), built from `server/Dockerfile` (which sets `NODE_ENV=production`); `/health` returns `{ ok, rooms, uptime, persistence, dbPing }` (`dbPing` is the last keep-alive, `{ at, ok }`, or null; a failed ping leaves `ok: true`, so Railway's deploy healthcheck never depends on the database). `/health/db` returns `{ ok, keepAliveMs, dbPing }` with 200 only while the keep-alive is on and its last read worked within two intervals, else 503.
- Server rolls all dice. An action must come from the side `whoseTurn()` names, be listed for the phase in `VALID_ACTIONS`, and, for `USE_ICON`, be an icon `USE_ICON_BY_PHASE` allows there, on one of the sender's own cards that carries it. Actions are refused while the opponent is disconnected or the game is over.
- Protocol (top of `server/index.js`). Client → server: `join_game { gameId, userId, role, lineupData? }` first, then `action { action }`, and `ping`. Server → client: `joined`, `waiting`, `game_state { state, turn, runnerMovements? }`, the draft messages, `player_left` / `player_joined`, `action_rejected { message }`, `error { message, fatal, retryable? }`.
- Clients send actions only after `joined` on the current socket, one at a time: the next `game_state` or `action_rejected` releases the lock (2s timeout).
- `action_rejected`: the action was refused and the session goes on; no state follows. An empty message means the action was merely stale (a double tap, a phase that has moved on): release the lock and show nothing. Otherwise the client shows a toast.
- `error`: `fatal: true` ends the session (error page, no reconnect; e.g. "This game was opened in another tab or device."). `retryable: true` means the join failed for a temporary reason; the socket is not seated and the client joins again after a delay. `fatal: false` is a notice.
- `runnerMovements` is present on every `game_state` an action produced and is authoritative even when empty; the client animates it as sent. It is absent on a state sent at join; only then does the client diff states itself (`game/src/engine/movements.ts`, parity-tested against `server/engine/movements.js`).
- Every applied action is broadcast and saved. Saves are queued per room (one write at a time, newest snapshot wins, retried; the final save retries longest). SIGTERM/SIGINT stop input and flush queued saves for up to 8s before closing sockets. Reads go through `dbRead` (timeout + retries); a failed read never starts a new game over a saved one.
- Seats: the claimed role must match the games row (a consistency check, not authentication). A newer socket for the same user takes the seat and the old one gets a fatal error. Series context (rotation spot, reliever fatigue) is built by the server from the series' finished games, never taken from a client.
- Liveness: the server pings every `WS_HEARTBEAT_MS` and terminates a socket that has not answered the previous ping by the next round (so a dead socket goes within two intervals); the client pings every 20s (8s pong timeout) and reconnects on `online` / `visibilitychange`, with backoff 1s doubling to 15s, max 10 attempts. Limits: 256 KB per message, `WS_MAX_MESSAGES_PER_SECOND` per socket.
- Server env: `PORT`, `SUPABASE_URL`, `SUPABASE_SERVICE_KEY` (required when `NODE_ENV=production`; without it nothing is saved or restored and draft mode is unavailable), and the optional knobs `ROOM_IDLE_MS` (60s), `WS_HEARTBEAT_MS` (30s), `WS_MAX_MESSAGES_PER_SECOND` (50), `DB_TIMEOUT_MS` (8s), `SUPABASE_KEEPALIVE_MS` (1h; whole milliseconds, 0 turns the keep-alive off, and any other value under 1000 or not a whole number falls back to the default with a warning; the test harness sets 0 unless a test turns it on).

### Game UI Components
- `GameBoard.tsx` — Top-level board, dual-render. The default export is a hook-free guard ("Loading game state..." until both lineups exist) around `GameBoardInner`, so the board's hook count never changes between renders. Above 899px it renders the 1400×950 SVG (scoreboard, lineup panels, diamond, action+dice strip, log footer all in one SVG); at/below 899px a stacked HTML/grid layout for iOS Home Screen / phone-portrait use, switched with `useState` + `matchMedia`. Exports `resolveRollType` / `describeRoll`, which read every roll type for both layouts, and `runnerPathPoint` (clamped runner-animation geometry).
  - **Freeze model:** a new roll (new `rollKey`, i.e. `rollSequence`) sets `animatingRef` / `diceAnimating`. While it is set, `frozenRef` keeps the bases, outs, score, teams, inning, half and phase from before the roll, the log is cut to its pre-roll length, the action buttons are disabled, and runner animations wait. The desktop `DiceSpinner` (1.5s) or the mobile `MobileRollBox` (1.3s) calls `handleDiceComplete` to release it; `DICE_FREEZE_FAILSAFE_MS` (longest animation + 1s) releases it if that never comes. `iconFreezeRef` is a separate 700ms hold when `iconChangeSequence` bumps (an icon changed the outcome without a roll); a roll during that hold gets its own dice freeze, and `frozenRef` and the log wait for both. `GameLogOverlay`, `DiceRollsOverlay` and `BoxScore` read the frozen log and teams.
- `Scoreboard.tsx` / `LineupPanel.tsx` — take `layout?: 'svg' | 'html'` (default `'svg'`). SVG mode emits `<g>`/`<text>`/etc. inside the parent board SVG; HTML mode emits markup styled by `gameBoardMobile.css`. Shared helpers keep one copy of the logic (`LineupPanel.buildIconItems`, `stripNames`). The scoreboard always shows 9 inning columns and slides the window in extra innings (`visibleInnings`).
- `TopBarControls.tsx` / `GameLogFooter.tsx` — desktop SVG only, no `layout` prop. The phone has the menu sheet instead.
- `Diamond.tsx` — Decorative field paths + base/mound/home `CardSlot`s + runner-speed labels + pitcher IP/fatigue indicator. Always SVG. Exports `BASE_COORDS` so runner-animation overlays in GameBoard reference the same geometry. On mobile it's wrapped in its own `<svg viewBox="360 145 545 620">` and lives in a flex row alongside the sidebar.
- `gameBoardLayout.ts` — Shared SVG layout constants (PW, DX, DW, HX, MAIN_TOP, MAIN_BOT, BOT_Y, etc).
- `gameBoardMobile.css` — All mobile-mode styles. Classes prefixed `gb-m-` so they're easy to grep/delete as a group.
- `GamePage.tsx` — WebSocket connection, reconnects and liveness (see Multiplayer sync). Sends typed `GameAction`s, receives `GameState` broadcasts. Shows its own connection-lost banner and an opponent-disconnected modal, wraps the board in `BoardErrorBoundary` (a render error offers reload / back to lobby instead of a blank app), saves stats on game over (`saveGameStats`) and syncs the series (`finalizeSeriesGame`).
- `DiceSpinner.tsx` — desktop only (SVG, no `layout` prop): hex die + equation + advantage bar, plus `breakdown` (from `describeRoll`) and `outcome` (the persisted result line). Exports `DICE_ANIMATION_MS`, `pitchIconTerms` (`(RP)` is the RP bonus in `controlModifier`, `(20)` the 20 icon; shared with the mobile roll box) and `pitchVsLabel` (`> OB n` / `≤ OB n`).
- `ActionButtons.tsx` — Phase-specific action buttons with full math breakdowns. Dual SVG/HTML modes via `layout?: 'svg' | 'html'`. SVG mode (desktop) renders inside the parent board SVG with hardcoded x/y. HTML mode (mobile) emits native `<button>` elements via a `<MobileBtn>` helper and a phase switch covering every game phase the SVG branch handles (sp_roll, pre_atbat, defense_sub, bunt_decision, pitch, swing, result_icons, extra_base_offer, gb_decision, steal_*, extra_base + opponent waiting messages + game-over card). On the phone the waiting message lists the last 3 frozen log lines (`recentLog`); the game-over card reads the score from the player's side (`finalScoreLine`).
  - **Color semantics** (both layouts; every phase uses the same color for the same semantic action):
    - 🔴 **red** — rolls dice / executes the central event of this phase: `ROLL PITCH`, `ROLL SWING`, `ROLL FOR PITCHERS`, `EXTRA BASE THROW`, `THROW TO 2ND/3RD/H`, `DOUBLE PLAY`, `HOLD RUNNER(S)` (gb_decision — rolls).
    - 🟢 **green** — discretionary OFFENSIVE choice: `STEAL 2ND/3RD`, `SAC BUNT`, `SEND RUNNERS`, `SEND ALL`, `ATTEMPT STEAL` (trailing).
    - 🟣 **purple** — discretionary DEFENSIVE non-roll choice: `INTENTIONAL WALK`, `FORCE HOME`.
    - 🔵 **blue** — icon usage (any context): `RP ICON`, `USE 20`, `SB:` (inline pre-atbat steal), `USE SB (AUTO SAFE)`, `USE G + ...` for GB / steal / extra-base, result-icons options.
    - 🟡 **gold** — opens a substitution picker without committing (modal can be cancelled): `PINCH HIT` / `PINCH RUN` (offense, `pre_atbat`), `CHANGE PITCHER` / `DEFENSIVE SUB` (defense, `defense_sub`). Each button passes `onShowSubPanel(tab: SubTab)` so the modal lands directly on the picked tab; `DEFENSIVE SUB` is always available during `defense_sub`.
    - ⚫ **gray** — skip / decline / passive: `NO ACTION`, `DECLINE`, `NO BUNT`, `STAY ON 1ST`, `LET ADVANCE`, `HOLD RUNNERS` (extra_base — passive non-roll), `READY TO PITCH` (skip-to-bunt), `NORMAL STEAL` (declining the SB icon).
  - USE 20 is not shown in `defense_sub` while a bunt is possible (the server refuses `ROLL_PITCH` there). RP ICON is also hidden then (`8ac7e3a`), but only by the client: the server accepts RP in `defense_sub` and still gives the bunt decision (`6ed3d70`), and the comment above that check in `ActionButtons.tsx` still describes the old server behaviour. Both are offered in the `pitch` phase. A solo SEND is offered only onto home or an empty base.
  - **Layout (mobile)** — every phase wraps its main buttons in `<MainGrid>`, which renders a CSS Grid with `data-count={N}` so the buttons stretch to fill the action bar. Variants: 1 → 1×1 full-bleed; 2 → 2×1; 3 → 3×1; 4 → 2×2; 5–6 → 3×2; 7+ → 3 cols × auto rows scrollable. Sub-buttons (G-icon variants) live in a separate `.gb-m-actions-sub` band at the bottom (up to 45% of the bar, scrolls on its own) so they defer to the main choices. The band is the `SubBand` component: while an option is out of view it shows an outlined `+N MORE` button that only scrolls the list (never sends an action, never coloured). A one-row main grid (1–3 buttons) has `min-height: min-content`, so the G band gives way before the main buttons get clipped. Desktop G rows use `stackedRows` / `GSubButton`.
- `BoxScore.tsx` — Full baseball-reference batting/pitching stats (AVG, OBP, SLG, OPS, ERA, WHIP). `.stats-table` is the box score's class only; the Stats page uses `.career-table`.
- `BullpenPanel.tsx` — Bullpen/bench panel with starting rotation display, control / IP / positions per card; optional `myRole` titles it MY / OPP.
- `CardSlot.tsx` — Card image slots for field positions.
- `GameLogOverlay.tsx` — Scrollable game log overlay; exports `classifyLogEntry`, the one log-line classifier. The opt-in `follow` prop keeps it scrolled to the newest line: GameBoard passes it for the live log; the Stats page doesn't, so a finished game's log opens at the first play.
- `DiceRollsOverlay.tsx` — Per-player dice stats parsed from the log (`parseRolls`).
- `GameToast.tsx` — Play-by-play toasts from new log lines, tinted from the viewer's side (`.game-toasts` / `.game-toast` in `GameBoard.css`); taps pass through. Only the two newest show. On desktop they are sized in board units (`--u` = one viewBox unit) and sit between the top bar and the runner speed labels. GamePage's status notice (`.game-notice` in `GamePage.css`: stats saved, refused action) is bottom-right on desktop and top-centre over the scoreboard on phones, so it never covers the game-over buttons.

**Mobile target:** iOS Home Screen shortcut (Safari standalone), portrait. Breakpoint is `(max-width: 899px)`. The game page is `height: 100dvh`. `index.html` does not set `viewport-fit=cover`, so the `env(safe-area-inset-*)` paddings in the CSS are zero for now.

**Mobile structural layout** (top to bottom; the strips, diamond row, and bottom action bar do NOT shift when phase / dice content changes):
1. Scoreboard (HTML table; the team name is a 64px `.gb-m-sb-team` span with `…` truncation, R col 22px, inning cols 20px each via `width: auto` table sizing — explicit pixel widths, not percentages, so the table actually shrinks. OUTS is stacked label-above-value `OUTS / N`, menu button (☰) sits in the top-right of the same row via `grid-template-columns: 1fr auto auto` — opens a popup with BOX SCORE / GAME LOG / DICE ROLLS / EXIT GAME, and a small × in the popup's corner. Those three panels open full screen on the phone.
2. Opponent strip (9 batter cells full-width, batting order)
3. **Diamond row** — flex row containing the diamond SVG and a sidebar on the right:
   - Diamond viewBox `360 145 545 620` (cropped to remove the empty grass area to the right of B1/B2). Wrapped in `.gb-m-diamond-svg-wrap` div with `aspect-ratio: 545/620` + `align-self: flex-start` — `aspect-ratio` is reliable on a regular div in iOS Safari (it's not on an SVG flex item), and `flex-start` prevents the row's stretch from triggering preserveAspectRatio letterboxing.
   - **`.gb-m-side`** (`flex: 0 0 calc(3.5 * (100vw - 12px) / 9)` — 3.5 × strip-cell width). Three rows:
     - **Top row** (`.gb-m-side-top`, content-sized): `.gb-m-sb-roll` (opponent's most recent roll, left) | `.gb-m-side-pcol` (opponent's pitcher card only, right). The pcol is one strip-cell wide so the pitcher card image equals a hitter strip card; the roll box stretches to the row's height.
     - **Middle band** (`.gb-m-side-mid`, `flex: 1 1 0`, absorbs the leftover height): the result box (`.gb-m-sb-result`, left) | `.gb-m-side-pens` (one strip-cell wide) with two stacked BENCH / PEN toggles labelled OPP (top, under the opponent's pitcher) and MY (bottom).
     - **Bottom row** (`.gb-m-side-bot`): mirror of the top row — my roll on the left, my pitcher card on the right.
     - `SidebarPitcher` shows `IP current/effective` (from `getPitcherFatigue`) and, past his IP, the control penalty in red (`.ip.fatigued`).
   - **Per-side roll routing** (`oppRoll` / `myRoll` in GameBoard.tsx): `describeRoll(state, halfInningAtRoll, myRole)` decides the side, label, colour, breakdown and outcome line for every roll type. `pitch` / `fielding` / `extra_base` / `steal` go to the fielding team; `swing` / `bunt` to the batting team; `sp` to home. **Use `halfInningAtRoll`, not `state.halfInning` directly** — the engine flips halfInning atomically with any roll that causes the 3rd out, so by the time the routing effect runs, `state.halfInning` is the *next* half. `prevHalfInningRef` holds the half before the update; a separate effect keeps it in step with every half change, including ones made with no roll (a K icon or declined icon prompt for the third out). Each side's box persists until that side rolls again, or until a new at-bat starts (below).
   - **Roll breakdown** (`SideRoll.breakdown`): every roll except `swing`, `bunt` and `sp` carries one. `MobileRollBox` renders label → big d20 roll → equation (e.g. `+ 6(C) − 1(F) + 3(20)`) → big total → comparison (`> OB 11` / `≤ OB 11` for a pitch, `vs SPD n` for a throw). Pitch reads `fatiguePenalty` / `lastPitchControlMod` / `controlModifier` / `lastPitchTotal` off `state`; fielding/throw/catch recover the bonus stack from the pending result via `defenseTotal − roll − (10 if goldGloveUsed)`.
   - **Clear-on-new-at-bat**: keyed on `atBatId` (`halfInning + inning + currentBatterIndex + batter.cardId`). `pitchThisAtBat` resets at once; the roll boxes clear only once `diceAnimating` is false, so the roll that ended the at-bat stays up through its spin and hold. A half-inning flip clears both boxes and the outcome line; that effect is declared **before** the routing effect so a 3rd-out roll runs clear → set and the new roll wins.
   - **`MobileRollBox`** (inline in GameBoard.tsx): 600ms flicker (`MOBILE_SPIN_MS`), then the settled value is held 700ms (`MOBILE_SETTLE_MS`) before it calls `onSpinComplete` (= `handleDiceComplete`). While spinning only the big number flickers; the equation/total/comparison appear once settled. It plays `dice-roll` at spin start (DiceSpinner, which has the desktop sound logic, isn't mounted on mobile).
   - **`MobileResultBox`** stacks two lines: a small **advantage indicator** (`AWAITING PITCH` / `PITCHER ADV` / `BATTER ADV`) and a larger **outcome** below (`STRIKEOUT`, `DOUBLE PLAY`, `HOME RUN!`, `STOLEN BASE`, ...). The two have independent tints. Box border tint priority: outcome good/bad (when set) > advantage good/bad > awaiting neutral.
     - **Advantage** — set by the pitch roll (`pitchThisAtBat`), shown through `displayPitchThisAtBat`, which follows it only while `!diceAnimating`, so it flips when the pitch die settles. Tinted for the half on display (`displayHalfInning`), not the live one. Resets to AWAITING PITCH on every new hitter.
     - **Outcome** — set from `describeRoll`'s result on swing / fielding / extra-base / steal / bunt rolls, and also when an icon changes the outcome without a roll (`iconChangeSequence`), on a ground-ball decision that rolls nothing (`FORCE OUT AT HOME` / `GROUND OUT`), and on an intentional walk. `GROUND BALL` shows only while `gb_decision` or `result_icons` is pending. It persists across at-bats within the half; the next pitch and a half-inning flip clear it. Shown through `displayPersistedResult`: clears show at once, new values only once the dice settle. Tinted with the half at the roll, for the same third-out reason as the routing.
   - **Pitcher card `.active` indicator**: gold-tinted background (`#2a1f0c`) on whichever pitcher is currently fielding. The other pitcher has transparent bg so the sidebar's navy shows through. Both cards have a solid gold accent line (`border-bottom` on the top pitcher, `border-top` on the bottom pitcher).
4. My strip (9 batter cells)
5. **Bottom action bar** (`.gb-m-action-bar`) — full-width, buttons-only (`ActionButtons` in HTML mode). `flex: 1 1 150px; min-height: 110px`: it takes the height the screen leaves below the fixed-height rows above, so it is shorter in a Safari tab than installed to the Home Screen, and never changes with the phase.

Series info (`Game N/M`, away first) lives at the top of the menu sheet popup (`.gb-m-menu-series`).

**Unified modal chrome (`ModalFrame`):** `SubstitutionModal`, `DefenseSetupModal`, and `BullpenPanel` all wrap their bodies in the shared `<ModalFrame>` (`game/src/components/game/ModalFrame.tsx` + `.css`). ModalFrame provides the gold-bordered navy panel, sticky header with title + CLOSE (a 40px × on mobile, header padded by `env(safe-area-inset-top)`), and scrollable body. It has no footer prop: a modal that needs a sticky action row renders it as the last child of its body (`.sm-footer-sticky`, `.ae-actions`). On mobile (max-width 899px) it goes full-viewport. Props: `title`, `onClose?`, `closeOnBackdrop` (default true when onClose is set; pass false for forced-action modals like DefenseSetupModal), `headerExtra` (DefenseSetupModal uses this for the BOX SCORE / GAME LOG / DICE ROLLS / EXIT toolbar), `panelClassName` (per-modal width tweaks: `.dsm-panel-wide` widens defense-setup to 1200px; `.bp-panel` caps bullpen at 720px), `bodyClassName` (defaults to `mf-body-default` 16/18px padding; pass extra class to override), `lowZ` (stack below the Box Score / Log / Dice Rolls panels; DefenseSetupModal uses it because its toolbar opens them).

The non-ModalFrame overlays — `BoxScore`, `GameLogOverlay`, `DiceRollsOverlay`, mobile menu sheet, and `CardTooltip` — keep their existing chrome:
- BoxScore / GameLog / DiceRolls share `.overlay-panel*` (no backdrop; z-index 2300, between `.mf-overlay-low` (2200) and `.mf-overlay` (2400)). Full screen on the phone.
- Mobile menu sheet is its own bottom-sheet (`.gb-m-menu-sheet`).
- CardTooltip is centered with a tap backdrop + × close on mobile. In-game, a `mouseleave` into `.ct-backdrop` / `.card-tooltip` does not close it (the backdrop appears under a mouse still on the card).
- The DefenseSetupModal opponent-waiting variant keeps its own `.dsm-overlay.dsm-opp` status card — it's not a modal proper (no scrollable body, no actions, just a "waiting for opponent" message + InfoToolbar).

`SubstitutionModal` has no tabs row — each entry button (PINCH HIT / PINCH RUN / CHANGE PITCHER / DEFENSIVE SUB) opens directly to its single tab via the `initialTab` prop, the header title reflects the picked action, and the `tab` is fixed for the modal's lifetime (close + reopen for a different action). Each tab (PinchHit / PinchRun / PitchingChange) hoists its preview-swap + Confirm button into a `.sm-footer-sticky` div (`position: sticky; bottom: -16px`, offsetting ModalFrame's body padding) inside `.mf-body`, so Confirm is always at the bottom. Desktop: lists scroll inside the modal (player list max 220px, lineup list 320px so all nine slots fit) and a card opens after a 400ms hover. Mobile: lists have no max-height (the body is the only scroller), PreviewSwap is one line (`IN name → OUT name`, ellipsis), and each row has a `.sm-row-info` button that opens the card.

**`AlignmentEditor` interaction (tap-to-select):** the defensive setup editor (used by `DefenseSetupModal` and `SubstitutionModal`'s Defensive Sub tab) uses tap-to-select, not HTML5 drag-and-drop, because iOS Safari's long-press-to-drag is flaky. Interaction:
1. Tap a card to **pick** it. The picked card gets a gold ring (`.ae-cell-picked` — bright border + outer glow + slight scale-up).
2. Tap a different cell to **place**: lineup-slot tap swaps cards between the picked card's source slot and the target slot; bench-card tap swaps the picked slot card with the bench card (bench cards are targets only for a card picked from the field).
3. Tap the same card again, or tap outside any cell, to **deselect**.
4. While a card is picked, every other cell shows `.ae-cell-droptarget` (green: a clean swap) or `.ae-cell-dropbad` (red: either moved card would be out of position, or a backup would enter too early).

State: `pickedCardId: string | null`; `handleCellClick(slot, cellCardId)` does both pick and place depending on whether `pickedCardId` is null. Cells stop click propagation; the root container's `onClick` handles the deselect-on-outside-tap. Hover tooltips (delayed 400ms, desktop only) are suppressed while a card is picked. Incoming bench cards are labelled with the batting spot they will take (`stagedBattingSpots` in `lib/fielding.ts`, mirroring `handleDefenseSetupCommit`; parity-tested in `battingSpots.parity.test.ts`). `.ae-actions` (ACCEPT) is sticky to the bottom of the modal body on both layouts and shows `.ae-actions-reason` when ACCEPT is disabled. Mobile reflow: `.ae-field-grid` and `.ae-bench-grid` drop from 9 columns to 5 (the 9 slots wrap to 5 + 4); cells are tighter, and the `eligible: ...` line is replaced by short position labels (a `plays ...` line on lineup cards that can play elsewhere).

### Other pages
- `StatsPage` career tables use `.career-table` (never restyle `.stats-table`, which belongs to the box score). Career totals page through every stat row by id. Game History and both career tables share the `StatsEmpty` empty state (message + Find a game).
- Pricing and Simulation tables on phones show the card name on two lines (player, then year / edition / number / team) in the sticky name column, via a local `CardName` in each page.
- `RulesPage` publishes `--rules-sticky-h` / `--rules-toc-h` from a ResizeObserver; the sticky contents and section `scroll-margin-top` read them, so don't hard-code pixel offsets. On phones the contents is one sideways-scrolling row with the current section marked `aria-current`.
- Login and menu share the `.brand-wordmark` title style (`index.css`). Login errors are one generic "Incorrect email/username or password."; errors about one input carry a `field` and outline that input.
- `lib/fetchJson.ts` is the shared loader (with HTTP status check) for the Simulation, Pricing and Strategy Cards data.
- `lib/stats.ts` `findSavePitcherId` holds the save rule (awaiting confirmation, below); W/L come from the server's `wlTracker`.

## Tests, lint and CI

- **Server:** `cd server && npm test` — `node:test` over `server/test/*.test.js` (368 tests, about 20s). Engine tests build games from the real card pool with deterministic dice (`server/test/helpers.js`: `act(state, action, rolls)` / `withRolls` queue d20 values through `__setRollQueue` in `engine/dice.js`, and fail if the engine rolls more than queued). Seeded random-play fuzz games (`atbat-fuzz.js` `playGame(seed)`, `support-fuzz.js` `playGameWithSubs(seed)`) check invariants after every action and name the seed on failure. The `ws-*.test.js` files spawn the real `index.js` on `PORT=0` (`ws-harness.js`); the persistence tests point it at a fake Supabase (`startFakeSupabase()` in `ws-harness.js`), never the real one.
- **Game:** `cd game && npx vitest run` (or `npm run test:run`) — vitest + jsdom + Testing Library, 848 tests in 56 files. Parity tests import server code and fail on any client/server divergence: `engine/movements.parity.test.ts`, `logic/draftConstraints.parity.test.ts`, `lib/battingSpots.parity.test.ts`, `lib/fielding.test.ts`; `engine/gameEngine.test.ts` drives the server engine. Tests that render responsive components stub `window.matchMedia`; board and dice tests mock `lib/sounds`. `GamePage.test.tsx` (`FakeWebSocket`) and `DraftPage.test.tsx` (`FakeSocket`) replace the global WebSocket; React re-runs effects only when an `act()` scope ends, so timer-driven effect chains must be stepped (`passTime`). Tests that need card data read `simulation/*.json` (the card JSON in `game/public/` is a gitignored copy).
- **Typecheck:** `cd game && npx tsc -p . --noEmit`. `noUnusedLocals` and `noUnusedParameters` are on, so an unused local or parameter fails the typecheck (and CI).
- **Lint:** `cd game && npm run lint` — ESLint, deliberately small (`game/eslint.config.js`): the react-hooks rules and a few always-a-defect checks are errors; `exhaustive-deps` and unused variables are warnings.
- **Simulation:** `cd simulation && node test.js`.
- **CI:** the `verify` job in `.github/workflows/deploy.yml` gates every deploy: `simulation/*.json` must match `server/data/*.json`, then game typecheck, vitest, lint (errors only), server `npm test`, simulation `npm test`. `build` and `deploy` run only after it passes.

## Card Images (`cards/`)

1,390 total images across 12 directories:
- `2004-Base/` (348), `2004-Pennant-Run/` (125), `2004-Trading-Deadline/` (125), `2004-Promos/` (70)
- `2004-Strategy/` (50), `2004-Pennant-Run-Strategy/` (25), `2004-Trading-Deadline-Strategy/` (25)
- `2005-Base/` (348), `2005-Trading-Deadline/` (175), `2005-Promos/` (24)
- `2005-Strategy/` (50), `2005-Trading-Deadline-Strategy/` (25)

Images are 251x350px JPEGs from TCDB. Referenced via `imagePath` field on each card in the JSON files.

## Deployment

- GitHub Actions (`.github/workflows/deploy.yml`) deploys on push to main (or a manual run), after the `verify` job passes
- Builds the game with Vite, copies simulation data + card images, deploys to GitHub Pages
- Vite base path: `/ShowdownSim/`
- Live at: `https://mark0552.github.io/ShowdownSim/`
- The game server deploys to Railway separately (`server/railway.json`, `server/Dockerfile`, healthcheck `/health`); it needs `SUPABASE_SERVICE_KEY` set. Railway project "Showdown", service "ShowdownSim", environment production, root directory `/server`, deploys from main. Railway is retiring `railway.json` (config as code), so the service's own settings hold the same values (Dockerfile `Dockerfile`, start `node index.js`, healthcheck `/health`, restart on failure up to 10 times) plus 10s draining, which covers the server's 8s save flush. A deploy setting changed in one place must be changed in the other, or moved to Railway's Infrastructure as Code.

## Known Issues / TODO

- Strategy cards have data + images but are not used in the game yet (Expert rules use them)
- Server rolls all dice (away player can't verify) — fine for casual play
- R and RY icons exist on some cards but are not implemented (informational only — Rookie/Rookie Year)
- Game password validation is client-side only (functional for casual play, not cryptographically secure)
- Position parsing uses regex that handles: `1B+1`, `LF-RF+2`, `OF+0`, `IF+1`, `C+9, 1B+0`, `DH`, etc.
- `parseRange()` handles bad data like `"3-0"` (high < low) by treating as single number
- The game server trusts the `userId` in `join_game`; it only checks it against the games row. Verifying the Supabase JWT on the socket is not done.
- Lineup mode: the server checks a lineup's shape only (`isLineupShaped`); card stats and charts come from the client unchecked. Draft mode rebuilds lineups from server data.
- Clients write `game_player_stats` (`saveGameStats`) and the series aggregates (`home_wins` / `away_wins` / `status` / `starter_offset` / `reliever_history`), so a participant can forge them. The server itself derives series context from the finished games.
- The live database's RLS policies and columns differ from the repo SQL; `supabase-migration-baseline.sql` is reconstructed from the repo, not dumped from live.
- A submitted draft lineup is kept off the opponent's socket but saved to `games.state`, which both participants can select before both have submitted.
- `index.html` lacks `viewport-fit=cover`, so safe-area insets are not applied.
- `game/supabase-migration-baseline.sql` is only for a new project: run it, then `supabase-migration-guard-game-writes.sql`. On live, `drop-legacy-usernames` and `stats-columns` changed nothing (the table and trigger were already gone, the columns already there); the guard triggers are installed. The legacy SQL function `set_ready_for_next_game` is still on live (unused; the guard now refuses it) and can be dropped.
- Series away seat: `joinGame` mirrors the joiner onto `series.away_user_id`, but the live `Participants can update series` policy hides the row from a user whose away seat is still empty, so the write changes nothing. The seat is filled only by the creator's backfill in `ensureNextSeriesGame`. Until then the opponent's series writes (starter_offset, syncs) are no-ops, and the opponent cannot insert the next game (the games INSERT policy needs series membership), so if only the opponent's client is on the game-over screen, advancing fails with "Could not start the next game". Predates the guard; fixing it needs an RLS change or the server filling the seat.
- Client game INSERTs are only loosely checked (RLS plus the guard): a player can insert a game with both ready flags set and any lineup in either side's key, and any user can add a game to another pair's series under an unused game number. Predates the guard; closing it means the server creating games.
- `server/railway.json` stops being read when Railway retires config as code (reported as 2026-12-01, later as 2027-01-01). The service settings were set to match it on 2026-12-17 (see Deployment); after the cutoff, delete the file or replace it with Railway's Infrastructure as Code.

## Desired Features

- **Sound effects** — dice, hits, outs, home runs, walks, safe/out calls, runs and side changes already play (`lib/sounds.ts`, MP3s in `game/public/sounds/`). Still missing: a "your turn" chime and victory/loss fanfare.
- **Expert rules (Strategy cards)** — 175 strategy cards already have data + images scraped. Would add a strategy card hand, play timing rules, and card effects to the game engine. Major feature requiring new server phases and UI for card selection.

## Rule Clarifications (do NOT "fix" these)

These are user-confirmed interpretations of MLB Showdown Advanced rules and house rules. Past sessions have tried to "fix" them as bugs — don't.

- **Pitch chart selection:** pitch total (d20 + control) must be **strictly greater than** (`>`, not `>=`) batter onBase to use the pitcher's chart. Current `>` operator is correct.
- **S+ (Single Plus):** regular single advancement + batter auto-steals 2nd. Other runners do NOT get an extra base — they advance the same as on a regular single.
- **GB hold/force-home placing batter on base:** by design. Defensive options (DP roll, force home, hold) represent different fielding plays. The batter out is already counted; this gives the defensive user strategic options.
- **20 icon:** +3 to a single pitch roll, once per half-inning. No pitcher has both 20 and RP, so the combo edge case is moot.
- **RP icon:** +3 control for the current pitcher for the remainder of the inning. Team-scoped, not game-level.
- **K icon:** pitchers only. Hitters don't have K icons.
- **Steal third:** catcher gets +5 bonus when throwing to 3rd. Intended.
- **V after K:** V (Veteran) **CANNOT** reroll a K-induced strikeout. The K conversion is final. Matches community/tournament ruling, prevents infinite reroll loops. If you re-encounter the K handler in `server/engine/phases/resultIcons.js`, do NOT re-add a V prompt after K.
- **Extra base attempts:** +5 bonuses (going home, 2 outs) go on the **runner target** (making them harder to throw out), not on the defense roll. Defense must BEAT (`>`) the target; ties go to the runner. See `server/engine/phases/extrabase.js` — `targetWithBonuses = speed + 5 + (2outs ? 5 : 0)`.
- **GB Double Play:** the DP roll is vs **batter speed**, not the lead forced runner. Runner on 1st is out automatically (no roll); the d20 + IF roll determines whether the batter is thrown out at 1st.
- **GB Hold Runners:** a real roll — d20 + IF vs `round((batter speed + lead runner speed) / 2)`. Lead runner = furthest along (3rd > 2nd > 1st priority).
- **Runner animation attribution (`computeRunnerMovements`):** iterate **lead runner first** (third → second → first) when assigning who scored. Runners can't pass each other in baseball, so the furthest-along missing runner is always the scorer. Iterating first-to-third misattributes DP-failed bases-loaded scenarios.

## Engine behaviour changes awaiting owner confirmation (December 2026)

Made during the December audit and in the code now, but Mark has not confirmed them. Do not revert them, and do not treat them as confirmed rules; ask Mark if one matters to the task.

- `843e62e` — A run is charged to the pitcher who put the runner on base (`state.runnerResponsiblePitcher`), not the pitcher on the mound, so a reliever's fatigue no longer counts inherited runners.
- `80565b0` — A pinch runner inherits the pitcher charged with the runner he replaces.
- `a96c4e8` — With several bench players brought in by one defensive commit, each bats in the spot of the player he replaced (traced through position moves), not in field-slot order.
- `e1e3d6a` (test `ad87ed0`) — The loss goes to the pitcher charged with the go-ahead run.
- `dff62eb` — The CY bonus needs the pitcher to have recorded all three outs of the clean half-inning himself.
- `4bc716c` — Draft cap relief: a team with no legal pick under its cap may take the picks that keep its projected total spend lowest (`capRelaxed`); its points go negative by that margin.
- `4921a00` — The draft budget bound prices a team's open lineup slots by position, so a pick that leaves too little for a required position is refused.
- `d3c8b71` (with `f39ba0c`) — A save is judged by the lead when the pitcher entered (`pitcherEntryLead` of 1–3 runs) or 9+ outs, not the final margin; states without `pitcherEntryLead` keep the final-margin test.
- `b3f539a` — A sacrifice fly is not an at-bat.

## Auth Model

Real-email auth with username display. The flow:

- **Sign up:** user provides email + username + password. Supabase stores email + password in `auth.users`; an `on_auth_user_created` trigger copies the username from `raw_user_meta_data` into `public.profiles`. The `profiles.username` column has a case-insensitive UNIQUE index, so a duplicate username INSERT inside the trigger rolls back the entire signup transaction (atomic — no orphaned `auth.users` row).
- **Email confirmation:** Supabase sends a 6-digit OTP code via custom Gmail SMTP (configured in the dashboard, App Password auth). User enters the code into a `verify-otp` view in `LoginPage`. `LoginPage` persists `showdown_pending_verify_email` in localStorage so the user can close the browser between signup and verification and pick up where they left off.
- **Sign in:** user types email OR username. If the identifier contains `@`, it's used directly. Otherwise the client calls the `email_for_username(username)` RPC (Postgres `SECURITY DEFINER` function granted to anon + authenticated), which returns the email associated with that username — then signs in with email + password. If the username doesn't exist, the RPC returns NULL and the client shows the same generic "Incorrect email/username or password." error as for a wrong password, so attackers can't enumerate which usernames exist.
- **Password reset:** `resetPasswordForEmail` → Supabase sends a recovery OTP code → `verifyOtp({ type: 'recovery' })` puts the user in a special session → `updateUser({ password })` to finalize.

**Database columns:** `games.home_username` / `games.away_username` / `series.home_username` / `series.away_username` store the username at game/series creation time, denormalized so the lobby can show opponent names without an extra join. These were previously misnamed `*_user_email`; renamed in `supabase-migration-real-email-auth.sql`.

**Username uniqueness:** enforced via `public.profiles.username` UNIQUE constraint on `LOWER(username)` (case-insensitive). The trigger that inserts the profile fires in the same transaction as the auth signup, so the constraint violation aborts the whole signup atomically.

**Trade-off accepted:** the `email_for_username` RPC lets an attacker who knows a username learn the associated email (one lookup per username). Usernames are already publicly readable on waiting games, so this turns "username known" into "email known". Mitigated by always showing generic login errors and relying on Supabase's IP-based rate limits. If this becomes a real problem, swap to an Edge Function with explicit rate limiting.

## Lineup Strategy Notes (for design discussions)

These were validated against the actual card data via `simulation/*.json`. When discussing balance or build strategy, defer to these and verify with the simulator if challenged. The simulator's December 2026 icon-handling fixes shifted its ratings, so re-validate these notes with the simulator before relying on them.

- **Optimal team construction is heavy on elite SPs.** 4 elite SPs (500+ pts, control 5-6, IP 7-8, CY + 20 icons) + 0 bullpen + ~280-pt average hitters + cheap bench is the canonical optimal build at the 5000-pt cap. Example rotation: Santana '05 (640) + Ford '04 CC (600) + Palmer '04 CC (610) + Halladay '04 (500) = 2350.
- **Why no bullpen:** elite SPs with CY refunds (every 1-2-3 inning extends IP by 1) routinely go 9 with high control. Bullpen is mostly insurance against tail risk that's already minimised by the rotation quality.
- **Why not "balanced":** going from 4-elite to 2-elite + 2-mid + bullpen only frees ~160 pts for hitting (the bullpen cost eats most of the SP-downgrade savings). 160 pts buys a single ~+1 onBase upgrade. The cost is ~3.5 starts of batting-practice innings vs control-3 SPs that fatigue at IP 6. Trade is decisively bad.
- **OnBase ≠ OPS.** Walks contribute only to OBP; chart-density of singles/doubles/HRs drives SLG. A "walk-machine" OB-13 hitter can have lower OPS than an OB-12 hitter with denser hit ranges. **For lineup-order calls, trust the simulator OPS over my OB-based heuristics.**
- **Hitter onBase distribution (median pts):** OB 9 = 110, OB 10 = 210, OB 11 = 320, OB 12 = 390, OB 13 = 480, OB 14 = 610. Source: `node` against `simulation/hitters.json`.

## Recently Completed

Entries are history. Where an older entry disagrees with the sections above, the sections above describe the current code.

- **Audit, fixes and UI pass (December 2026)** — A review of the whole codebase and about 400 commits of fixes. The server now survives bad input, persists every action through a serialised save queue, restores a game for a single returning player, and answers refused actions with `action_rejected`; clients handle `fatal` / `retryable` errors and send actions only once seated. The engine gained distinct roll types, the runner-responsibility bookkeeping and several scoring corrections; nine behaviour changes await Mark's confirmation (section above). The client got the freeze failsafe, server-authoritative runner movements, an error boundary, one shared fielding mirror with parity tests, and a UI pass on every page, phone and desktop. Test coverage went from the draft-constraint tests and the simulator's 32 tests to the suites under "Tests, lint and CI", with a seeded fuzz; also added ESLint, the CI gate before deploy, and four SQL migrations that still have to be run by hand.
- **Card filter rule-builder (July 2026)** — Added a stat-range + icon rule-builder to the shared `FilterBar` / `data/filters.ts`, so both the lineup creator (`TeamBuilder` catalog) and `DraftPage` get it from one implementation. `FilterState.rules` (ANDed) supports min–max ranges on Points (both types), On-Base/Speed (hitters), Control/IP (pitchers), plus "has icon" rules. Field implies type — a Control/IP rule excludes hitters (`rangeValue()` → null), so "Control ≥ 5" returns pitchers only. `getFilterOptions()` now also returns `statBounds` (real data min/max → input placeholders) + sorted `icons`. Replaced the unused `pointsMin`/`pointsMax` pair. Mobile: rule row folds into "More filters" (count in the chip), 16px number inputs to avoid iOS zoom. Verified via tsc + a tsx logic harness.
- **Real-email + username auth with OTP confirmation (May 2026)** — Replaced the synthetic `@showdown.game` email scheme with real emails delivered via Gmail SMTP. Sign-up now collects email + username + password + confirm; Supabase sends a 6-digit OTP code (template uses `{{ .Token }}`); user enters it in a `verify-otp` view in `LoginPage`. Login accepts email OR username — username path resolves via the new `email_for_username(p_username)` Postgres RPC (`SECURITY DEFINER`, granted to anon). Password reset via OTP code → `verifyOtp({ type: 'recovery' })` → `updateUser({ password })`. New `public.profiles` table with `user_id` PK + `username` UNIQUE (`LOWER(username)` index for case-insensitive lookups); populated by the `on_auth_user_created` trigger so duplicate-username INSERT aborts the signup transaction atomically. Migration in `game/supabase-migration-real-email-auth.sql` (wipes all data, renames `*_user_email` → `*_username` on games + series, creates profiles + trigger + RPC). LoginPage persists `showdown_pending_verify_email` in localStorage so users can close the browser mid-OTP and resume. Trade-off accepted: `email_for_username` leaks email-for-known-username; mitigated by generic "Invalid login" errors and Supabase's default IP-based rate limits.
- **DefenseSetupModal: skip re-prompt when alignment unchanged (May 2026)** — Previously fired the modal on every half-inning where the defense had any non-1B/non-DH OOP slot, even when the user had already accepted that exact alignment last time around. Now `enterDefenseSetupOrPreAtBat` (`server/engine/phases/defenseSetup.js`) compares the current alignment signature (sorted `slotKey:cardId` join over the lineup) against `team.lastAcknowledgedAlignmentSig` — stamped by `handleDefenseSetupCommit` after each accept. Match → skip the modal and fall through to `enterPreAtBat`. Any sub or position swap shifts the signature naturally and re-prompts on the next defensive half. The "no native arrangement possible" banner inside the modal now only appears the first time the user has to acknowledge a forced-OOP alignment, not every half-inning.
- **App-wide mobile interactions pass (May 2026)** — Beyond CSS, made every drag-or-hover interaction work on touch:
  - **TeamBuilder**: dropped the `!slot` click guard so filled lineup/starter slots are tappable for replace. `addToSlot` already replaces on UNIQUE_SLOTS, so tap-replace works for free. Mobile-only ✕ button on each filled card (lineup, starters, bullpen, bench) calls `removeCard`. Mobile-only ←/→ arrows on lineup cards reorder `cardOrder`; on starter cards reorder via `setStarterOrder`. Bullpen and bench have no slot identity so they get ✕-only — no reorder.
  - **CardCatalog**: wired up the long-dead `onAddCard` prop. Tapping a catalog card now actually adds it to the active slot (this never worked, even on desktop — drag was the only path). Click-to-add and drag-to-add coexist on desktop; touch users use tap exclusively.
  - **DraftPage SetLineupScreen**: layered tap-to-select on top of the existing HTML5 drag-drop. New `pickedCard: { kind: 'pos' | 'bat' | 'rot'; cardId }` state — picked card gets gold ring (`.setlineup-slot.picked`); other cards in the same row highlight as tap targets (`.setlineup-slot.tap-target`); cross-row taps are no-ops (positions / batting-order / rotation are different views of the same hitters, swapping cross-row doesn't make sense). Single `placePicked(kind, targetCardId)` helper dispatches to the right swap function (`swapPositions` / `reorderBatting` / `reorderRotation`). Body-level `onClick` handles deselect-on-outside-tap. Desktop drag still works alongside tap.
- **App-wide mobile pass (May 2026)** — Every page outside the in-game flow got a `(max-width: 899px)` mobile-portrait pass. Coverage: LoginPage, MainMenu, LineupsPage, TeamBuilder (+ FilterBar, CardCatalog, RosterPanel, BenchPanel, LineupBar), LobbyPage (+ SeriesCard), DraftPage (+ SetLineupScreen), StatsPage, RulesPage, SimulationPage, PricingPage. Common patterns applied: 16px+ font on text inputs (prevents iOS auto-zoom on focus); 40-48px min-height on buttons (thumb tappable); search/filter rows wrap or stack; tabs scroll horizontally when they would overflow; tables stay native with `overflow-x: auto` rather than reflowing rows (column count too high to make stacked-card layout legible); large modals (create-game, stats game-detail) become full-viewport with × icon close. **TeamBuilder** keeps the desktop 3-region grid (catalog top-left + sidebar right + lineup-bar bottom) on mobile, just sized down: sidebar is a fixed 116px column, `--card-w` is locked at 92px, the lineup-slots row scrolls horizontally (`flex-wrap: nowrap` + `overflow-x: auto` on `.lineup-slots` directly so cards don't compress). No tab toggle — everything stays visible, picking a slot just sticky-banners the catalog with the filter context. **DraftPage** stays single-column with a different strategy: the right-side roster mini moves above the pool (key reference info) via `order: 1`, the pool card grid locks to 3 cols, and the pool controls become sticky.
- **Unified ModalFrame + AlignmentEditor tap-to-select (May 2026)** — All in-game modal chrome (panel, header, close, scroll, sticky footer) consolidated into one `<ModalFrame>` component. `SubstitutionModal`, `DefenseSetupModal`, and `BullpenPanel` migrated to use it; their CSS files now contain only body-content rules (the dead `.sm-overlay` / `.dsm-overlay` / `.bp-header` / `.bp-close` / `.bullpen-panel` / `.away-panel` / `.home-panel` rules were stripped). BullpenPanel changes from a `position: absolute` corner-anchored side-panel to a centered modal with backdrop, matching the other in-game popups visually. The `.overlay-panel*` chrome (BoxScore / GameLog / DiceRolls) and the DefenseSetupModal opponent-waiting card stay separate — they're not modals proper. Same release: `AlignmentEditor` swapped HTML5 drag-and-drop for tap-to-select (iOS Safari long-press-to-drag was unreliable). State renamed `dragCardId` → `pickedCardId`; cells stop click propagation so the root container's onClick deselects on outside-tap. Picked card gets a gold ring (`.ae-cell-picked`); other cells highlight as drop targets (`.ae-cell-droptarget` / `.ae-cell-dropbad`).
- **Mobile sidebar redesign — rolls/result column + cropped diamond (May 2026)** — Right side of the diamond row is now a 2-column × 3-row grid (`.gb-m-side`, ~3.5 strip-cells wide). Roll boxes (left half) replace the bottom DiceSpinner; result indicator (middle row, spans both columns) shows PITCHER ADV / BATTER ADV in user-perspective green/red. Per-side roll routing in GameBoard.tsx — `state.lastRollType` + `halfInning` decides which side's box updates. Diamond viewBox cropped from `360 145 680 620` → `360 145 545 620` to remove the empty grass area to the right of B1/B2 (no SidebarPitcher shrinkage; bases stay roughly the same on-screen size). Bottom action bar simplified to buttons-only, fixed 150px height. Series info moved from sidebar middle to the menu sheet's header (`.gb-m-menu-series`).
- **Modal mobile UX pass (May 2026)** — All in-game popups optimized for portrait phones with always-visible close buttons. `.overlay-panel` (BoxScore + GameLog + DiceRolls) restructured to flex column + sticky header + scrollable `.overlay-panel-body`. CardTooltip rewritten for touch — centered (was bottom-sheet), tap backdrop, × in corner, `pointer-events: auto`. BullpenPanel restructured with sticky header + × close + `.bp-body` scroll container. SubstitutionModal already had a sticky header; mobile CLOSE text replaced with × icon via `font-size: 0` + `::before '✕'`. DefenseSetupModal has no close (forced action), but `.ae-actions` becomes `position: sticky; bottom: 0` on mobile so the ACCEPT button is always reachable. Mobile menu sheet got an × in the corner alongside tap-outside-to-dismiss.
- **Mobile portrait layout for GameBoard (April 2026)** — `GameBoard.tsx` branches on `(max-width: 899px)` to render a stacked HTML/grid layout instead of the 1400×950 SVG. Sub-components (Scoreboard, LineupPanel, TopBarControls, GameLogFooter) each grew a `layout?: 'svg' | 'html'` prop; Diamond was extracted into its own component with the original SVG coordinate system, wrapped in a cropped-viewBox `<svg>` on mobile. Desktop rendering is unchanged. ActionButtons/DiceSpinner stay SVG even on mobile (wrapped in their own scaled viewBox cells). Polish/tab UX still pending.
- **Draft mode (April 2026)** — full snake-draft alternative to picking lineups. 20 picks per side, constraint engine with bipartite matching + budget LB, dedicated DraftPage with FilterBar and hover tooltips, drag-drop set-lineup screen, server-authoritative validation. Drafted lineups preserved in `state.homeLineup` so series games 2+ inherit them. Migration: `supabase-migration-draft-mode.sql`.
- Reconnection handling: exponential backoff, opponent disconnect popup, action blocking during disconnect, player_joined broadcast on reconnect
- GameLog overlay rendered in GameBoard (toggle via top-right button)
- Box score with full batting/pitching stats (AVG, OBP, SLG, OPS, ERA, WHIP, W/L/SV)
- SVG d20 number spinner replacing 3D dice-box library (accurate rolls for both clients)
- Dice animation for all d20 rolls (pitch, swing, fielding/DP, extra base, steal, bunt)
- User-perspective colors throughout (green=good for me, red=bad)
- Live scoreboard with gold current-inning highlighting
- Card metadata in tooltips (team, year, edition, points, hand, card number)
- Stats saved to Supabase with card metadata in player names
