# Expert Mode (Strategy Cards) — Implementation Plan

> **Status:** design / spec only. No code in this scope has been written yet. This document is the source of truth for the future build; reference back here when picking up the work.

## 1. Executive summary

MLB Showdown 2004/2005 has an optional **Expert ruleset** layered on top of the Advanced rules. It introduces a 175-card pool of **Strategy Cards** that each player picks a personal deck from before the game, then draws and plays during the game to swing outcomes, counter opponent plays, or trigger one-time effects.

This document is the full implementation plan: data model, engine changes, UI changes, phase-by-phase rollout, and open design questions. It assumes the current Advanced engine (already shipped) as the baseline.

**Net effort estimate:** 4-5 weeks of focused work for a v1 covering ~90% of cards. The remaining ~10% (the most complex hidden-info / chart-mutation / multi-step-interactive cards) is another 2-3 weeks for polish.

**Net engine impact:** every dice roll grows a "response window" wrapper. Roughly: today's 8-phase at-bat sequence balloons to ~24 phases. Persistent card attachments add a new layer of modifiers to pitch/swing/fielding math. New WebSocket actions for card play and hand-peek interactions.

---

## 2. Goals & non-goals

### Goals

- Player can build a strategy-card deck inside the existing team builder.
- Per-game opt-in: a checkbox in the create-game modal turns Expert mode on or off for that game / series.
- Lineup mode + Expert AND Draft mode + Expert both work.
- ~90% of the 175 cards playable on v1. Cards that are too complex are surfaced as "not yet implemented" in the deckbuilder so players know what they can't use.
- Card play feels live (interactive response windows, not async). Default 30s response timer per window.
- All hand state is server-authoritative — clients only see their own hand and the public discard piles.

### Non-goals (v1)

- No tournament-level rule enforcement (e.g. banlists, specific card-combo limits).
- No real-time race correction beyond the standard response timeouts.
- No retrospective replay of strategy decisions in the box score (game log notes plays, but no "back up and rewind").
- No AI opponent or single-player Expert mode.

---

## 3. Glossary

| Term | Meaning |
|---|---|
| **Strategy Card** | A 175-card pool, separate from player cards (hitters/pitchers). Each card has type (Off/Def/Util), WhenPlayed timing trigger, and Description (effect text). |
| **Off / Def / Util** | Played by Batting team / Fielding team / Either team. 72 / 69 / 34 respectively. |
| **Deck** | A player's personal selection from the pool. Typically 25 cards. Duplicates allowed up to a per-card cap (usually 2). |
| **Hand** | Cards drawn from deck currently held privately. Default 5-card limit. |
| **Discard pile** | Used cards. Public knowledge. |
| **Response window** | A new phase the server enters after specific events (rolls, results, subs) where both players can play a strategy card or pass. Stack-like — plays interleave until both pass. |
| **Attachment** | A persistent strategy card "left on" a player; modifies that player's rolls until a removal condition is met. |
| **Speed letter** | The printed A/B/C grade on hitter cards, derived from numeric speed: A ≥ 18, B 13-17, C ≤ 12. Several strategy cards key off this. |

---

## 4. Card mechanics audit summary

(Derived from a full pass over `simulation/strategy_cards.json`. Details in §6 below.)

| Category | Count | Notes |
|---|---|---|
| Total cards | 175 | 72 Off / 69 Def / 34 Util |
| Distinct WhenPlayed timings | 46 | Top 5 cover ~70%: "before the pitch" (63), "at any time" (23), "after 3rd out" (8), "on any out result" (7), "on a FB result" (6) |
| Roll modifiers (+N or −N) | 75 | 47 add, 28 subtract — applied to pitch / swing / fielding / steal rolls |
| Outcome conversions | 52 | Force-change an outcome (FB → SO, DB → HR, etc.) |
| Rerolls | 28 | Re-roll pitch or swing |
| Card economy | 58 discard / 19 draw | Hand management primitives |
| Icon-conditional bonuses | 43 | "If pitcher has CY, also do X" — RY shows up in 4 cards (so RY does matter in Expert) |
| Speed-letter checks | 6 | A/B/C-grade conditional effects |
| Persistent attachments | 16 | "Leave this on your pitcher until [condition]" — modify pitch/swing math for the duration |
| Hidden-info / hand peek | 17 | Look at opponent's hand, force discards, set-aside plays |
| Deck manipulation | ~10 | Reveal top N, search, shuffle |
| Counter-play (stackable) | 6 | Great Addition ↔ Robbed!, Superstar ↔ 25th Man, etc. — stack-like resolution |

---

## 5. Architecture overview

### 5.1 Engine layering

The current game engine has phases like `pre_atbat`, `defense_sub`, `pitch`, `swing`, `result_icons`, `baserunning`, etc. Expert mode does **not** replace any of these. It wraps them with response windows and adds a card-effect resolution sub-phase that can fire at many points.

```
Without Expert:
  pre_atbat → defense_sub → pitch → swing → result_icons → baserunning → next batter

With Expert:
  [response_window: before pre_atbat]
  pre_atbat
  [response_window: before defense_sub]
  defense_sub
  [response_window: before pitch]
  pitch (roll happens, server holds tentative outcome)
    [response_window: after pitch roll, before commit]
    (cards here can reroll/modify the pitch; if any are played, response continues)
  pitch commits
  [response_window: before swing]
  swing (similar tentative → commit pattern)
    [response_window: after swing roll, before result applies]
  result determined (incl. icon resolution)
    [response_window: on this specific outcome (e.g. "on a FB result")]
  baserunning
    [response_window: after baserunning, before extra-base attempts]
  ... and so on
  [response_window: after the at-bat]
  next batter
```

