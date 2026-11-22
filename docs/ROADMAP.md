# OpenDeck — TDD Development Roadmap

We follow **Test-Driven Development (TDD)** for the game engine, Lua scripting sandbox, API protocol, and auth/stats services.

**Current milestone: playable browser PvP and solo sandbox.** Use the existing server and engine to take two players from sign-in through a completed match, and give authenticated players a private sandbox for both seats or the built-in bot. Then finish deck building, player panels, deployment and the strategic PvE opponent. External bot tooling follows the player experience.

**Verified 2026-11-22 — Task 1 browser slice:** `@opendeck/web` now provides cookie-authenticated sign-in, invite/pending registration, lobby, preset decks, create/join/ready, a responsive two-player board with mulligan, legal row/target actions, pass, rounds, results and refresh recovery. `pnpm test:e2e:web` drives two independent browser players through a real match and a mid-match reload. Details and limitations are in `README.md` and `.superpowers/sdd/2026-11-22-playable-game/task-1-report.md`.

**Verified 2026-11-22 — Task 2 match-board presentation:** the table now has four distinct static rarity frames with foil/tilt, Framer Motion card flight, pointer drag-and-drop plus tap targeting, a transparent Three.js ambient/particle layer, locally synthesized Web Audio SFX with overlapping voices and optional Howler card clips, animated emote bubbles and battle log, and persisted **Sound**, **Emote art** and **Particles & motion** settings. Low effects removes every particle, Framer/CSS match motion and emote flash while keeping frame silhouettes, labels and controls; a live `prefers-reduced-motion` change is observed without reload; WebGL and audio failures degrade silently; the Three.js layer reuses one context across remounts. Details are in `.superpowers/sdd/2026-11-22-playable-game/task-2-effects-report.md`.

**Verified at `9fe4b69` — spectator mode:** `pnpm test:e2e:web` drives two players and an independent spectator through the live lobby, a read-only match with both hands hidden, refresh and exit without changing player readiness. Active players retain their recovery information if leaving is refused.

**Verified 2026-11-22 — Task 2 development kitchen sink:** `http://localhost:5173/dev/kitchen-sink` is mounted only by the Vite dev server. It renders the real board/card, targeting, battle-log, emote, settings and table-effect components from deterministic local fixtures with no sign-in, room, socket or API backend. Gallery portraits/emotes are explicit allowlisted Vite imports, not an asset-API shadow. Designers can replay all four rarity entrances, card flight, damage/shield, sound and emotes, and compare the reduced-motion preview and independent sound/emote mutes. The production bundle and preview route contain no gallery code or route. `tests/e2e/tier4/web-kitchen-sink.tier4.test.ts` verifies the disconnected flow, decoded offline art, two legendary replays, row targeting, four distinct static frames at low effects, and production absence. Details are in `.superpowers/sdd/2026-11-22-playable-game/task-2-gallery-report.md`.

**Verified 2026-11-22 — Task 3 solo sandbox:** the main navigation now opens an authenticated REST-only sandbox. A player can start and reset a match with either preset or custom decks, an optional seed and optional mulligan; control both seats or the existing heuristic bot; spawn any loaded card into a hand or row; drive every enumerated legal action through the real board; and read live `ctx:log` output plus contained Lua errors. Sessions survive refresh, show a clean recovery notice after an API restart, and are refused to non-owners. Administrators can hot-reload `/packs` from the panel and see per-pack load errors; non-admins see the locked state and the server still refuses the global reload. `tests/e2e/tier4/web-sandbox.tier4.test.ts` verifies the real browser flow, bot mode, mulligan, spawning, logs/errors, admin reload and auth/ownership refusals. Details are in `.superpowers/sdd/2026-11-22-playable-game/task-3-sandbox-report.md`.

**Verified 2026-11-22 — plain units and the skilled-unit cap:** starter units may omit `ability` and script and still play at printed strength. Shared schemas define plain units as no ability, no script, no starting keywords; the engine and server validate every deck create/update request against `floor(2 × N / 5)` skilled copies (15→6, 18→7, 25→10), counting copies and excluding the separately selected leader. New PvP rooms and sandbox starts revalidate the chosen or preset deck with the same rules before play; a legacy over-cap deck gets an actionable `INVALID_DECK` error so its owner can repair it, while an already-running match and recorded replay are never revalidated. The builder shows `used / allowed` and blocks saving over the cap. Both 15-card presets were rebalanced to 6 skilled units with real plain bodies instead of filler artifacts (historical 104/165, meme 98/165); draw order remains the normal seeded shuffle. The starter pack is version 1.1.0 at content fingerprint `sha256:7b06aa8033718a98701a217cda77d696f0feeca4d26f312a318742146adf265b`, recorded so future bot-strength comparisons are not conflated with this content change. Details are in `.superpowers/sdd/2026-11-22-playable-game/task-2-plain-report.md`.

