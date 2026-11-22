# OpenDeck — Content Pack & Lua 5.4 Scripting Specification

Content packs live under `/packs/<pack-id>/`. The server scans `/packs` on boot (and on Admin/Sandbox hot-reload) and validates every pack against Zod schemas before loading.

## 1. Directory Structure
```text
packs/
└── starter-chaos/
    ├── pack.json              # Pack metadata + emotes
    ├── cards/
    │   └── stalin.json        # One JSON file per card (or grouped)
    ├── scripts/
    │   └── stalin.lua         # Sandboxed Lua 5.4 script
    ├── decks/
    │   └── historical.json    # Optional preset decks
    └── assets/
        ├── images/            # .webp, .png, .jpg, .svg
        ├── audio/             # .mp3, .ogg, .wav
        └── emotes/            # emote images + audio
```

## 2. `pack.json` Schema
```json
{
  "id": "starter-chaos",
  "name": "Starter Chaos",
  "version": "1.0.0",
  "author": "OpenDeck",
  "description": "Tarihsel figürler, fantastik kahramanlar ve internet trolleri bir arada.",
  "emotes": [
    {
      "id": "starter-chaos:laugh",
      "name": "Heheheha",
      "image": "assets/emotes/laugh.svg",
      "sfx": "assets/audio/emote_laugh.mp3",
      "text": "HEHEHEHA!"
    }
  ]
}
```

## 3. Card JSON Schema (`cards/*.json`)
```json
{
  "id": "starter-chaos:stalin",
  "name": "Josef Stalin",
  "title": "Çelik Adam",
  "quote": "\"Bir adım bile geri atmak yok!\"",
  "type": "unit",
  "rarity": "legendary",
  "frame": "crimson-gold",
  "tags": ["historical", "soviet"],
  "basePower": 6,
  "armor": 2,
  "provision": 10,
  "row": "any",
  "ability": {
    "trigger": "deploy",
    "name": "Not a Step Back",
    "description": "Tüm müttefiklerdeki negatif durumları temizler ve iyileştirir. Sahada 3+ 'historical' müttefik varsa tümüne +1 güç verir.",
    "targeting": "none"
  },
  "assets": {
    "portrait": "assets/images/stalin.svg",
    "sfxPlay": "assets/audio/stalin_play.mp3"
  },
  "script": "scripts/stalin.lua"
}
```

### Field Reference
- `id`: Globally unique `<pack-id>:<slug>`.
- `type`: `"unit" | "special" | "artifact" | "leader"`.
- `rarity`: `"common" | "rare" | "epic" | "legendary"`.
- `row`: `"melee" | "ranged" | "any"` (for `unit`/`artifact`).
- `provisionBonus`: Integer (only for `leader`, added to base provision budget).
- `keywords`: Optional starting keywords on play, e.g. `["spy"]`, `["resilience"]`, `["shield"]`, `["doomed"]`, `["immune"]`.
- `ability`: Omit on a strength-only unit; also omit its gameplay `script` and starting keywords. Tags, portrait, frame and cosmetic effects do not make a unit skilled. Declare the ability on units with intrinsic gameplay effects, including keyword-only units, so the deck validator can count every copy consistently. Specials, artifacts and leaders declare their defining effect.
  - `trigger`: `"deploy" | "order" | "passive" | "engine" | "none"`.
  - `name`: Display name.
  - `description`: Plain-text description (rendered in UI **and** sent to Bot/LLM observations!).
  - `targeting`: `"none" | "ally_unit" | "enemy_unit" | "any_unit" | "ally_row" | "enemy_row" | "any_row" | "custom"`.
  - `charges`: Integer (for `order` / `leader`, default `1`, `0` = unlimited with cooldown).
  - `cooldown`: Integer turns between activations (optional).
  - `zeal`: Boolean (if `true`, `order` can be used on the same turn the card is played; default `false`).

## 4. Lua 5.4 Scripting API (`wasmoon` Sandbox)

