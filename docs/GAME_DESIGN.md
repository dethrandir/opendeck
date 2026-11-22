# OpenDeck — Game Design Document

## 1. Vision
**OpenDeck** is a private, friend-group-first 1v1 strategy card game built on **Modern Gwent** fundamentals with a **fully moddable JSON + Lua 5.4 content pack engine**. Content packs can represent anything—historical figures, fantasy characters, internet memes, streamers, or inside jokes—complete with custom quotes, frames, portraits, audio voice lines, and Clash Royale-style taunts.

The duel should feel like playing cards across a table, not operating a website. Card art, readable power and the impact of a play take precedence over panels and controls. A player should be able to follow a card from hand to target and understand its effect without reading the battle log. Judge presentation by playing a full duel at normal zoom, not by the number of effects implemented.

## 2. Core Gameplay Loop (Modern Gwent)
- **Format:** 1v1 Duel, **Best of 3 Rounds** (first player to 2 round crowns wins; tied round awards a crown to both players).
- **Board:** 2 rows per player:
  - `melee` (Ön Hat)
  - `ranged` (Arka Hat)
  - Maximum **9 units/artifacts per row**. Positional order (left/right neighbors) is first-class for Lua scripts.
- **Starting Hand & Mulligans:**
  - Round 1: Draw **10 cards**, up to **3 mulligans**.
  - Round 2: Draw **3 cards**, up to **2 mulligans**.
  - Round 3: Draw **3 cards**, up to **2 mulligans**.
- Hand size cap is **10**; any draw above 10 converts into +1 extra mulligan for that round.
- Draw from the shuffled deck without weighting or guarantees for abilities or rarity. Players shape their opening hand through deck construction and mulligans.
- **Turn Structure:**
  1. **Turn Start:** Decrement active cooldowns, tick `bleeding` (-1 power) and `vitality` (+1 power), fire `on_turn_start` hooks.
  2. **Action Phase:**
     - Player may activate any number of ready **Order** (`on_active`) abilities and/or their **Leader** ability.
     - Player must either **Play 1 card** from hand (firing `on_play` / Deploy) OR **Pass** (only allowed if no card was played and no order/leader ability was activated this turn; otherwise player clicks **End Turn** after playing a card).
     - If a player has 0 cards in hand and has already used any desired Orders, they automatically Pass upon ending turn.
  3. **Turn End:** Fire `on_turn_end` hooks and recompute continuous `on_passive` auras.
  4. **Round Resolution:** When both players have passed, compare total board power (`melee + ranged`). Highest score wins the round crown (tie = both). Non-`resilience` units move to graveyard (`doomed` cards are banished instead).

## 3. Card Design Philosophy: Strength, Abilities & Leaders
To keep matches fast, readable, and easy to balance/author:
- **Units:** A unit can contribute strength alone or have one clear primary ability. Price plain units for dependable board power; skilled units trade some of that certainty for timing, targeting or synergy. Rarity does not require an ability.
- **Specials and artifacts:** Each has a defining effect. Several Lua hooks may implement one effect.
- **Leader Cards (`leader`):** Each deck has 1 Leader sitting beside the board. Leaders provide a `provisionBonus` (e.g., `+15` on top of base `150` provision) and a signature Leader ability (charges or cooldown).
- **Tag Synergies (`tags`):** Cards carry freeform string tags (e.g. `["historical", "soviet"]`, `["fantasy", "wizard"]`, `["meme"]`). Lua scripts can query board/hand/graveyard by tags, enabling tribal synergies without hardcoding factions into the engine.

## 4. Layered Power & Status Model
Every unit on the board tracks:
- `basePower`: Original printed power (can be modified permanently by strengthen/weaken effects).
- `boost`: Positive green power buffer.
- `damage`: Negative red power reduction.
- `auraModifier`: Ephemeral modifier recalculated on every state tick from active `on_passive` hooks.
- `effectivePower = Math.max(0, basePower + boost - damage + auraModifier)`.
- `armor`: Absorbs incoming damage before `boost`/`basePower` are reduced.

