# OpenDeck E2E Test Suite (`tests/e2e`)

Requirement-driven, opaque-box end-to-end test suite covering all 42 OpenDeck features across Tiers 1–4.

## Workspace Isolation

`tests/e2e/` is intentionally excluded from `pnpm-workspace.yaml` so that root workspace scripts (`pnpm typecheck`, `pnpm test`, `pnpm build`) remain fast and unaffected by E2E infrastructure, browser/server orchestration, or phase-gated tests.

## Commands

Run from the repository root (`/home/efe/Documents/opendeck`):

- **Typecheck E2E suite**:
  ```bash
  pnpm exec tsc -p tests/e2e/tsconfig.json --noEmit
  ```
- **Run full E2E suite (all tiers)**:
  ```bash
  pnpm exec vitest run --config tests/e2e/vitest.config.ts
  ```
- **Run by tier**:
  ```bash
  pnpm exec vitest run --config tests/e2e/vitest.config.ts tests/e2e/tier1
  pnpm exec vitest run --config tests/e2e/vitest.config.ts tests/e2e/tier2
  pnpm exec vitest run --config tests/e2e/vitest.config.ts tests/e2e/tier3
  pnpm exec vitest run --config tests/e2e/vitest.config.ts tests/e2e/tier4
  ```
- **Run the web acceptance suites and documented-startup suite (builds shared + server + web first)**:
  ```bash
  pnpm test:e2e:web
  ```
  The equivalent direct command is:
  ```bash
  pnpm --filter @opendeck/server build
  pnpm --filter @opendeck/web build
  pnpm exec vitest run --config tests/e2e/vitest.config.ts \
    tests/e2e/tier4/web-playable.tier4.test.ts \
    tests/e2e/tier4/web-sandbox.tier4.test.ts \
    tests/e2e/tier4/documented-startup.tier4.test.ts
  ```
  `documented-startup` runs the real `pnpm dev` command and the production start command with repo-root paths, checks both preset decks through the Vite proxy/served SPA, and verifies production refuses placeholder secrets.
- **Run the solo sandbox browser acceptance test alone**:
  ```bash
  pnpm exec vitest run --config tests/e2e/vitest.config.ts tests/e2e/tier4/web-sandbox.tier4.test.ts
  ```
  It signs in through the real UI, starts a sandbox for both seats, spawns Lua cards, reads logs and errors, checks owner/auth/admin refusals, exercises the bot and mulligan, performs an admin pack hot reload, and recovers from a server restart.
- **Run Phase 1 subset (Features #1–#17)**:
  ```bash
  pnpm exec vitest run --config tests/e2e/vitest.config.ts \
    tests/e2e/tier1/core-pack-schemas.tier1.test.ts \
    tests/e2e/tier1/engine-match-lua.tier1.test.ts \
    tests/e2e/tier2/core-pack-schemas.tier2.test.ts \
    tests/e2e/tier2/engine-match-lua.tier2.test.ts \
    tests/e2e/tier3/core-engine.tier3.test.ts \
    tests/e2e/tier4/core-engine.tier4.test.ts
  ```

## Environment Variables

| Variable | Purpose |
|---|---|
| `OPENDECK_E2E_URL` | Target an already-running `@opendeck/server` URL (e.g. `http://127.0.0.1:3001`) instead of spawning a local `apps/server/dist/index.js` child process. |
| `OPENDECK_WEB_URL` | Override the web frontend origin for browser tests (defaults to the server URL). |
| `OPENDECK_LIVE_VPS_URL` | Live deployment URL (e.g. `http://37.140.242.25:3001`) for Phase 4 live VPS smoke verification. |
| `OPENDECK_RUN_DOCKER_E2E` | Set to `"1"` or `"true"` to enable Docker build & `docker compose` E2E tests. |
| `OPENDECK_CHROME_BIN` | Explicit path to Chromium/Chrome binary for headless CDP browser tests. |

## Zero-Mock Integrity & Import Rules

1. **Zero-Mock Integrity**: Tests MUST exercise real `@opendeck/shared`, `@opendeck/engine`, `@opendeck/server`, `@opendeck/web`, `@opendeck/sdk`, real `packs/starter-chaos/`, real `wasmoon` Lua 5.4, real `node:sqlite` WAL databases, and real headless Chromium via CDP. Never stub or fake passes when a phase artifact is unbuilt or unreachable; helpers fail loudly with actionable errors. Only external third-party OpenAI LLM HTTP calls use `helpers/mock-openai.ts`.
2. **Public API Only**: Never import private internal source paths under `packages/*/src/*` or `apps/*/src/*` directly; use `@opendeck/shared`, `@opendeck/engine`, and `helpers/sdk-loader.ts`. Never import `zod` directly in `tests/e2e/` (use schemas exported by `@opendeck/shared`).
3. **Import Extensions**: Always use `.js` extensions on relative imports inside `tests/e2e/` (e.g. `from "../helpers/env.js"`).
4. **Session Cleanup**: Always call `disposeTrackedMatches()` in `afterEach` when creating `MatchSession` instances so `wasmoon` Wasm memory is released deterministically.
