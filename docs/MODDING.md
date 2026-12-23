# Making your own game with OpenDeck

You do not need to touch any game code. A whole game (cards, abilities, art, preset decks, emotes) is a **content pack**: a folder of JSON files, Lua scripts and images.

## 1. Setup (once)

Requirements: Node.js 22+, [pnpm](https://pnpm.io) 10.

```bash
pnpm install
cp .env.example .env     # set SESSION_SECRET and ADMIN_PASSWORD
pnpm dev                 # http://localhost:5173, sign in with the admin account from .env
```

## 2. Create a pack

```bash
pnpm pack:new my-game --name "My Game" --author "Your Name"
```

This copies `templates/pack` to `packs/my-game`. It is already a playable game: one leader, seven units, one spell and a legal 15-card preset deck. Replace the examples card by card.

### Own game only (no starter cards)

The server loads **every pack inside `PACKS_DIR`**. To play only your content, keep it out of `packs/` and point the server at your own folder:

```bash
pnpm pack:new my-game --dir my-packs
# .env
PACKS_DIR=./my-packs
```

Leave `packs/starter-chaos` alone. The test suite uses it as a fixture; it just stops being loaded.

## 3. Check and reload

```bash
pnpm pack:validate              # checks ./packs
pnpm pack:validate my-packs     # checks another folder
```

The validator reports, with file names: schema errors, missing images/audio/scripts, duplicate ids, Lua syntax errors, misspelled hooks, abilities without a script, and preset decks that break the deck rules. Fix every `ERROR`; `warn` lines are hints.

To see changes in the running game, sign in as admin and use **Admin → Reload packs**, or restart `pnpm dev`. The **Sandbox** lets you spawn any card, drive both seats and read the live `ctx:log` output and Lua errors. Use it for every new ability.

## 4. Pack layout

```text
my-game/
├── pack.json            id, name, version, author, description, emotes
├── cards/<slug>.json    one card per file
├── scripts/<slug>.lua   ability code (optional per card)
├── decks/<slug>.json    preset decks (optional)
└── assets/
    ├── images/          card portraits (.svg .png .jpg .webp), about 300x420
    ├── audio/           optional voice lines (.mp3 .ogg .wav)
    └── emotes/          emote images
```

Rules that cause load errors:

- Pack id: lowercase letters, digits and `-` only. Keep the folder name equal to the id.
- Card id: `<pack-id>:<slug>`, lowercase letters, digits, `-`, `_`. Unique across all packs.
- Every path in JSON is relative to the pack folder and must exist.
- Paths cannot leave the pack folder.

## 5. Cards

Four card types.

| `type` | Needs | Notes |
| --- | --- | --- |
| `unit` | `basePower`, `provision`, `row` | `ability` is optional. No ability means a plain strength-only unit: it must also have no `script` and no `keywords`. |
| `special` | `provision`, `ability` | One-shot effect, never stays on the board. |
| `artifact` | `provision`, `row`, `ability` | Stays on the board, usually with an `order` ability. |
| `leader` | `provisionBonus`, `ability` | Chosen separately from the deck. Not part of the 15+ cards. |

Common fields: `id`, `name`, `title`, `quote`, `rarity` (`common` `rare` `epic` `legendary`), `tags`, `keywords`, `assets.portrait`, `script`, `frame`. The visible frame comes from `rarity`; `frame` is only a free-form label.

`row` is `melee`, `ranged` or `any`. `armor` defaults to 0.

### Ability

```json
"ability": {
  "trigger": "deploy",
  "name": "First Aid",
  "description": "Give an ally unit 3 turns of Vitality.",
  "targeting": "ally_unit"
}
```

`description` is shown to players **and** sent to bots/LLMs, so make it match what the script really does.

| `trigger` | Lua hook | When |
| --- | --- | --- |
| `deploy` | `on_play(ctx, self, target)` | The card is played from hand |
| `order` | `on_active(ctx, self, target)` | The player activates it on their turn (artifacts, leaders). Optional `charges`, `cooldown`, `zeal` |
| `passive` | `on_passive(ctx, self)` | Continuous aura; only `ctx:aura_*` calls |
| `engine` | `on_turn_start`, `on_turn_end`, `on_damaged`, `on_destroy`, `on_round_end` | Reactive effects |
| `none` | none | Text only |

`targeting`: `none`, `ally_unit`, `enemy_unit`, `any_unit`, `ally_row`, `enemy_row`, `any_row`, `custom` (script supplies `valid_targets`).

`keywords` (starting statuses): `shield` `immune` `spy` `resilience` `doomed` `locked` `bleeding` `vitality`. A unit with keywords must declare an `ability`.

## 6. Lua scripts

Lua 5.4 in a sandbox: no `os`, `io`, `require`, no file or network access, time-limited per hook. A script error is logged and skipped; it never crashes a match.

```lua
function on_play(ctx, self, target)
  if not target then return end
  ctx:damage(target, 2)
  ctx:emit_vfx("lightning", { targetId = target.instanceId })
end
```

Frequently used calls: `ctx:units{ side, row, tag, exclude_self }`, `ctx:neighbors(card)`, `ctx:damage`, `ctx:boost`, `ctx:heal`, `ctx:destroy`, `ctx:draw(owner, n)`, `ctx:spawn(owner, cardId, row)`, `ctx:add_status`, `ctx:aura_power`, `ctx:random_unit`, `ctx:log`. `self.owner` is `"p1"`/`"p2"`; `ctx:opponent(self.owner)` gives the other side.

Full API, snapshots and examples: [CONTENT_PACK_SPEC.md](CONTENT_PACK_SPEC.md). Working examples for every pattern: `templates/pack/scripts/` and `packs/starter-chaos/scripts/`.

**Tags** drive synergies: give related cards a shared tag (`"soldier"`) and filter with `ctx:units({ tag = "soldier" })`.

## 7. Deck rules

These apply to the Deck Builder and to preset decks in `decks/`:

- At least **15 cards**, not counting the leader.
- Total `provision` at most **150 + the leader's `provisionBonus`**.
- At most 2 copies of a `common`/`rare` card, 1 copy of an `epic`/`legendary` card.
- Skilled units (units with an `ability`) take at most 40% of the slots, rounded down: 6 of 15, 7 of 18, 10 of 25. Specials, artifacts and plain units do not count.

A preset deck:

```json
{
  "id": "my-game:starter-deck",
  "name": "Starter Deck",
  "description": "Short pitch shown in the lobby.",
  "leaderCardId": "my-game:example-leader",
  "cardIds": ["my-game:example-soldier", "my-game:example-soldier"]
}
```

Balance tip: a 15-card deck should land near its provision budget; a deck far below it means the cards are weak for their cost.

## 8. Emotes and audio

Emotes are listed in `pack.json` (`id` as `<pack-id>:<slug>`, `name`, `image`, optional `sfx`, `text`, `tone` of `taunt` `react` `hype` `friendly`). Card voice lines go in `assets.sfxPlay`, `assets.sfxActive`, `assets.sfxDestroy`.

## 9. Play with your friend

- **Same machine / LAN:** `pnpm dev` or the production build from the README. One person is the host.
- **Online:** use Docker as described in [DEPLOYMENT.md](DEPLOYMENT.md) and set `OPENDECK_PACKS_PATH=./my-packs`. As admin, create an invite code under **Admin** and send it to your friend.
- **Share only the pack:** zip `packs/my-game` (or the whole folder). The other person drops it into their own `PACKS_DIR`.

## 10. Only use art and sound you may use

Public repositories get takedown notices. Use art, names and quotes you made or have a licence for. Real characters from films, games and books are trademarked even when the drawing is yours.

## Checklist before sharing

- [ ] `pnpm pack:validate` prints 0 errors
- [ ] Every ability was triggered once in the Sandbox
- [ ] Each `description` matches the script
- [ ] Preset decks load and are legal
- [ ] No asset you do not have the right to share
