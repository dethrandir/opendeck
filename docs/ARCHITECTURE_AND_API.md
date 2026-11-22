# OpenDeck — Technical Architecture, Security & Bot/LLM API

## 1. Monorepo Layout
```text
opendeck/
├── packages/
│   ├── shared/      # Zod schemas, core TS types, WS/REST protocol contracts
│   ├── engine/      # Pure Gwent state machine + wasmoon Lua 5.4 + Pack Loader + legalActions
│   └── sdk/         # TypeScript & Python Bot/LLM client libraries & examples
├── apps/
│   ├── server/      # Fastify + @fastify/websocket + Drizzle SQLite + Auth + Protected Assets
│   └── web/         # React 19 + Vite + Tailwind + Framer Motion + Three.js VFX + Howler
├── packs/           # Folder-based Content Packs (auto-loaded)
└── docs/            # Design, Pack Spec, Architecture, Roadmap
```

## 2. Private-by-Default Security (Self-Hosted Subdomain)
Because content packs include private friend-group jokes and public/political figures, **zero game data is ever publicly accessible**:
- `GET /robots.txt` returns `User-agent: *\nDisallow: /`.
- Every HTTP response sets `X-Robots-Tag: noindex, nofollow, noarchive`.
- **Protected Asset Middleware:** `/api/v1/assets/:packId/*` requires an authenticated session cookie or valid Bot API key. Unauthenticated requests receive `401 Unauthorized`—neither card names, quotes, images, nor audio leak to crawlers or strangers.
- **Invite-Only + Admin Approval Auth:**
  - Admin account seeded via `.env` (`ADMIN_USERNAME`, `ADMIN_PASSWORD`).
  - Friends join via either:
    1. **Admin-generated Invite Code** (single-use or limited-use, optional expiry) -> instant active account.
    2. **Access Request Registration** -> account created with `status = 'pending'` -> Admin clicks **Approve** or **Reject** in Admin Panel.
  - Passwords hashed with Node's built-in `crypto.scrypt` (or `argon2`), sessions stored in DB and delivered via `HttpOnly`, `Secure` (in prod), `SameSite=Lax` cookies.

## 3. Database Schema (Built-in `node:sqlite` WAL — Meta-Game Ready)
Uses Node's native `node:sqlite` (`DatabaseSync`) with WAL mode, versioned SQL migrations, and clean typed repositories (zero native C++ build friction across Node 22/24/26, instant `:memory:` TDD tests, and cleanly swappable to PostgreSQL later if ever needed).

### Core Auth & Bot Access
- `users`: `id`, `username` (unique), `displayName`, `passwordHash`, `role` (`admin` | `user` | `bot`), `status` (`active` | `pending` | `banned`), `avatarUrl`, `createdAt`, `lastSeenAt`.
- `sessions`: `id`, `userId`, `tokenHash`, `expiresAt`, `createdAt`.
- `invite_codes`: `id`, `code` (unique), `createdBy`, `maxUses`, `usedCount`, `expiresAt`, `createdAt`.
- `api_keys`: `id`, `userId`, `name`, `keyPrefix`, `keyHash`, `scopes` (JSON), `lastUsedAt`, `revokedAt`, `createdAt`.

### Decks & Gameplay Telemetry
- `decks`: `id`, `userId`, `name`, `leaderCardId`, `cardIds` (JSON string[]), `isPreset` (bool), `createdAt`, `updatedAt`.
- `matches`: `id`, `roomCode`, `mode` (`pvp` | `bot` | `sandbox`), `status` (`active` | `finished` | `aborted`), `winnerUserId`, `roundsJson`, `seed`, `startedAt`, `finishedAt`.
- `match_players`: `id`, `matchId`, `userId`, `side` (`p1` | `p2`), `deckId`, `leaderCardId`, `roundsWon`, `highestRoundPower`, `damageDealt`, `boostGiven`, `cardsPlayed`, `emotesSent`, `result` (`win` | `loss` | `draw`).
- `match_events`: `id`, `matchId`, `seq`, `turn`, `round`, `actorSide`, `eventType`, `payloadJson`, `createdAt` (supports full match replay & analytics!).

