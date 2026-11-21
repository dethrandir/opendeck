# OpenDeck

Private, moddable **Modern Gwent-inspired** 1v1 strategy card game with **JSON + Lua 5.4** content packs, Clash Royale-style emotes, rich player stats, and a first-class **Bot / LLM API**.

## Key Features
- **Modern Gwent Core:** 2 rows (`melee` / `ranged`), Best-of-3 rounds, Pass/Mulligan, single-ability card design + Leader cards, tag synergies, layered power/aura calculation.
- **Moddable Content Packs (`/packs`):** Define cards, quotes, portraits, audio voice lines, preset decks, emotes, and sandboxed Lua 5.4 ability scripts without editing game code.
- **Bot & LLM Friendly API:** Server-authoritative REST + standard WebSocket with fog-of-war `MatchObservation` and enumerated `legalActions`.
- **Private Self-Hosted Access:** Invite-code / admin-approval auth, protected pack assets, `noindex` headers.
- **Stats & Meta-Game Ready:** Full user stats panel from Day 1, plus schema hooks ready for future crate opening, currencies, and cosmetics.

## Documentation
- [Game Design Document](docs/GAME_DESIGN.md)
- [Content Pack & Lua 5.4 Spec](docs/CONTENT_PACK_SPEC.md)
- [Architecture, Security & Bot API](docs/ARCHITECTURE_AND_API.md)
- [TDD Roadmap](docs/ROADMAP.md)

## Quick Start
```bash
pnpm install
cp .env.example .env
pnpm test
pnpm dev
```
