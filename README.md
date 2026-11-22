# OpenDeck

Private, moddable **Modern Gwent-inspired** 1v1 strategy card game with **JSON + Lua 5.4** content packs, Clash Royale-style emotes, rich player stats, and a first-class **Bot / LLM API**.

## Key Features
- **Modern Gwent Core:** 2 rows (`melee` / `ranged`), Best-of-3 rounds, Pass/Mulligan, single-ability card design + Leader cards, tag synergies, layered power/aura calculation.
- **Moddable Content Packs (`/packs`):** Define cards, quotes, portraits, audio voice lines, preset decks, emotes, and sandboxed Lua 5.4 ability scripts without editing game code.
- **Bot & LLM Friendly API:** Server-authoritative REST + standard WebSocket with fog-of-war `MatchObservation` and enumerated `legalActions`.
- **Private Self-Hosted Access:** Invite-code / admin-approval auth, protected pack assets, `noindex` headers.
- **Stats & Meta-Game Ready:** Full user stats panel from Day 1, plus schema hooks ready for future crate opening, currencies, and cosmetics.
- **Playable browser table:** React/Vite sign-in, lobby, preset deck selection, real two-player board, mulligan, targeting, pass, round results and reconnect.

## Documentation
- [Game Design Document](docs/GAME_DESIGN.md)
- [Content Pack & Lua 5.4 Spec](docs/CONTENT_PACK_SPEC.md)
- [Architecture, Security & Bot API](docs/ARCHITECTURE_AND_API.md)
- [TDD Roadmap](docs/ROADMAP.md)

## Quick Start (development)
```bash
pnpm install
cp .env.example .env
# Edit .env: set SESSION_SECRET and ADMIN_PASSWORD.
pnpm dev
```

- Web: `http://localhost:5173`
- API / WebSocket: `http://localhost:3001` (Vite proxies `/api`, `/ws`, and `/health`)
- The SQLite database is created at `DATABASE_PATH` (default `./data/opendeck.db`).
- The first boot seeds the admin account from `ADMIN_USERNAME` / `ADMIN_PASSWORD`.

### Seating two players

The web slice intentionally has no admin panel yet. Create a one-use invite with the admin API, then register through the web form with that code:

```bash
# 1. Sign in as admin and keep the session cookie.
curl -c /tmp/opendeck-admin.cookies \
  -H 'content-type: application/json' \
  -d '{"username":"admin","password":"change-me-admin-password"}' \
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
WEB_DIST_DIR=apps/web/dist NODE_ENV=production COOKIE_SECURE=false \
  pnpm --filter @opendeck/server start
```

Open `http://localhost:3001`. The server serves the built SPA and the API from the same origin, so session cookies and the WebSocket work without a proxy. Set `COOKIE_SECURE=true` only behind HTTPS.

## Tests

```bash
pnpm test             # shared, engine, server and web unit tests
pnpm typecheck        # every workspace package
pnpm build            # every package, including the Vite production bundle
pnpm test:e2e:web     # real server + built UI + two headless browser players
```

The browser acceptance test (`tests/e2e/tier4/web-playable.tier4.test.ts`) creates two independent authenticated players, exercises pending registration, invite registration, login, lobby, deck selection, create/join/ready, mulligan, legal card/row/target play, a mid-match reload, a full best-of-three match, finished-state reload and rematch.

## Current limitations

- The browser slice uses the two preset decks from `packs/starter-chaos`; custom deck building, profile/stats panels, spectate entry, sandbox, Three.js VFX and audio are later milestones.
- Admin invite creation and account approval are API-only.
- There is no explicit "leave match/concede" flow; closing the tab and rejoining the remembered room is the recovery path.
- Emote images are wired through the match drawer and chat bubbles, but there is no audio yet.
- Automated browser coverage targets Chromium; responsive layouts are verified at desktop, portrait and landscape mobile sizes.