### Aggregated User & Card Stats (Day-1 User Panel)
- `user_stats`: `userId` (PK), `matchesPlayed`, `wins`, `losses`, `draws`, `roundsWon`, `roundsLost`, `currentWinStreak`, `bestWinStreak`, `highestRoundPower`, `totalDamageDealt`, `totalBoostGiven`, `totalCardsPlayed`, `totalEmotesSent`, `updatedAt`.
- `user_card_stats`: `(userId, cardId)` PK, `timesPlayed`, `wins`, `losses`, `totalDamage`, `totalBoost`.

### Future Meta-Game Layer (Ready from Day 1, Inactive when `UNLOCK_ALL_CARDS=true`)
- `user_currencies`: `(userId, currencyCode)` PK, `balance` (e.g. `gold`, `scraps`, `tickets`).
- `user_card_ownership`: `(userId, cardId)` PK, `quantity`, `foilQuantity`, `acquiredAt`.
- `user_cosmetics`: `(userId, cosmeticType, cosmeticId)` PK, `equipped` (bool), `acquiredAt`.
- `reward_ledger`: `id`, `userId`, `source` (`match_win` | `crate_open` | `admin_grant`), `payloadJson`, `createdAt`.

## 4. First-Class Bot & LLM API Protocol

### Authentication
- Web UI: Session Cookie.
- Bots & LLM Agents: `Authorization: Bearer odk_<token>` header for REST, or `?token=odk_<token>` / first auth frame on WebSocket `/ws`.

### REST Endpoints (`/api/v1/...`, OpenAPI 3.1 at `/api/docs`)
- `GET /api/v1/packs` — Loaded packs, cards, leaders, emotes.
- `GET /api/v1/decks`, `POST /api/v1/decks`, `PUT /api/v1/decks/:id`, `DELETE /api/v1/decks/:id`
- `GET /api/v1/rooms`, `POST /api/v1/rooms` (`mode`, `deckId`, optional `difficulty`), `POST /api/v1/rooms/:code/join`, `POST /api/v1/rooms/:code/spectate`, `POST /api/v1/rooms/:code/bot` (`difficulty`)
- `GET /api/v1/matches/:id/state` — Fog-of-war filtered `MatchObservation` + **`legalActions`**.
- `POST /api/v1/matches/:id/action` — Submit a legal action via REST (great for turn-based LLM scripts!).
- `GET /api/v1/users/me/stats` — Full User Panel stats (aggregates, top cards, rivalries, match history).
- `POST /api/v1/api-keys` — Generate personal Bot/LLM API keys.
- `POST /api/v1/sandbox/matches` — Create a solo sandbox (`control_both` or `vs_bot`) for the signed-in owner. `botStrategy` accepts `strategic`, `heuristic` or `random` (default `heuristic`).
- `GET /api/v1/sandbox/matches/:id` — Owner-only `MatchObservation`s for P1, P2 and spectator, Lua logs, and `spawnableCardIds` derived from the session's registry snapshot.
- `POST /api/v1/sandbox/matches/:id/action` — Submit `{ side, action }`; the engine still validates the action against that side.
- `POST /api/v1/sandbox/matches/:id/spawn` — Spawn a loaded non-leader card into a hand or board row for either side.
- `POST /api/v1/sandbox/matches/:id/reset` — Build the replacement first, then dispose the prior Lua sandbox and deal a fresh table; an optional `botStrategy` changes the bot policy. A failed reset keeps the old table.
- `GET /api/v1/sandbox/matches/:id/logs` — Fetch `ctx:log` and contained Lua error entries, owner only.
- `DELETE /api/v1/sandbox/matches/:id` — Owner-only explicit disposal used by **New sandbox**. Returns `409 SANDBOX_BUSY` while a reset/action is in flight.
- `POST /api/v1/admin/packs/reload` — Administrator-only process-wide `/packs` hot reload. The sandbox panel exposes it only to admins; a non-admin receives `403`.

Sandbox sessions live in server memory, not SQLite. They are keyed to `ownerUserId`, so the state/action/spawn/reset/log/dispose routes return `401` without a session and `403` for another user. The sandbox is REST-only; it does not touch rooms, WebSocket seats, match history or stats.

