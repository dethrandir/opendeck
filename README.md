# OpenDeck

Private, moddable **Modern Gwent-inspired** 1v1 strategy card game with **JSON + Lua 5.4** content packs, Clash Royale-style emotes, rich player stats, and a first-class **Bot / LLM API**.

## Key Features
- **Modern Gwent Core:** 2 rows (`melee` / `ranged`), Best-of-3 rounds, Pass/Mulligan, single-ability card design + Leader cards, tag synergies, layered power/aura calculation.
- **Moddable Content Packs (`/packs`):** Define cards, quotes, portraits, audio voice lines, preset decks, emotes, and sandboxed Lua 5.4 ability scripts without editing game code.
- **Bot & LLM Friendly API:** Server-authoritative REST + standard WebSocket with fog-of-war `MatchObservation` and enumerated `legalActions`.
- **Private Self-Hosted Access:** Invite-code / admin-approval auth, protected pack assets, `noindex` headers.
- **Stats & Meta-Game Ready:** Full user stats panel from Day 1, plus schema hooks ready for future crate opening, currencies, and cosmetics.
- **Playable browser table:** React/Vite sign-in, lobby, preset and custom decks, deck builder, profile stats, real two-player board, mulligan, drag/tap targeting, rarity frames, Three.js table effects, audio with mute, emotes and animated log.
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

The browser acceptance test (`tests/e2e/tier4/web-playable.tier4.test.ts`) creates two independent authenticated players with **both preset decks**, exercises pending registration, invite registration, login, lobby, ready → leave → opponent ready, rejoin, mulligan, legal card/row/target play, a state-compared mid-match reload, a full best-of-three match, finished-state reload and rematch. `tests/e2e/tier4/web-effects.tier4.test.ts` verifies persisted sound/low-effects settings, all four static rarity frames with particles off, real pointer drag-and-drop and tap targeting, card flight, effect cues, emotes, narrow landscape layout, reduced motion, graceful WebGL absence and graceful audio absence. `tests/e2e/tier4/documented-startup.tier4.test.ts` runs the documented `pnpm dev` and production commands and checks the root paths, proxy, both presets, protected assets, SPA serving and production secret fail-fast.

## Table presentation

The match table honors device preferences in `localStorage` (`opendeck.presentation.v1`):

- **Sound** — card voices (pack clips when present), synthesized table SFX and emote sounds. Off is persisted and also silences opponent emotes.
- **Particles & motion** — full adds Three.js motes/bursts, foil glints and card flight; low removes every particle and animation while keeping frame silhouettes, rarity labels, power/targets and legal controls. `prefers-reduced-motion` starts at low and always disables animation.
- Effects are painted on a transparent, `pointer-events: none` layer; they never become drag, tap or target targets. If WebGL or Web Audio is unavailable, the table keeps the static presentation and stays playable.

## Current limitations

- The browser slice uses the starter pack's two preset decks plus player-created decks; the sandbox, spectator HUD and bot tooling remain later milestones.
- Admin invite creation and account approval are API-only.
- Explicitly leaving a waiting or finished room now frees the server seat and clears readiness. There is still no concede flow for an **active** match: the result overlay can return to the lobby after the match, but an active match cannot be left server-side.
- The starter pack ships no card voice or emote audio clips. The client therefore synthesizes every table SFX locally; Howler plays pack-provided clips as soon as a pack supplies `sfxPlay`/`sfxActive`/`sfxDestroy` or an emote `sfx`.
- The production bundle includes Three.js, Framer Motion and Howler in one ~1.1 MB chunk (about 300 kB gzipped). Code-splitting the effects layer is a later optimization.
- Automated browser coverage targets Chromium; responsive layouts are verified at desktop, portrait and landscape mobile sizes, including reduced motion and WebGL/audio-disabled runs.
