# OpenDeck

Private, moddable **Modern Gwent-inspired** 1v1 strategy card game with **JSON + Lua 5.4** content packs, Clash Royale-style emotes, rich player stats, and a first-class **Bot / LLM API**.

## Key Features
- **Modern Gwent Core:** 2 rows (`melee` / `ranged`), Best-of-3 rounds, Pass/Mulligan, single-ability card design + Leader cards, tag synergies, layered power/aura calculation.
- **Moddable Content Packs (`/packs`):** Define cards, quotes, portraits, audio voice lines, preset decks, emotes, and sandboxed Lua 5.4 ability scripts without editing game code.
- **Bot & LLM Friendly API:** Server-authoritative REST + standard WebSocket with fog-of-war `MatchObservation` and enumerated `legalActions`.
- **Private Self-Hosted Access:** Invite-code / admin-approval auth, protected pack assets, `noindex` headers.
- **Stats & Meta-Game Ready:** Full user stats panel from Day 1, plus schema hooks ready for future crate opening, currencies, and cosmetics.
- **Playable browser table:** React/Vite sign-in, lobby, preset and custom decks, deck builder, profile stats, real two-player board, mulligan, drag/tap targeting, rarity frames, Three.js table effects, audio with mute, emotes and animated log.
- **Live spectator seats:** signed-in friends can watch from the lobby live-table list or with a room code. The spectator HUD is read-only, keeps both hands private, follows the live board and battle log, supports reactions and mute, survives refresh and exits without touching readiness or an active match.
- **Presentation settings:** persisted **Sound** and **Particles & motion** switches on the table; low effects keeps all four static rarity frames, and reduced motion is followed automatically.

## Documentation
- [Game Design Document](docs/GAME_DESIGN.md)
- [Content Pack & Lua 5.4 Spec](docs/CONTENT_PACK_SPEC.md)
- [Architecture, Security & Bot API](docs/ARCHITECTURE_AND_API.md)
- [TDD Roadmap](docs/ROADMAP.md)

## Quick Start (development)
```bash
pnpm install
cp .env.example .env
# Edit the repo-root .env: set SESSION_SECRET and ADMIN_PASSWORD.
pnpm dev
```

`pnpm dev` builds `@opendeck/shared` and `@opendeck/engine` once, then starts the server and Vite client in watch mode.

- Web: `http://localhost:5173`
- Development kitchen sink (Vite only, no sign-in or game backend): `http://localhost:5173/dev/kitchen-sink`
- API / WebSocket: `http://localhost:3001` (Vite proxies `/api`, `/ws`, and `/health`)
- The server always loads the **repo-root** `.env`, even though `pnpm` runs it from `apps/server`.
- Relative `DATABASE_PATH`, `PACKS_DIR` and `WEB_DIST_DIR` values resolve from the repo root, not the package directory. The defaults are `data/opendeck.db` and `packs/`.
- The first boot seeds the admin account from `ADMIN_USERNAME` / `ADMIN_PASSWORD`.

### Seating two players

The web slice intentionally has no admin panel yet. Create a one-use invite with the admin API, then register through the web form with that code:

```bash
# 1. Sign in as admin and keep the session cookie. Use your .env password.
curl -c /tmp/opendeck-admin.cookies \
  -H 'content-type: application/json' \
  -d '{"username":"admin","password":"<your ADMIN_PASSWORD>"}' \
  http://localhost:3001/api/v1/auth/login

# 2. Create one invite per player (use the returned invite.code in the web form).
curl -b /tmp/opendeck-admin.cookies \
  -H 'content-type: application/json' \
  -d '{"maxUses":1}' \
  http://localhost:3001/api/v1/admin/invites
```

Registration without a code creates a **pending** access request. Approve it through the admin API (`GET /api/v1/admin/users`, then `POST /api/v1/admin/users/:id/approve`) or the future admin panel. Pending accounts cannot sign in until approved.

### Watching a table

Signed-in users can spectate without taking a seat. The lobby lists **Live tables** with a **Watch** button; a room code can also be entered in the join strip and opened with **Watch**. The waiting-room and match views then stay read-only: both hands stay hidden, and there are no deck, ready, pass, end-turn or rematch controls for a spectator. The live board, battle log and emote reactions remain available, and **Sound** / mute work as they do for players.

The spectator role is stored next to the remembered room code, so a refresh or reconnect returns to the same table as a spectator instead of trying to take a player seat. **Exit spectating** removes only that spectator. It never clears player readiness and never changes an active match. An active player who tries **Leave table** is refused by the server; the client keeps the room code, seat and board so the match can still be recovered.

## Production-style local run

```bash
pnpm build
NODE_ENV=production \
SESSION_SECRET="$(openssl rand -hex 32)" \
ADMIN_PASSWORD="choose-a-long-unique-admin-password" \
WEB_DIST_DIR=apps/web/dist \
COOKIE_SECURE=false \
pnpm --filter @opendeck/server start
```

Open `http://localhost:3001`. The server serves the built SPA and the API from the same origin, so session cookies and the WebSocket work without a proxy. Set `COOKIE_SECURE=true` only behind HTTPS.