### Supported Hook Functions
```lua
-- Called when the card is played from hand (units, specials, artifacts)
function on_play(ctx, self, target) end

-- Called when an Order or Leader ability is activated
function on_active(ctx, self, target) end

-- Continuous aura evaluated during state recalculation (must ONLY use ctx:aura_*)
function on_passive(ctx, self) end

-- Lifecycle / Reactive hooks
function on_turn_start(ctx, self) end
function on_turn_end(ctx, self) end
function on_damaged(ctx, self, amount, source) end
function on_destroy(ctx, self) end
function on_round_end(ctx, self) end

-- Optional dynamic targeting override (returns array of instanceIds or row specs)
function valid_targets(ctx, self, phase) end
```

### `self` Object (Read-only Snapshot)
- `self.instanceId` (`string`)
- `self.cardId` (`string`)
- `self.owner` (`"p1" | "p2"`)
- `self.row` (`"melee" | "ranged" | nil`)
- `self.position` (`number`, 1-based Lua index on row)
- `self.basePower`, `self.boost`, `self.damage`, `self.power`, `self.armor`
- `self.tags` (`string[]`)
- `self.statuses` (table, e.g. `{ locked = false, shield = true, bleeding = 2 }`)
- `self.charges`, `self.cooldown`

### `ctx` API Methods
#### Queries (Tag & Position Aware!)
- `ctx:units(filter)` — Filter table: `{ side = "ally"|"enemy"|"any"|"p1"|"p2", row = "melee"|"ranged", tag = "historical", exclude_self = true, only_targetable = false }`. Returns array of unit snapshots.
- `ctx:count_units(filter)` — Fast count matching `filter`.
- `ctx:neighbors(card)` — Returns `{ left, right }` adjacent units on the same row.
- `ctx:highest_units(filter)` / `ctx:lowest_units(filter)` — Units with max/min effective power.
- `ctx:random_unit(filter)` — Deterministic RNG pick from matching units (or `nil`).
- `ctx:has_tag(card, tag)` / `ctx:add_tag(card, tag)`
- `ctx:get_unit(instanceId)`
- `ctx:opponent(owner)` — Returns `"p2"` for `"p1"` and vice versa.

#### Mutations
- `ctx:damage(card, amount)` — Respects `shield` and `armor`, triggers `on_damaged` / `on_destroy`.
- `ctx:boost(card, amount)` — Increases `boost`.
- `ctx:heal(card, amount)` / `ctx:heal_full(card)` — Reduces `damage` back toward `0`.
- `ctx:strengthen(card, amount)` / `ctx:weaken(card, amount)` — Modifies `basePower`.
- `ctx:give_armor(card, amount)`
- `ctx:aura_power(card, delta)` — **Use inside `on_passive` only!** Applies continuous aura modifier.
- `ctx:add_status(card, status, stacks)` — e.g. `ctx:add_status(target, "bleeding", 3)`, `ctx:add_status(target, "locked", 1)`.
- `ctx:remove_status(card, status)`
- `ctx:clear_negative_statuses(card)` — Removes `locked`, `bleeding` (and any negative status tags).
- `ctx:destroy(card)` — Immediately destroys unit.
- `ctx:draw(owner, count)` — Draws cards from deck to hand.
- `ctx:spawn(owner, cardId, row)` — Spawns a token/unit on a row.
- `ctx:move(card, targetRow)` — Moves unit to `"melee"` or `"ranged"`.
- `ctx:set_meta(card, key, value)` / `ctx:get_meta(card, key)` — Custom script counters. `set_meta` with `nil` deletes the key. `get_meta` returns exactly one Lua `nil` for an absent or deleted key (never zero return values), and preserves other falsy values such as `false`, `0`, and `""` unchanged.

#### Effects & Telemetry
- `ctx:emit_vfx(vfxType, payload)` — Sends visual effect event to clients (e.g. `"rally_wave"`, `"meteor"`, `"lightning"`, `"shield_pop"`).
- `ctx:play_sfx(soundKey)` — Triggers sound effect on clients.
- `ctx:log(message)` — Emits debug message visible in Sandbox Lua Console.
- `ctx:random(min, max)` — Deterministic match-seeded RNG.

## 5. Sandbox Safety
- Lua 5.4 runs inside WebAssembly (`wasmoon`) on the server only.
- `os`, `io`, `package`, `debug`, `dofile`, `loadfile` are stripped from the global environment.
- Execution time is strictly bounded per hook call; runtime errors are caught, logged cleanly to the match/sandbox log, and never crash the server.
