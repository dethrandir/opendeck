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
- **Solo sandbox:** a private, authenticated workbench for both seats or the built-in bot. Choose **heuristic** (recommended default), **strategic** (experimental public-information lookahead) or **random**; spawn any loaded non-leader card into a hand or row, drive every enumerated legal action, follow the live Lua `ctx:log` and isolated errors, reset a table and hot-reload `/packs` as an administrator.
- **Presentation settings:** persisted **Sound** and **Particles & motion** switches on the table; low effects keeps all four static rarity frames, and reduced motion is followed automatically.

## Make your own game
You do not need to write code. A game is a content pack: JSON cards, Lua abilities and images.

```bash
pnpm install
pnpm pack:new my-game --name "My Game" --author "You"   # playable skeleton in packs/my-game
pnpm pack:validate                                        # schemas, assets, Lua, preset decks
pnpm dev
```

See [docs/MODDING.md](docs/MODDING.md). To run only your cards, create the pack with `--dir my-packs` and set `PACKS_DIR=./my-packs`. AI agents: read [AGENTS.md](AGENTS.md).

## Documentation
- [Making your own game (content packs)](docs/MODDING.md)
- [Game Design Document](docs/GAME_DESIGN.md)
- [Content Pack & Lua 5.4 Spec](docs/CONTENT_PACK_SPEC.md)
- [Architecture, Security & Bot API](docs/ARCHITECTURE_AND_API.md)
- [Private deployment: Docker, nginx, HTTPS and Cloudflare](docs/DEPLOYMENT.md)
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

Sign in as the seeded administrator and open **Admin** in the main navigation. The invite panel creates generated or custom codes with a use limit and optional expiry, and lists each code's uses and status. Send the code to a friend, who registers through the normal **Request access** form: a valid invite seats them immediately as an active player.

Registration without a code creates a **pending** access request. The same **Admin** page lists waiting players; **Approve** makes the account active immediately, while **Reject** removes the request. Pending accounts cannot sign in until approved. The administrator can also ban and restore accounts, and reload packs after changing files on disk. Every management action still requires a browser session; Bot/LLM API keys cannot reach the admin routes.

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

## Docker / private deployment
The container image builds the shared packages, engine, server and Vite client, then runs the server as the unprivileged `node` user. Compose adds a private nginx proxy for REST, `/ws` and the SPA, persists SQLite in a named volume, bind-mounts `./packs` read-only, and trusts forwarded client addresses only from its fixed nginx address.
```bash
cp deploy/local-smoke.env.example deploy/local-smoke.env
# Replace SESSION_SECRET and ADMIN_PASSWORD. This profile is loopback-only plain HTTP.
docker compose --env-file deploy/local-smoke.env up -d --build
curl --fail http://127.0.0.1:8080/health
```
The published port is loopback-only (`127.0.0.1:8080`). For production, use `deploy/production.env.example` with `COOKIE_SECURE=true` and `APP_ORIGIN=https://opendeck.example.com`, then put host nginx with TLS or a Cloudflare Tunnel in front of it. See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) for certificate-free first issuance, WebSocket proxying, backups/restore, proxy trust and troubleshooting.

## Contributing, security, license
See [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md). Released under the [MIT license](LICENSE).

OpenDeck is an independent project and is not affiliated with or endorsed by CD PROJEKT S.A. Gwent is their trademark. The starter pack uses names and caricatures of public figures and fictional characters as jokes. Replace it with your own content if you redistribute the game.

## Tests

```bash
pnpm test             # shared, engine, server and web unit tests
pnpm typecheck        # every workspace package
pnpm build            # every package, including the Vite production bundle
pnpm test:e2e:web     # browser PvP, sandbox, gallery + documented dev/production startup
pnpm pack:validate    # content packs: schemas, assets, Lua syntax, preset decks
```

The browser acceptance test (`tests/e2e/tier4/web-playable.tier4.test.ts`) creates two independent authenticated players and a third independent spectator with **both preset decks**, exercises pending registration, invite registration, login, lobby, ready → spectator joins/leaves → opponent ready, rejoin, mulligan, legal card/row/target play, a state-compared mid-match reload, a full best-of-three match, finished-state reload and rematch. The spectator path covers the lobby live-table entry, a read-only waiting room, hidden hands, no player action controls, live board/log, reactions and mute, spectator-role refresh, exit without touching the active match, and a refused active-player leave that preserves recovery. `tests/e2e/tier4/web-effects.tier4.test.ts` verifies persisted sound/low-effects settings, all four static rarity frames with particles off, real pointer drag-and-drop and tap targeting, card flight, effect cues, emotes, narrow landscape layout, reduced motion, graceful WebGL absence and graceful audio absence. `tests/e2e/tier4/web-kitchen-sink.tier4.test.ts` runs the development gallery with the backend unreachable, replays every rarity/combat/flight/emote/sound control, checks the reduced-motion preview and independent mutes, compares four static frames at low effects, and asserts the gallery code and route are absent from the production bundle and preview server. `tests/e2e/tier4/web-sandbox.tier4.test.ts` drives the authenticated solo sandbox through both seats, spawned Lua cards, live logs and an isolated script error, admin-only pack reload, ownership/auth refusals, bot mode, mulligan and restart recovery. `tests/e2e/tier4/documented-startup.tier4.test.ts` runs the documented `pnpm dev` and production commands and checks the root paths, proxy, both presets, protected assets, SPA serving and production secret fail-fast.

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