Production mode refuses to boot with the example placeholder `SESSION_SECRET` or `ADMIN_PASSWORD`; provide unique values (session secret 32+ characters, admin password 12+ characters) in the environment or the repo-root `.env`. `WEB_DIST_DIR`, `PACKS_DIR` and `DATABASE_PATH` may stay relative to the repo root.

## Tests

```bash
pnpm test             # shared, engine, server and web unit tests
pnpm typecheck        # every workspace package
pnpm build            # every package, including the Vite production bundle
pnpm test:e2e:web     # browser PvP + real documented dev/production startup
```

The browser acceptance test (`tests/e2e/tier4/web-playable.tier4.test.ts`) creates two independent authenticated players and a third independent spectator with **both preset decks**, exercises pending registration, invite registration, login, lobby, ready → spectator joins/leaves → opponent ready, rejoin, mulligan, legal card/row/target play, a state-compared mid-match reload, a full best-of-three match, finished-state reload and rematch. The spectator path covers the lobby live-table entry, a read-only waiting room, hidden hands, no player action controls, live board/log, reactions and mute, spectator-role refresh, exit without touching the active match, and a refused active-player leave that preserves recovery. `tests/e2e/tier4/web-effects.tier4.test.ts` verifies persisted sound/low-effects settings, all four static rarity frames with particles off, real pointer drag-and-drop and tap targeting, card flight, effect cues, emotes, narrow landscape layout, reduced motion, graceful WebGL absence and graceful audio absence. `tests/e2e/tier4/web-kitchen-sink.tier4.test.ts` runs the development gallery with the backend unreachable, replays every rarity/combat/flight/emote/sound control, checks the reduced-motion preview and independent mutes, compares four static frames at low effects, and asserts the gallery code and route are absent from the production bundle and preview server. `tests/e2e/tier4/documented-startup.tier4.test.ts` runs the documented `pnpm dev` and production commands and checks the root paths, proxy, both presets, protected assets, SPA serving and production secret fail-fast.

## Table presentation

The match table honors device preferences in `localStorage` (`opendeck.presentation.v1`):

- **Sound** — card voices (pack clips when present), synthesized table SFX and emote audio. It is persisted separately from emote art, so opponent taunts stay visible while audio is muted.
- **Emote art** — a persisted opponent-emote mute in the drawer and settings. Own sent emotes still show; the control never touches card voices or table SFX.
- **Particles & motion** — full adds one shared Three.js context with motes/bursts, foil glints and card flight; low removes every particle, Framer motion, emote flash and CSS match animation while keeping frame silhouettes, rarity labels, power/targets and legal controls. A live OS `prefers-reduced-motion` change tears down the effects layer without reload and defaults to low.
- Effects are painted on a transparent, `pointer-events: none` layer; they never become drag, tap or target targets. If WebGL or Web Audio is unavailable, the table keeps the static presentation and stays playable. The effects layer reuses a single WebGL context across low/full toggles and match remounts.

### Development kitchen sink

Open `http://localhost:5173/dev/kitchen-sink` while the Vite client is running. This page is mounted only by the Vite development server; the production build has no gallery chunk, no `/dev/kitchen-sink` source and the preview server returns 404 for that path.

The page uses the real card, board, targeting, battle-log, emote, settings and effect components with deterministic local fixtures. It does not sign in, create a room, connect a socket or require the API server:

- all four rarity previews with a replayable entrance for each;
- a two-sided board that can switch between play-card, order, leader and resting targeting;
- damage and shield controls that update a board card and emit real match events;
- a measured hand-to-board card flight;
- emote drawer, opponent bubble and emote tones;
- a synthesized sound board, the real **Sound**, **Emote art** and **Particles & motion** switches, plus a reduced-motion preview;
- the latest event-derived cue state (`data-last-cue`, `data-cue-count`) on the real Three.js table layer.

The eleven allowlisted portraits and emotes are explicit Vite imports from the checked-in starter pack (`src/dev/gallery-assets.ts`), so the page still renders when the game backend is stopped and the normal client keeps using authenticated `/api/v1/assets`. There is no filesystem-serving middleware or API shadow. `tests/e2e/tier4/web-kitchen-sink.tier4.test.ts` loads it against a dead backend, checks the allowlisted art actually decodes, replays a legendary entrance twice, exercises every control including row targeting, compares the four static frames at low effects, and checks the production bundle and preview route.

## Current limitations

- The browser slice uses the starter pack's two preset decks plus player-created decks; sandbox and bot tooling remain later milestones.
- Admin invite creation and account approval are API-only.
- Explicitly leaving a waiting or finished room frees the server seat and clears readiness. There is no concede flow for an **active** match: **Leave table** is refused, and the client keeps the room code and board for recovery. A spectator can leave an active match at any time without touching it.
- The starter pack ships no card voice or emote audio clips. The client therefore synthesizes every table SFX locally; Howler plays pack-provided clips as soon as a pack supplies `sfxPlay`/`sfxActive`/`sfxDestroy` or an emote `sfx`.
- The production bundle includes Three.js, Framer Motion and Howler in one ~1.1 MB chunk (about 300 kB gzipped). Code-splitting the effects layer is a later optimization.
- Automated browser coverage targets Chromium; responsive layouts are verified at desktop, portrait and landscape mobile sizes, including reduced motion and WebGL/audio-disabled runs.
