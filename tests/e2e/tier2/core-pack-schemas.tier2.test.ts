import { afterEach, describe, expect, it } from "vitest";
import {
  CardDefinitionSchema,
  DeckDefinitionSchema,
  DeckRulesetSchema,
  EmoteSchema,
  MatchActionInputSchema,
  MatchTelemetrySummarySchema,
  ObservedSideSchema,
  PackManifestSchema,
  RegisterRequestSchema,
  UserStatsAggregateSchema,
  WsClientFrameSchema,
} from "@opendeck/shared";
import {
  EngineError,
  loadPacksFromDir,
  loadStarterRegistry,
  validateDeck,
} from "../helpers/phase1-harness.js";
import {
  type PackFixtureBuilder,
  createTempPacksDir,
} from "../helpers/pack-fixtures.js";

const builders: PackFixtureBuilder[] = [];

function trackBuilder(builder: PackFixtureBuilder): PackFixtureBuilder {
  builders.push(builder);
  return builder;
}

afterEach(() => {
  while (builders.length > 0) {
    builders.pop()?.cleanup();
  }
});

describe("Tier 2 — Boundary & Negative: Core Pack & Schemas (Features #1–#6)", () => {
  describe("Feature #1: Pack & Emote Zod Schemas (Negative & Boundary)", () => {
    it("F1-T2-1: rejects uppercase, spaces, or underscores in pack manifest id", () => {
      for (const badId of ["Starter_Chaos", "starter chaos", "PACK-1", "bad.id"]) {
        const res = PackManifestSchema.safeParse({
          id: badId,
          name: "Bad Pack",
          version: "1.0.0",
          author: "Tester",
        });
        expect(res.success, `id="${badId}" must fail`).toBe(false);
      }
    });

    it("F1-T2-2: rejects empty pack id or missing required author/name/version", () => {
      expect(
        PackManifestSchema.safeParse({ id: "", name: "P", version: "1.0.0", author: "A" }).success,
      ).toBe(false);
      expect(
        PackManifestSchema.safeParse({ id: "ok-id", name: "P", version: "1.0.0" }).success,
      ).toBe(false);
      expect(
        PackManifestSchema.safeParse({ id: "ok-id", version: "1.0.0", author: "A" }).success,
      ).toBe(false);
    });

    it("F1-T2-3: rejects emote with empty image, empty id, or missing name", () => {
      expect(
        EmoteSchema.safeParse({ id: "p:e", name: "E", image: "" }).success,
      ).toBe(false);
      expect(
        EmoteSchema.safeParse({ id: "", name: "E", image: "a.svg" }).success,
      ).toBe(false);
      expect(
        EmoteSchema.safeParse({ id: "p:e", image: "a.svg" }).success,
      ).toBe(false);
    });

    it("F1-T2-4: rejects emote with empty string sfx, tone, or text", () => {
      expect(
        EmoteSchema.safeParse({ id: "p:e", name: "E", image: "a.svg", sfx: "" }).success,
      ).toBe(false);
      expect(
        EmoteSchema.safeParse({ id: "p:e", name: "E", image: "a.svg", tone: "" }).success,
      ).toBe(false);
      expect(
        EmoteSchema.safeParse({ id: "p:e", name: "E", image: "a.svg", text: "" }).success,
      ).toBe(false);
    });

    it("F1-T2-5: rejects non-array emotes field in PackManifestSchema", () => {
      const res = PackManifestSchema.safeParse({
        id: "ok-id",
        name: "Pack",
        version: "1.0.0",
        author: "A",
        emotes: {},
      });
      expect(res.success).toBe(false);
    });
  });

  describe("Feature #2: Card & Ability Zod Schemas (Negative & Boundary)", () => {
    const validAbility = {
      trigger: "none",
      name: "None",
      description: "",
      targeting: "none",
    };

    it("F2-T2-1: rejects card id missing colon or containing invalid characters", () => {
      for (const badId of ["stalin", "pack:BadCard", "pack:bad card", ":missing"]) {
        const res = CardDefinitionSchema.safeParse({
          id: badId,
          name: "Unit",
          type: "unit",
          rarity: "common",
          basePower: 4,
          armor: 0,
          provision: 4,
          row: "melee",
          ability: validAbility,
          assets: { portrait: "a.svg" },
        });
        expect(res.success, `cardId="${badId}" must fail`).toBe(false);
      }
    });

    it("F2-T2-2: rejects unit with negative basePower, negative armor, or negative provision", () => {
      const base = {
        id: "p:u",
        name: "U",
        type: "unit",
        rarity: "common",
        basePower: 4,
        armor: 0,
        provision: 4,
        row: "melee",
        ability: validAbility,
        assets: { portrait: "a.svg" },
      };
      expect(CardDefinitionSchema.safeParse({ ...base, basePower: -1 }).success).toBe(false);
      expect(CardDefinitionSchema.safeParse({ ...base, armor: -1 }).success).toBe(false);
      expect(CardDefinitionSchema.safeParse({ ...base, provision: -1 }).success).toBe(false);
    });

    it("F2-T2-3: rejects unit missing row or with invalid row 'siege'", () => {
      expect(
        CardDefinitionSchema.safeParse({
          id: "p:u",
          name: "U",
          type: "unit",
          rarity: "common",
          basePower: 4,
          provision: 4,
          ability: validAbility,
          assets: { portrait: "a.svg" },
        }).success,
      ).toBe(false);
      expect(
        CardDefinitionSchema.safeParse({
          id: "p:u",
          name: "U",
          type: "unit",
          rarity: "common",
          basePower: 4,
          provision: 4,
          row: "siege",
          ability: validAbility,
          assets: { portrait: "a.svg" },
        }).success,
      ).toBe(false);
    });

    it("F2-T2-4: rejects leader missing provisionBonus or with negative provisionBonus", () => {
      expect(
        CardDefinitionSchema.safeParse({
          id: "p:l",
          name: "L",
          type: "leader",
          rarity: "legendary",
          ability: validAbility,
          assets: { portrait: "a.svg" },
        }).success,
      ).toBe(false);
      expect(
        CardDefinitionSchema.safeParse({
          id: "p:l",
          name: "L",
          type: "leader",
          rarity: "legendary",
          provisionBonus: -1,
          ability: validAbility,
          assets: { portrait: "a.svg" },
        }).success,
      ).toBe(false);
    });

    it("F2-T2-5: rejects unknown card type, unknown ability trigger, and unknown keyword", () => {
      expect(
        CardDefinitionSchema.safeParse({
          id: "p:x",
          name: "X",
          type: "spell",
          rarity: "common",
          provision: 4,
          ability: validAbility,
          assets: { portrait: "a.svg" },
        }).success,
      ).toBe(false);
      expect(
        CardDefinitionSchema.safeParse({
          id: "p:u",
          name: "U",
          type: "unit",
          rarity: "common",
          basePower: 4,
          provision: 4,
          row: "melee",
          ability: { ...validAbility, trigger: "deathwish" },
          assets: { portrait: "a.svg" },
        }).success,
      ).toBe(false);
      expect(
        CardDefinitionSchema.safeParse({
          id: "p:u",
          name: "U",
          type: "unit",
          rarity: "common",
          basePower: 4,
          provision: 4,
          row: "melee",
          keywords: ["poison"],
          ability: validAbility,
          assets: { portrait: "a.svg" },
        }).success,
      ).toBe(false);
    });
  });

  describe("Feature #3: Preset & Custom Deck Schemas (Negative & Boundary)", () => {
    it("F3-T2-1: rejects empty deck name", () => {
      const res = DeckDefinitionSchema.safeParse({
        id: "d1",
        name: "",
        leaderCardId: "starter-chaos:iron-marshal",
        cardIds: ["starter-chaos:red-guard"],
      });
      expect(res.success).toBe(false);
    });

    it("F3-T2-2: rejects deck name exceeding 80 characters (81 chars)", () => {
      const res = DeckDefinitionSchema.safeParse({
        id: "d1",
        name: "A".repeat(81),
        leaderCardId: "starter-chaos:iron-marshal",
        cardIds: ["starter-chaos:red-guard"],
      });
      expect(res.success).toBe(false);
    });

    it("F3-T2-3: rejects deck description exceeding 500 characters (501 chars)", () => {
      const res = DeckDefinitionSchema.safeParse({
        id: "d1",
        name: "Valid",
        description: "D".repeat(501),
        leaderCardId: "starter-chaos:iron-marshal",
        cardIds: ["starter-chaos:red-guard"],
      });
      expect(res.success).toBe(false);
    });

    it("F3-T2-4: rejects cardIds containing empty string", () => {
      const res = DeckDefinitionSchema.safeParse({
        id: "d1",
        name: "Valid",
        leaderCardId: "starter-chaos:iron-marshal",
        cardIds: ["starter-chaos:red-guard", ""],
      });
      expect(res.success).toBe(false);
    });

    it("F3-T2-5: rejects invalid DeckRuleset bounds (minCards 0, maxCards 0, negative baseProvision)", () => {
      expect(DeckRulesetSchema.safeParse({ minCards: 0 }).success).toBe(false);
      expect(DeckRulesetSchema.safeParse({ maxCards: 0 }).success).toBe(false);
      expect(DeckRulesetSchema.safeParse({ baseProvision: -1 }).success).toBe(false);
    });
  });

  describe("Feature #4: Observation, LegalActions, WS/REST & Stats Schemas (Negative & Boundary)", () => {
    it("F4-T2-1: RegisterRequestSchema rejects short/long/invalid usernames and short passwords", () => {
      expect(
        RegisterRequestSchema.safeParse({ username: "ab", displayName: "Ab", password: "password123" }).success,
      ).toBe(false);
      expect(
        RegisterRequestSchema.safeParse({
          username: "a".repeat(33),
          displayName: "Long",
          password: "password123",
        }).success,
      ).toBe(false);
      expect(
        RegisterRequestSchema.safeParse({ username: "bad user!", displayName: "Bad", password: "password123" }).success,
      ).toBe(false);
      expect(
        RegisterRequestSchema.safeParse({ username: "valid_user", displayName: "Ok", password: "short" }).success,
      ).toBe(false);
    });

    it("F4-T2-2: MatchActionInputSchema rejects play_card position -1 or 9 (outside 0..8)", () => {
      expect(
        MatchActionInputSchema.safeParse({ type: "play_card", cardInstanceId: "c1", position: -1 }).success,
      ).toBe(false);
      expect(
        MatchActionInputSchema.safeParse({ type: "play_card", cardInstanceId: "c1", position: 9 }).success,
      ).toBe(false);
      expect(
        MatchActionInputSchema.safeParse({ type: "play_card", cardInstanceId: "c1", position: 8 }).success,
      ).toBe(true);
    });

    it("F4-T2-3: ObservedSideSchema rejects crowns > 2 or negative totalPower", () => {
      const validSide = {
        side: "p1",
        displayName: "Alice",
        crowns: 2,
        passed: false,
        totalPower: 0,
        rowPowers: { melee: 0, ranged: 0 },
        rows: { melee: [], ranged: [] },
        leader: {
          instanceId: "l1",
          cardId: "starter-chaos:iron-marshal",
          name: "Marshal",
          rarity: "legendary",
          tags: [],
          provisionBonus: 15,
          ability: { trigger: "order", name: "Order", description: "", targeting: "ally_unit" },
          charges: 2,
          cooldown: 0,
          available: true,
        },
        handCount: 0,
        deckCount: 0,
        graveyard: [],
        mulligansRemaining: 0,
        mulliganFinished: true,
      };
      expect(ObservedSideSchema.safeParse(validSide).success).toBe(true);
      expect(ObservedSideSchema.safeParse({ ...validSide, crowns: 3 }).success).toBe(false);
      expect(ObservedSideSchema.safeParse({ ...validSide, totalPower: -1 }).success).toBe(false);
    });

    it("F4-T2-4: UserStatsAggregateSchema rejects winRate > 1, winRate < 0, or negative wins", () => {
      const baseStats = {
        userId: "u1",
        matchesPlayed: 1,
        wins: 1,
        losses: 0,
        draws: 0,
        winRate: 1,
        roundsWon: 2,
        roundsLost: 0,
        currentWinStreak: 1,
        bestWinStreak: 1,
        highestRoundPower: 10,
        totalDamageDealt: 0,
        totalBoostGiven: 0,
        totalCardsPlayed: 1,
        totalEmotesSent: 0,
        updatedAt: "2026-01-01T00:00:00.000Z",
      };
      expect(UserStatsAggregateSchema.safeParse({ ...baseStats, winRate: 1.01 }).success).toBe(false);
      expect(UserStatsAggregateSchema.safeParse({ ...baseStats, winRate: -0.01 }).success).toBe(false);
      expect(UserStatsAggregateSchema.safeParse({ ...baseStats, wins: -1 }).success).toBe(false);
    });

    it("F4-T2-5: WsClientFrameSchema rejects unknown frame type and MatchTelemetrySummarySchema validates aborted status", () => {
      expect(WsClientFrameSchema.safeParse({ type: "cheat", amount: 99 }).success).toBe(false);

      const telemetrySample = {
        matchId: "m1",
        mode: "pvp",
        status: "aborted",
        winnerSide: null,
        rounds: [],
        players: {
          p1: {
            side: "p1",
            leaderCardId: "starter-chaos:iron-marshal",
            roundsWon: 0,
            roundsLost: 0,
            highestRoundPower: 0,
            damageDealt: 0,
            boostGiven: 0,
            cardsPlayed: 0,
            emotesSent: 0,
            result: "draw",
            cardStats: [],
          },
          p2: {
            side: "p2",
            leaderCardId: "starter-chaos:archmage-troll",
            roundsWon: 0,
            roundsLost: 0,
            highestRoundPower: 0,
            damageDealt: 0,
            boostGiven: 0,
            cardsPlayed: 0,
            emotesSent: 0,
            result: "draw",
            cardStats: [],
          },
        },
        events: [],
      };
      expect(MatchTelemetrySummarySchema.safeParse(telemetrySample).success).toBe(true);
      expect(
        MatchTelemetrySummarySchema.safeParse({ ...telemetrySample, status: "crashed" }).success,
      ).toBe(false);
    });
  });

  describe("Feature #5: Pack Loader & Validator (Negative & Boundary)", () => {
    it("F5-T2-1: missing pack.json rejects in strict mode and records error in non-strict mode", async () => {
      const builder = trackBuilder(createTempPacksDir({ includeStarterChaos: true }));
      builder.addInvalidPack("broken-no-manifest", "missing_pack_json");

      await expect(loadPacksFromDir(builder.dir, { strict: true })).rejects.toMatchObject({
        code: "PACK_MANIFEST_MISSING",
      });

      const nonStrict = await loadPacksFromDir(builder.dir, { strict: false });
      expect(nonStrict.packs.has("starter-chaos")).toBe(true);
      expect(nonStrict.errors.some((e) => e.packId.includes("broken-no-manifest"))).toBe(true);
    });

    it("F5-T2-2: path traversal in portrait or script is rejected with PACK_PATH_ESCAPE", async () => {
      const builder = trackBuilder(createTempPacksDir());
      builder.addInvalidPack("escape-portrait", "path_traversal");
      await expect(loadPacksFromDir(builder.dir, { strict: true })).rejects.toMatchObject({
        code: "PACK_PATH_ESCAPE",
      });

      const builder2 = trackBuilder(createTempPacksDir());
      builder2.addPack({
        id: "escape-script",
        cards: [
          {
            def: {
              id: "escape-script:u",
              name: "U",
              type: "unit",
              rarity: "common",
              basePower: 3,
              armor: 0,
              provision: 4,
              row: "melee",
              ability: { trigger: "none", name: "N", description: "", targeting: "none" },
              assets: { portrait: "assets/images/u.svg" },
              script: "../evil.lua",
            },
          },
        ],
      });
      await expect(loadPacksFromDir(builder2.dir, { strict: true })).rejects.toMatchObject({
        code: "PACK_PATH_ESCAPE",
      });
    });

    it("F5-T2-3: missing referenced Lua script or missing portrait SVG fails with PACK_ASSET_MISSING", async () => {
      const builder = trackBuilder(createTempPacksDir());
      builder.addInvalidPack("missing-script-pack", "missing_script");
      await expect(loadPacksFromDir(builder.dir, { strict: true })).rejects.toMatchObject({
        code: "PACK_ASSET_MISSING",
      });

      const builder2 = trackBuilder(createTempPacksDir());
      builder2.addPack({
        id: "missing-img-pack",
        cards: [
          {
            def: {
              id: "missing-img-pack:u",
              name: "U",
              type: "unit",
              rarity: "common",
              basePower: 3,
              armor: 0,
              provision: 4,
              row: "melee",
              ability: { trigger: "none", name: "N", description: "", targeting: "none" },
              assets: { portrait: "assets/images/missing.svg" },
            },
          },
        ],
      });
      builder2.removeFile("missing-img-pack/assets/images/missing.svg");
      await expect(loadPacksFromDir(builder2.dir, { strict: true })).rejects.toMatchObject({
        code: "PACK_ASSET_MISSING",
      });
    });

    it("F5-T2-4: duplicate card ID across two packs throws DUPLICATE_CARD_ID and invalid JSON is caught", async () => {
      const builder = trackBuilder(createTempPacksDir());
      const dupCard = {
        id: "shared-id:twin",
        name: "Twin",
        type: "unit",
        rarity: "common",
        basePower: 4,
        armor: 0,
        provision: 4,
        row: "melee",
        ability: { trigger: "none", name: "N", description: "", targeting: "none" },
        assets: { portrait: "assets/images/twin.svg" },
      };
      builder.addPack({ id: "pack-one", cards: [{ def: dupCard }] });
      builder.addPack({ id: "pack-two", cards: [{ def: dupCard }] });
      await expect(loadPacksFromDir(builder.dir, { strict: true })).rejects.toMatchObject({
        code: "DUPLICATE_CARD_ID",
      });

      const badJsonBuilder = trackBuilder(createTempPacksDir({ includeStarterChaos: true }));
      badJsonBuilder.addInvalidPack("corrupt-pack", "bad_json");
      const res = await loadPacksFromDir(badJsonBuilder.dir, { strict: false });
      expect(res.packs.has("starter-chaos")).toBe(true);
      expect(res.errors.some((e) => e.packId.includes("corrupt-pack"))).toBe(true);
    });

    it("F5-T2-5: non-existent packsDir throws PACKS_DIR_MISSING in strict mode and records _root error in non-strict mode", async () => {
      const missingDir = "/tmp/non-existent-opendeck-packs-dir-999999";
      await expect(loadPacksFromDir(missingDir, { strict: true })).rejects.toBeInstanceOf(EngineError);
      await expect(loadPacksFromDir(missingDir, { strict: true })).rejects.toMatchObject({
        code: "PACKS_DIR_MISSING",
      });

      const nonStrict = await loadPacksFromDir(missingDir, { strict: false });
      expect(nonStrict.packs.size).toBe(0);
      expect(nonStrict.errors).toHaveLength(1);
    });
  });

  describe("Feature #6: Deck Validator (Negative & Boundary)", () => {
    it("F6-T2-1: rejects UNKNOWN_LEADER, INVALID_LEADER_TYPE, and LEADER_IN_DECK", async () => {
      const registry = await loadStarterRegistry(true);
      const validCards = Array(15).fill("starter-chaos:red-guard");

      const unknownLeader = validateDeck(
        { leaderCardId: "starter-chaos:nope", cardIds: validCards },
        registry,
      );
      expect(unknownLeader.valid).toBe(false);
      expect(unknownLeader.errors.some((e) => e.code === "UNKNOWN_LEADER")).toBe(true);

      const nonLeader = validateDeck(
        { leaderCardId: "starter-chaos:stalin", cardIds: validCards },
        registry,
      );
      expect(nonLeader.valid).toBe(false);
      expect(nonLeader.errors.some((e) => e.code === "INVALID_LEADER_TYPE")).toBe(true);

      const leaderInCards = validateDeck(
        {
          leaderCardId: "starter-chaos:iron-marshal",
          cardIds: ["starter-chaos:iron-marshal", ...validCards.slice(0, 14)],
        },
        registry,
      );
      expect(leaderInCards.valid).toBe(false);
      expect(leaderInCards.errors.some((e) => e.code === "LEADER_IN_DECK")).toBe(true);
    });

    it("F6-T2-2: rejects 14 cards (MIN_CARDS) and exceeding maxCards (MAX_CARDS)", async () => {
      const registry = await loadStarterRegistry(true);
      const baseDeck = registry.decks.get("starter-chaos:deck-historical")!;

      const tooSmall = validateDeck(
        { leaderCardId: baseDeck.leaderCardId, cardIds: baseDeck.cardIds.slice(0, 14) },
        registry,
      );
      expect(tooSmall.valid).toBe(false);
      expect(tooSmall.errors.some((e) => e.code === "MIN_CARDS")).toBe(true);

      const tooBig = validateDeck(
        { leaderCardId: baseDeck.leaderCardId, cardIds: baseDeck.cardIds },
        registry,
        { minCards: 10, maxCards: 14 },
      );
      expect(tooBig.valid).toBe(false);
      expect(tooBig.errors.some((e) => e.code === "MAX_CARDS")).toBe(true);
    });

    it("F6-T2-3: rejects deck with totalProvision 166 when budget is 165 (PROVISION_EXCEEDED)", async () => {
      const builder = trackBuilder(createTempPacksDir());
      builder.addPack({
        id: "prov-pack",
        cards: [
          {
            def: {
              id: "prov-pack:leader",
              name: "Leader",
              type: "leader",
              rarity: "legendary",
              provisionBonus: 15,
              ability: { trigger: "none", name: "N", description: "", targeting: "none" },
              assets: { portrait: "assets/images/l.svg" },
            },
          },
          ...Array.from({ length: 15 }, (_, idx) => ({
            def: {
              id: `prov-pack:u-${idx}`,
              name: `U${idx}`,
              type: "unit",
              rarity: "common",
              basePower: 4,
              armor: 0,
              provision: idx === 0 ? 12 : 11,
              row: "melee",
              assets: { portrait: `assets/images/u-${idx}.svg` },
            },
          })),
        ],
      });
      const registry = await loadPacksFromDir(builder.dir, { strict: true });
      const res = validateDeck(
        {
          leaderCardId: "prov-pack:leader",
          cardIds: Array.from({ length: 15 }, (_, idx) => `prov-pack:u-${idx}`),
        },
        registry,
      );
      expect(res.valid).toBe(false);
      expect(res.totalProvision).toBe(166);
      expect(res.provisionBudget).toBe(165);
      expect(res.errors.some((e) => e.code === "PROVISION_EXCEEDED")).toBe(true);
    });

    it("F6-T2-3b: rejects a deck over the skilled-unit cap with SKILL_LIMIT_EXCEEDED", async () => {
      const registry = await loadStarterRegistry(true);
      const res = validateDeck(
        {
          leaderCardId: "starter-chaos:iron-marshal",
          cardIds: [
            "starter-chaos:stalin",
            "starter-chaos:napoleon",
            "starter-chaos:julius-caesar",
            "starter-chaos:gigachad",
            "starter-chaos:gandalf",
            "starter-chaos:harry-potter",
            "starter-chaos:shrek",
            "starter-chaos:red-guard",
            "starter-chaos:red-guard",
            "starter-chaos:shield-knight",
            "starter-chaos:shield-knight",
            "starter-chaos:trench-sniper",
            "starter-chaos:trench-sniper",
            "starter-chaos:keyboard-warrior",
            "starter-chaos:keyboard-warrior",
          ],
        },
        registry,
      );
      expect(res.valid).toBe(false);
      expect(res.skilledUnits).toBe(7);
      expect(res.skilledLimit).toBe(6);
      expect(
        res.errors.some((e) => e.code === "SKILL_LIMIT_EXCEEDED"),
      ).toBe(true);
    });

    it("F6-T2-4: enforces rarity copy limits (max 1 legendary/epic, max 2 rare/common)", async () => {
      const registry = await loadStarterRegistry(true);
      const base = registry.decks.get("starter-chaos:deck-historical")!.cardIds;

      const twoLegendaries = validateDeck(
        {
          leaderCardId: "starter-chaos:iron-marshal",
          cardIds: ["starter-chaos:stalin", "starter-chaos:stalin", ...base.slice(2)],
        },
        registry,
      );
      expect(twoLegendaries.errors.some((e) => e.code === "COPY_LIMIT_EXCEEDED" && e.cardId === "starter-chaos:stalin")).toBe(true);

      const twoEpics = validateDeck(
        {
          leaderCardId: "starter-chaos:iron-marshal",
          cardIds: ["starter-chaos:gigachad", "starter-chaos:gigachad", ...base.slice(2)],
        },
        registry,
      );
      expect(twoEpics.errors.some((e) => e.code === "COPY_LIMIT_EXCEEDED" && e.cardId === "starter-chaos:gigachad")).toBe(true);

      const threeCommons = validateDeck(
        {
          leaderCardId: "starter-chaos:iron-marshal",
          cardIds: [
            "starter-chaos:red-guard",
            "starter-chaos:red-guard",
            "starter-chaos:red-guard",
            ...base.slice(3),
          ],
        },
        registry,
      );
      expect(threeCommons.errors.some((e) => e.code === "COPY_LIMIT_EXCEEDED" && e.cardId === "starter-chaos:red-guard")).toBe(true);
    });

    it("F6-T2-5: unlockAllCards: false with insufficient Map quantities returns CARD_NOT_OWNED", async () => {
      const registry = await loadStarterRegistry(true);
      const deck = registry.decks.get("starter-chaos:deck-historical")!;
      const owned = new Map<string, number>();
      owned.set(deck.leaderCardId, 1);
      for (const id of deck.cardIds) {
        // Give only 1 copy even where deck uses 2x
        owned.set(id, 1);
      }

      const res = validateDeck(deck, registry, {
        unlockAllCards: false,
        ownedCardIds: owned,
      });
      expect(res.valid).toBe(false);
      expect(res.errors.some((e) => e.code === "CARD_NOT_OWNED")).toBe(true);
    });

    it("F6-T2-6: unlockAllCards: false with Set treats ownership as max 1 copy, and rejects UNKNOWN_CARD", async () => {
      const registry = await loadStarterRegistry(true);
      const deck = registry.decks.get("starter-chaos:deck-historical")!;
      const ownedSet = new Set([deck.leaderCardId, ...deck.cardIds]);

      const resSet = validateDeck(deck, registry, {
        unlockAllCards: false,
        ownedCardIds: ownedSet,
      });
      expect(resSet.valid).toBe(false);
      expect(resSet.errors.some((e) => e.code === "CARD_NOT_OWNED" && e.cardId === "starter-chaos:red-guard")).toBe(true);

      const resUnknown = validateDeck(
        {
          leaderCardId: deck.leaderCardId,
          cardIds: ["starter-chaos:nonexistent", ...deck.cardIds.slice(1)],
        },
        registry,
      );
      expect(resUnknown.valid).toBe(false);
      expect(resUnknown.errors.some((e) => e.code === "UNKNOWN_CARD")).toBe(true);
    });
  });
});
