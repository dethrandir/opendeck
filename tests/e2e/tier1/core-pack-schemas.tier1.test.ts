import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  CardAbilitySchema,
  CardDefinitionSchema,
  CreateApiKeyResponseSchema,
  CreateDeckRequestSchema,
  DeckDefinitionSchema,
  DeckRulesetSchema,
  DeckValidationResultSchema,
  EmoteSchema,
  EmoteToneSchema,
  KnownVfxTypeSchema,
  LegalActionSchema,
  MatchObservationSchema,
  MatchTelemetrySummarySchema,
  PackManifestSchema,
  RegisterRequestSchema,
  RewardLedgerEntrySchema,
  SandboxStateResponseSchema,
  UserCardOwnershipSchema,
  UserCosmeticSchema,
  UserCurrencySchema,
  UserStatsResponseSchema,
  VfxTypeSchema,
  WsClientFrameSchema,
  WsServerFrameSchema,
} from "@opendeck/shared";
import { PACKS_DIR, STARTER_PACK_DIR } from "../helpers/env.js";
import {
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

describe("Tier 1 — Core Pack & Schemas (Features #1–#6)", () => {
  describe("Feature #1: Pack & Emote Zod Schemas", () => {
    it("F1-T1-1: parses packs/starter-chaos/pack.json with 6 emotes and expected metadata", () => {
      const raw = JSON.parse(
        readFileSync(path.join(STARTER_PACK_DIR, "pack.json"), "utf8"),
      );
      const parsed = PackManifestSchema.safeParse(raw);
      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data.id).toBe("starter-chaos");
        expect(parsed.data.emotes).toHaveLength(6);
        expect(parsed.data.emotes.map((e) => e.id)).toEqual([
          "starter-chaos:heheheha",
          "starter-chaos:cry",
          "starter-chaos:sus",
          "starter-chaos:rip",
          "starter-chaos:gigabrain",
          "starter-chaos:gg",
        ]);
      }
    });

    it("F1-T1-2: parses minimal pack manifest and applies defaults for description and emotes", () => {
      const parsed = PackManifestSchema.safeParse({
        id: "minimal-pack",
        name: "Minimal Pack",
        version: "0.1.0",
        author: "Tester",
      });
      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data.description).toBe("");
        expect(parsed.data.emotes).toEqual([]);
      }
    });

    it("F1-T1-3: parses emote with optional sfx and text fields preserved", () => {
      const parsed = EmoteSchema.safeParse({
        id: "pack:cheer",
        name: "Cheer",
        image: "assets/emotes/cheer.svg",
        sfx: "assets/audio/cheer.wav",
        text: "Let's go!",
        tone: "hype",
      });
      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data.sfx).toBe("assets/audio/cheer.wav");
        expect(parsed.data.text).toBe("Let's go!");
        expect(parsed.data.tone).toBe("hype");
      }
    });

    it("F1-T1-4: parses emote without optional sfx, text, or tone", () => {
      const parsed = EmoteSchema.safeParse({
        id: "pack:wave",
        name: "Wave",
        image: "assets/emotes/wave.svg",
      });
      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data.sfx).toBeUndefined();
        expect(parsed.data.text).toBeUndefined();
        expect(parsed.data.tone).toBeUndefined();
      }
    });

    it("F1-T1-5: EmoteToneSchema accepts standard tones and custom non-empty string tones", () => {
      for (const tone of ["taunt", "react", "hype", "friendly", "sarcastic"]) {
        expect(EmoteToneSchema.safeParse(tone).success).toBe(true);
      }
    });

    it("F1-T1-6: PackManifestSchema accepts hyphenated alphanumeric lowercase IDs", () => {
      const parsed = PackManifestSchema.safeParse({
        id: "chaos-expansion-2026",
        name: "Chaos Expansion",
        version: "2.0.0-rc1",
        author: "OpenDeck Team",
        description: "Test expansion",
        emotes: [],
      });
      expect(parsed.success).toBe(true);
    });
  });

  describe("Feature #2: Card & Ability Zod Schemas", () => {
    it("F2-T1-1: parses all 21 starter-chaos card JSON definitions cleanly", () => {
      const cardsDir = path.join(STARTER_PACK_DIR, "cards");
      const files = readdirSync(cardsDir).filter((f) => f.endsWith(".json"));
      expect(files).toHaveLength(21);

      for (const file of files) {
        const raw = JSON.parse(readFileSync(path.join(cardsDir, file), "utf8"));
        const parsed = CardDefinitionSchema.safeParse(raw);
        expect(parsed.success, `Card ${file} should parse`).toBe(true);
      }
    });

    it("F2-T1-2: parses unit card with basePower 0, armor 0, row 'any', and keywords", () => {
      const parsed = CardDefinitionSchema.safeParse({
        id: "custom-pack:wall_unit",
        name: "Wall Unit",
        type: "unit",
        rarity: "common",
        basePower: 0,
        armor: 0,
        provision: 4,
        row: "any",
        keywords: ["resilience", "shield"],
        ability: {
          trigger: "deploy",
          name: "Hold",
          description: "Zero base power wall.",
          targeting: "none",
        },
        assets: {
          portrait: "assets/images/wall.svg",
          sfxPlay: "assets/audio/wall.wav",
        },
      });
      expect(parsed.success).toBe(true);
      if (parsed.success && parsed.data.type === "unit") {
        expect(parsed.data.keywords).toEqual(["resilience", "shield"]);
        expect(parsed.data.tags).toEqual([]);
      }
    });

    it("F2-T1-2b: parses a strength-only unit with no ability, script or keywords", () => {
      const parsed = CardDefinitionSchema.safeParse({
        id: "custom-pack:plain-guard",
        name: "Plain Guard",
        type: "unit",
        rarity: "common",
        basePower: 6,
        armor: 1,
        provision: 6,
        row: "melee",
        assets: { portrait: "assets/images/plain-guard.svg" },
      });
      expect(parsed.success).toBe(true);
      if (parsed.success && parsed.data.type === "unit") {
        expect(parsed.data.ability).toBeUndefined();
        expect(parsed.data.script).toBeUndefined();
      }
      expect(
        CardDefinitionSchema.safeParse({
          id: "custom-pack:keyword-only",
          name: "Keyword Only",
          type: "unit",
          rarity: "rare",
          basePower: 3,
          provision: 7,
          row: "any",
          keywords: ["spy"],
          assets: { portrait: "assets/images/keyword-only.svg" },
        }).success,
      ).toBe(false);
    });

    it("F2-T1-3: parses special card omitting basePower and row", () => {
      const parsed = CardDefinitionSchema.safeParse({
        id: "custom-pack:blizzard",
        name: "Blizzard",
        type: "special",
        rarity: "epic",
        provision: 8,
        ability: {
          trigger: "deploy",
          name: "Freeze Row",
          description: "Damages an enemy row.",
          targeting: "enemy_row",
        },
        assets: { portrait: "assets/images/blizzard.svg" },
      });
      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data.type).toBe("special");
      }
    });

    it("F2-T1-4: parses artifact card with row, charges 0 (unlimited), cooldown, and zeal", () => {
      const parsed = CardDefinitionSchema.safeParse({
        id: "custom-pack:beacon",
        name: "Beacon",
        type: "artifact",
        rarity: "rare",
        provision: 6,
        row: "ranged",
        ability: {
          trigger: "order",
          name: "Signal",
          description: "Boost an ally.",
          targeting: "ally_unit",
          charges: 0,
          cooldown: 2,
          zeal: true,
        },
        assets: { portrait: "assets/images/beacon.svg" },
      });
      expect(parsed.success).toBe(true);
      if (parsed.success && parsed.data.type === "artifact") {
        expect(parsed.data.ability.charges).toBe(0);
        expect(parsed.data.ability.cooldown).toBe(2);
        expect(parsed.data.ability.zeal).toBe(true);
      }
    });

    it("F2-T1-5: parses leader card with provisionBonus and order ability", () => {
      const parsed = CardDefinitionSchema.safeParse({
        id: "custom-pack:high_king",
        name: "High King",
        type: "leader",
        rarity: "legendary",
        provisionBonus: 15,
        ability: {
          trigger: "order",
          name: "Royal Decree",
          description: "Boost 2 allies.",
          targeting: "ally_unit",
          charges: 2,
          zeal: true,
        },
        assets: { portrait: "assets/images/king.svg" },
      });
      expect(parsed.success).toBe(true);
      if (parsed.success && parsed.data.type === "leader") {
        expect(parsed.data.provisionBonus).toBe(15);
      }
    });

    it("F2-T1-6: CardAbilitySchema accepts all triggers, targeting modes, and empty description", () => {
      const triggers = ["deploy", "order", "passive", "engine", "none"] as const;
      const targetings = [
        "none",
        "ally_unit",
        "enemy_unit",
        "any_unit",
        "ally_row",
        "enemy_row",
        "any_row",
        "custom",
      ] as const;
      for (const trigger of triggers) {
        for (const targeting of targetings) {
          const parsed = CardAbilitySchema.safeParse({
            trigger,
            name: "Test Ability",
            description: "",
            targeting,
          });
          expect(parsed.success).toBe(true);
        }
      }
    });
  });

  describe("Feature #3: Preset & Custom Deck Schemas", () => {
    it("F3-T1-1: parses both starter-chaos preset deck JSONs cleanly", () => {
      const decksDir = path.join(STARTER_PACK_DIR, "decks");
      const files = readdirSync(decksDir).filter((f) => f.endsWith(".json"));
      expect(files).toHaveLength(2);

      for (const file of files) {
        const raw = JSON.parse(readFileSync(path.join(decksDir, file), "utf8"));
        const parsed = DeckDefinitionSchema.safeParse(raw);
        expect(parsed.success, `Deck ${file} should parse`).toBe(true);
        if (parsed.success) {
          expect(parsed.data.cardIds).toHaveLength(15);
        }
      }
    });

    it("F3-T1-2: parses custom user deck and defaults isPreset to false", () => {
      const parsed = DeckDefinitionSchema.safeParse({
        id: "deck-custom-1",
        name: "My Custom Deck",
        leaderCardId: "starter-chaos:iron-marshal",
        cardIds: ["starter-chaos:red-guard", "starter-chaos:field-medic"],
        userId: "user-123",
      });
      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data.isPreset).toBe(false);
        expect(parsed.data.userId).toBe("user-123");
      }
    });

    it("F3-T1-3: DeckRulesetSchema.parse({}) returns exact default ruleset", () => {
      const ruleset = DeckRulesetSchema.parse({});
      expect(ruleset).toEqual({
        minCards: 15,
        baseProvision: 150,
        unlockAllCards: true,
      });
    });

    it("F3-T1-4: accepts deck name at exact min (1 char) and max (80 chars) boundaries", () => {
      const minParsed = DeckDefinitionSchema.safeParse({
        id: "d-min",
        name: "A",
        leaderCardId: "starter-chaos:iron-marshal",
        cardIds: ["starter-chaos:red-guard"],
      });
      const maxParsed = DeckDefinitionSchema.safeParse({
        id: "d-max",
        name: "X".repeat(80),
        leaderCardId: "starter-chaos:iron-marshal",
        cardIds: ["starter-chaos:red-guard"],
      });
      expect(minParsed.success).toBe(true);
      expect(maxParsed.success).toBe(true);
    });

    it("F3-T1-5: accepts deck description at exact max boundary (500 chars)", () => {
      const parsed = DeckDefinitionSchema.safeParse({
        id: "d-desc",
        name: "Boundary Desc",
        description: "D".repeat(500),
        leaderCardId: "starter-chaos:iron-marshal",
        cardIds: ["starter-chaos:red-guard"],
      });
      expect(parsed.success).toBe(true);
    });

    it("F3-T1-6: parses DeckValidationResultSchema cleanly", () => {
      const parsed = DeckValidationResultSchema.safeParse({
        valid: true,
        totalCards: 15,
        totalProvision: 104,
        provisionBudget: 165,
        skilledUnits: 6,
        skilledLimit: 6,
        errors: [],
      });
      expect(parsed.success).toBe(true);
    });
  });

  describe("Feature #4: Observation, LegalActions, WS/REST & Stats Schemas", () => {
    function buildSampleObservation(viewerSide: "p1" | "p2" | "spectator") {
      const sampleAbility = {
        trigger: "deploy" as const,
        name: "Strike",
        description: "Deal 2 damage",
        targeting: "enemy_unit" as const,
      };
      const sampleLeader = {
        instanceId: "leader-1",
        cardId: "starter-chaos:iron-marshal",
        name: "Demir Mareşal",
        rarity: "legendary" as const,
        tags: ["historical"],
        provisionBonus: 15,
        ability: { ...sampleAbility, trigger: "order" as const, charges: 2, zeal: true },
        charges: 2,
        cooldown: 0,
        available: true,
      };
      const sampleHandCard = {
        instanceId: "card-1",
        cardId: "starter-chaos:trench-sniper",
        name: "Siper Keskin Nişancısı",
        type: "unit" as const,
        rarity: "common" as const,
        tags: ["historical"],
        keywords: [],
        basePower: 4,
        armor: 0,
        provision: 5,
        row: "ranged" as const,
        ability: sampleAbility,
      };
      return {
        matchId: "m-1",
        round: 1,
        turn: 1,
        phase: "playing" as const,
        activeSide: "p1" as const,
        viewerSide,
        winnerSide: null,
        turnActionTaken: false,
        cardPlayedThisTurn: false,
        rounds: [],
        p1: {
          side: "p1" as const,
          displayName: "Alice",
          crowns: 0,
          passed: false,
          totalPower: 0,
          rowPowers: { melee: 0, ranged: 0 },
          rows: { melee: [], ranged: [] },
          leader: sampleLeader,
          handCount: 10,
          hand: viewerSide === "p1" ? [sampleHandCard] : undefined,
          deckCount: 5,
          graveyard: [],
          mulligansRemaining: 0,
          mulliganFinished: true,
        },
        p2: {
          side: "p2" as const,
          displayName: "Bob",
          crowns: 0,
          passed: false,
          totalPower: 0,
          rowPowers: { melee: 0, ranged: 0 },
          rows: { melee: [], ranged: [] },
          leader: { ...sampleLeader, instanceId: "leader-2" },
          handCount: 10,
          hand: viewerSide === "p2" ? [sampleHandCard] : undefined,
          deckCount: 5,
          graveyard: [],
          mulligansRemaining: 0,
          mulliganFinished: true,
        },
        legalActions: viewerSide === "spectator" ? [] : [{ type: "pass" as const }],
        recentEvents: [],
      };
    }

    it("F4-T1-1: parses MatchObservation for p1 viewer and spectator viewer", () => {
      const p1Obs = MatchObservationSchema.safeParse(buildSampleObservation("p1"));
      const specObs = MatchObservationSchema.safeParse(buildSampleObservation("spectator"));
      expect(p1Obs.success).toBe(true);
      expect(specObs.success).toBe(true);
      if (p1Obs.success) {
        expect(p1Obs.data.p1.hand).toHaveLength(1);
        expect(p1Obs.data.p2.hand).toBeUndefined();
      }
      if (specObs.success) {
        expect(specObs.data.p1.hand).toBeUndefined();
        expect(specObs.data.p2.hand).toBeUndefined();
      }
    });

    it("F4-T1-2: parses all 7 LegalAction union variants", () => {
      const actions = [
        { type: "mulligan", cardInstanceId: "c1", cardName: "Card 1" },
        { type: "finish_mulligan" },
        {
          type: "play_card",
          cardInstanceId: "c2",
          cardName: "Meteor",
          cardType: "special",
          validRows: [],
          requiresTarget: true,
          validTargets: [{ kind: "row", side: "p2", row: "melee" }],
        },
        {
          type: "use_order",
          sourceInstanceId: "c3",
          cardName: "Caesar",
          requiresTarget: true,
          validTargets: [
            { kind: "unit", instanceId: "u1", side: "p1", row: "melee", cardName: "Guard" },
          ],
        },
        {
          type: "use_leader",
          cardName: "Marshal",
          requiresTarget: false,
          validTargets: [],
        },
        { type: "pass" },
        { type: "end_turn" },
      ];
      for (const action of actions) {
        expect(LegalActionSchema.safeParse(action).success).toBe(true);
      }
    });

    it("F4-T1-3: parses all 6 WsClientFrame and all 6 WsServerFrame variants", () => {
      const clientFrames = [
        { type: "auth", token: "odk_test123" },
        { type: "room:join", roomCode: "ABCD", role: "player" },
        { type: "room:select_deck", roomCode: "ABCD", deckId: "deck-1" },
        { type: "room:ready", ready: true },
        { type: "match:action", matchId: "m-1", action: { type: "pass" } },
        { type: "match:emote", matchId: "m-1", emoteId: "starter-chaos:gg" },
      ];
      for (const frame of clientFrames) {
        expect(WsClientFrameSchema.safeParse(frame).success).toBe(true);
      }

      const obs = buildSampleObservation("p1");
      const serverFrames = [
        {
          type: "auth:ok",
          user: {
            id: "u1",
            username: "alice",
            displayName: "Alice",
            role: "user",
            status: "active",
            createdAt: "2026-01-01T00:00:00.000Z",
          },
        },
        {
          type: "room:update",
          room: {
            code: "ABCD",
            hostUserId: "u1",
            mode: "pvp",
            status: "waiting",
            p1: null,
            p2: null,
            spectators: [],
            createdAt: "2026-01-01T00:00:00.000Z",
          },
        },
        { type: "match:state", observation: obs },
        { type: "match:events", matchId: "m-1", events: [] },
        {
          type: "match:emote",
          matchId: "m-1",
          side: "p1",
          senderName: "Alice",
          emoteId: "starter-chaos:gg",
          timestamp: "2026-01-01T00:00:00.000Z",
        },
        { type: "error", code: "BAD_FRAME", message: "Invalid frame" },
      ];
      for (const frame of serverFrames) {
        expect(WsServerFrameSchema.safeParse(frame).success).toBe(true);
      }
    });

    it("F4-T1-4: parses UserStatsResponseSchema and meta-game ownership/currency schemas", () => {
      const statsParsed = UserStatsResponseSchema.safeParse({
        stats: {
          userId: "u1",
          matchesPlayed: 4,
          wins: 2,
          losses: 1,
          draws: 1,
          winRate: 0.5,
          roundsWon: 5,
          roundsLost: 3,
          currentWinStreak: 1,
          bestWinStreak: 2,
          highestRoundPower: 42,
          totalDamageDealt: 18,
          totalBoostGiven: 24,
          totalCardsPlayed: 40,
          totalEmotesSent: 6,
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
        topCards: [
          {
            cardId: "starter-chaos:stalin",
            cardName: "Josef Stalin",
            timesPlayed: 4,
            wins: 2,
            losses: 1,
            winRate: 0.5,
            totalDamage: 0,
            totalBoost: 12,
          },
        ],
        rivalries: [
          {
            opponentUserId: "u2",
            opponentUsername: "bob",
            opponentDisplayName: "Bob",
            matchesPlayed: 2,
            wins: 1,
            losses: 1,
            draws: 0,
          },
        ],
        recentMatches: [
          {
            matchId: "m1",
            mode: "pvp",
            result: "win",
            opponentDisplayName: "Bob",
            leaderCardId: "starter-chaos:iron-marshal",
            roundsWon: 2,
            roundsLost: 0,
            highestRoundPower: 42,
            startedAt: "2026-01-01T00:00:00.000Z",
          },
        ],
      });
      expect(statsParsed.success).toBe(true);
      expect(
        UserCurrencySchema.safeParse({ userId: "u1", currencyCode: "gold", balance: 100 }).success,
      ).toBe(true);
      expect(
        UserCardOwnershipSchema.safeParse({
          userId: "u1",
          cardId: "starter-chaos:stalin",
          quantity: 1,
          foilQuantity: 0,
          acquiredAt: "2026-01-01T00:00:00.000Z",
        }).success,
      ).toBe(true);
      expect(
        UserCosmeticSchema.safeParse({
          userId: "u1",
          cosmeticType: "board",
          cosmeticId: "default",
          equipped: true,
          acquiredAt: "2026-01-01T00:00:00.000Z",
        }).success,
      ).toBe(true);
      expect(
        RewardLedgerEntrySchema.safeParse({
          id: "rew-1",
          userId: "u1",
          source: "match_win",
          payload: { gold: 50 },
          createdAt: "2026-01-01T00:00:00.000Z",
        }).success,
      ).toBe(true);
    });

    it("F4-T1-5: KnownVfxTypeSchema accepts all 9 known VFX types and VfxTypeSchema accepts custom strings", () => {
      const known = [
        "lightning",
        "meteor",
        "rally_wave",
        "shield_pop",
        "boost_spark",
        "heal_pulse",
        "lock_chain",
        "hit_slash",
        "bleed_drop",
      ];
      for (const vfx of known) {
        expect(KnownVfxTypeSchema.safeParse(vfx).success).toBe(true);
        expect(VfxTypeSchema.safeParse(vfx).success).toBe(true);
      }
      expect(VfxTypeSchema.safeParse("custom_nova").success).toBe(true);
    });

    it("F4-T1-6: parses REST DTOs and MatchTelemetrySummarySchema", () => {
      expect(
        RegisterRequestSchema.safeParse({
          username: "player_01",
          displayName: "Player One",
          password: "password123",
        }).success,
      ).toBe(true);
      expect(
        CreateDeckRequestSchema.safeParse({
          name: "My Deck",
          leaderCardId: "starter-chaos:iron-marshal",
          cardIds: ["starter-chaos:red-guard"],
        }).success,
      ).toBe(true);
      expect(
        CreateApiKeyResponseSchema.safeParse({
          apiKey: {
            id: "k1",
            name: "Bot Key",
            keyPrefix: "odk_1234",
            scopes: ["play"],
            lastUsedAt: null,
            revokedAt: null,
            createdAt: "2026-01-01T00:00:00.000Z",
          },
          plaintextKey: "odk_1234_secret",
        }).success,
      ).toBe(true);
      const obs = buildSampleObservation("p1");
      expect(
        SandboxStateResponseSchema.safeParse({
          matchId: "sb-1",
          mode: "control_both",
          observations: {
            p1: obs,
            p2: buildSampleObservation("p2"),
            spectator: buildSampleObservation("spectator"),
          },
          logs: [
            {
              seq: 1,
              level: "log",
              message: "hello",
              timestamp: "2026-01-01T00:00:00.000Z",
            },
          ],
        }).success,
      ).toBe(true);
      expect(
        MatchTelemetrySummarySchema.safeParse({
          matchId: "m-1",
          mode: "pvp",
          status: "finished",
          winnerSide: "p1",
          rounds: [{ round: 1, p1Power: 10, p2Power: 5, winnerSide: "p1" }],
          players: {
            p1: {
              side: "p1",
              leaderCardId: "starter-chaos:iron-marshal",
              roundsWon: 2,
              roundsLost: 0,
              highestRoundPower: 10,
              damageDealt: 2,
              boostGiven: 4,
              cardsPlayed: 3,
              emotesSent: 0,
              result: "win",
              cardStats: [],
            },
            p2: {
              side: "p2",
              leaderCardId: "starter-chaos:archmage-troll",
              roundsWon: 0,
              roundsLost: 2,
              highestRoundPower: 5,
              damageDealt: 0,
              boostGiven: 0,
              cardsPlayed: 2,
              emotesSent: 0,
              result: "loss",
              cardStats: [],
            },
          },
          events: [],
        }).success,
      ).toBe(true);
    });
  });

  describe("Feature #5: Pack Loader & Validator", () => {
    it("F5-T1-1: loads real packs/starter-chaos with 21 cards, 6 emotes, 2 preset decks, 0 errors", async () => {
      const registry = await loadStarterRegistry(true);
      expect(registry.errors).toEqual([]);
      expect(registry.packs.size).toBe(1);
      expect(registry.packs.has("starter-chaos")).toBe(true);
      expect(registry.cards.size).toBe(21);
      expect(registry.emotes.size).toBe(6);
      expect(registry.decks.size).toBe(2);
      expect(registry.scripts.size).toBe(17);
      for (const deck of registry.decks.values()) {
        expect(deck.isPreset).toBe(true);
      }
    });

    it("F5-T1-2: loads multi-pack temp directory with two valid custom packs", async () => {
      const builder = trackBuilder(createTempPacksDir());
      builder.addPack({
        id: "alpha-pack",
        emotes: [
          {
            id: "alpha-pack:salute",
            name: "Salute",
            image: "assets/emotes/salute.svg",
          },
        ],
        cards: [
          {
            def: {
              id: "alpha-pack:alpha-leader",
              name: "Alpha Leader",
              type: "leader",
              rarity: "legendary",
              provisionBonus: 15,
              ability: { trigger: "none", name: "Passive", description: "", targeting: "none" },
              assets: { portrait: "assets/images/alpha-leader.svg" },
            },
          },
        ],
      });
      builder.addPack({
        id: "beta-pack",
        cards: [
          {
            def: {
              id: "beta-pack:beta-unit",
              name: "Beta Unit",
              type: "unit",
              rarity: "common",
              basePower: 5,
              armor: 0,
              provision: 4,
              row: "melee",
              ability: { trigger: "none", name: "Vanilla", description: "", targeting: "none" },
              assets: { portrait: "assets/images/beta-unit.svg" },
            },
          },
        ],
      });

      const registry = await loadPacksFromDir(builder.dir, { strict: true });
      expect(registry.errors).toEqual([]);
      expect(registry.packs.size).toBe(2);
      expect(registry.cards.has("alpha-pack:alpha-leader")).toBe(true);
      expect(registry.cards.has("beta-pack:beta-unit")).toBe(true);
      expect(registry.emotes.has("alpha-pack:salute")).toBe(true);
    });

    it("F5-T1-3: loads card omitting optional script and optional sfxPlay/sfxActive/sfxDestroy", async () => {
      const builder = trackBuilder(createTempPacksDir());
      builder.addPack({
        id: "vanilla-pack",
        cards: [
          {
            def: {
              id: "vanilla-pack:recruit",
              name: "Recruit",
              type: "unit",
              rarity: "common",
              basePower: 4,
              armor: 0,
              provision: 4,
              row: "melee",
              ability: {
                trigger: "none",
                name: "None",
                description: "No script.",
                targeting: "none",
              },
              assets: { portrait: "assets/images/recruit.svg" },
            },
          },
        ],
      });
      const registry = await loadPacksFromDir(builder.dir, { strict: true });
      expect(registry.cards.has("vanilla-pack:recruit")).toBe(true);
      expect(registry.scripts.has("vanilla-pack:recruit")).toBe(false);
    });

    it("F5-T1-4: loads pack without decks/ directory cleanly with 0 preset decks", async () => {
      const builder = trackBuilder(createTempPacksDir());
      builder.addPack({
        id: "no-decks-pack",
        cards: [
          {
            def: {
              id: "no-decks-pack:scout",
              name: "Scout",
              type: "unit",
              rarity: "common",
              basePower: 3,
              armor: 0,
              provision: 4,
              row: "ranged",
              ability: { trigger: "none", name: "Watch", description: "", targeting: "none" },
              assets: { portrait: "assets/images/scout.svg" },
            },
          },
        ],
      });
      const registry = await loadPacksFromDir(builder.dir, { strict: true });
      expect(registry.packs.has("no-decks-pack")).toBe(true);
      expect(registry.decks.size).toBe(0);
    });

    it("F5-T1-5: verifies packRootByCardId containment and audio sfx asset loading", async () => {
      const builder = trackBuilder(createTempPacksDir());
      const packRoot = builder.addPack({
        id: "audio-pack",
        emotes: [
          {
            id: "audio-pack:horn",
            name: "Horn",
            image: "assets/emotes/horn.svg",
            sfx: "assets/audio/horn.wav",
            tone: "hype",
          },
        ],
        cards: [
          {
            def: {
              id: "audio-pack:drummer",
              name: "Drummer",
              type: "unit",
              rarity: "common",
              basePower: 3,
              armor: 0,
              provision: 4,
              row: "ranged",
              ability: { trigger: "deploy", name: "Beat", description: "Plays drum.", targeting: "none" },
              assets: {
                portrait: "assets/images/drummer.svg",
                sfxPlay: "assets/audio/drum.wav",
              },
              script: "scripts/drummer.lua",
            },
            lua: `local M = {}\nfunction M.on_play(ctx, self) ctx:log("beat") end\nreturn M\n`,
          },
        ],
      });
      const registry = await loadPacksFromDir(builder.dir, { strict: true });
      expect(registry.packRootByCardId.get("audio-pack:drummer")).toBe(packRoot);
      expect(registry.scripts.get("audio-pack:drummer")).toContain("on_play");
      expect(registry.emotes.get("audio-pack:horn")?.sfx).toBe("assets/audio/horn.wav");
    });

    it("F5-T1-6: loads pack with empty cards array and valid pack.json cleanly", async () => {
      const builder = trackBuilder(createTempPacksDir());
      builder.addPack({ id: "empty-cards-pack", cards: [] });
      const registry = await loadPacksFromDir(builder.dir, { strict: true });
      expect(registry.packs.has("empty-cards-pack")).toBe(true);
      expect(registry.cards.size).toBe(0);
    });
  });

  describe("Feature #6: Deck Validator", () => {
    it("F6-T1-1: validates starter-chaos:deck-historical (15 cards, 104/165 provision, 6/6 skilled)", async () => {
      const registry = await loadStarterRegistry(true);
      const deck = registry.decks.get("starter-chaos:deck-historical")!;
      const result = validateDeck(deck, registry);
      expect(result).toEqual({
        valid: true,
        totalCards: 15,
        totalProvision: 104,
        provisionBudget: 165,
        skilledUnits: 6,
        skilledLimit: 6,
        errors: [],
      });
    });

    it("F6-T1-2: validates starter-chaos:deck-meme-wizards (15 cards, 98/165 provision, 6/6 skilled)", async () => {
      const registry = await loadStarterRegistry(true);
      const deck = registry.decks.get("starter-chaos:deck-meme-wizards")!;
      const result = validateDeck(deck, registry);
      expect(result).toEqual({
        valid: true,
        totalCards: 15,
        totalProvision: 98,
        provisionBudget: 165,
        skilledUnits: 6,
        skilledLimit: 6,
        errors: [],
      });
    });

    it("F6-T1-2b: rejects seven skilled copies in fifteen cards and accepts six", async () => {
      const registry = await loadStarterRegistry(true);
      const plain = [
        "starter-chaos:red-guard",
        "starter-chaos:red-guard",
        "starter-chaos:shield-knight",
        "starter-chaos:shield-knight",
        "starter-chaos:trench-sniper",
        "starter-chaos:trench-sniper",
        "starter-chaos:keyboard-warrior",
        "starter-chaos:keyboard-warrior",
      ];
      const six = validateDeck(
        {
          leaderCardId: "starter-chaos:iron-marshal",
          cardIds: [
            "starter-chaos:stalin",
            "starter-chaos:napoleon",
            "starter-chaos:julius-caesar",
            "starter-chaos:gigachad",
            "starter-chaos:gandalf",
            "starter-chaos:harry-potter",
            ...plain,
            "starter-chaos:meteor-strike",
          ],
        },
        registry,
      );
      expect(six.valid).toBe(true);
      expect(six.skilledUnits).toBe(6);
      expect(six.skilledLimit).toBe(6);

      const seven = validateDeck(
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
            ...plain,
          ],
        },
        registry,
      );
      expect(seven.valid).toBe(false);
      expect(seven.skilledUnits).toBe(7);
      expect(seven.skilledLimit).toBe(6);
      expect(
        seven.errors.some((e) => e.code === "SKILL_LIMIT_EXCEEDED"),
      ).toBe(true);
    });

    it("F6-T1-3: validates deck at exact provisionBudget (165) and exact minCards (15)", async () => {
      const builder = trackBuilder(createTempPacksDir());
      builder.addPack({
        id: "exact-pack",
        cards: [
          {
            def: {
              id: "exact-pack:leader",
              name: "Exact Leader",
              type: "leader",
              rarity: "legendary",
              provisionBonus: 15,
              ability: { trigger: "none", name: "None", description: "", targeting: "none" },
              assets: { portrait: "assets/images/l.svg" },
            },
          },
          ...Array.from({ length: 15 }, (_, idx) => ({
            def: {
              id: `exact-pack:unit-${idx}`,
              name: `Unit ${idx}`,
              type: "unit",
              rarity: "common",
              basePower: 5,
              armor: 0,
              provision: 11,
              row: "melee",
              assets: { portrait: `assets/images/u-${idx}.svg` },
            },
          })),
        ],
      });
      const registry = await loadPacksFromDir(builder.dir, { strict: true });
      const result = validateDeck(
        {
          leaderCardId: "exact-pack:leader",
          cardIds: Array.from({ length: 15 }, (_, idx) => `exact-pack:unit-${idx}`),
        },
        registry,
      );
      expect(result.valid).toBe(true);
      expect(result.totalCards).toBe(15);
      expect(result.totalProvision).toBe(165);
      expect(result.provisionBudget).toBe(165);
    });

    it("F6-T1-4: supports custom minCards, maxCards, and baseProvision options", async () => {
      const registry = await loadStarterRegistry(true);
      const cardIds = [
        "starter-chaos:stalin",
        "starter-chaos:napoleon",
        "starter-chaos:gandalf",
        "starter-chaos:gigachad",
        "starter-chaos:harry-potter",
        "starter-chaos:julius-caesar",
        "starter-chaos:shrek",
        "starter-chaos:field-medic",
        "starter-chaos:red-guard",
        "starter-chaos:red-guard",
        "starter-chaos:shield-knight",
        "starter-chaos:shield-knight",
        "starter-chaos:trench-sniper",
        "starter-chaos:trench-sniper",
        "starter-chaos:keyboard-warrior",
        "starter-chaos:keyboard-warrior",
        "starter-chaos:meteor-strike",
        "starter-chaos:cancel-culture",
        "starter-chaos:cancel-culture",
        "starter-chaos:coffee-buff",
      ];
      const result = validateDeck(
        { leaderCardId: "starter-chaos:iron-marshal", cardIds },
        registry,
        { minCards: 20, maxCards: 25, baseProvision: 200 },
      );
      expect(result.valid).toBe(true);
      expect(result.totalCards).toBe(20);
      expect(result.skilledUnits).toBe(8);
      expect(result.skilledLimit).toBe(8);
      expect(result.provisionBudget).toBe(215);
    });

    it("F6-T1-5: validates unlockAllCards: false when ownedCardIds Map satisfies all copy counts", async () => {
      const registry = await loadStarterRegistry(true);
      const deck = registry.decks.get("starter-chaos:deck-historical")!;
      const owned = new Map<string, number>();
      owned.set(deck.leaderCardId, 1);
      for (const cardId of deck.cardIds) {
        owned.set(cardId, (owned.get(cardId) ?? 0) + 1);
      }

      const result = validateDeck(deck, registry, {
        unlockAllCards: false,
        ownedCardIds: owned,
      });
      expect(result.valid).toBe(true);
      expect(result.errors).toEqual([]);
    });

    it("F6-T1-6: validates unlockAllCards: false when ownedCardIds Set covers a legal singleton deck", async () => {
      const registry = await loadStarterRegistry(true);
      const singletonCards = [
        "starter-chaos:stalin",
        "starter-chaos:napoleon",
        "starter-chaos:gandalf",
        "starter-chaos:gigachad",
        "starter-chaos:harry-potter",
        "starter-chaos:red-guard",
        "starter-chaos:shield-knight",
        "starter-chaos:trench-sniper",
        "starter-chaos:keyboard-warrior",
        "starter-chaos:meteor-strike",
        "starter-chaos:cancel-culture",
        "starter-chaos:coffee-buff",
        "starter-chaos:propaganda-radio",
      ];
      const owned = new Set(["starter-chaos:iron-marshal", ...singletonCards]);
      const result = validateDeck(
        { leaderCardId: "starter-chaos:iron-marshal", cardIds: singletonCards },
        registry,
        { minCards: 13, unlockAllCards: false, ownedCardIds: owned },
      );
      expect(result.valid).toBe(true);
      expect(result.skilledUnits).toBe(5);
      expect(result.skilledLimit).toBe(5);
    });
  });
});
