# Playable OpenDeck implementation plan

**Goal:** Deliver the existing game design as a playable, privately deployable browser game.

**Architecture:** React/Vite uses the authenticated Fastify REST and WebSocket endpoints. The engine and server own turn validation, fog of war and match resolution.

**Spec:** `docs/GAME_DESIGN.md`, `docs/CONTENT_PACK_SPEC.md`, `docs/ARCHITECTURE_AND_API.md`, `docs/ROADMAP.md`.

## Global Constraints

Use the real starter pack, both presets, protected assets and shared wire schemas. Target PC and landscape mobile. Test each slice, then record verified progress in the roadmap. Local changes only; deployment instructions must be reproducible without a live VPS.

## Review Focus

Private hand information; player identity across refresh; legal targeting; two independent browser sessions; safe production defaults.

### Task 1: Playable browser match

- [x] Establish a meaningful failing web integration check. Build the React/Vite entry point under `apps/web`, cookie-authenticated API client, WebSocket sync and dev proxy.
- [x] Implement login, registration and pending status; lobby, preset deck selection, create/join/ready; real two-player board, mulligan, legal card/target/row selection, pass, round and match results. Reconnect and recover current state on refresh. Use the existing card portraits, responsive layout and accessible controls.
- [x] Verify two separate authenticated players finish a real match through the UI; run build, typecheck and relevant tests. Document local startup and limitations, commit the slice.
  - Verified with `pnpm test:e2e:web` (two independent browser contexts, mid-match reload, full match, rematch). See `.superpowers/sdd/2026-11-22-playable-game/task-1-report.md`.

### Task 2: Player panels and match presentation

- [ ] **Development kitchen sink:** Expose `/dev/kitchen-sink` in the Vite development build only. Render the actual board/card, targeting, log, emote and settings components from deterministic local fixtures without signing in or starting a match. Provide controls to replay each rarity entrance, card flight, damage/shield, sound and emote, and compare reduced-motion/muted states. Browser acceptance: replay a legendary entrance twice, toggle effects off, and verify its static frame remains distinct; verify the gallery code and route are absent from the production bundle.

- [ ] Implement the four rarity treatments from `docs/GAME_DESIGN.md` in both deck preview and board cards. Verify all four remain distinguishable with particles disabled and that effects do not intercept targeting.

- [ ] Support units without an ability or Lua script; migrate and rebalance starter decks with both plain and skilled units. Apply the agreed deck-building cap `floor(cardIds.length * 2 / 5)` to copies of units with abilities; exclude the separately selected leader. Show the used/allowed count in the builder; verify both presets, the 6/7 boundary at 15 cards, and larger deck sizes. Preserve the existing shuffled draw and mulligan.
- [ ] Implement the remaining phase 3 items against the existing server: deck builder, stats/profile, admin/keys navigation, spectating, rematch, emotes, animation, VFX and audio with mute and reduced-motion options.
- [ ] Exercise saving and playing a custom deck, spectator privacy, emotes, match history and low-effects controls. Update docs and commit.

### Task 3: Sandbox and private deployment

- [x] **Strategic PvE opponent:** Implement a server-side utility scorer with bounded lookahead over the bot's legal actions, including row and target choices, mulligans and passing. Rank likely round outcomes against cards and leader charges spent; account for crowns, cards in hand and whether the opponent has passed. Use only the same redacted observation available to the player; never simulate from the real opponent hand or actual future deck order. Retain the existing heuristic as a baseline and fallback. Test seeded scenarios for taking a round at minimum cost, conceding a costly first round, and spending to survive a deciding round; compare paired matches against the baseline with seats swapped and record decision latency against a fixed search budget. Implemented and available as an experimental selectable policy; the historical 64-seed held-out result is slightly below the heuristic (116–129–11; paired 19 better / 27 worse), is P1-first only and base-starter-pack only (pre-rebalance), and is not a validated improvement. Its independence-assuming estimates are descriptive; the harness now uses seed-cluster bootstrap/permutation inference. A fresh post-rebalance evaluation with both first-player directions is pre-registered (`strategy-postrebalance-001..064`, approved pack hash gate) but not yet run, so heuristic remains the default/recommended opponent. See `.superpowers/sdd/2026-11-22-playable-game/task-3-strategy-report.md`.

- [x] Deliver solo sandbox UI including control of both sides, bot play, spawning, reload and visible script logs. Verify against the real sandbox endpoints.
- [x] Complete server production configuration validation, containers, local compose smoke check and deployment guide. Verify a clean install, persistence and private access. Multi-stage `Dockerfile`, loopback-only compose stack with persistent SQLite/packs and required production secrets, nginx HTTP/HTTPS + WebSocket examples, DNS-only `opendeck.stellarchon.com` and optional tunnel guide are in `docs/DEPLOYMENT.md`. Certificate-free ACME bootstrap, trusted-proxy client identity, secure cookie defaults, query-free access logs and backup/restore were added after review. Local compose build, health, authenticated packs/assets, SPA, proxy identity, cert-free ACME serving, backup/restore and `down`/`up` persistence were verified; see `.superpowers/sdd/2026-11-22-playable-game/task-3-deploy-report.md`.

### Task 4: External bot tooling and final verification

- [x] Record every server-hosted game from creation, including human PvP, PvE, and sandbox games. Give rematches and sandbox resets distinct episode IDs. Persist a versioned initial state (seed, rules/engine build, content manifest, decks, seat roles and bot policy), ordered accepted actions including sandbox interventions, resulting events, per-seat observations/legal choices at decision time, and terminal scores/outcome or explicit interruption reason. Persist incrementally so an abandoned game or process restart leaves a usable, labelled partial episode. Keep sandbox experiments separate from ranked/player stats. Implemented in migration 003 and the `EpisodeRecorder`; see `.superpowers/sdd/2026-11-22-playable-game/task-4-dataset-report.md`.
- [x] Provide an administrator-only, versioned JSONL dataset export with pseudonymous player IDs, no usernames, credentials or session data. Separate privileged replay truth from each seat's visible information. Verify against a real PvP, bot and sandbox episode, restart mid-match, and reconstruct a completed episode against its recorded rules/content. Implemented as `GET /api/v1/admin/dataset/export` and `verifyDataset`; the follow-up review pass added own-action seat steps, initial/step/final hash verification, version guards, 500-boundary pagination, fail-closed event/snapshot allowlists and degraded failure reporting. Details and results are in the task report.

- [ ] Complete API scopes, OpenAPI contracts, TypeScript SDK and Python examples; test against the running service. Reconcile missing test coverage and roadmap entries with the original specs.
- [ ] Run workspace checks, browser and integration suites, production build and whole-branch review. Merge locally following successful verification.
- [ ] Hand the release candidate to the owner for a private local playtest, with an entry URL and a ready-to-play account/deck. Keep the public deployment stopped until the owner plays and explicitly approves this build for release.
