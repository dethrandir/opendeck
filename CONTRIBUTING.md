# Contributing

Thanks for helping. Short version: small pull requests, tests included, docs kept true.

## Setup

```bash
pnpm install
cp .env.example .env
pnpm dev
```

Node 22+ and pnpm 10. Read [AGENTS.md](AGENTS.md) for the architecture and the rules the code follows; it applies to humans too.

## Before you open a pull request

```bash
pnpm typecheck
pnpm test
pnpm build
pnpm pack:validate
```

- Engine and server changes come with a Vitest test. Bug fixes come with a regression test.
- Changes to wire formats start in `packages/shared`.
- Update README or `docs/` when behavior changes.
- Browser changes: run `pnpm test:e2e:web` if you touched the match table, lobby, sandbox or admin screens.

## Content packs

You can contribute cards and packs without code. Follow [docs/MODDING.md](docs/MODDING.md), run `pnpm pack:validate`, and only submit art, audio and text you have the right to release under the repository licence.

## Reporting bugs

Open an issue with the commit, what you did, what you expected and what happened. For security problems use [SECURITY.md](SECURITY.md) instead.

## Licence

By contributing you agree that your contribution is released under the [MIT licence](LICENSE).