## Faz 0 — Repo Foundation, Docs & Starter Content Pack
- [x] Game Design, Content Pack Spec, Architecture & API docs
- [x] Monorepo setup (`pnpm` workspaces, TypeScript, Vitest)
- [x] `packs/starter-chaos/` demo content pack (21 cards including 2 leaders, 2 preset decks, 6 Clash Royale-style emotes, SVG assets)
- [x] Git init + private GitHub repository (`dethrandir/opendeck`)

## Faz 1 — Shared Contracts & Pure Gwent Engine + Lua 5.4 Sandbox (TDD)
- [x] `packages/shared`: Zod schemas for cards, packs, decks, match observations, `legalActions`, WS frames, stats, and meta-game models
- [x] `packages/engine` TDD suite:
  - [x] Pack loader & validator (`packs/starter-chaos` loads cleanly)
- [x] Deck validator (provision budget, card copy limits, leader bonus)
- [x] Plain units without abilities/scripts; skilled-unit cap `floor(0.4 × deck size)`, excluding leaders; balance and validate both starter presets
  - Four common bodies (`red-guard`, `shield-knight`, `trench-sniper`, `keyboard-warrior`) are strength-only: no `ability`, no script, no starting keywords. Shared schema rejects a plain unit that carries either; engine and server count each skilled-unit copy and return `SKILL_LIMIT_EXCEEDED` over `floor(2 × N / 5)` (15→6, 18→7, 25→10). Both presets contain exactly 6 skilled units; historical provisions 104/165, meme 98/165. Starter pack content fingerprint `sha256:7b06aa80…adf265b` at pack version 1.1.0. See `.superpowers/sdd/2026-11-22-playable-game/task-2-plain-report.md`.
  - [x] Core Gwent loop (mulligan, play unit/special/artifact, 2 rows, neighbors, turn start/end, pass, Best-of-3 round resolution, resilience, doomed)
  - [x] Layered power & aura calculation (`basePower + boost - damage + auraModifier`, armor, shield, lock, bleeding, vitality, immune, spy)
  - [x] `wasmoon` Lua 5.4 sandbox execution, tag queries (`ctx:units({ tag = ... })`), VFX/SFX events, timeout/error isolation
  - [x] Full integration tests for all 21 cards in `packs/starter-chaos`
  - [x] Fog-of-war `MatchObservation` & `legalActions` generator tests
  - [x] Match telemetry summary extractor (damage, boost, cards played, highest round power)
- [ ] Direct regression test for the Lua `sfx_played` event

## Faz 2 — Server, Private Auth, Stats, Rooms & Bot/LLM API (TDD)
- [x] Native `node:sqlite` WAL schema & migrations (auth, invites, decks, matches, stats, meta-game tables)
- [x] Private-by-default security (`robots.txt`, `X-Robots-Tag`, protected pack asset serving)
- [x] Invite-code & Admin-approval auth + Bot API key management
- [x] Refuse unsafe session secrets and administrator passwords at production startup
- [ ] Enforce bot key scopes before deployment — REST/WS scope checks and session-only management are implemented; focused bot-key acceptance is deferred by the current player-first priority
- [x] Deck CRUD API + Preset deck listing
- [x] Room manager (create/join/spectate/ready/rematch) + WebSocket live match orchestration
- [x] Clash Royale emote broadcast with spam-friendly burst rate limiter
- [ ] Stats ingestion on match completion + User Stats Panel endpoints
- [ ] OpenAPI 3.1 docs + Bot REST/WS integration tests

## Faz 3 — Web Frontend, Gwent Board, Three.js VFX, Audio & User Panel
- [x] Development-only kitchen sink: inspect real UI components and replay rarity, targeting, motion and audio effects without setting up a match
- [x] Auth screen (Login / Invite Registration / Pending Approval notice)
- [x] Navigation shell (Lobby, Deck Builder, Profile & Stats Panel, Sandbox, Admin Panel, API Keys)
- [x] Modern Gwent Match Board (PC + Landscape mobile layout, 3D tilt/foil cards, drag-and-drop & tap targeting, Framer Motion card flight)
- [x] Three.js transparent WebGL VFX & ambient table layer (toggleable for low-end devices)
- [x] Four distinct rarity frames and glint/particle treatments, with readable static variants for reduced motion
- [x] Howler/WebAudio engine (overlapping card voice lines + spammable emote SFX)
- [x] Clash Royale emote drawer + Mute opponent toggle + Animated Match Log + Spectator HUD
  - [x] Emote drawer, animated bubbles with per-tone effects, persisted mute and animated match log
  - [x] Spectator HUD (lobby live tables, read-only board/log, private hands, reactions, refresh-safe role, clean exit)