Lifecycle is bounded to 32 sessions with a 30-minute idle TTL. A background sweep and lazy pruning dispose abandoned sessions; capacity eviction removes the oldest idle session. Entries carry `inUse` while an action/reset runs, so active work is never pruned or evicted. Spawn validation uses the registry snapshot stored on the match session, so a process-wide pack reload cannot make new cards spawnable until the owner resets. The browser remembers sessions under a user-scoped `opendeck.sandbox.session.v2.<userId>` key and uses `spawnableCardIds` for the spawner on create, reset and refresh, so recovery cannot fall back to a newer process catalog. See the solo sandbox section in `README.md` for the player flow.

### Built-in PvE policies

`heuristic` is the default/recommended policy; `random` is an experimental baseline. `strategic` is an **experimental** deterministic utility search over the bot's own `MatchObservation`: every candidate is taken from `legalActions`, including row/target variants, mulligans, orders, leaders, pass and end-turn. The lookahead expands at most 2 plies and 160 nodes from at most 32 root candidates. Its score values crown equity, round outcome, board margin, cards in hand, leader charges, pass state and a round-one tempo cost for leader charges. Once the opponent has passed and the bot is ahead, extra power is capped so the bot takes the round at minimum cost; a first-round blowout preserves resources, while a deciding round justifies spending. Follow-up candidates are filtered against the simulated post-action board so a root leader/order cannot leave a stale target. The search never receives a `MatchSession`; effect estimates use only public card/ability metadata and never read the opponent hand or deck order. The heuristic action is injected as a mandatory prior candidate (never pruned by the node/candidate budget) and the strategic line is used only when it beats that prior by a clear margin; a null search falls back to the heuristic too. `GET`/`POST` room bot configuration uses the same `difficulty` enum, and `SandboxStateResponse.botStrategy` reports the active policy. Final held-out strength is not a validated improvement over the heuristic (64 seeds: 116–129–11; paired 19 better / 27 worse; McNemar p = 0.302; Wilson 95% 0.412–0.536), so keep heuristic as the default and treat strategic as experimental.

### WebSocket Protocol (`/ws`, Standard RFC 6455 JSON Frames)
Client -> Server:
- `{ type: "room:join", roomCode, role: "player" | "spectator" }`
- `{ type: "room:select_deck", deckId }`
- `{ type: "room:ready", ready: true }`
- `{ type: "match:action", matchId, action }`
- `{ type: "match:emote", matchId, emoteId }`

Server -> Client:
- `{ type: "room:update", room }`
- `{ type: "match:state", observation }` (includes `legalActions` for the active player!)
- `{ type: "match:events", events }` (animations, VFX, SFX triggers, damage numbers)
- `{ type: "match:emote", side, senderName, emoteId, timestamp }`
- `{ type: "error", code, message }`

### Client Presentation Layer (`apps/web/src/effects`)
`match:events` is the only source for effect cues; the client does not infer hidden information from observed hand counts or inverse state. Events are already redacted per viewer by the server. `deriveEffectCues` ignores hidden draws, mulligans, aura updates and script logs, maps public `vfx_emitted`/`sfx_played` payloads to a transparent Three.js burst layer and the Web Audio bus, and leaves targeting entirely to the existing `legalActions` controls. Card flight reads only the viewer's own hand rectangle before an observation update. Presentation choices are device preferences in `localStorage` (`opendeck.presentation.v1`): sound mute and a full/low effects budget, with `prefers-reduced-motion` defaulting to low and always disabling CSS/Three motion. If WebGL or Web Audio cannot start, the table keeps its static frames and remains fully playable.

### LLM-Friendly `MatchObservation` + `legalActions`
Every state update sent to a player or bot includes:
1. Plain-text card names, tags, and ability descriptions on board and in hand.
2. Exact numerical scores, round crowns, pass states, statuses, and cooldowns.
3. **`legalActions`**: Explicit enumerated list of every valid action right now:
   - `{ type: "play_card", cardInstanceId, cardName, validRows: ["melee", "ranged"], validTargets?: [...] }`
   - `{ type: "use_order", sourceInstanceId, cardName, validTargets?: [...] }`
   - `{ type: "use_leader", validTargets?: [...] }`
   - `{ type: "pass" }` / `{ type: "end_turn" }`
   - `{ type: "mulligan", cardInstanceId }` / `{ type: "finish_mulligan" }`

This lets an LLM pick a guaranteed-legal structured JSON move with zero rule hallucinations!
