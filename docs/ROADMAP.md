# OpenDeck — TDD Development Roadmap

We follow **Test-Driven Development (TDD)** for the game engine, Lua scripting sandbox, API protocol, and auth/stats services.

## Faz 0 — Repo Foundation, Docs & Starter Content Pack (Current)
- [x] Game Design, Content Pack Spec, Architecture & API docs
- [x] Monorepo setup (`pnpm` workspaces, TypeScript, Vitest)
- [x] `packs/starter-chaos/` demo content pack (18 cards, 2 leaders, 2 preset decks, 6 Clash Royale-style emotes, SVG assets)
- [x] Git init + private GitHub repository (`dethrandir/opendeck`)

## Faz 1 — Shared Contracts & Pure Gwent Engine + Lua 5.4 Sandbox (TDD)
- [ ] `packages/shared`: Zod schemas for cards, packs, decks, match observations, `legalActions`, WS frames, stats, and meta-game models
- [ ] `packages/engine` TDD suite:
  - [ ] Pack loader & validator (`packs/starter-chaos` loads cleanly)
  - [ ] Deck validator (provision budget, card copy limits, leader bonus)
  - [ ] Core Gwent loop (mulligan, play unit/special/artifact, 2 rows, neighbors, turn start/end, pass, Best-of-3 round resolution, resilience, doomed)
  - [ ] Layered power & aura calculation (`basePower + boost - damage + auraModifier`, armor, shield, lock, bleeding, vitality, immune, spy)
  - [ ] `wasmoon` Lua 5.4 sandbox execution, tag queries (`ctx:units({ tag = ... })`), VFX/SFX events, timeout/error isolation
  - [ ] Full integration tests for all 18 cards in `packs/starter-chaos`
  - [ ] Fog-of-war `MatchObservation` & `legalActions` generator tests
  - [ ] Match telemetry summary extractor (damage, boost, cards played, highest round power)

## Faz 2 — Server, Private Auth, Stats, Rooms & Bot/LLM API (TDD)
- [ ] Native `node:sqlite` WAL schema & migrations (auth, invites, decks, matches, stats, meta-game tables)
- [ ] Private-by-default security (`robots.txt`, `X-Robots-Tag`, protected pack asset serving)
- [ ] Invite-code & Admin-approval auth + Bot API key management
- [ ] Deck CRUD API + Preset deck listing
- [ ] Room manager (create/join/spectate/ready/rematch) + WebSocket live match orchestration
- [ ] Clash Royale emote broadcast with spam-friendly burst rate limiter
- [ ] Stats ingestion on match completion + User Stats Panel endpoints
- [ ] OpenAPI 3.1 docs + Bot REST/WS integration tests

## Faz 3 — Web Frontend, Gwent Board, Three.js VFX, Audio & User Panel
- [ ] Auth screen (Login / Invite Registration / Pending Approval notice)
- [ ] Navigation shell (Lobby, Deck Builder, Profile & Stats Panel, Sandbox, Admin Panel, API Keys)
- [ ] Modern Gwent Match Board (PC + Landscape mobile layout, 3D tilt/foil cards, drag-and-drop & tap targeting, Framer Motion card flight)
- [ ] Three.js transparent WebGL VFX & ambient table layer (toggleable for low-end devices)
- [ ] Howler/WebAudio engine (overlapping card voice lines + spammable emote SFX)
- [ ] Clash Royale emote drawer + Mute opponent toggle + Animated Match Log + Spectator HUD
- [ ] Deck Builder (Leader selector, Provision meter, tag/rarity search, card preview)
- [ ] User Stats & Profile Panel (win rate, streaks, top cards, rivalries, match history)

## Faz 4 — Solo Sandbox, Bot/LLM SDK & Docker Deployment
- [ ] Solo Sandbox UI (control both sides or play vs Bot, card spawner, live Lua log console, `/packs` hot-reload)
- [ ] `packages/sdk`: TypeScript Bot SDK + Python Heuristic Bot & Python LLM Agent example
- [ ] `Dockerfile`, `docker-compose.yml`, and Subdomain Reverse Proxy / Cloudflare Tunnel guide