### 5.2 Response window semantics

When the server enters a response window:

1. Both players are notified with the window context (window id, allowed timings).
2. Defense goes first by convention. They can either:
   - Play a card whose WhenPlayed matches this window
   - Pass
3. After defense plays/passes, offense gets a chance (same options).
4. If either player played a card, the window stays open and the OTHER player gets another response chance — recursing until both pass consecutively.
5. After both pass, the window closes and the originating event continues (e.g. the pitch commits, the result applies, etc).
6. Each player has a default 30-second timer per response chance. Timer expiration = auto-pass.

This is a Magic-the-Gathering-style stack but simpler (cards generally resolve in LIFO order; the spec doesn't have nested "in response to" priorities beyond the implicit one).

### 5.3 Card effect DSL

Each of the 175 cards translates to one or more **effect primitives**. Card data gains a `mechanics` field that's a structured representation of what the effect does. Examples:

```ts
// "Great Addition" — Discard a card. Add +1 to any roll. If your player has RY, +2.
{
    id: 'great-addition',
    name: 'Great Addition',
    cost: [{ type: 'discard', count: 1 }],
    target: { selector: 'lastRoll' },
    effects: [
        { type: 'modifyRoll', amount: 1, conditional: { ifIconOnSelf: 'RY', overrideAmount: 2 } }
    ],
    whenPlayed: ['anyRoll', 'afterRollBeforeCommit'],  // window matchers
}

// "Out Pitch" — Leave on pitcher; change one out type to another.
{
    id: 'out-pitch',
    name: 'Out Pitch',
    cost: [],
    target: { selector: 'ownPitcher' },
    effects: [
        { type: 'attach', durationCondition: 'endOfGame',
          modifiers: [{ type: 'chartMutateOutType', userChoice: 'fromOutType', userChoice2: 'toOutType' }] }
    ],
    whenPlayed: ['afterOneTwoThreeInning'],
}
```

The DSL needs about 12-15 distinct primitive types (see §7.3 below).

### 5.4 Network protocol

New WebSocket actions (client → server):

| Action | Payload | When |
|---|---|---|
| `PLAY_STRATEGY_CARD` | `{ cardInstanceId, target?, choices? }` | During a response window |
| `PASS_RESPONSE` | `{}` | During a response window |
| `MULLIGAN_HAND` | `{}` | After initial deal, before game starts |
| `RESPOND_TO_PEEK` | `{ pickedCardIds }` | When opponent's card requires you to make a forced choice |

New broadcasts (server → both clients):

| Broadcast | Payload | Trigger |
|---|---|---|
| `STRATEGY_DECK_INITIALIZED` | `{ deckSize, handSize }` (you also receive your own hand contents privately) | Game start |
| `STRATEGY_CARD_DRAWN` | `{ cardInstanceId, cardId? }` — id only if drawn by you | Per-inning draw or forced draw |
| `STRATEGY_CARD_PLAYED` | `{ playerId, cardInstanceId, cardId, targets, choices }` | Card played publicly |
| `RESPONSE_WINDOW_OPENED` | `{ windowId, timingTags, whoseTurnFirst, allowedCardIds }` | Phase entered |
| `RESPONSE_WINDOW_CLOSED` | `{ windowId, stackOfPlayedCards }` | All passed |
| `PEEK_HAND_TO` | `{ playerId, cardIds }` — only sent to the peeking player | Hidden-info cards |

### 5.5 State additions

`games.state` (JSONB) gains:

```ts
// Per-team strategy state
homeTeam: {
    // ... existing fields ...
    strategyDeck?: StrategyCardInstance[];        // ordered draw stack
    strategyHand?: StrategyCardInstance[];        // private to player (server filters before broadcast)
    strategyDiscard?: StrategyCardInstance[];     // public
    strategyAttachments?: AttachedCard[];         // active "leave on X" cards
}

// Per game
expert?: {
    enabled: boolean;
    handSize: 5;
    deckSize: 25;
    currentResponseWindow?: ResponseWindow;
    responseStack?: StrategyCardPlay[];  // resolved plays this window, LIFO order
};
```

```ts
type StrategyCardInstance = {
    instanceId: string;   // unique per game (UUID); separate from card id since duplicates exist
    cardId: string;       // links back to the catalog
};

type AttachedCard = {
    cardId: string;
    instanceId: string;
    attachedToCardId: string;   // the player card it's attached to
    appliesTo: 'pitcher' | 'batter' | 'fielder' | 'team';
    removeCondition: RemoveCondition;
    modifiers: AttachmentModifier[];
    choicesMadeAtPlay?: any;    // e.g. "Out Pitch" stores the chart edit
};

type RemoveCondition =
    | { kind: 'endOfGame' }
    | { kind: 'endOfInning' }
    | { kind: 'afterFirstHit' }       // common condition
    | { kind: 'afterFirstWalk' }
    | { kind: 'afterAnyBaserunner' }
    | { kind: 'afterFirstHitOrWalk' }
    | { kind: 'afterPlayerSubbedOut' }
    | { kind: 'afterSpecificOutcome', outcome: OutcomeName };
```

### 5.6 Database changes

Migration adds:

```sql
ALTER TABLE public.games ADD COLUMN expert BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE public.series ADD COLUMN expert BOOLEAN NOT NULL DEFAULT FALSE;
```

No schema change to `lineups` — strategy deck is stored as `lineups.data.strategyDeck = StrategyCardInstance[]` (JSONB, free shape).

No schema change to game state — Expert state lives inside `games.state` JSONB.

---

## 6. Card-by-card mechanics inventory

A full catalog of WhenPlayed timing categories. For the v1 build, every card needs to translate cleanly to a row here.

### 6.1 Pre-pitch windows

Triggered after `pre_atbat` and `defense_sub` are done; before the pitch roll commits.

- **"Play before the pitch"** (63 cards) — open the window once before the pitch roll. Defense plays first, then offense. Most cards in this category are roll modifiers, batter swaps, pitcher attachments, conditional bonuses.

### 6.2 Roll windows

After a roll is made but before it's committed, both players can play a card to modify or reroll.

- **"Play on any die roll"** (2) — both players responsive
- **"Play before any die roll"** (2) — fires preemptively; modifies the upcoming roll
- **"Play before your batter's swing is rerolled"** (1) — niche
- **Roll-result-specific** (many "Play on a X result" cards) — gated on the specific outcome that just resolved

### 6.3 Outcome windows

After the swing chart maps to an outcome (SO/GB/FB/PU/W/S/SPlus/DB/TR/HR), but before baserunning applies.

| Outcome window | Count |
|---|---|
| "On any out result" (PU, SO, GB, FB) | 7 |
| "On a FB result" | 6 |
| "On a SO result" | 2 + 1 ("after a SO result") |
| "On a GB result" | 2 |
| "On a PU result" | 2 |
| "On a BB result" | 2 + 2 ("after a BB result") |
| "On a 1B or 1B+ result" | 2 |
| "On a 1B+ or 3B result" | 1 |
| "On a 2B result" | 2 |
| "On a 2B result on the batter's chart" | 2 |
| "On a 1B result on the pitcher's chart" | 2 |
| "On a 1B or 2B result on the pitcher's chart" | 4 |
| "On a SO result on the batter's chart" | 1 |
| "After any hit result" | 2 |
| "After a HR result" | 3 |
| "After a double-play attempt" | 1 |
| "After a successful double-play attempt" | 3 |
| "After an extra-base attempt" | 3 |

### 6.4 Reactive / event windows

Triggered after specific game events.

- **"After the third out of an inning"** (8) — between halves; persistent cleanup, draw effects, etc.
- **"After any substitution"** (3)
- **"After a SO result"** (4) — distinct from "on a SO" because it fires after the result, not before
- **"After an intentional walk"** (1)
- **"After a stolen base attempt"** (similar count, exact phrasing varies)

### 6.5 Any-time windows

- **"Play at any time"** (23) — fires in ANY response window. These are the most flexible cards; usually card-economy or peek cards.

---

## 7. Effect primitive DSL

Every card translates to one or more of these primitives. The engine implements each primitive once; cards compose them.

### 7.1 Cost primitives

| Type | Params | Effect |
|---|---|---|
| `discard` | `{ count, choice: 'self' \| 'random' \| 'opponentPicks' }` | Remove cards from playing-team hand |
| `discardOpponent` | `{ count, choice: 'random' \| 'self' }` | Force opponent discard |
| `requireIcon` | `{ icon, onPlayer }` | Prerequisite, not a cost — playable only if condition met |
| `requirePoints` | `{ minPoints \| maxPoints, onPlayer }` | "Play only on a player worth 500+ points" |

### 7.2 Roll modifier primitives

| Type | Params | Effect |
|---|---|---|
| `modifyRoll` | `{ amount: number, target: 'pitch' \| 'swing' \| 'anyRoll' \| 'fielding' \| 'steal', sign?: 'auto' }` | Add or subtract from a roll |
| `rerollRoll` | `{ target }` | Force the indicated roll to be rolled again |
| `forceOutcome` | `{ outcome: OutcomeName, charts?: 'either' }` | Replace the chart-mapped outcome wholesale |
| `convertOutcome` | `{ from: OutcomeName[], to: OutcomeName }` | Conditional outcome change (e.g. DB → HR) |

### 7.3 Card economy primitives

| Type | Params | Effect |
|---|---|---|
| `drawCard` | `{ count }` | Self draw |
| `drawCardOpponent` | `{ count }` | Opponent draws |
| `revealOpponentHand` | `{ count? }` | Look at opponent's hand (count = how many) |
| `forceDiscardOpponent` | `{ count, choice: 'self' \| 'random' }` | Make opponent discard |
| `searchDeck` | `{ public: boolean, then: 'putInHand' \| 'putAside' }` | Deck search |
| `revealTopN` | `{ count, then: 'opponentPicks' \| 'selfPicks' \| 'discard' }` | Top-of-deck reveal mechanics |
| `setAside` | `{}` | Move a card to a temporary set-aside zone (Revelation) |
| `playSetAside` | `{}` | Play a previously set-aside card |
| `shuffleDeck` | `{}` | Shuffle |

### 7.4 Attachment primitives

| Type | Params | Effect |
|---|---|---|
| `attachToPlayer` | `{ target: 'ownPitcher' \| 'opponentPitcher' \| 'currentBatter', removeCondition, modifiers }` | Persistent "leave on player" |
| `chartMutateOutType` | `{ from: 'PU'\|'SO'\|'GB'\|'FB', to: 'PU'\|'SO'\|'GB'\|'FB' }` | Out Pitch family — rewrites a chart slot for the rest of the attachment's duration |
| `multiplyChartRange` | `{ outcome, multiplier }` | (Rare) chart range scaling |

### 7.5 Conditional / branching primitives

| Type | Params | Effect |
|---|---|---|
| `if` | `{ condition: Condition, then: Effect[], else?: Effect[] }` | Branching |
| `ifIconOnTarget` | `{ icon, target, then: Effect[] }` | Common: "if player has RY, do X" |
| `ifSpeedLetter` | `{ target, letter: 'A'\|'B'\|'C', then: Effect[] }` | Speed-letter conditional |
| `ifPointsThreshold` | `{ target, op: '>=' \| '<=', value, then: Effect[] }` | Point-cost conditional |
| `ifGameState` | `{ check: 'losing' \| 'winning' \| 'tied' \| 'inning>=' \| 'basesEmpty' \| ..., then: Effect[] }` | Game-state-conditional |

### 7.6 Player / runner manipulation primitives

| Type | Params | Effect |
|---|---|---|
| `forceSteal` | `{ runner, base }` | Auto-resolve a steal attempt |
| `cancelStealOption` | `{}` | "Runners with Speed C can't try extra bases" — block a future option |
| `advanceRunner` | `{ runner, bases }` | Force advancement |
| `outRunner` | `{ runner }` | Force out |
| `forceBunt` | `{}` | Auto-bunt resolution |

### 7.7 Sub primitives

| Type | Params | Effect |
|---|---|---|
| `forcePitcherChange` | `{}` | (Rare) trigger an immediate pitching change |
| `cancelSub` | `{}` | (Maybe — if some cards undo a sub; need to verify) |

### 7.8 Counter / response primitives

| Type | Params | Effect |
|---|---|---|
| `inResponseTo` | `{ tag: 'rollModifier' \| 'reroll' \| ... }` | Constrains when this card can be played to only stack on top of certain card types |

---

## 8. Phase-by-phase implementation plan

Each phase is independently shippable (gates additional features but doesn't break what's already there).

### Phase 0: Pre-work and data preparation

**Duration:** 2-3 days

**Deliverables:**

1. **Card mechanics translation** — manual pass through all 175 cards. Translate each from natural-language `Description` to the DSL primitives in §7.
   - Add `mechanics` field to each strategy card in `simulation/strategy_cards.json`
   - Mark unimplementable / out-of-scope cards with `implemented: false`
   - Expected outcome: ~155 cards marked as implementable, ~20 as "not yet"
   - Time budget: 4 hours of careful reading + 4 hours of DSL writing

2. **DSL type definitions** — `game/src/types/expert.ts` with TypeScript types for every primitive, condition, target, modifier, etc.

3. **Speed letter helper** — `game/src/data/speedLetter.ts` exports `speedLetterFor(numericSpeed: number): 'A' | 'B' | 'C'`. Used by the 6 speed-conditional cards and any future feature.

4. **Schema migration prepared** (NOT applied yet) — `game/supabase-migration-expert-mode.sql` adds the `expert` boolean to games + series.

5. **Update CLAUDE.md** — add a "Strategy Cards (Expert Mode)" section flagged as "in progress" so any future Claude session knows the context.

**Test:** Mechanics translation has a validator script that walks `strategy_cards.json` and asserts every implemented card has a well-formed `mechanics` field. Lives in `game/scripts/validate-strategy-mechanics.ts`.

---

### Phase 1: Data model + deck builder

**Duration:** 3-4 days

**Deliverables:**

1. **Deck data model** in `lineups.data.strategyDeck`:
   ```ts
   strategyDeck?: {
       cards: { cardId: string; count: number }[];  // deduped form
       built: boolean;  // false if empty / placeholder
   };
   ```

2. **Deck builder UI** in TeamBuilder. New section "Strategy Deck" alongside the existing roster sections:
   - Catalog grid of all 175 cards filtered by year/expansion/type/search
   - Each card tile shows name, type pill, points cost (cards have a points value embedded in description; we don't need to track separately)
   - Click to add (up to 2 of any card)
   - Removed/added counter
   - Validation: 25 cards total, max 2 of any card
   - Visual indicator on cards marked `implemented: false` — greyed out, tooltip "not yet implemented"

3. **Deck validation** in `game/src/logic/strategyDeckRules.ts`:
   ```ts
   export function validateStrategyDeck(deck: StrategyDeck): { valid: boolean; errors: string[] };
   ```
   Mirrors the existing `validateTeam` pattern.

4. **LineupsPage display** — invalid decks show "deck incomplete" alongside the existing lineup validation badge.

5. **LobbyPage filter** — lineups without a valid strategy deck are disabled in the picker IF the game is created with Expert enabled. Same "Can't play — strategy deck not built" message pattern used today for invalid lineups.

**Files touched:**
- `game/src/types/expert.ts` (new — type definitions)
- `game/src/logic/strategyDeckRules.ts` (new — validation)
- `game/src/components/builder/StrategyDeckSection.tsx` (new — deckbuilder UI)
- `game/src/components/builder/StrategyDeckSection.css` (new)
- `game/src/pages/TeamBuilder.tsx` (integrate the new section)
- `game/src/pages/LineupsPage.tsx` (display deck validity)
- `game/src/pages/LobbyPage.tsx` (gate Expert games on deck-built lineups)

**Test plan:**
- Manual: build a 25-card deck, save lineup, reload, verify deck persists
- Unit tests for `validateStrategyDeck` — empty deck, 24 cards, 26 cards, 3 copies of same card, valid deck
- E2E (manual): create a lineup with no deck, attempt to create Expert game, verify filter

**Done criteria:** Player can build a strategy deck and save it. The deck doesn't yet affect any game (no Expert games exist yet). Pure data prep.

---

### Phase 2: Core engine — response windows + simple primitives

**Duration:** 5-7 days

This is the structural foundation. After this phase, ~40-50% of cards are playable (roll modifiers, rerolls, simple forced outcomes, draw/discard).

**Deliverables:**

1. **Response window phase wrapper** in `server/engine/expertMode.js`:
   - New phase id `response_window` injected before/after every existing phase
   - State carries `currentResponseWindow: { windowId, timingTags, whoseFirst, passes }` 
   - Resolves cards in LIFO order from a stack
   - 30s timer (server-side) per response slot; expiration = auto-pass
   - When both consecutive players pass, window closes and game advances

2. **Card-effect resolver** in `server/engine/expert/effectEngine.js`:
   - Implements primitives: `modifyRoll`, `rerollRoll`, `forceOutcome`, `convertOutcome`, `drawCard`, `discardCard`, `shuffleDeck`
   - Each primitive operates on the game state and returns a new state (pure-ish — matches existing engine style)

3. **Card play handler** in `server/index.js`:
   - New WS action `PLAY_STRATEGY_CARD` validated against the current response window's timing tags
   - Validates card is in player's hand, costs paid, prerequisites met
   - Server resolves card effects, broadcasts new state

4. **Server: deck initialization** at game start when Expert is enabled:
   - Shuffle each player's deck (seedrandom + game id for determinism)
   - Deal initial hands
   - Send each player only their own hand (filter in broadcast)

5. **Draw cadence** — draw 1 card at the start of each half-inning, up to hand-size cap.

6. **Client: in-game hand display** in `GameBoard.tsx`:
   - Player's own hand visible (face-up to them only)
   - Click a card to attempt to play
   - Server validates and either accepts (broadcast confirms) or rejects with reason

7. **Client: response window UI**:
   - When server announces a window, show "Strategy Phase" banner
   - Show pass button + list of currently-eligible cards in hand (filtered by timing tags)
   - Timer countdown visible
   - Played cards animate into the discard pile

**Files touched:**
- `server/engine/expertMode.js` (new)
- `server/engine/expert/effectEngine.js` (new — primitive implementations)
- `server/engine/expert/responseWindow.js` (new — window state machine)
- `server/engine/phases/*` (many) — each phase emits `response_window` events before / after
- `server/index.js` (new WS actions)
- `game/src/types/expert.ts` (extended)
- `game/src/components/game/StrategyHand.tsx` (new)
- `game/src/components/game/StrategyHand.css` (new)
- `game/src/components/game/ResponseWindowBanner.tsx` (new)
- `game/src/components/game/GameBoard.tsx` (integrate hand + response banner)
- `game/src/components/game/gameBoardMobile.css` (mobile placement for hand + banner)

**Test plan:**
- Unit tests on `effectEngine.js` for each primitive
- Integration test: simulate a 1-card "Great Addition" play that adds +1 to a swing roll
- Integration test: response window with both players playing cards back-to-back

**Done criteria:** A simple Expert game can be played end-to-end using only roll-modifier and draw/discard cards. Persistent attachments and hidden-info don't work yet.

---

### Phase 3: Persistent attachments + chart mutation

**Duration:** 5-7 days

After this phase, ~70% of cards work. Adds the "leave on player" family and Out Pitch chart-rewrite.

**Deliverables:**

1. **Attachment state** in the game state:
   - `team.strategyAttachments: AttachedCard[]` per team
   - Each attachment carries a remove condition, modifier list, and choices made at play time

2. **Modifier application** in the pitch/swing/fielding math:
   - `server/engine/phases/pitch.js` — adds `pitcherModFromAttachments(state, pitcher)` to the effective-control calc
   - `server/engine/phases/swing.js` — same for swing roll bonuses
   - `server/engine/fielding.js` — fielding modifiers
   - `server/engine/phases/steal.js` — steal modifiers

3. **Attachment removal** — after every relevant event, walk attachments and remove those whose condition fired (first hit allowed, first walk, inning end, game end, etc).

4. **Chart mutation** — Out Pitch family:
   - `server/engine/expert/chartMutate.js` — applies the user's chart edit choice at play time, stores the resulting modified chart on the attachment
   - Pitch/swing chart resolution honors the per-game modified chart instead of the original card chart
   - On removal, original chart is restored

5. **UI: attached cards on player**:
   - In `LineupPanel.tsx` and `Diamond.tsx`, show a small icon strip below the pitcher card listing active attachments
   - Hover tooltip on the icon → show the card name + its current effect

6. **Implement the 16 attachment cards**: Locate, Superior Talent, Chin Music, En Fuego!, Punched Out, Helping Himself, Role Player, Scuffling, Steal the Sign, 6-4-3, Out Pitch, Shut the Door, Working the Edge, Momentum Swing, Shelled, Superior Athlete.

**Files touched:**
- `server/engine/expert/attachments.js` (new — attachment state machine)
- `server/engine/expert/chartMutate.js` (new)
- `server/engine/phases/pitch.js`, `swing.js`, `fielding.js`, `steal.js` (integrate attachment modifiers)
- `server/engine/phases/baserunning.js` (trigger removal-condition checks)
- `game/src/components/game/LineupPanel.tsx` (attachment icon strip)
- `game/src/components/game/Diamond.tsx` (same on the diamond view)

**Test plan:**
- Unit tests for each attachment removal condition (firstHit, firstWalk, endOfInning, endOfGame)
- Integration test: Shut the Door applied → +2 control until first hit → first hit happens → attachment removed
- Unit test for chart mutation: Out Pitch changes FB → SO; verify pitch resolution lands on SO when chart would have given FB

**Done criteria:** All 16 persistent-attachment cards work correctly with their removal conditions. Out Pitch's chart rewrite persists across at-bats and reverts at game end.

---

### Phase 4: Hidden information + counter stacking

**Duration:** 5-7 days

After this phase, ~90% of cards work. Adds the hand-peek and stack-counter families.

**Deliverables:**

1. **Hidden-info protocol** — new client → server interactive flows:
   - `REVEAL_HAND_TO_OPPONENT` — server broadcasts opponent hand to one specific player (private channel)
   - `PICK_CARDS_FROM_REVEAL` — peeking player picks N from the revealed hand, server forces those discards (or sets aside)
   - `RESPOND_TO_PEEK` — defender chooses (in some cards) which of their cards to show

2. **Set-aside zone** — temporary card location:
   - `team.strategySetAside: StrategyCardInstance[]`
   - Cards land here when forced by Revelation / Out of Sync etc.
   - Owner can play them on a later trigger; otherwise discarded at the specified expiry

3. **Counter stack semantics**:
   - When a card is played that modifies a roll OR another card's effect, the response window stays open EXTRA — opponent gets a chance to respond to THAT card, not just the original event
   - Resolution is LIFO from the stack
   - Stack depth cap: 5 (prevents pathological loops)
   - Each card on the stack carries its full target/choice payload; only resolves when the stack pops

4. **Implement the 17 hidden-info / peek cards** plus the 6 counter cards (Great Addition, Robbed!, Superstar, 25th Man, and any others discovered).

5. **UI: peek modal**:
   - When the server tells you to look at opponent's hand, a centered modal appears with the cards visible
   - Click N cards (per the active card's instructions) to confirm
   - On confirm, server broadcasts the picks (only the picks, not the full hand) and the modal closes

**Files touched:**
- `server/engine/expert/hiddenInfo.js` (new — peek + reveal protocol)
- `server/engine/expert/counterStack.js` (new — stack management on top of response windows)
- `server/index.js` (new WS actions for peek/pick interactions)
- `game/src/components/game/PeekHandModal.tsx` (new)
- `game/src/components/game/PeekHandModal.css` (new)
- `game/src/components/game/StrategyHand.tsx` (extend for set-aside zone display)
- `game/src/components/game/StrategyStack.tsx` (new — visualizes the current stack of unresolved cards)

**Test plan:**
- Manual: Revelation while losing → see opponent hand → pick one → set aside → next inning, play it
- Manual: stack 3 cards — Great Addition (+1), Robbed (−1), Great Addition (+1) — verify resolution math
- Manual: stack depth cap rejects a 6th card with a clear message

**Done criteria:** All 17 hidden-info cards and all 6 counter cards work correctly. Stack resolution math is provably correct via unit tests on the engine.

---

### Phase 5: Mode integration

**Duration:** 3-4 days

After this phase, Expert games can be CREATED from the lobby and PLAYED end-to-end. The structural pieces above are wired together.

**Deliverables:**

1. **Apply DB migration** — add `expert` boolean to games + series. Default `FALSE`. Tested on dev project first (Supabase branching feature is available via MCP).

2. **Create-game modal** — new checkbox "Enable Strategy Cards (Expert rules)":
   - Help text inline: "Both players need a strategy deck built for their selected lineup. 25 cards per deck."
   - When checked, the lineup picker filters out lineups without a built deck
   - When checked, both players see deck draw + hand display once the game starts

3. **Game state initialization** — when `games.expert = true`:
   - On both players ready, server initializes strategy decks (shuffle, deal initial hands)
   - State carries `expert: { enabled: true, ... }` block

4. **Lineup-picker integration** — extend the existing filter to also gate on strategy deck for Expert games. Re-use the "Can't play — ..." pattern from earlier work.

5. **Stats integration** — strategy card plays show up in the game log. Optionally, a per-player "Strategy cards played: 23" count in the box score.

6. **Series carry-forward** — strategy deck is part of the locked lineup snapshot for series games 2+. Both decks are re-shuffled at the start of each series game. (No carry-over of hand state.)

**Files touched:**
- `game/supabase-migration-expert-mode.sql` (applied)
- `game/src/lib/games.ts` (`createGame` accepts `expert` param)
- `game/src/lib/series/db.ts` (same for series)
- `game/src/components/lobby/CreateGameModal.tsx` (or wherever the create-game form lives — adds the checkbox)
- `game/src/pages/LobbyPage.tsx` (lineup picker filter)
- `server/index.js` (initializeGame branches on `expert` flag)
- `server/engine/init.js` (shuffles decks, deals hands, sets initial `expert` state)
- `game/src/types/game.ts` (GameRow / SeriesRow gain `expert: boolean`)
- `CLAUDE.md` (document the new mode)

**Test plan:**
- E2E: create Expert game, both players have decks built, signup, game starts, plays through 3 innings with cards, ends correctly
- Test: try to create Expert game without a deck-built lineup; verify the picker disables it
- Test: series of best-of-3 Expert games — verify decks shuffle between games, no hand state bleeds
- Test: load an in-progress Expert game from disconnect; verify hand state restores correctly

**Done criteria:** End users can play Expert games from the lobby. Expert mode is shippable.

---

### Phase 6: UI polish

**Duration:** 3-5 days

The functional implementation is done after Phase 5. This phase makes it feel finished.

**Deliverables:**

1. **Card play animation** — when a card is played, animate it from the hand to the stack zone, then (after resolution) to the discard pile. ~600ms total.

2. **Attached card icons** with hover tooltips on the player cards — shows the active attachment name + a short effect summary.

3. **Stack viewer** — when the response stack has 2+ cards, a small panel shows the cards in LIFO order with a "resolution preview" (the math that's about to happen when everyone passes).

4. **Discard pile viewer** — click either player's discard pile to see all cards played so far this game.

5. **Hand-state indicators** when it's NOT your response time — your hand is dimmed but visible, with a "waiting for opponent" subtitle.

6. **Sound effects** — card draw, card play, card discard. Matches the existing sound system in `game/src/lib/sounds.ts`.

7. **Mobile polish** — strategy hand on mobile goes in a horizontal scroll bar at the bottom (above the action bar). Peek modal full-viewport on mobile. Attached card icons collapse to a count badge with tap-to-expand.

8. **Rules tab update** — flesh out the existing "Expert Rules" tab in `RulesPage.tsx` with:
   - How Expert mode works at the meta-level
   - Deck-building rules
   - How response windows interact
   - List of unimplemented cards (so players know what's grayed out and why)

**Files touched:** `GameBoard.tsx`, `StrategyHand.tsx` (and CSS), `RulesPage.tsx`, sound files.

---

### Phase 7: Edge cases + tournament rules

**Duration:** 3 days (optional, depending on appetite)

Anything that fell through the cracks. Tournament-level rules. Specific card interactions that are weird.

**Deliverables:**

1. **Implement the remaining ~20 "not yet implemented" cards** — these are the ones where the natural-language description doesn't fit the DSL cleanly. Examples likely include:
   - `Taking a Risk` (both players flip 3 top cards, compare counts)
   - `Inside the Park Home Run` (defense fielding check with conditional outcomes)
   - `Preparation` (name a card, opponent reveals, may search their deck for it)
   - Other complex multi-step interactions

   These get one-off custom handlers in the effect engine, not pure DSL.

2. **Banlist support** — `strategy_cards.json` gains a `tournamentBanned: boolean` flag. The Create Game modal can have a "Tournament" toggle that filters bans out of legal decks. Future feature, scaffolded here.

3. **Mulligan rules** — at game start, after seeing your initial hand, you may once redraw all 5 cards (the new hand is then locked). Add `MULLIGAN_HAND` WS action.

4. **Hand-size enforcement** — at end of each inning, if a player has > 5 cards, they must discard down to 5.

5. **Series mid-game state** — what happens if a player disconnects mid-Expert-game? Already handled by the existing reconnect logic for state load, but verify the hand state restores correctly (server holds it, client re-syncs on reconnect).

6. **Cleanup any deferred items** — final pass on persistent attachments, edge-case timing, anything flaky in playtest.

---

## 9. Open design questions (needs human decision)

These need answers before scoping a build kicks off:

### Q1: Deck size and per-card cap?

Options:
- (a) 25 cards per deck, max 2 of any card (Showdown 2004/2005 default)
- (b) 30 cards, no per-card cap (less restrictive, easier to dominate with a key card)
- (c) Variable size with point cost (each strategy card has an implicit cost; deck has a budget)

**Default if not answered:** (a) — matches Showdown rulebook.

### Q2: Mulligan rules?

- (a) One free re-draw of the opening 5 (Showdown rulebook)
- (b) No mulligan
- (c) Side-deal: draw 7, choose 5 to keep

**Default:** (a)

### Q3: Card draw cadence?

- (a) 1 card at start of each half-inning (Showdown default)
- (b) 1 per inning (both halves)
- (c) 1 per at-bat (much faster card economy; potentially overpowered)
- (d) 2 at game start, +1 per inning thereafter

**Default:** (a)

### Q4: Hand size cap?

- (a) 5 max (Showdown default), discard down at end of inning
- (b) 7 max
- (c) Uncapped (let players hoard)

**Default:** (a)

### Q5: Counter-stack depth cap?

- (a) 5-card hard limit
- (b) 3-card hard limit
- (c) Unlimited (rules-purist; can deadlock at 30s/card × 10 cards = 5 minutes per at-bat)

**Default:** (a) with a 30s/card timer = max 2.5 min wait per at-bat

### Q6: Response window timer length?

- (a) 30s per response slot (lenient; better for thinking through plays)
- (b) 15s per slot
- (c) Configurable per-game in the create modal

**Default:** (a)

### Q7: Cards stay private in discard pile?

- (a) Discard pile is fully public — opponent can browse it at any time
- (b) Only your own discard pile is browsable; opponent's is hidden
- (c) Both browseable but only the top 5 cards visible

**Default:** (a) — matches Showdown convention and is the simpler engine choice.

### Q8: How to expose "unimplemented" cards in the deckbuilder?

- (a) Show them greyed out with a "not yet implemented" tooltip and disable selection
- (b) Hide them entirely (clean UI but players don't see what's missing)
- (c) Show them in a separate "Coming soon" section at the bottom

**Default:** (a)

### Q9: Should Expert games support draft mode?

Draft mode already exists for player cards. Two paths:
- (a) Yes — extend the snake draft to include strategy cards (e.g., 20 player picks + 25 strategy picks = 45 total picks)
- (b) Yes — separate strategy deck draft phase AFTER the player draft (each player picks 25 strategy cards from a shared pool of 100 or so, snake order)
- (c) No — Expert is lineup-mode-only

**Default:** (c) for v1, (b) as a stretch goal.

---

## 10. Risk register

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| Phase 2 response-window wrapper is structurally invasive — touches every phase | High | High | Build it BEFORE any specific card. Get the wrapper right with unit tests; cards layer on top |
| Card-translation accuracy — 175 natural-language descriptions to DSL | Medium | Medium | Validator script that asserts each card has a well-formed DSL. Spot-check translation with playtest |
| Hidden-info network protocol — interactive multi-step plays | High | Medium | Prototype with one card (Outmanaged) before generalizing; lock the protocol shape early |
| Stack resolution math errors — subtle order-of-operations bugs | Medium | High | Heavy unit testing on the resolver. Reference Showdown rulebook for canonical examples |
| Performance — large state per game with 175 card pool × 2 decks × 50+ attachments tracked | Low | Low | State is bounded (max ~50 attachments per game, deck/hand small); JSONB compresses well |
| Mobile UX — strategy hand fits where? | Medium | Medium | Bottom action bar already has 150px reserved; strategy hand goes ABOVE that. Plan for 100px hand strip |
| Tournament-banned card disagreement — some players want banlists | Low | Low | Add `tournamentBanned` flag; surface as a toggle in deckbuilder. Default off |
| Card text + DSL drift — players read effects on the card image but engine resolves the DSL. Bug if DSL doesn't match text | Medium | High | Display the natural-language description in the hand tooltip; player always sees the canonical text |

---

## 11. Test strategy

### Unit tests (per phase)

- **Phase 0:** validator script asserts all 175 cards have well-formed mechanics
- **Phase 1:** `validateStrategyDeck` covering all error cases
- **Phase 2:** `effectEngine` — each primitive tested in isolation
- **Phase 2:** `responseWindow` state machine — open / pass / play / close transitions
- **Phase 3:** `attachments` — each remove condition tested independently
- **Phase 3:** `chartMutate` — verify mutated chart's parseRange matches expected
- **Phase 4:** `counterStack` — LIFO resolution math, stack depth cap, race protection
- **Phase 4:** `hiddenInfo` — privacy boundaries (peek doesn't leak to other clients)

### Integration tests

- Full at-bat with 1 strategy card played and resolved
- Full at-bat with stacked counter-plays (Great Addition → Robbed → Great Addition)
- Full game with persistent attachment (Shut the Door applied, persists, removes on hit)
- Hidden-info: Revelation peek → set aside → play next inning
- Disconnect / reconnect mid-game preserves hand state

### Playtest

- Two-human game across phases 2-4 to verify the timing-window feel
- Mobile playtest for the hand display + peek modal UX

---

## 12. Schedule estimate

| Phase | Duration | Cumulative |
|---|---|---|
| 0 — Pre-work / card translation | 2-3 days | Day 3 |
| 1 — Data model + deckbuilder | 3-4 days | Day 7 |
| 2 — Core engine + simple primitives | 5-7 days | Day 14 |
| 3 — Persistent attachments + chart mutation | 5-7 days | Day 21 |
| 4 — Hidden info + counter stacking | 5-7 days | Day 28 |
| 5 — Mode integration | 3-4 days | Day 32 |
| 6 — UI polish | 3-5 days | Day 37 |
| 7 — Edge cases + tournament rules | 3 days | Day 40 |

**Realistic ship: 5-6 weeks** of full-time work for a polished Expert mode covering ~90% of cards in v1, ~100% by v1.1.

If only the structural pieces are built first (Phases 0-2, ~2 weeks), Expert is playable with the simpler cards but anything requiring persistent attachments, hidden info, or counter-play won't work. That's a valid alpha milestone.

---

## 13. Final notes

**Recommended starting move when picking this up:**

Don't jump into Phase 1. Start with Phase 0 — the card-mechanics translation work is the highest-leverage prep. Once you have all 175 cards mapped to the DSL, the engine work in Phases 2-4 becomes mostly mechanical (implement primitives one by one). The translation step is also where you'll discover edge cases that influence the DSL design — better to find them before writing any engine code.

The single biggest design choice is **the response-window phase wrapper**. Get the data model + state machine for that nailed down in Phase 0/early Phase 2 before any specific card is implemented. Everything else layers on top of it.

The single biggest UX choice is **the interactive multi-step play flow** (peek → pick → set aside → later play). Sketch the modal flow as a paper prototype before committing to the React structure. Several cards depend on this pattern feeling right.

Keep this doc updated as the build progresses — when a design decision lands (e.g., Q1-Q9 above), record the answer here and link to the commit.