- [x] Deck Builder (leader selector, provision and skilled-unit slot counters, tag/rarity search, card preview)
- [ ] User Stats & Profile Panel (win rate, streaks, top cards, rivalries, match history)

## Faz 4 — Solo Sandbox, Bot/LLM SDK & Docker Deployment
- [x] Durable, versioned records of all server-hosted PvP, PvE and sandbox episodes, including interrupted games; private JSONL dataset export and replay verification
  - [x] Migration 003 stores content snapshots, episodes, seats, ordered accepted steps/interventions and raw events; PvP/bot/sandbox/rematch/reset episodes get distinct ids, one transaction per action, boot reconciliation (`server_restart`), graceful `server_shutdown` and explicit sandbox reset/dispose/TTL/eviction reasons. Failed writes are labelled `degraded`, not hidden.
  - [x] Administrator-only `view=truth|seat&seat=…` NDJSON export with cursor pagination (including the 500/501 boundary), HMAC pseudonyms, no usernames/credentials/session data, hidden-information redaction and a deterministic `verifyDataset` replay from the stored content snapshot.
  - [x] Seat view carries that seat's own accepted `step` records (observation → action) and never the opponent's private actions; truth carries step observation hashes, ordinal-0 observations and initial-state hashes, and completed episodes verify terminal observations, final state and every replayed event. Version guards, degraded failure, fail-closed event/snapshot allowlists and no-store summaries were added after independent review.
  - Verified with real PvP (including rematch), strategic bot, `control_both` and `vs_bot` sandbox matches, a SIGKILL/restart of a temporary local server, cross-role auth, hidden/mulligan/hand-spawn redaction, tamper rejection for every hash class, 500-boundary pagination and replay after a live pack edit/hot reload. See `.superpowers/sdd/2026-11-22-playable-game/task-4-dataset-report.md`.
- [ ] Private owner playtest of the release candidate; public launch requires explicit approval after play
- [x] Built-in strategic PvE opponent **available (experimental)**: deterministic utility scorer with bounded lookahead over legal row/target/mulligan/pass/order/leader choices, mandatory heuristic prior/fallback, and only player-visible observations. Targeted decisions, both-seat hidden-information checks, forced fallback, unique-control paired benchmarks and latency are covered.
- [ ] Validate strategic strength: the historical 64-seed held-out run is slightly below the heuristic (116–129–11; paired 19 better / 27 worse), **P1-first only** and **base starter pack pre-rebalance** (pack SHA-256 `a8977e50…`), not a validated improvement. Its independence-assuming estimates are descriptive; the harness now computes seed-cluster bootstrap/permutation inference. Heuristic remains the default/recommended opponent. A fresh post-rebalance evaluation (`strategy-postrebalance-001..064`, both first-player directions, approved pack hash gate) is pre-registered but not yet run.
- [x] Solo Sandbox UI (control both sides or play vs Bot, card spawner, live Lua log console, `/packs` hot-reload)
  - [x] REST-only authenticated panel, refresh recovery, both seats or strategic/heuristic/random bot, legal actions, card spawner, Lua log/error console, reset and administrator-only pack hot reload
- [ ] `packages/sdk`: TypeScript Bot SDK + Python Heuristic Bot & Python LLM Agent example
- [x] `Dockerfile`, `docker-compose.yml`, and Subdomain Reverse Proxy / Cloudflare Tunnel guide
  - [x] Multi-stage image (Node 24 + pnpm 10.32.1, non-root runtime), production dependency stage, pinned healthcheck
  - [x] Compose with loopback-only nginx origin, persistent SQLite volume, read-only packs bind, required secrets and non-root/capability-dropped services
  - [x] Host nginx HTTP/HTTPS examples with WebSocket forwarding, DNS-only `opendeck.stellarchon.com`, optional Cloudflare Tunnel example and `docs/DEPLOYMENT.md`
  - [x] Certificate-free ACME bootstrap file, older-nginx-compatible TLS example with HSTS opt-in, secure-by-default cookies with an explicit loopback smoke override, query-free access logs, and consistent stop/backup/restore guidance
  - [x] Narrow trusted-proxy scope: compose trusts only its fixed nginx address; direct mode ignores forwarded headers and `TRUST_PROXY=true` is rejected
  - Verified locally by `docker compose build`, real `/health`, authenticated presets/assets, SPA serving and data persistence across a full `down`/`up`; see `.superpowers/sdd/2026-11-22-playable-game/task-3-deploy-report.md`.