### Built-in Statuses
| Status | Behavior |
| :--- | :--- |
| `locked` | Disables `on_passive`, `on_active`, `on_turn_start`, `on_turn_end`, and reactive hooks until unlocked/purified. |
| `shield` | Blocks the next instance of damage completely, then is consumed. |
| `bleeding` | Numeric stacks. Deals 1 damage at owner's turn start, then decrements by 1. |
| `vitality` | Numeric stacks. Boosts by 1 at owner's turn start, then decrements by 1. |
| `doomed` | Banished from match instead of going to graveyard when leaving play. |
| `immune` | Cannot be explicitly targeted by opponent/ally targeting abilities (still affected by row/untargeted effects). |
| `spy` | Unit is deployed onto the **opponent's** side of the board. |
| `resilience` | Survives round end and stays on board into the next round (resetting boost/damage to basePower and consuming `resilience`). |

Plus arbitrary per-card `meta` key-value state accessible to Lua scripts.

## 5. Deckbuilding & Content Packs
- All content packs under `/packs/` are **automatically loaded and active by default** in MVP.
- Pack-provided **Preset Decks** are available to all users out of the box.
- Every user can create, edit, clone, and delete **custom decks** in the Deck Builder:
  - Minimum **15 cards** in demo mode / **25 cards** in standard mode (configurable per server/pack ruleset; MVP default min 15 cards so demo packs play immediately while supporting full 25-card rules).
- Total card `provision` <= `baseProvision (150) + leader.provisionBonus`.
- Skilled units may occupy at most **40%** of deck slots, rounded down. Count each copy, not each distinct name. Specials, artifacts and plain units contribute to deck size but do not consume skilled-unit slots. The separately selected leader counts toward neither number. A 15-card deck allows 6 skilled units, an 18-card deck allows 7 and a 25-card deck allows 10.
  - Max copies per card: `1` for `legendary`/`epic` (Gold), `2` for `rare`/`common` (Bronze).

## 6. Social & Troll Experience
- **Rarity at the table:** Common cards use a simple matte frame; rare cards have etched corners and a short glint; epic cards have a layered frame and drifting motes; legendary cards have an ornate foil frame and a brief particle flourish on entry. The frame silhouette and rarity label stay legible with motion or particles disabled. Cosmetic effects never conceal power, targets or the next legal action. The client observes `prefers-reduced-motion` live, defaults to low effects, and the persisted **Particles & motion** switch removes all particles, Framer motion, emote flash and match CSS animation while keeping the four frame silhouettes, labels and marks; rarity labels use a readable floor of `0.6rem`. The Three.js layer uses one shared context, is transparent and never receives pointer events, so drag, tap, row and target controls remain the only hit targets.
- **Clash Royale-Style Emotes:** Dedicated quick emote drawer with animated images/GIFs + overlapping sound effects. Supports burst spam (e.g. 5 emotes / 3s) with a one-click **Mute Emotes** toggle for opponents.
- **Card Voice Lines & SFX:** Cards can play custom `.mp3`/`.ogg` clips on `play`, `active`, or `destroy`. The starter pack ships no voice clips; the client synthesizes its table SFX locally (card play, damage, boost, rounds, leaders, emotes and script VFX) with overlapping Web Audio voices and uses Howler only when a pack supplies a clip. A persisted **Sound** switch mutes voices, emote audio and table effects; a separate persisted **Emote art** switch hides opponent taunts without silencing audio. Emote bursts remain spammable.
- **Spectator Mode:** Friends in a room can spectate live matches and send unobtrusive spectator reactions.
- **Solo Sandbox Mode:** Control both players or face a built-in bot, spawn any card, inspect live Lua logs/errors, and hot-reload `/packs`.

## 7. Stats, User Panel & Meta-Game Readiness
From Day 1, every completed match records structured telemetry so users have a rich **Profile & Stats Panel**:
- Matches played / won / lost / drawn, win rate, current & best win streak.
- Rounds won/lost, highest single-round score, total damage dealt, total boost given, total cards played, total emotes sent.
- **Per-card stats:** Most played cards, win rate with each card & leader.
- **Head-to-head rivalry stats:** Win/loss record against each friend.
- **Recent Match History:** Round scores, decks/leaders used, opponent, duration.

### Future Meta-Game Hooks (Zero-Rewrite Schema)
Even though booster packs / crate opening (`kutu açma`) are not enabled in MVP:
- Server config `UNLOCK_ALL_CARDS=true` unlocks every card for deckbuilding in MVP.
- The database schema already includes `user_currencies`, `user_card_ownership`, `user_cosmetics`, and `reward_ledger` tables so adding coins, daily quests, crate opening, and cosmetic card backs/boards later requires **no breaking schema migration**.
