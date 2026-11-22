import { describe, expect, it } from "vitest";
import {
  OPENDECK_PROTOCOL_VERSION,
  PackManifestSchema,
  EmoteSchema,
  CardDefinitionSchema,
  DeckDefinitionSchema,
  DeckRulesetSchema,
  StatusMapSchema,
  TargetSpecSchema,
  ActionTargetSchema,
  LegalActionSchema,
  MatchActionInputSchema,
  MatchObservationSchema,
  MatchEventSchema,
  MatchTelemetrySummarySchema,
  UserStatsResponseSchema,
  WsClientFrameSchema,
  WsServerFrameSchema,
  LoginRequestSchema,
  RegisterRequestSchema,
  CreateInviteRequestSchema,
  PackReloadResponseSchema,
  CreateDeckRequestSchema,
  DeckValidationErrorResponseSchema,
  CreateApiKeyRequestSchema,
  SandboxCreateRequestSchema,
  SandboxSpawnRequestSchema,
  SandboxActionRequestSchema,
  SandboxStateResponseSchema,
} from "../src/index.js";

describe("@opendeck/shared schemas", () => {
  it("exports protocol version 1.0.0", () => {
    expect(OPENDECK_PROTOCOL_VERSION).toBe("1.0.0");
  });

  describe("Pack & Emote schemas", () => {
    it("accepts valid pack manifest and emotes with optional sfx and tone", () => {
      const parsed = PackManifestSchema.parse({
        id: "starter-chaos",
        name: "Starter Chaos",
        version: "1.0.0",
        author: "OpenDeck",
        description: "Demo pack",
        emotes: [
          {
            id: "starter-chaos:heheheha",
            name: "HEHEHEHA",
            image: "assets/emotes/heheheha.svg",
            text: "HEHEHEHA!",
          },
          {
            id: "starter-chaos:gg",
            name: "GG",
            image: "assets/emotes/gg.svg",
            sfx: "assets/audio/gg.mp3",
            tone: "custom-tone",
          },
        ],
      });
      expect(parsed.emotes).toHaveLength(2);
      expect(parsed.emotes[0]?.sfx).toBeUndefined();
      expect(parsed.emotes[0]?.tone).toBeUndefined();
    });

    it("rejects invalid pack id or emote missing image", () => {
      expect(() =>
        PackManifestSchema.parse({
          id: "Starter Chaos!",
          name: "Bad",
          version: "1.0.0",
          author: "Test",
        }),
      ).toThrow();
      expect(() =>
        EmoteSchema.parse({
          id: "e1",
          name: "Broken",
        }),
      ).toThrow();
    });
  });

  describe("CardDefinition discriminated union", () => {
    it("parses unit, special, artifact, and leader cards", () => {
      const unit = CardDefinitionSchema.parse({
        id: "starter-chaos:red-guard",
        name: "Red Guard",
        type: "unit",
        rarity: "common",
        basePower: 5,
        provision: 4,
        row: "melee",
        ability: {
          trigger: "deploy",
          name: "Side by Side",
          description: "Boost self by 2 if another historical ally exists.",
        },
        assets: { portrait: "assets/images/red-guard.svg" },
      });
      expect(unit.type).toBe("unit");
      if (unit.type === "unit") {
        expect(unit.armor).toBe(0);
        expect(unit.tags).toEqual([]);
        expect(unit.keywords).toEqual([]);
      }

      const plainUnit = CardDefinitionSchema.parse({
        id: "starter-chaos:plain-guard",
        name: "Plain Guard",
        type: "unit",
        rarity: "common",
        basePower: 6,
        armor: 1,
        provision: 6,
        row: "melee",
        assets: { portrait: "assets/images/plain-guard.svg" },
      });
      expect(plainUnit.type).toBe("unit");
      if (plainUnit.type === "unit") {
        expect(plainUnit.ability).toBeUndefined();
        expect(plainUnit.script).toBeUndefined();
        expect(plainUnit.keywords).toEqual([]);
      }

      const keywordOnly = CardDefinitionSchema.safeParse({
        id: "starter-chaos:sneaky-unit",
        name: "Sneaky Unit",
        type: "unit",
        rarity: "rare",
        basePower: 3,
        armor: 0,
        provision: 7,
        row: "any",
        keywords: ["spy"],
        assets: { portrait: "assets/images/sneaky-unit.svg" },
      });
      expect(keywordOnly.success).toBe(false);

      const plainWithScript = CardDefinitionSchema.safeParse({
        id: "starter-chaos:scripted-plain",
        name: "Scripted Plain",
        type: "unit",
        rarity: "common",
        basePower: 5,
        armor: 0,
        provision: 5,
        row: "melee",
        script: "scripts/scripted-plain.lua",
        assets: { portrait: "assets/images/scripted-plain.svg" },
      });
      expect(plainWithScript.success).toBe(false);

      const special = CardDefinitionSchema.parse({
        id: "starter-chaos:meteor-strike",
        name: "Meteor",
        type: "special",
        rarity: "epic",
        provision: 8,
        ability: {
          trigger: "deploy",
          name: "Doom",
          description: "Damage enemy row by 2.",
          targeting: "enemy_row",
        },
        assets: { portrait: "assets/images/meteor-strike.svg" },
      });
      expect(special.type).toBe("special");

      const artifact = CardDefinitionSchema.parse({
        id: "starter-chaos:propaganda-radio",
        name: "Radio",
        type: "artifact",
        rarity: "rare",
        provision: 6,
        row: "ranged",
        ability: {
          trigger: "engine",
          name: "Broadcast",
          description: "Boost ally by 2.",
          targeting: "ally_unit",
          charges: 0,
          cooldown: 2,
          zeal: true,
        },
        assets: { portrait: "assets/images/propaganda-radio.svg" },
      });
      expect(artifact.type).toBe("artifact");
      expect(artifact.ability.charges).toBe(0);

      const leader = CardDefinitionSchema.parse({
        id: "starter-chaos:iron-marshal",
        name: "Iron Marshal",
        type: "leader",
        rarity: "legendary",
        provisionBonus: 15,
        ability: {
          trigger: "order",
          name: "Iron Reinforcement",
          description: "Boost +3 and Armor +2.",
          targeting: "ally_unit",
          charges: 2,
          zeal: true,
        },
        assets: { portrait: "assets/images/iron-marshal.svg" },
      });
      expect(leader.type).toBe("leader");
    });

    it("rejects malformed card definitions", () => {
      // Missing colon in id
      expect(() =>
        CardDefinitionSchema.parse({
          id: "invalid-id",
          name: "No Pack Prefix",
          type: "special",
          rarity: "common",
          provision: 4,
          ability: { trigger: "none", name: "None", description: "-" },
          assets: { portrait: "a.svg" },
        }),
      ).toThrow();

      // Unit missing basePower
      expect(() =>
        CardDefinitionSchema.parse({
          id: "pack:unit",
          name: "Bad Unit",
          type: "unit",
          rarity: "common",
          provision: 4,
          row: "melee",
          ability: { trigger: "none", name: "None", description: "-" },
          assets: { portrait: "a.svg" },
        }),
      ).toThrow();

      // Leader missing provisionBonus
      expect(() =>
        CardDefinitionSchema.parse({
          id: "pack:leader",
          name: "Bad Leader",
          type: "leader",
          rarity: "legendary",
          ability: { trigger: "order", name: "Cmd", description: "-" },
          assets: { portrait: "a.svg" },
        }),
      ).toThrow();
    });
  });

  describe("Deck & StatusMap schemas", () => {
    it("defaults DeckRuleset minCards to 15 and StatusMap cleanly", () => {
      const rules = DeckRulesetSchema.parse({});
      expect(rules.minCards).toBe(15);
      expect(rules.baseProvision).toBe(150);
      expect(rules.unlockAllCards).toBe(true);

      const statuses = StatusMapSchema.parse({ shield: true, bleeding: 3 });
      expect(statuses).toEqual({
        locked: false,
        shield: true,
        bleeding: 3,
        vitality: 0,
        doomed: false,
        immune: false,
        spy: false,
        resilience: false,
      });
    });

    it("rejects empty or overly long deck name", () => {
      expect(() =>
        DeckDefinitionSchema.parse({
          id: "d1",
          name: "",
          leaderCardId: "pack:leader",
          cardIds: [],
        }),
      ).toThrow();
      expect(() =>
        DeckDefinitionSchema.parse({
          id: "d1",
          name: "x".repeat(81),
          leaderCardId: "pack:leader",
          cardIds: [],
        }),
      ).toThrow();
    });
  });

  describe("TargetSpec, LegalAction, MatchActionInput & MatchObservation", () => {
    it("validates unit and row targets and all 7 legal action types", () => {
      const unitTarget = TargetSpecSchema.parse({
        kind: "unit",
        instanceId: "c_1",
        side: "p2",
        row: "melee",
        cardName: "Red Guard",
      });
      expect(unitTarget.kind).toBe("unit");

      const rowTarget = TargetSpecSchema.parse({
        kind: "row",
        side: "p2",
        row: "ranged",
      });
      expect(rowTarget.kind).toBe("row");

      expect(
        ActionTargetSchema.parse({ kind: "unit", instanceId: "c_1" }),
      ).toEqual({ kind: "unit", instanceId: "c_1" });

      const actions = [
        { type: "mulligan", cardInstanceId: "c_1", cardName: "Stalin" },
        { type: "finish_mulligan" },
        {
          type: "play_card",
          cardInstanceId: "c_2",
          cardName: "Meteor Strike",
          cardType: "special",
          validRows: [],
          requiresTarget: true,
          validTargets: [rowTarget],
        },
        {
          type: "use_order",
          sourceInstanceId: "c_3",
          cardName: "Julius Caesar",
          requiresTarget: true,
          validTargets: [unitTarget],
        },
        {
          type: "use_leader",
          cardName: "Iron Marshal",
          requiresTarget: true,
          validTargets: [unitTarget],
        },
        { type: "pass" },
        { type: "end_turn" },
      ];
      for (const a of actions) {
        expect(() => LegalActionSchema.parse(a)).not.toThrow();
      }

      expect(() =>
        MatchActionInputSchema.parse({
          type: "play_card",
          cardInstanceId: "c_2",
          target: { kind: "row", side: "p2", row: "ranged" },
        }),
      ).not.toThrow();

      expect(() =>
        MatchActionInputSchema.parse({
          type: "play_card",
          cardInstanceId: "c_2",
          row: "melee",
          position: 9,
        }),
      ).toThrow();
    });

    it("validates fog-of-war MatchObservation for player and spectator", () => {
      const baseLeader = {
        instanceId: "l_1",
        cardId: "starter-chaos:iron-marshal",
        name: "Iron Marshal",
        rarity: "legendary",
        tags: ["historical"],
        provisionBonus: 15,
        ability: {
          trigger: "order",
          name: "Iron Reinforcement",
          description: "Boost +3, Armor +2",
          targeting: "ally_unit",
          charges: 2,
          zeal: true,
        },
        charges: 2,
        cooldown: 0,
        available: true,
      };
      const obs = MatchObservationSchema.parse({
        matchId: "m_1",
        round: 1,
        turn: 1,
        phase: "playing",
        activeSide: "p1",
        viewerSide: "p1",
        winnerSide: null,
        turnActionTaken: false,
        cardPlayedThisTurn: false,
        rounds: [],
        p1: {
          side: "p1",
          displayName: "Alice",
          crowns: 0,
          passed: false,
          totalPower: 0,
          rowPowers: { melee: 0, ranged: 0 },
          rows: { melee: [], ranged: [] },
          leader: baseLeader,
          handCount: 1,
          hand: [
            {
              instanceId: "c_1",
              cardId: "starter-chaos:red-guard",
              name: "Red Guard",
              type: "unit",
              rarity: "common",
              tags: ["historical"],
              keywords: [],
              basePower: 5,
              armor: 1,
              provision: 4,
              row: "melee",
              ability: {
                trigger: "deploy",
                name: "Side by Side",
                description: "+2 boost",
                targeting: "none",
              },
            },
          ],
          deckCount: 5,
          graveyard: [],
          mulligansRemaining: 0,
          mulliganFinished: true,
        },
        p2: {
          side: "p2",
          displayName: "Bob",
          crowns: 0,
          passed: false,
          totalPower: 0,
          rowPowers: { melee: 0, ranged: 0 },
          rows: { melee: [], ranged: [] },
          leader: { ...baseLeader, instanceId: "l_2" },
          handCount: 10,
          deckCount: 5,
          graveyard: [],
          mulligansRemaining: 0,
          mulliganFinished: true,
        },
        legalActions: [{ type: "pass" }],
        recentEvents: [],
      });
      expect(obs.p1.hand).toHaveLength(1);
      expect(obs.p2.hand).toBeUndefined();

      expect(() =>
        MatchObservationSchema.parse({
          ...obs,
          p1: { ...obs.p1, crowns: 3 },
        }),
      ).toThrow();
    });
  });

  describe("Telemetry, WS Frames & REST DTOs", () => {
    it("validates MatchEvent, MatchTelemetrySummary, and UserStatsResponse", () => {
      const evt = MatchEventSchema.parse({
        seq: 1,
        round: 1,
        turn: 1,
        actorSide: "p1",
        type: "card_damaged",
        payload: { targetId: "c_5", amount: 3, destroyed: false },
      });
      expect(evt.type).toBe("card_damaged");

      const summary = MatchTelemetrySummarySchema.parse({
        matchId: "m_1",
        mode: "pvp",
        status: "finished",
        winnerSide: "p1",
        rounds: [{ round: 1, p1Power: 15, p2Power: 10, winnerSide: "p1" }],
        players: {
          p1: {
            side: "p1",
            leaderCardId: "starter-chaos:iron-marshal",
            roundsWon: 2,
            roundsLost: 0,
            highestRoundPower: 22,
            damageDealt: 5,
            boostGiven: 8,
            cardsPlayed: 6,
            emotesSent: 2,
            result: "win",
            cardStats: [
              {
                cardId: "starter-chaos:red-guard",
                timesPlayed: 2,
                damageDealt: 0,
                boostGiven: 4,
              },
            ],
          },
          p2: {
            side: "p2",
            leaderCardId: "starter-chaos:archmage-troll",
            roundsWon: 0,
            roundsLost: 2,
            highestRoundPower: 14,
            damageDealt: 3,
            boostGiven: 2,
            cardsPlayed: 5,
            emotesSent: 1,
            result: "loss",
            cardStats: [],
          },
        },
        events: [evt],
      });
      expect(summary.players.p1.result).toBe("win");

      const statsResp = UserStatsResponseSchema.parse({
        stats: {
          userId: "u_1",
          matchesPlayed: 1,
          wins: 1,
          losses: 0,
          draws: 0,
          winRate: 1,
          roundsWon: 2,
          roundsLost: 0,
          currentWinStreak: 1,
          bestWinStreak: 1,
          highestRoundPower: 22,
          totalDamageDealt: 5,
          totalBoostGiven: 8,
          totalCardsPlayed: 6,
          totalEmotesSent: 2,
          updatedAt: "2026-11-21T20:00:00Z",
        },
        topCards: [
          {
            cardId: "starter-chaos:red-guard",
            cardName: "Red Guard",
            timesPlayed: 2,
            wins: 1,
            losses: 0,
            draws: 1,
            winRate: 0.5,
            totalDamage: 0,
            totalBoost: 4,
          },
        ],
        leaderStats: [
          {
            leaderCardId: "starter-chaos:iron-marshal",
            leaderName: "Iron Marshal",
            matchesPlayed: 1,
            wins: 1,
            losses: 0,
            draws: 0,
            winRate: 1,
          },
        ],
        rivalries: [],
        recentMatches: [],
      });
      expect(statsResp.stats.winRate).toBe(1);
      expect(statsResp.topCards[0]?.draws).toBe(1);
      expect(statsResp.leaderStats[0]?.leaderName).toBe("Iron Marshal");
    });

    it("validates all WsClientFrame and WsServerFrame variants", () => {
      const clientFrames = [
        { type: "auth", token: "odk_123" },
        { type: "room:join", roomCode: "ABCD", role: "player" },
        { type: "room:select_deck", deckId: "d1" },
        { type: "room:ready", ready: true },
        { type: "room:leave", roomCode: "ABCD" },
        { type: "match:action", matchId: "m1", action: { type: "pass" } },
        { type: "match:emote", matchId: "m1", emoteId: "starter-chaos:gg" },
      ];
      for (const f of clientFrames) {
        expect(() => WsClientFrameSchema.parse(f)).not.toThrow();
      }
      expect(() =>
        WsClientFrameSchema.parse({ type: "unknown", foo: 1 }),
      ).toThrow();

      const serverFrames = [
        {
          type: "auth:ok",
          user: {
            id: "u1",
            username: "alice",
            displayName: "Alice",
            role: "user",
            status: "active",
            createdAt: "2026-11-21T20:00:00Z",
          },
        },
        {
          type: "match:events",
          matchId: "m1",
          events: [],
        },
        {
          type: "match:emote",
          matchId: "m1",
          side: "p1",
          senderName: "Alice",
          emoteId: "starter-chaos:gg",
          timestamp: "2026-11-21T20:00:00Z",
        },
        {
          type: "error",
          code: "INVALID_ACTION",
          message: "Bad move",
        },
      ];
      for (const f of serverFrames) {
        expect(() => WsServerFrameSchema.parse(f)).not.toThrow();
      }
    });

    it("validates REST DTOs for Auth, Admin, Decks, API Keys, and Sandbox", () => {
      expect(() =>
        LoginRequestSchema.parse({ username: "alice", password: "secret" }),
      ).not.toThrow();
      expect(() =>
        RegisterRequestSchema.parse({
          username: "bob_1",
          displayName: "Bob",
          password: "password123",
          inviteCode: "INVITE1",
        }),
      ).not.toThrow();
      expect(() =>
        RegisterRequestSchema.parse({
          username: "b",
          displayName: "Bob",
          password: "short",
        }),
      ).toThrow();

      expect(CreateInviteRequestSchema.parse({}).maxUses).toBe(1);
      expect(
        PackReloadResponseSchema.parse({
          packs: [],
          cardCount: 0,
          presetDeckCount: 0,
          errors: [],
        }).cardCount,
      ).toBe(0);

      expect(() =>
        CreateDeckRequestSchema.parse({
          name: "My Deck",
          leaderCardId: "starter-chaos:iron-marshal",
          cardIds: ["starter-chaos:red-guard"],
        }),
      ).not.toThrow();

      expect(() =>
        DeckValidationErrorResponseSchema.parse({
          code: "INVALID_DECK",
          message: "Too few cards",
          errors: [{ code: "MIN_CARDS", message: "Need 15 cards" }],
          totalCards: 1,
          totalProvision: 4,
          provisionBudget: 165,
        }),
      ).not.toThrow();

      expect(
        CreateApiKeyRequestSchema.parse({ name: "my-bot" }).scopes,
      ).toContain("play");

      expect(SandboxCreateRequestSchema.parse({}).mode).toBe("control_both");
      expect(SandboxCreateRequestSchema.parse({}).botStrategy).toBe(
        "heuristic",
      );
      expect(
        SandboxSpawnRequestSchema.parse({
          side: "p1",
          cardId: "starter-chaos:stalin",
        }).zone,
      ).toBe("board");
      expect(() =>
        SandboxActionRequestSchema.parse({
          side: "p1",
          action: { type: "end_turn" },
        }),
      ).not.toThrow();
      expect(() =>
        SandboxStateResponseSchema.parse({
          matchId: "sb_1",
          mode: "control_both",
          botStrategy: "strategic",
          observations: {
            p1: {
              matchId: "sb_1",
              round: 1,
              turn: 1,
              phase: "playing",
              activeSide: "p1",
              viewerSide: "p1",
              turnActionTaken: false,
              cardPlayedThisTurn: false,
              rounds: [],
              p1: {
                side: "p1",
                displayName: "P1",
                crowns: 0,
                passed: false,
                totalPower: 0,
                rowPowers: { melee: 0, ranged: 0 },
                rows: { melee: [], ranged: [] },
                leader: {
                  instanceId: "l1",
                  cardId: "starter-chaos:iron-marshal",
                  name: "Iron",
                  rarity: "legendary",
                  tags: [],
                  provisionBonus: 15,
                  ability: {
                    trigger: "order",
                    name: "A",
                    description: "B",
                    targeting: "none",
                  },
                  charges: 2,
                  cooldown: 0,
                  available: true,
                },
                handCount: 0,
                hand: [],
                deckCount: 0,
                graveyard: [],
                mulligansRemaining: 0,
                mulliganFinished: true,
              },
              p2: {
                side: "p2",
                displayName: "P2",
                crowns: 0,
                passed: false,
                totalPower: 0,
                rowPowers: { melee: 0, ranged: 0 },
                rows: { melee: [], ranged: [] },
                leader: {
                  instanceId: "l2",
                  cardId: "starter-chaos:archmage-troll",
                  name: "Arch",
                  rarity: "legendary",
                  tags: [],
                  provisionBonus: 15,
                  ability: {
                    trigger: "order",
                    name: "A",
                    description: "B",
                    targeting: "none",
                  },
                  charges: 1,
                  cooldown: 0,
                  available: true,
                },
                handCount: 0,
                hand: [],
                deckCount: 0,
                graveyard: [],
                mulligansRemaining: 0,
                mulliganFinished: true,
              },
              legalActions: [],
              recentEvents: [],
            },
            p2: {
              matchId: "sb_1",
              round: 1,
              turn: 1,
              phase: "playing",
              activeSide: "p1",
              viewerSide: "p2",
              turnActionTaken: false,
              cardPlayedThisTurn: false,
              rounds: [],
              p1: {
                side: "p1",
                displayName: "P1",
                crowns: 0,
                passed: false,
                totalPower: 0,
                rowPowers: { melee: 0, ranged: 0 },
                rows: { melee: [], ranged: [] },
                leader: {
                  instanceId: "l1",
                  cardId: "starter-chaos:iron-marshal",
                  name: "Iron",
                  rarity: "legendary",
                  tags: [],
                  provisionBonus: 15,
                  ability: {
                    trigger: "order",
                    name: "A",
                    description: "B",
                    targeting: "none",
                  },
                  charges: 2,
                  cooldown: 0,
                  available: true,
                },
                handCount: 0,
                deckCount: 0,
                graveyard: [],
                mulligansRemaining: 0,
                mulliganFinished: true,
              },
              p2: {
                side: "p2",
                displayName: "P2",
                crowns: 0,
                passed: false,
                totalPower: 0,
                rowPowers: { melee: 0, ranged: 0 },
                rows: { melee: [], ranged: [] },
                leader: {
                  instanceId: "l2",
                  cardId: "starter-chaos:archmage-troll",
                  name: "Arch",
                  rarity: "legendary",
                  tags: [],
                  provisionBonus: 15,
                  ability: {
                    trigger: "order",
                    name: "A",
                    description: "B",
                    targeting: "none",
                  },
                  charges: 1,
                  cooldown: 0,
                  available: true,
                },
                handCount: 0,
                hand: [],
                deckCount: 0,
                graveyard: [],
                mulligansRemaining: 0,
                mulliganFinished: true,
              },
              legalActions: [],
              recentEvents: [],
            },
            spectator: {
              matchId: "sb_1",
              round: 1,
              turn: 1,
              phase: "playing",
              activeSide: "p1",
              viewerSide: "spectator",
              turnActionTaken: false,
              cardPlayedThisTurn: false,
              rounds: [],
              p1: {
                side: "p1",
                displayName: "P1",
                crowns: 0,
                passed: false,
                totalPower: 0,
                rowPowers: { melee: 0, ranged: 0 },
                rows: { melee: [], ranged: [] },
                leader: {
                  instanceId: "l1",
                  cardId: "starter-chaos:iron-marshal",
                  name: "Iron",
                  rarity: "legendary",
                  tags: [],
                  provisionBonus: 15,
                  ability: {
                    trigger: "order",
                    name: "A",
                    description: "B",
                    targeting: "none",
                  },
                  charges: 2,
                  cooldown: 0,
                  available: true,
                },
                handCount: 0,
                deckCount: 0,
                graveyard: [],
                mulligansRemaining: 0,
                mulliganFinished: true,
              },
              p2: {
                side: "p2",
                displayName: "P2",
                crowns: 0,
                passed: false,
                totalPower: 0,
                rowPowers: { melee: 0, ranged: 0 },
                rows: { melee: [], ranged: [] },
                leader: {
                  instanceId: "l2",
                  cardId: "starter-chaos:archmage-troll",
                  name: "Arch",
                  rarity: "legendary",
                  tags: [],
                  provisionBonus: 15,
                  ability: {
                    trigger: "order",
                    name: "A",
                    description: "B",
                    targeting: "none",
                  },
                  charges: 1,
                  cooldown: 0,
                  available: true,
                },
                handCount: 0,
                deckCount: 0,
                graveyard: [],
                mulligansRemaining: 0,
                mulliganFinished: true,
              },
              legalActions: [],
              recentEvents: [],
            },
          },
          logs: [],
        }),
      ).not.toThrow();
    });
  });
});