## Solo sandbox

Signed-in players open **Sandbox** from the main navigation. A sandbox is a REST-only solo table:

- **Control both seats** or give P2 to the built-in bot. In vs-bot mode the setup exposes **Heuristic** (recommended), **Strategic** (experimental) and **Random**. Strategic scores legal moves with a deterministic, bounded public-information search and keeps the heuristic action as a mandatory conservative fallback: it selects row and target, mulligans only a clear low-value outlier, values crowns, hand cards and leader charges, and avoids unnecessary round-one leader spend. The search reads only the same redacted `MatchObservation` a player receives, never the opponent hand or future deck order. A 64-seed held-out evaluation scored **116–129–11** against the heuristic (paired 19 better / 27 worse, McNemar p = 0.302; Wilson 95% 0.412–0.536), so strategic is available but **not strength-validated as an improvement**; heuristic remains the default and recommended opponent.
- **Start and reset** with either preset or custom deck, an optional deterministic seed, and an optional mulligan. A reset builds the replacement table first and disposes the old Lua sandbox only after the new one succeeds.
- **Drive legal actions** from the real `legalActions` list: play cards by row/target, activate orders and leaders, mulligan, pass and end turns. Illegal or stale actions are rejected by the server, not guessed by the client.
- **Spawn cards** into either side's hand or board from the non-leader card catalog captured for the live session, including cards outside the selected decks. The state response carries the session registry's spawnable ids, so create, reset and refresh all use the same catalog. After a pack hot reload, new cards stay hidden until **Reset match**; spawning into the bot side keeps the human P1 seat selected.
- **Read the Lua console** with `ctx:log` output and contained `lua_error` entries, filtered by level. It refreshes after every action and polls while the match is open.
- **Hot-reload `/packs`** from the panel when signed in as an administrator. Results show the loaded card/preset counts and per-pack load errors. Existing sessions keep their compiled Lua registry until **Reset match**, and the reload is refused for non-administrators because it swaps content for every live table.

Sandbox sessions are held in server memory and are keyed to their owner. **New sandbox** explicitly disposes the owner's server session, and abandoned sessions are bounded: the server keeps at most 32 and disposes sessions untouched for 30 minutes (checked by a background sweep and lazy pruning). In-flight actions and resets are never pruned or evicted; a failed reset keeps the working table.

The remembered session is scoped to the signed-in user id, so switching accounts cannot restore another player's sandbox. A refresh restores the remembered session; an API restart or disposed session shows a clean recovery notice instead of a stale board. Only the owner can read, act in or dispose a sandbox, and the reload button is paired with the server's existing admin-only guard.

`tests/e2e/tier4/web-sandbox.tier4.test.ts` drives a real authenticated browser through both seats, card spawning, Lua logs, an isolated Lua runtime error, an admin pack reload with stale-catalog protection, a non-admin refusal, cross-owner/unauth API refusals, explicit New-sandbox disposal, user-scoped recovery, a bot action before human control returns, a real mulligan, and recovery after an API restart.

## Current limitations

- The browser slice uses the starter pack's two preset decks plus player-created decks. The strategic PvE opponent is available in vs-bot sandbox and room bot configuration, but its strength is experimental: the final held-out 64-seed run was slightly below the heuristic (116–129–11) and not a validated improvement. Heuristic remains the default/recommended policy. The external bot SDK remains a later milestone.
- Pack hot reload is administrator-only in the sandbox panel because it is a process-wide registry change. A non-admin sees the locked state and can ask an administrator to reload.
- Explicitly leaving a waiting or finished room frees the server seat and clears readiness. There is no concede flow for an **active** match: **Leave table** is refused, and the client keeps the room code and board for recovery. A spectator can leave an active match at any time without touching it.
- The starter pack ships no card voice or emote audio clips. The client therefore synthesizes every table SFX locally; Howler plays pack-provided clips as soon as a pack supplies `sfxPlay`/`sfxActive`/`sfxDestroy` or an emote `sfx`.
- The production bundle includes Three.js, Framer Motion and Howler in one ~1.1 MB chunk (about 300 kB gzipped). Code-splitting the effects layer is a later optimization.
- Automated browser coverage targets Chromium; responsive layouts are verified at desktop, portrait and landscape mobile sizes, including reduced motion and WebGL/audio-disabled runs.
