# AGENTS.md

Guidance for AI coding agents (and humans) working in this repository.

OpenDeck is a self-hosted 1v1 card game inspired by Gwent. Games are data: **content packs** of JSON cards, Lua 5.4 ability scripts and images. A TypeScript engine, a Fastify server and a React client run them.

First decide which kind of task you have.

## A. Adding or changing game content (most requests)

Touch only the user's pack folder: `packs/<pack-id>/`, or the folder `PACKS_DIR` points to (for example `my-packs/`). Do not edit anything under `apps/`, `packages/`, `tests/` or `docs/` for a content request.

1. Read [docs/MODDING.md](docs/MODDING.md). It has every field, hook and deck rule you need.
2. New pack: `pnpm pack:new <id> --name "Name" --author "Name" [--dir my-packs]`. Never hand-write a pack skeleton.
3. One card = `cards/<slug>.json` + optional `scripts/<slug>.lua` + a portrait in `assets/images/`. Card ids are `<pack-id>:<slug>`.
4. Run `pnpm pack:validate [dir]` after every change and fix all `ERROR` lines. Do not report content as done before it prints 0 errors.
5. Every ability needs a script, and the `ability.description` must say exactly what the script does. The description is shown to players and sent to bots.
6. Keep preset decks legal: 15+ cards, provision at most 150 + leader bonus, 2 copies of common/rare, 1 of epic/legendary, skilled units at most `floor(0.4 * size)`.
7. Do not invent Lua APIs. Only the `ctx:` methods in [docs/CONTENT_PACK_SPEC.md](docs/CONTENT_PACK_SPEC.md) exist. `os`, `io`, `require`, `debug` are stripped.
8. Do not use copyrighted characters, art or audio you cannot redistribute. Ask the user for a source or use original placeholders.
9. Do not edit `packs/starter-chaos`. Tests pin its content (card fingerprint, deck budgets). Copy a card from it into your own pack instead.

## B. Changing code

### Layout

| Path | Role |
| --- | --- |
| `packages/shared` | Zod schemas and TypeScript types for cards, decks, matches, REST and WebSocket. The single source of truth for wire formats. |
| `packages/engine` | Pure match state machine, pack loader, deck validator, wasmoon Lua sandbox, legal actions, fog-of-war observation. No network, no database. |
| `packages/sdk` | Placeholder for bot/LLM client libraries. |
| `apps/server` | Fastify REST + WebSocket, auth, rooms, bots, SQLite (`node:sqlite`), dataset recording. |
| `apps/web` | React 19 + Vite client: lobby, deck builder, match table, sandbox, admin. |
| `packs/` | Content packs loaded at boot. |
| `templates/pack` | Skeleton copied by `pnpm pack:new`. |
| `scripts/pack.mjs` | The pack tool (`new`, `validate`, `list`). |
| `tests/e2e` | Browser and startup tests. Not part of the pnpm workspace. |

Dependency direction: `shared` <- `engine` <- `server`; `web` uses `shared` only. Keep it that way.

### Commands

```bash
pnpm install
pnpm dev               # builds shared + engine, then server (3001) and Vite (5173)
pnpm typecheck         # all packages
pnpm test              # unit tests, all packages
pnpm build             # all packages, including the web bundle
pnpm pack:validate     # content packs
pnpm test:e2e:web      # browser tests; needs Chrome/Chromium
```

Node 22+ and pnpm 10 (see `packageManager` in `package.json`). Before you finish a code change run `pnpm typecheck && pnpm test`. After touching `packages/shared` or `packages/engine`, rebuild them (`pnpm build:libs`): the server and the pack tool read their `dist/`.

### Rules

- **The server is authoritative.** Clients send intents, the engine validates them. Never trust client state and never send hidden information (opponent hand, deck order) in an observation. `getObservation` and `redactEventForViewer` do the redaction.
- **The engine is deterministic.** Use the seeded PRNG from `prng.ts`. Match outcomes must depend only on the seed and the actions. The only wall-clock uses are the Lua hook timeout and the default seed when none is given; do not add others, replays and datasets rely on it.
- **Change wire formats in `packages/shared` first**, then engine, server and web. Add a schema test.
- **Lua stays sandboxed.** Do not expose new globals, file, network or clock access to scripts. Adding a `ctx` method needs a test, a line in `docs/CONTENT_PACK_SPEC.md` and and, if it is a new hook, an entry in `KNOWN_HOOKS` in `scripts/pack.mjs`.
- **Test first for engine and server behavior** (Vitest, files in each package's `tests/`). A bug fix needs a regression test.
- TypeScript is strict ESM (`NodeNext`): relative imports end in `.js`.
- Starter-pack tests are coupled to `packs/starter-chaos`. If you change that pack on purpose, update the pinned fingerprint and deck-budget tests in the same change.
- Keep docs true. If behavior changes, update README and the matching file in `docs/`. Do not write plans or progress reports into the repo.
- Comments explain why, not what. No decorative or generic comments.
- UI copy is plain and specific. No marketing filler.

### Security and secrets

- Never commit `.env`, `deploy/production.env`, `deploy/local-smoke.env`, `data/`, or any SQLite file. They are git-ignored; keep it that way.
- Production refuses placeholder `SESSION_SECRET` / `ADMIN_PASSWORD`. Do not weaken that check.
- Pack assets are served only to authenticated users. Keep path-escape checks in the pack loader and asset route intact.
- Bot/LLM API keys must never reach admin routes.
- Report vulnerabilities as described in [SECURITY.md](SECURITY.md), not in public issues.

## Where to read more

- [README.md](README.md): features, run, deploy
- [docs/MODDING.md](docs/MODDING.md): authoring packs
- [docs/CONTENT_PACK_SPEC.md](docs/CONTENT_PACK_SPEC.md): schema and Lua API
- [docs/GAME_DESIGN.md](docs/GAME_DESIGN.md): rules
- [docs/ARCHITECTURE_AND_API.md](docs/ARCHITECTURE_AND_API.md): server, auth, bot API
- [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md): Docker, nginx, HTTPS
- [CONTRIBUTING.md](CONTRIBUTING.md): pull requests
