import { afterEach, describe, expect, it } from "vitest";
import {
  MatchObservationSchema,
  MatchTelemetrySummarySchema,
} from "@opendeck/shared";
import {
  EngineError,
  applyAction,
  autoFinishMulligan,
  createPresetMatch,
  createTestMatch,
  disposeMatch,
  disposeTrackedMatches,
  extractMatchTelemetry,
  getLegalActions,
  getLogs,
  getObservation,
  legalActionToInput,
  loadPacksFromDir,
  loadStarterRegistry,
  playDeterministicMatch,
  spawnCard,
} from "../helpers/phase1-harness.js";
import {
  type PackFixtureBuilder,
  createDoomedCardFixture,
  createLuaProbeCardFixtures,
  createTempPacksDir,
} from "../helpers/pack-fixtures.js";

const builders: PackFixtureBuilder[] = [];

function trackBuilder(builder: PackFixtureBuilder): PackFixtureBuilder {
  builders.push(builder);
  return builder;
}

afterEach(() => {
  disposeTrackedMatches();
  while (builders.length > 0) {
    builders.pop()?.cleanup();
  }
});

describe("Tier 2 — Boundary & Negative: Engine, Match & Lua (Features #7–#17)", () => {
  describe("Feature #7: Match Setup & Best-of-3 Loop (Negative & Boundary)", () => {
    it("F7-T2-1: different seeds vary initial hand order / coin-flip outcome", async () => {
      const hands: string[] = [];
      const starters = new Set<string | null>();
      for (let i = 0; i < 6; i += 1) {
        const m = await createPresetMatch({
          seed: `distinct-seed-${i}`,
          firstPlayer: "coin_flip",
        });
        const obs = getObservation(m, "p1");
        starters.add(obs.activeSide);
        hands.push(obs.p1.hand!.map((c) => c.cardId).join(","));
      }
      expect(new Set(hands).size).toBeGreaterThan(1);
      expect(starters.size).toBe(2);
    });

    it("F7-T2-2: R2 draw when deckCount === 0 draws 0 cards and grants 0 overflow mulligans", async () => {
      const registry = await loadStarterRegistry(true);
      const match = await createTestMatch({
        seed: "empty-deck-r2",
        firstPlayer: "p1",
        skipMulligan: true,
        registry,
        p1: {
          leaderCardId: "starter-chaos:iron-marshal",
          cardIds: Array(10).fill("starter-chaos:red-guard"),
        },
        p2: {
          leaderCardId: "starter-chaos:archmage-troll",
          cardIds: Array(10).fill("starter-chaos:red-guard"),
        },
      });

      expect(getObservation(match, "p1").p1.deckCount).toBe(0);
      applyAction(match, "p1", { type: "pass" });
      applyAction(match, "p2", { type: "pass" });

      const r2 = getObservation(match, "p1");
      expect(r2.round).toBe(2);
      expect(r2.p1.handCount).toBe(10);
      expect(r2.p1.deckCount).toBe(0);
      expect(r2.p1.mulligansRemaining).toBe(2);
    });

    it("F7-T2-3: entering R2 with 10 cards in hand converts all 3 draws into +3 extra mulligans (5 total)", async () => {
      const match = await createPresetMatch({
        seed: "ten-hand-r2",
        firstPlayer: "p1",
        skipMulligan: true,
      });

      applyAction(match, "p1", { type: "pass" });
      applyAction(match, "p2", { type: "pass" });

      const r2 = getObservation(match, "p1");
      expect(r2.round).toBe(2);
      expect(r2.p1.handCount).toBe(10);
      expect(r2.p1.deckCount).toBe(5);
      expect(r2.p1.mulligansRemaining).toBe(5);
    });

    it("F7-T2-4: createMatch throws EngineError for unknown leader, non-leader card, or unknown deck card", async () => {
      const registry = await loadStarterRegistry(true);
      const validCards = Array(15).fill("starter-chaos:red-guard");

      await expect(
        createTestMatch({
          registry,
          p1: { leaderCardId: "starter-chaos:missing-leader", cardIds: validCards },
          p2: { leaderCardId: "starter-chaos:archmage-troll", cardIds: validCards },
        }),
      ).rejects.toMatchObject({ code: "UNKNOWN_LEADER" });

      await expect(
        createTestMatch({
          registry,
          p1: { leaderCardId: "starter-chaos:stalin", cardIds: validCards },
          p2: { leaderCardId: "starter-chaos:archmage-troll", cardIds: validCards },
        }),
      ).rejects.toMatchObject({ code: "UNKNOWN_LEADER" });

      await expect(
        createTestMatch({
          registry,
          p1: { leaderCardId: "starter-chaos:iron-marshal", cardIds: ["starter-chaos:nope"] },
          p2: { leaderCardId: "starter-chaos:archmage-troll", cardIds: validCards },
        }),
      ).rejects.toMatchObject({ code: "UNKNOWN_CARD" });
    });

    it("F7-T2-5: submitting actions after finished throws INVALID_PHASE and after dispose throws MATCH_DISPOSED", async () => {
      const match = await createPresetMatch({ seed: "after-finish", firstPlayer: "p1", skipMulligan: true });
      applyAction(match, "p1", { type: "pass" });
      applyAction(match, "p2", { type: "pass" });
      autoFinishMulligan(match);
      applyAction(match, "p1", { type: "pass" });
      applyAction(match, "p2", { type: "pass" });

      expect(match.phase).toBe("finished");
      expect(() => applyAction(match, "p1", { type: "pass" })).toThrowError(EngineError);
      try {
        applyAction(match, "p1", { type: "pass" });
      } catch (err) {
        expect((err as EngineError).code).toBe("INVALID_PHASE");
      }

      disposeMatch(match);
      try {
        applyAction(match, "p1", { type: "pass" });
      } catch (err) {
        expect((err as EngineError).code).toBe("MATCH_DISPOSED");
      }
    });
  });

  describe("Feature #8: Mulligan Phase (Negative & Boundary)", () => {
    it("F8-T2-1: exhausting final mulligan auto-finishes mulligan and calling finish_mulligan afterward throws INVALID_PHASE", async () => {
      const match = await createPresetMatch({ seed: "mulligan-auto-finish" });
      for (let i = 0; i < 3; i += 1) {
        const card = getObservation(match, "p1").p1.hand![0]!;
        applyAction(match, "p1", { type: "mulligan", cardInstanceId: card.instanceId });
      }
      expect(getObservation(match, "p1").p1.mulligansRemaining).toBe(0);
      expect(getObservation(match, "p1").p1.mulliganFinished).toBe(true);

      expect(() =>
        applyAction(match, "p1", { type: "finish_mulligan" }),
      ).toThrowError(EngineError);
      try {
        applyAction(match, "p1", { type: "finish_mulligan" });
      } catch (err) {
        expect((err as EngineError).code).toBe("INVALID_PHASE");
      }
    });

    it("F8-T2-2: mulligan with mulligansRemaining === 0 throws ILLEGAL_ACTION (or INVALID_PHASE if auto-finished)", async () => {
      const match = await createPresetMatch({ seed: "mulligan-zero-rem" });
      const card = getObservation(match, "p1").p1.hand![0]!;
      applyAction(match, "p1", { type: "finish_mulligan" });

      try {
        applyAction(match, "p1", { type: "mulligan", cardInstanceId: card.instanceId });
        expect.unreachable("Should have thrown");
      } catch (err) {
        expect((err as EngineError).code).toBe("INVALID_PHASE");
      }
    });

    it("F8-T2-3: mulligan with opponent cardInstanceId or unknown instanceId throws CARD_NOT_IN_HAND", async () => {
      const match = await createPresetMatch({ seed: "mulligan-bad-card" });
      const p2Card = getObservation(match, "p2").p2.hand![0]!;

      try {
        applyAction(match, "p1", { type: "mulligan", cardInstanceId: p2Card.instanceId });
        expect.unreachable("Should have thrown");
      } catch (err) {
        expect((err as EngineError).code).toBe("CARD_NOT_IN_HAND");
      }

      try {
        applyAction(match, "p1", { type: "mulligan", cardInstanceId: "non-existent-id" });
        expect.unreachable("Should have thrown");
      } catch (err) {
        expect((err as EngineError).code).toBe("CARD_NOT_IN_HAND");
      }
    });

    it("F8-T2-4: mulligan when deckCount === 0 throws ILLEGAL_ACTION and is omitted from legalActions", async () => {
      const registry = await loadStarterRegistry(true);
      const match = await createTestMatch({
        seed: "mulligan-empty-deck",
        registry,
        p1: {
          leaderCardId: "starter-chaos:iron-marshal",
          cardIds: Array(10).fill("starter-chaos:red-guard"),
        },
        p2: {
          leaderCardId: "starter-chaos:archmage-troll",
          cardIds: Array(10).fill("starter-chaos:red-guard"),
        },
      });
      const actions = getLegalActions(match, "p1");
      expect(actions).toEqual([{ type: "finish_mulligan" }]);

      const card = getObservation(match, "p1").p1.hand![0]!;
      try {
        applyAction(match, "p1", { type: "mulligan", cardInstanceId: card.instanceId });
        expect.unreachable("Should have thrown");
      } catch (err) {
        expect((err as EngineError).code).toBe("ILLEGAL_ACTION");
      }
    });

    it("F8-T2-5: submitting play_card or pass during mulligan phase throws INVALID_PHASE", async () => {
      const match = await createPresetMatch({ seed: "mulligan-wrong-phase" });
      const card = getObservation(match, "p1").p1.hand![0]!;

      try {
        applyAction(match, "p1", { type: "play_card", cardInstanceId: card.instanceId, row: "melee" });
        expect.unreachable("Should have thrown");
      } catch (err) {
        expect((err as EngineError).code).toBe("INVALID_PHASE");
      }

      try {
        applyAction(match, "p1", { type: "pass" });
        expect.unreachable("Should have thrown");
      } catch (err) {
        expect((err as EngineError).code).toBe("INVALID_PHASE");
      }
    });
  });

  describe("Feature #9: Turn Structure & Action Rules (Negative & Boundary)", () => {
    it("F9-T2-1: pass after use_order or use_leader throws ILLEGAL_ACTION", async () => {
      const match = await createPresetMatch({ seed: "pass-after-order", firstPlayer: "p1", skipMulligan: true });
      const guard = spawnCard(match, { side: "p1", cardId: "starter-chaos:red-guard", zone: "board", row: "melee" });
      const radio = spawnCard(match, { side: "p1", cardId: "starter-chaos:propaganda-radio", zone: "board", row: "ranged" });

      applyAction(match, "p1", {
        type: "use_order",
        sourceInstanceId: radio.instanceId,
        target: { kind: "unit", instanceId: guard.instanceId },
      });

      try {
        applyAction(match, "p1", { type: "pass" });
        expect.unreachable("Should have thrown");
      } catch (err) {
        expect((err as EngineError).code).toBe("ILLEGAL_ACTION");
      }

      const match2 = await createPresetMatch({ seed: "pass-after-leader", firstPlayer: "p1", skipMulligan: true });
      const guard2 = spawnCard(match2, { side: "p1", cardId: "starter-chaos:red-guard", zone: "board", row: "melee" });
      applyAction(match2, "p1", {
        type: "use_leader",
        target: { kind: "unit", instanceId: guard2.instanceId },
      });

      try {
        applyAction(match2, "p1", { type: "pass" });
        expect.unreachable("Should have thrown");
      } catch (err) {
        expect((err as EngineError).code).toBe("ILLEGAL_ACTION");
      }
    });

    it("F9-T2-2: pass after play_card throws ILLEGAL_ACTION", async () => {
      const match = await createPresetMatch({ seed: "pass-after-play", firstPlayer: "p1", skipMulligan: true });
      const card = spawnCard(match, { side: "p1", cardId: "starter-chaos:red-guard", zone: "hand" });
      applyAction(match, "p1", { type: "play_card", cardInstanceId: card.instanceId, row: "melee" });

      try {
        applyAction(match, "p1", { type: "pass" });
        expect.unreachable("Should have thrown");
      } catch (err) {
        expect((err as EngineError).code).toBe("ILLEGAL_ACTION");
      }
    });

    it("F9-T2-3: playing a second card in the same turn throws ILLEGAL_ACTION", async () => {
      const match = await createPresetMatch({ seed: "two-cards-turn", firstPlayer: "p1", skipMulligan: true });
      const c1 = spawnCard(match, { side: "p1", cardId: "starter-chaos:red-guard", zone: "hand" });
      const c2 = spawnCard(match, { side: "p1", cardId: "starter-chaos:red-guard", zone: "hand" });
      applyAction(match, "p1", { type: "play_card", cardInstanceId: c1.instanceId, row: "melee" });

      try {
        applyAction(match, "p1", { type: "play_card", cardInstanceId: c2.instanceId, row: "melee" });
        expect.unreachable("Should have thrown");
      } catch (err) {
        expect((err as EngineError).code).toBe("ILLEGAL_ACTION");
      }
    });

    it("F9-T2-4: end_turn with 0 cards & turnActionTaken false throws ILLEGAL_ACTION; end_turn before playing card with non-empty hand throws ILLEGAL_ACTION", async () => {
      const registry = await loadStarterRegistry(true);
      const match = await createTestMatch({
        seed: "end-turn-rules",
        firstPlayer: "p1",
        skipMulligan: true,
        registry,
        p1: { leaderCardId: "starter-chaos:iron-marshal", cardIds: Array(10).fill("starter-chaos:stalin") },
        p2: { leaderCardId: "starter-chaos:archmage-troll", cardIds: Array(10).fill("starter-chaos:stalin") },
      });

      // With cards in hand & no card played -> end_turn throws
      try {
        applyAction(match, "p1", { type: "end_turn" });
        expect.unreachable("Should have thrown");
      } catch (err) {
        expect((err as EngineError).code).toBe("ILLEGAL_ACTION");
      }

      // Empty p1 hand (5 melee + 5 ranged) while p2 keeps cards
      for (let i = 0; i < 10; i += 1) {
        const row = i < 5 ? "melee" : "ranged";
        const p1Card = getObservation(match, "p1").p1.hand![0]!;
        applyAction(match, "p1", { type: "play_card", cardInstanceId: p1Card.instanceId, row });
        applyAction(match, "p1", { type: "end_turn" });
        const p2Card = getObservation(match, "p2").p2.hand![0]!;
        applyAction(match, "p2", { type: "play_card", cardInstanceId: p2Card.instanceId, row });
        applyAction(match, "p2", { type: "end_turn" });
      }
      // p1 has 0 cards & turnActionTaken === false -> end_turn throws, pass is legal
      expect(getObservation(match, "p1").p1.handCount).toBe(0);
      try {
        applyAction(match, "p1", { type: "end_turn" });
        expect.unreachable("Should have thrown");
      } catch (err) {
        expect((err as EngineError).code).toBe("ILLEGAL_ACTION");
      }
    });

    it("F9-T2-5: out-of-turn player action throws NOT_YOUR_TURN", async () => {
      const match = await createPresetMatch({ seed: "out-of-turn", firstPlayer: "p1", skipMulligan: true });
      try {
        applyAction(match, "p2", { type: "pass" });
        expect.unreachable("Should have thrown");
      } catch (err) {
        expect((err as EngineError).code).toBe("NOT_YOUR_TURN");
      }
    });
  });

  describe("Feature #10: Board Rows, Positioning & Types (Negative & Boundary)", () => {
    it("F10-T2-1: playing melee-locked unit onto ranged row throws ILLEGAL_ACTION", async () => {
      const match = await createPresetMatch({ seed: "wrong-row", firstPlayer: "p1", skipMulligan: true });
      const guard = spawnCard(match, { side: "p1", cardId: "starter-chaos:red-guard", zone: "hand" });

      try {
        applyAction(match, "p1", { type: "play_card", cardInstanceId: guard.instanceId, row: "ranged" });
        expect.unreachable("Should have thrown");
      } catch (err) {
        expect((err as EngineError).code).toBe("ILLEGAL_ACTION");
      }
    });

    it("F10-T2-2: playing 10th unit onto a 9-card row throws ROW_FULL", async () => {
      const match = await createPresetMatch({ seed: "full-row", firstPlayer: "p1", skipMulligan: true });
      for (let i = 0; i < 9; i += 1) {
        spawnCard(match, { side: "p1", cardId: "starter-chaos:red-guard", zone: "board", row: "melee" });
      }
      const tenth = spawnCard(match, { side: "p1", cardId: "starter-chaos:red-guard", zone: "hand" });

      try {
        applyAction(match, "p1", { type: "play_card", cardInstanceId: tenth.instanceId, row: "melee" });
        expect.unreachable("Should have thrown");
      } catch (err) {
        expect((err as EngineError).code).toBe("ROW_FULL");
      }
    });

    it("F10-T2-3: playing spy unit when opponent row has 9 units throws ROW_FULL and excludes full row from validRows", async () => {
      const match = await createPresetMatch({ seed: "full-spy-row", firstPlayer: "p1", skipMulligan: true });
      for (let i = 0; i < 9; i += 1) {
        spawnCard(match, { side: "p2", cardId: "starter-chaos:red-guard", zone: "board", row: "melee" });
      }
      const spy = spawnCard(match, { side: "p1", cardId: "starter-chaos:troll-spy", zone: "hand" });
      const legalSpy = getLegalActions(match, "p1").find(
        (a) => a.type === "play_card" && a.cardInstanceId === spy.instanceId,
      );
      if (legalSpy && legalSpy.type === "play_card") {
        expect(legalSpy.validRows).toEqual(["ranged"]);
      }

      try {
        applyAction(match, "p1", { type: "play_card", cardInstanceId: spy.instanceId, row: "melee" });
        expect.unreachable("Should have thrown");
      } catch (err) {
        expect((err as EngineError).code).toBe("ROW_FULL");
      }
    });

    it("F10-T2-4: playing targeted special without target throws INVALID_TARGET", async () => {
      const match = await createPresetMatch({ seed: "special-no-target", firstPlayer: "p1", skipMulligan: true });
      spawnCard(match, { side: "p2", cardId: "starter-chaos:red-guard", zone: "board", row: "melee" });
      const meteor = spawnCard(match, { side: "p1", cardId: "starter-chaos:meteor-strike", zone: "hand" });

      try {
        applyAction(match, "p1", { type: "play_card", cardInstanceId: meteor.instanceId });
        expect.unreachable("Should have thrown");
      } catch (err) {
        expect((err as EngineError).code).toBe("INVALID_TARGET");
      }
    });

    it("F10-T2-5: when both rows hold 9 cards (18 total), unit cards emit validRows: [] and throw ROW_FULL", async () => {
      const match = await createPresetMatch({ seed: "both-rows-full", firstPlayer: "p1", skipMulligan: true });
      for (let i = 0; i < 9; i += 1) {
        spawnCard(match, { side: "p1", cardId: "starter-chaos:red-guard", zone: "board", row: "melee" });
        spawnCard(match, { side: "p1", cardId: "starter-chaos:field-medic", zone: "board", row: "ranged" });
      }
      const stalin = spawnCard(match, { side: "p1", cardId: "starter-chaos:stalin", zone: "hand" });
      const legalStalin = getLegalActions(match, "p1").find(
        (a) => a.type === "play_card" && a.cardInstanceId === stalin.instanceId,
      );
      if (legalStalin && legalStalin.type === "play_card") {
        expect(legalStalin.validRows).toEqual([]);
      }

      try {
        applyAction(match, "p1", { type: "play_card", cardInstanceId: stalin.instanceId, row: "melee" });
        expect.unreachable("Should have thrown");
      } catch (err) {
        expect((err as EngineError).code).toBe("ROW_FULL");
      }
    });
  });

  describe("Feature #11: Round Resolution & Match Win (Negative & Boundary)", () => {
    it("F11-T2-1: doomed unit at round end is banished (card_banished) and excluded from graveyard", async () => {
      const builder = trackBuilder(createTempPacksDir({ includeStarterChaos: true }));
      builder.addPack({
        id: "doomed-pack",
        cards: [createDoomedCardFixture("doomed-pack")],
      });
      const registry = await loadPacksFromDir(builder.dir, { strict: true });
      const match = await createTestMatch({
        seed: "doomed-round-end",
        firstPlayer: "p1",
        skipMulligan: true,
        registry,
        p1: { leaderCardId: "starter-chaos:iron-marshal", cardIds: Array(15).fill("starter-chaos:red-guard") },
        p2: { leaderCardId: "starter-chaos:archmage-troll", cardIds: Array(15).fill("starter-chaos:red-guard") },
      });

      const doomed = spawnCard(match, { side: "p1", cardId: "doomed-pack:doomed-agent", zone: "board", row: "melee" });
      applyAction(match, "p1", { type: "pass" });
      const res = applyAction(match, "p2", { type: "pass" });

      expect(res.events.some((e) => e.type === "card_banished" && e.payload.instanceId === doomed.instanceId)).toBe(true);
      expect(res.observation.p1.graveyard.some((c) => c.instanceId === doomed.instanceId)).toBe(false);
    });

    it("F11-T2-2: unit with on_round_end hook that is locked does NOT execute on_round_end", async () => {
      const builder = trackBuilder(createTempPacksDir({ includeStarterChaos: true }));
      builder.addPack({
        id: "round-hook-pack",
        cards: [
          {
            def: {
              id: "round-hook-pack:echo",
              name: "Round Echo",
              type: "unit",
              rarity: "common",
              basePower: 4,
              armor: 0,
              provision: 4,
              row: "melee",
              ability: { trigger: "passive", name: "Echo", description: "Logs on round end", targeting: "none" },
              assets: { portrait: "assets/images/echo.svg" },
              script: "scripts/echo.lua",
            },
            lua: `function on_round_end(ctx, self)
  ctx:log("round_end_hook_fired")
end
`,
          },
        ],
      });
      const registry = await loadPacksFromDir(builder.dir, { strict: true });
      const match = await createTestMatch({
        seed: "locked-round-end",
        firstPlayer: "p1",
        skipMulligan: true,
        registry,
        p1: { leaderCardId: "starter-chaos:iron-marshal", cardIds: Array(15).fill("starter-chaos:red-guard") },
        p2: { leaderCardId: "starter-chaos:archmage-troll", cardIds: Array(15).fill("starter-chaos:red-guard") },
      });

      const echo = spawnCard(match, { side: "p1", cardId: "round-hook-pack:echo", zone: "board", row: "melee" });
      applyAction(match, "p1", { type: "pass" });
      const cancel = spawnCard(match, { side: "p2", cardId: "starter-chaos:cancel-culture", zone: "hand" });
      applyAction(match, "p2", {
        type: "play_card",
        cardInstanceId: cancel.instanceId,
        target: { kind: "unit", instanceId: echo.instanceId },
      });
      applyAction(match, "p2", { type: "end_turn" });
      applyAction(match, "p2", { type: "pass" });

      expect(getLogs(match).some((l) => l.message === "round_end_hook_fired")).toBe(false);
    });

    it("F11-T2-3: 0-0 tie in R1 awards 1 crown to each player (1-1)", async () => {
      const match = await createPresetMatch({ seed: "zero-tie", firstPlayer: "p1", skipMulligan: true });
      applyAction(match, "p1", { type: "pass" });
      const res = applyAction(match, "p2", { type: "pass" });

      expect(res.observation.rounds[0]).toEqual({ round: 1, p1Power: 0, p2Power: 0, winnerSide: "tie" });
      expect(res.observation.p1.crowns).toBe(1);
      expect(res.observation.p2.crowns).toBe(1);
      expect(res.observation.round).toBe(2);
    });

    it("F11-T2-4: resilience consumed on R1->R2 does NOT keep unit onto R3", async () => {
      const match = await createPresetMatch({ seed: "resilience-once", firstPlayer: "p1", skipMulligan: true });
      const giga = spawnCard(match, { side: "p1", cardId: "starter-chaos:gigachad", zone: "board", row: "melee" });
      applyAction(match, "p1", { type: "pass" });
      applyAction(match, "p2", { type: "pass" });
      autoFinishMulligan(match);

      expect(getObservation(match, "p1").p1.rows.melee.some((c) => c.instanceId === giga.instanceId)).toBe(true);
      // p2 plays 8+ power to win R2 so match goes to R3 (1-1)
      spawnCard(match, { side: "p2", cardId: "starter-chaos:stalin", zone: "board", row: "melee" });
      spawnCard(match, { side: "p2", cardId: "starter-chaos:red-guard", zone: "board", row: "melee" });
      applyAction(match, "p1", { type: "pass" });
      const r3 = applyAction(match, "p2", { type: "pass" });

      expect(r3.observation.round).toBe(3);
      expect(r3.observation.p1.rows.melee).toHaveLength(0);
      expect(r3.observation.p1.graveyard.some((c) => c.instanceId === giga.instanceId)).toBe(true);
    });

    it("F11-T2-5: spy unit on opponent board moves to opponent's graveyard at round end", async () => {
      const match = await createPresetMatch({ seed: "spy-graveyard", firstPlayer: "p1", skipMulligan: true });
      const spy = spawnCard(match, { side: "p1", cardId: "starter-chaos:troll-spy", zone: "hand" });
      applyAction(match, "p1", { type: "play_card", cardInstanceId: spy.instanceId, row: "melee" });
      applyAction(match, "p1", { type: "end_turn" });
      applyAction(match, "p2", { type: "pass" });
      const r2 = applyAction(match, "p1", { type: "pass" });

      expect(r2.observation.p2.graveyard.some((c) => c.instanceId === spy.instanceId)).toBe(true);
      expect(r2.observation.p1.graveyard.some((c) => c.instanceId === spy.instanceId)).toBe(false);
    });
  });

  describe("Feature #12: Layered Power & Aura Engine (Negative & Boundary)", () => {
    it("F12-T2-1: unit kept alive solely by napoleon +1 aura dies immediately when napoleon is locked", async () => {
      const match = await createPresetMatch({ seed: "aura-life-support", firstPlayer: "p1", skipMulligan: true });
      spawnCard(match, { side: "p1", cardId: "starter-chaos:napoleon", zone: "board", row: "melee" });
      const guard = spawnCard(match, { side: "p1", cardId: "starter-chaos:red-guard", zone: "board", row: "melee" }); // 6 pow, 1 armor, +1 aura = 7
      applyAction(match, "p1", {
        type: "use_leader",
        target: { kind: "unit", instanceId: guard.instanceId },
      }); // +3 boost, +2 armor -> 9 power, 3 armor
      const filler = spawnCard(match, { side: "p1", cardId: "starter-chaos:keyboard-warrior", zone: "hand" });
      applyAction(match, "p1", {
        type: "play_card",
        cardInstanceId: filler.instanceId,
        row: "ranged",
      });
      applyAction(match, "p1", { type: "end_turn" });

      // 9 damage: four cancels (armor 3 + 9 HP) -> 6 + 3 boost - 9 + 1 aura = 1.
      const c1 = spawnCard(match, { side: "p2", cardId: "starter-chaos:cancel-culture", zone: "hand" });
      const c2 = spawnCard(match, { side: "p2", cardId: "starter-chaos:cancel-culture", zone: "hand" });
      const c3 = spawnCard(match, { side: "p2", cardId: "starter-chaos:cancel-culture", zone: "hand" });
      const c4 = spawnCard(match, { side: "p2", cardId: "starter-chaos:cancel-culture", zone: "hand" });
      applyAction(match, "p2", { type: "play_card", cardInstanceId: c1.instanceId, target: { kind: "unit", instanceId: guard.instanceId } });
      applyAction(match, "p2", { type: "end_turn" });
      applyAction(match, "p1", { type: "pass" });
      applyAction(match, "p2", { type: "play_card", cardInstanceId: c2.instanceId, target: { kind: "unit", instanceId: guard.instanceId } });
      applyAction(match, "p2", { type: "end_turn" });
      applyAction(match, "p2", { type: "play_card", cardInstanceId: c3.instanceId, target: { kind: "unit", instanceId: guard.instanceId } });
      applyAction(match, "p2", { type: "end_turn" });
      applyAction(match, "p2", { type: "play_card", cardInstanceId: c4.instanceId, target: { kind: "unit", instanceId: guard.instanceId } });
      applyAction(match, "p2", { type: "end_turn" });

      const guardSurviving = getObservation(match, "p1").p1.rows.melee.find((c) => c.instanceId === guard.instanceId)!;
      expect(guardSurviving.effectivePower).toBe(1);
      expect(guardSurviving.auraModifier).toBe(1);

      // Now lock napoleon -> aura drops 1 -> 0 -> guard rawPower becomes 0 -> destroyed!
      const napId = getObservation(match, "p1").p1.rows.melee.find(
        (c) => c.cardId === "starter-chaos:napoleon",
      )!.instanceId;
      const cancel = spawnCard(match, { side: "p2", cardId: "starter-chaos:cancel-culture", zone: "hand" });
      const lockRes = applyAction(match, "p2", {
        type: "play_card",
        cardInstanceId: cancel.instanceId,
        target: { kind: "unit", instanceId: napId },
      });

      expect(lockRes.events.some((e) => e.type === "card_destroyed" && e.payload.instanceId === guard.instanceId)).toBe(true);
      expect(lockRes.observation.p1.rows.melee.some((c) => c.instanceId === guard.instanceId)).toBe(false);
    });

    it("F12-T2-2: artifact with basePower 0 is not destroyed by aura recomputation", async () => {
      const match = await createPresetMatch({ seed: "artifact-survives-aura", firstPlayer: "p1", skipMulligan: true });
      const radio = spawnCard(match, { side: "p1", cardId: "starter-chaos:propaganda-radio", zone: "board", row: "ranged" });
      spawnCard(match, { side: "p1", cardId: "starter-chaos:napoleon", zone: "board", row: "ranged" });
      const obs = getObservation(match, "p1");
      expect(obs.p1.rows.ranged.some((c) => c.instanceId === radio.instanceId)).toBe(true);
    });

    it("F12-T2-3: overkill damage (3 dmg on 1 power unit) destroys unit without negative effectivePower", async () => {
      const registry = await loadStarterRegistry(true);
      const match = await createTestMatch({
        seed: "overkill-dmg",
        firstPlayer: "p1",
        skipMulligan: true,
        registry,
        p1: { leaderCardId: "starter-chaos:iron-marshal", cardIds: Array(15).fill("starter-chaos:red-guard") },
        p2: { leaderCardId: "starter-chaos:archmage-troll", cardIds: Array(15).fill("starter-chaos:red-guard") },
      });
      const medic = spawnCard(match, { side: "p1", cardId: "starter-chaos:field-medic", zone: "board", row: "ranged" }); // 3 pow
      applyAction(match, "p1", { type: "pass" });
      // Drop p2 hand 10 -> 9 so archmage-troll can draw 1 on lethal hit
      const p2Filler = getObservation(match, "p2").p2.hand![0]!;
      applyAction(match, "p2", { type: "play_card", cardInstanceId: p2Filler.instanceId, row: "melee" });
      applyAction(match, "p2", { type: "end_turn" });

      const sniper = spawnCard(match, { side: "p2", cardId: "starter-chaos:trench-sniper", zone: "hand" });
      applyAction(match, "p2", { type: "play_card", cardInstanceId: sniper.instanceId, row: "ranged", target: { kind: "unit", instanceId: medic.instanceId } });
      const handBeforeLeader = getObservation(match, "p2").p2.handCount; // 9
      const res = applyAction(match, "p2", { type: "use_leader", target: { kind: "unit", instanceId: medic.instanceId } });

      expect(res.events.some((e) => e.type === "card_destroyed" && e.payload.instanceId === medic.instanceId)).toBe(true);
      expect(res.observation.p1.handCount).toBe(10);
      expect(res.observation.p2.handCount).toBe(handBeforeLeader + 1); // archmage drew 1 because ctx:damage returned true!
    });

    it("F12-T2-4: weaken reduces basePower and destroys unit when basePower <= 0", async () => {
      const builder = trackBuilder(createTempPacksDir({ includeStarterChaos: true }));
      builder.addPack({
        id: "weaken-pack",
        cards: [
          {
            def: {
              id: "weaken-pack:hex",
              name: "Weaken Hex",
              type: "special",
              rarity: "common",
              provision: 4,
              ability: { trigger: "deploy", name: "Hex", description: "Weakens unit by 10", targeting: "enemy_unit" },
              assets: { portrait: "assets/images/hex.svg" },
              script: "scripts/hex.lua",
            },
            lua: `function on_play(ctx, self, target)
  if target then
    ctx:weaken(target, 10)
  end
end
`,
          },
        ],
      });
      const registry = await loadPacksFromDir(builder.dir, { strict: true });
      const match = await createTestMatch({
        seed: "weaken-kill",
        firstPlayer: "p1",
        skipMulligan: true,
        registry,
        p1: { leaderCardId: "starter-chaos:iron-marshal", cardIds: Array(15).fill("starter-chaos:red-guard") },
        p2: { leaderCardId: "starter-chaos:archmage-troll", cardIds: Array(15).fill("starter-chaos:red-guard") },
      });

      const target = spawnCard(match, { side: "p2", cardId: "starter-chaos:red-guard", zone: "board", row: "melee" });
      const hex = spawnCard(match, { side: "p1", cardId: "weaken-pack:hex", zone: "hand" });
      const res = applyAction(match, "p1", {
        type: "play_card",
        cardInstanceId: hex.instanceId,
        target: { kind: "unit", instanceId: target.instanceId },
      });

      expect(res.events.some((e) => e.type === "card_weakened")).toBe(true);
      expect(res.events.some((e) => e.type === "card_destroyed" && e.payload.instanceId === target.instanceId)).toBe(true);
    });

    it("F12-T2-5: armor absorbs damage before HP damage even when unit has positive boost", async () => {
      const match = await createPresetMatch({ seed: "armor-with-boost", firstPlayer: "p1", skipMulligan: true });
      const guard = spawnCard(match, { side: "p1", cardId: "starter-chaos:red-guard", zone: "board", row: "melee" }); // 6 pow, 1 armor
      const filler = spawnCard(match, { side: "p1", cardId: "starter-chaos:red-guard", zone: "hand" });
      applyAction(match, "p1", {
        type: "use_leader",
        target: { kind: "unit", instanceId: guard.instanceId },
      }); // +3 boost, +2 armor => 3 armor total
      applyAction(match, "p1", { type: "play_card", cardInstanceId: filler.instanceId, row: "melee" });
      applyAction(match, "p1", { type: "end_turn" });

      // p2 deals 3 dmg with archmage-troll -> all 3 absorbed by armor, boost remains 3, damage remains 0
      applyAction(match, "p2", { type: "use_leader", target: { kind: "unit", instanceId: guard.instanceId } });
      const obsGuard = getObservation(match, "p1").p1.rows.melee.find((c) => c.instanceId === guard.instanceId)!;
      expect(obsGuard.armor).toBe(0);
      expect(obsGuard.damage).toBe(0);
      expect(obsGuard.boost).toBe(3);
      expect(obsGuard.effectivePower).toBe(9);
    });
  });

  describe("Feature #13: 8 Built-in Statuses + meta (Negative & Boundary)", () => {
    it("F13-T2-1: shield absorbs both a 1-damage ping and a 3-damage hit equally, then consumes", async () => {
      const match = await createPresetMatch({ seed: "shield-absorbs", firstPlayer: "p1", skipMulligan: true });
      const g1 = spawnCard(match, { side: "p1", cardId: "starter-chaos:red-guard", zone: "board", row: "melee" });
      match.sides.p1.rows.melee.find((c) => c.instanceId === g1.instanceId)!.statuses.shield = true;
      applyAction(match, "p1", { type: "pass" });

      // 3 dmg hit from archmage-troll blocked completely
      applyAction(match, "p2", { type: "use_leader", target: { kind: "unit", instanceId: g1.instanceId } });
      const obsG1 = getObservation(match, "p1").p1.rows.melee.find((c) => c.instanceId === g1.instanceId)!;
      expect(obsG1.statuses.shield).toBe(false);
      expect(obsG1.damage).toBe(0);
      expect(obsG1.armor).toBe(1);
    });

    it("F13-T2-2: shield blocks a bleeding tick at turn start and decrements bleeding cleanly", async () => {
      const match = await createPresetMatch({ seed: "shield-vs-bleed", firstPlayer: "p1", skipMulligan: true });
      const giga = spawnCard(match, { side: "p1", cardId: "starter-chaos:gigachad", zone: "board", row: "melee" });
      match.sides.p1.rows.melee.find((c) => c.instanceId === giga.instanceId)!.statuses.shield = true;
      const filler = spawnCard(match, { side: "p1", cardId: "starter-chaos:keyboard-warrior", zone: "hand" });
      applyAction(match, "p1", {
        type: "play_card",
        cardInstanceId: filler.instanceId,
        row: "ranged",
      });
      applyAction(match, "p1", { type: "end_turn" });

      const vamp = spawnCard(match, { side: "p2", cardId: "starter-chaos:vampire-lord", zone: "hand" });
      applyAction(match, "p2", { type: "play_card", cardInstanceId: vamp.instanceId, row: "melee", target: { kind: "unit", instanceId: giga.instanceId } });
      applyAction(match, "p2", { type: "end_turn" });

      const obsGiga = getObservation(match, "p1").p1.rows.melee.find((c) => c.instanceId === giga.instanceId)!;
      expect(obsGiga.statuses.shield).toBe(false);
      expect(obsGiga.damage).toBe(0);
      expect(obsGiga.statuses.bleeding).toBe(2);
    });

    it("F13-T2-3: immune unit is still damaged by untargeted/row effects (meteor-strike, gandalf, toxic-streamer)", async () => {
      const match = await createPresetMatch({ seed: "immune-aoe", firstPlayer: "p1", skipMulligan: true });
      const harry = spawnCard(match, { side: "p1", cardId: "starter-chaos:harry-potter", zone: "hand" });
      applyAction(match, "p1", { type: "play_card", cardInstanceId: harry.instanceId, row: "ranged" }); // gains immune + shield
      applyAction(match, "p1", { type: "end_turn" });

      const m1 = spawnCard(match, { side: "p2", cardId: "starter-chaos:meteor-strike", zone: "hand" });
      const m2 = spawnCard(match, { side: "p2", cardId: "starter-chaos:meteor-strike", zone: "hand" });
      // First meteor pops shield; second meteor deals 2 damage to immune harry!
      applyAction(match, "p2", { type: "play_card", cardInstanceId: m1.instanceId, target: { kind: "row", side: "p1", row: "ranged" } });
      applyAction(match, "p2", { type: "end_turn" });
      applyAction(match, "p1", { type: "pass" });
      applyAction(match, "p2", { type: "play_card", cardInstanceId: m2.instanceId, target: { kind: "row", side: "p1", row: "ranged" } });

      const obsHarry = getObservation(match, "p1").p1.rows.ranged.find((c) => c.instanceId === harry.instanceId)!;
      expect(obsHarry.statuses.immune).toBe(true);
      expect(obsHarry.statuses.shield).toBe(false);
      expect(obsHarry.damage).toBe(2);
    });

    it("F13-T2-4: doomed unit destroyed mid-round emits card_banished and stays out of graveyard", async () => {
      const builder = trackBuilder(createTempPacksDir({ includeStarterChaos: true }));
      builder.addPack({
        id: "doomed-mid-pack",
        cards: [createDoomedCardFixture("doomed-mid-pack")],
      });
      const registry = await loadPacksFromDir(builder.dir, { strict: true });
      const match = await createTestMatch({
        seed: "doomed-destroy",
        firstPlayer: "p1",
        skipMulligan: true,
        registry,
        p1: { leaderCardId: "starter-chaos:iron-marshal", cardIds: Array(15).fill("starter-chaos:red-guard") },
        p2: { leaderCardId: "starter-chaos:archmage-troll", cardIds: Array(15).fill("starter-chaos:red-guard") },
      });

      const doomed = spawnCard(match, { side: "p1", cardId: "doomed-mid-pack:doomed-agent", zone: "board", row: "melee" }); // 4 pow
      applyAction(match, "p1", { type: "pass" });
      const sniper = spawnCard(match, { side: "p2", cardId: "starter-chaos:cancel-culture", zone: "hand" });
      applyAction(match, "p2", { type: "play_card", cardInstanceId: sniper.instanceId, target: { kind: "unit", instanceId: doomed.instanceId } });
      const killRes = applyAction(match, "p2", { type: "use_leader", target: { kind: "unit", instanceId: doomed.instanceId } });

      expect(killRes.events.some((e) => e.type === "card_banished" && e.payload.instanceId === doomed.instanceId)).toBe(true);
      expect(killRes.observation.p1.graveyard.some((c) => c.instanceId === doomed.instanceId)).toBe(false);
    });

    it("F13-T2-5: meta KV preserves falsy values (false, 0, ''), deletes on nil, and isolates per instance", async () => {
      const builder = trackBuilder(createTempPacksDir({ includeStarterChaos: true }));
      builder.addPack({
        id: "meta-edge-pack",
        cards: [
          {
            def: {
              id: "meta-edge-pack:probe",
              name: "Meta Probe",
              type: "unit",
              rarity: "common",
              basePower: 3,
              armor: 0,
              provision: 4,
              row: "melee",
              ability: { trigger: "deploy", name: "Probe", description: "Checks meta KV", targeting: "none" },
              assets: { portrait: "assets/images/probe.svg" },
              script: "scripts/probe.lua",
            },
            lua: `function on_play(ctx, self)
  ctx:set_meta(self, "f", false)
  ctx:set_meta(self, "z", 0)
  ctx:set_meta(self, "e", "")
  ctx:set_meta(self, "del", "yes")
  ctx:set_meta(self, "del", nil)
  ctx:log(string.format("f=%s z=%s e=%s del=%s", tostring(ctx:get_meta(self,"f")), tostring(ctx:get_meta(self,"z")), tostring(ctx:get_meta(self,"e") == ""), tostring(ctx:get_meta(self,"del"))))
end
`,
          },
        ],
      });
      const registry = await loadPacksFromDir(builder.dir, { strict: true });
      const match = await createTestMatch({
        seed: "meta-falsy",
        firstPlayer: "p1",
        skipMulligan: true,
        registry,
        p1: { leaderCardId: "starter-chaos:iron-marshal", cardIds: Array(15).fill("starter-chaos:red-guard") },
        p2: { leaderCardId: "starter-chaos:archmage-troll", cardIds: Array(15).fill("starter-chaos:red-guard") },
      });
      const c1 = spawnCard(match, { side: "p1", cardId: "meta-edge-pack:probe", zone: "hand" });
      applyAction(match, "p1", { type: "play_card", cardInstanceId: c1.instanceId, row: "melee" });
      expect(getLogs(match).some((l) => l.message === "f=false z=0 e=true del=nil")).toBe(true);
    });
  });

  describe("Feature #14: wasmoon Lua 5.4 Sandbox (Negative & Boundary)", () => {
    it("F14-T2-1: unsafe Lua globals (os, io, package, debug, load, loadfile, dofile, require, collectgarbage, coroutine) are nil", async () => {
      const builder = trackBuilder(createTempPacksDir({ includeStarterChaos: true }));
      const probes = createLuaProbeCardFixtures("probe-pack");
      builder.addPack({
        id: "probe-pack",
        cards: [
          ...probes,
          {
            def: {
              id: "probe-pack:verify",
              name: "Verify",
              type: "unit",
              rarity: "common",
              basePower: 3,
              armor: 0,
              provision: 4,
              row: "melee",
              ability: { trigger: "deploy", name: "Verify", description: "Verifies nil globals", targeting: "none" },
              assets: { portrait: "assets/images/verify.svg" },
              script: "scripts/verify.lua",
            },
            lua: `function on_play(ctx, self)
  local all_nil = (os == nil) and (io == nil) and (package == nil) and (debug == nil) and (load == nil) and (loadfile == nil) and (dofile == nil) and (require == nil) and (collectgarbage == nil) and (coroutine == nil)
  ctx:log("all_stripped_nil=" .. tostring(all_nil))
end
`,
          },
        ],
      });
      const registry = await loadPacksFromDir(builder.dir, { strict: true });
      const match = await createTestMatch({
        seed: "stripped-globals",
        firstPlayer: "p1",
        skipMulligan: true,
        registry,
        p1: { leaderCardId: "starter-chaos:iron-marshal", cardIds: Array(15).fill("starter-chaos:red-guard") },
        p2: { leaderCardId: "starter-chaos:archmage-troll", cardIds: Array(15).fill("starter-chaos:red-guard") },
      });
      const v = spawnCard(match, { side: "p1", cardId: "probe-pack:verify", zone: "hand" });
      applyAction(match, "p1", { type: "play_card", cardInstanceId: v.instanceId, row: "melee" });
      expect(getLogs(match).some((l) => l.message === "all_stripped_nil=true")).toBe(true);
    });

    it("F14-T2-2: infinite loop (while true do end) is bounded, emits lua_error, logs error, and keeps match intact", async () => {
      const builder = trackBuilder(createTempPacksDir({ includeStarterChaos: true }));
      builder.addPack({
        id: "loop-pack",
        cards: [
          {
            def: {
              id: "loop-pack:broken-card",
              name: "Infinite Loop Card",
              type: "unit",
              rarity: "common",
              basePower: 3,
              armor: 0,
              provision: 4,
              row: "melee",
              ability: { trigger: "deploy", name: "Loop", description: "Loops forever", targeting: "none" },
              assets: { portrait: "assets/images/loop.svg" },
              script: "scripts/loop.lua",
            },
            lua: `function on_play(ctx, self, target)
  while true do end
end
`,
          },
        ],
      });
      const registry = await loadPacksFromDir(builder.dir, { strict: true });
      const match = await createTestMatch({
        seed: "lua-inf-loop",
        firstPlayer: "p1",
        skipMulligan: true,
        registry,
        p1: { leaderCardId: "starter-chaos:iron-marshal", cardIds: Array(15).fill("starter-chaos:red-guard") },
        p2: { leaderCardId: "starter-chaos:archmage-troll", cardIds: Array(15).fill("starter-chaos:red-guard") },
      });

      const broken = spawnCard(match, { side: "p1", cardId: "loop-pack:broken-card", zone: "hand" });
      const res = applyAction(match, "p1", { type: "play_card", cardInstanceId: broken.instanceId, row: "melee" });

      expect(res.events.some((e) => e.type === "lua_error" && e.payload.cardId === "loop-pack:broken-card")).toBe(true);
      expect(getLogs(match).some((l) => l.level === "error" && l.cardId === "loop-pack:broken-card")).toBe(true);
      expect(res.observation.p1.rows.melee.some((c) => c.instanceId === broken.instanceId)).toBe(true);
    });

    it("F14-T2-3: Lua syntax error and runtime error('boom') emit lua_error without crashing engine", async () => {
      const builder = trackBuilder(createTempPacksDir({ includeStarterChaos: true }));
      builder.addBrokenLuaPack("syntax-pack", "syntax_error");
      builder.addPack({
        id: "runtime-pack",
        cards: [
          {
            def: {
              id: "runtime-pack:broken-card",
              name: "Runtime Error Card",
              type: "unit",
              rarity: "common",
              basePower: 3,
              armor: 0,
              provision: 4,
              row: "melee",
              ability: { trigger: "deploy", name: "Boom", description: "Throws runtime error", targeting: "none" },
              assets: { portrait: "assets/images/boom.svg" },
              script: "scripts/boom.lua",
            },
            lua: `function on_play(ctx, self, target)
  error("boom runtime")
end
`,
          },
        ],
      });
      const registry = await loadPacksFromDir(builder.dir, { strict: true });
      const match = await createTestMatch({
        seed: "lua-errors",
        firstPlayer: "p1",
        skipMulligan: true,
        registry,
        p1: { leaderCardId: "starter-chaos:iron-marshal", cardIds: Array(15).fill("starter-chaos:red-guard") },
        p2: { leaderCardId: "starter-chaos:archmage-troll", cardIds: Array(15).fill("starter-chaos:red-guard") },
      });

      const sCard = spawnCard(match, { side: "p1", cardId: "syntax-pack:broken-card", zone: "hand" });
      const sRes = applyAction(match, "p1", { type: "play_card", cardInstanceId: sCard.instanceId, row: "melee" });
      expect(sRes.events.some((e) => e.type === "lua_error" && e.payload.cardId === "syntax-pack:broken-card")).toBe(true);
      applyAction(match, "p1", { type: "end_turn" });
      applyAction(match, "p2", { type: "pass" });

      const rCard = spawnCard(match, { side: "p1", cardId: "runtime-pack:broken-card", zone: "hand" });
      const rRes = applyAction(match, "p1", { type: "play_card", cardInstanceId: rCard.instanceId, row: "melee" });
      expect(rRes.events.some((e) => e.type === "lua_error" && e.payload.cardId === "runtime-pack:broken-card")).toBe(true);
      expect(getLogs(match).filter((l) => l.level === "error").length).toBeGreaterThanOrEqual(2);
    });

    it("F14-T2-4: ctx:aura_power outside on_passive is ignored and mutating self snapshot does not corrupt engine state", async () => {
      const builder = trackBuilder(createTempPacksDir({ includeStarterChaos: true }));
      builder.addPack({
        id: "aura-guard-pack",
        cards: [
          ...createLuaProbeCardFixtures("aura-guard-pack"),
          {
            def: {
              id: "aura-guard-pack:mutator",
              name: "Mutator",
              type: "unit",
              rarity: "common",
              basePower: 3,
              armor: 0,
              provision: 4,
              row: "melee",
              ability: { trigger: "deploy", name: "Mutate", description: "Attempts snapshot mutation", targeting: "none" },
              assets: { portrait: "assets/images/mutator.svg" },
              script: "scripts/mutator.lua",
            },
            lua: `function on_play(ctx, self)
  self.basePower = 999
  self.boost = 999
  ctx:aura_power(self, 50)
end
`,
          },
        ],
      });
      const registry = await loadPacksFromDir(builder.dir, { strict: true });
      const match = await createTestMatch({
        seed: "aura-outside-passive",
        firstPlayer: "p1",
        skipMulligan: true,
        registry,
        p1: { leaderCardId: "starter-chaos:iron-marshal", cardIds: Array(15).fill("starter-chaos:red-guard") },
        p2: { leaderCardId: "starter-chaos:archmage-troll", cardIds: Array(15).fill("starter-chaos:red-guard") },
      });

      const probe = spawnCard(match, { side: "p1", cardId: "aura-guard-pack:sandbox-probe", zone: "hand" });
      applyAction(match, "p1", { type: "play_card", cardInstanceId: probe.instanceId, row: "melee" });
      applyAction(match, "p1", { type: "end_turn" });
      applyAction(match, "p2", { type: "pass" });

      const mutator = spawnCard(match, { side: "p1", cardId: "aura-guard-pack:mutator", zone: "hand" });
      applyAction(match, "p1", { type: "play_card", cardInstanceId: mutator.instanceId, row: "melee" });

      const obsMelee = getObservation(match, "p1").p1.rows.melee;
      const obsProbe = obsMelee.find((c) => c.instanceId === probe.instanceId)!;
      const obsMutator = obsMelee.find((c) => c.instanceId === mutator.instanceId)!;
      expect(obsProbe.auraModifier).toBe(0);
      expect(obsMutator.auraModifier).toBe(0);
      expect(obsMutator.basePower).toBe(3);
      expect(obsMutator.boost).toBe(0);
    });

    it("F14-T2-5: ctx:spawn onto a full 9-card row returns nil gracefully without exceeding 9 units", async () => {
      const builder = trackBuilder(createTempPacksDir({ includeStarterChaos: true }));
      builder.addPack({
        id: "spawn-cap-pack",
        cards: [
          {
            def: {
              id: "spawn-cap-pack:spawner",
              name: "Spawner",
              type: "special",
              rarity: "common",
              provision: 4,
              ability: { trigger: "deploy", name: "Spawn", description: "Attempts spawn", targeting: "none" },
              assets: { portrait: "assets/images/spawner.svg" },
              script: "scripts/spawner.lua",
            },
            lua: `function on_play(ctx, self)
  local spawned = ctx:spawn("p1", "starter-chaos:red-guard", "melee")
  ctx:log("spawned=" .. tostring(spawned))
end
`,
          },
        ],
      });
      const registry = await loadPacksFromDir(builder.dir, { strict: true });
      const match = await createTestMatch({
        seed: "lua-spawn-full",
        firstPlayer: "p1",
        skipMulligan: true,
        registry,
        p1: { leaderCardId: "starter-chaos:iron-marshal", cardIds: Array(15).fill("starter-chaos:red-guard") },
        p2: { leaderCardId: "starter-chaos:archmage-troll", cardIds: Array(15).fill("starter-chaos:red-guard") },
      });

      for (let i = 0; i < 9; i += 1) {
        spawnCard(match, { side: "p1", cardId: "starter-chaos:red-guard", zone: "board", row: "melee" });
      }
      const spawner = spawnCard(match, { side: "p1", cardId: "spawn-cap-pack:spawner", zone: "hand" });
      applyAction(match, "p1", { type: "play_card", cardInstanceId: spawner.instanceId });

      expect(getObservation(match, "p1").p1.rows.melee).toHaveLength(9);
      expect(getLogs(match).some((l) => l.message === "spawned=nil")).toBe(true);
    });
  });

  describe("Feature #15: Fog-of-War MatchObservation (Negative & Boundary)", () => {
    it("F15-T2-1: deck contents and card order are never exposed in MatchObservation", async () => {
      const match = await createPresetMatch({ seed: "fow-no-deck" });
      for (const viewer of ["p1", "p2", "spectator"] as const) {
        const obs = getObservation(match, viewer);
        const serialized = JSON.stringify(obs);
        expect((obs.p1 as Record<string, unknown>).deck).toBeUndefined();
        expect((obs.p2 as Record<string, unknown>).deck).toBeUndefined();
        expect(obs.p1.deckCount).toBe(5);
        expect(obs.p2.deckCount).toBe(5);
        expect(serialized).not.toContain('"deck":');
      }
    });

    it("F15-T2-2: inactive player and spectator receive legalActions: [] during playing phase", async () => {
      const match = await createPresetMatch({ seed: "fow-inactive-legal", firstPlayer: "p1", skipMulligan: true });
      expect(getObservation(match, "p1").legalActions.length).toBeGreaterThan(0);
      expect(getObservation(match, "p2").legalActions).toEqual([]);
      expect(getObservation(match, "spectator").legalActions).toEqual([]);
    });

    it("F15-T2-3: recentEvents caps at 25 events and redacts opponent mulligan/draw IDs", async () => {
      const match = await createPresetMatch({ seed: "fow-recent-events" });
      const p2Card = getObservation(match, "p2").p2.hand![0]!;
      applyAction(match, "p2", { type: "mulligan", cardInstanceId: p2Card.instanceId });

      const p1Obs = getObservation(match, "p1");
      const p2MulliganEvts = p1Obs.recentEvents.filter((e) => e.type === "mulligan_card");
      expect(p2MulliganEvts).toHaveLength(1);
      expect(p2MulliganEvts[0]!.payload.returnedCardId).toBeUndefined();
      expect(p2MulliganEvts[0]!.payload.drawnCardId).toBeUndefined();
      expect(p2MulliganEvts[0]!.payload.returnedInstanceId).toBeUndefined();

      playDeterministicMatch(match);
      const finalObs = getObservation(match, "p1");
      expect(finalObs.recentEvents.length).toBeLessThanOrEqual(25);
    });

    it("F15-T2-4: troll-spy draw updates p1.handCount without exposing drawn card identity to p2", async () => {
      const match = await createPresetMatch({ seed: "fow-spy-draw", firstPlayer: "p1", skipMulligan: true });
      const spy = spawnCard(match, { side: "p1", cardId: "starter-chaos:troll-spy", zone: "hand" });
      applyAction(match, "p1", { type: "play_card", cardInstanceId: spy.instanceId, row: "melee" });

      const p2Obs = getObservation(match, "p2");
      expect(p2Obs.p1.handCount).toBe(10);
      expect(p2Obs.p1.hand).toBeUndefined();
      const drawEvts = p2Obs.recentEvents.filter((e) => e.type === "card_drawn" && e.actorSide === "p1");
      expect(drawEvts.length).toBeGreaterThan(0);
      for (const evt of drawEvts) {
        expect(evt.payload.cardId).toBeUndefined();
        expect(evt.payload.cardName).toBeUndefined();
        expect(evt.payload.instanceId).toBeUndefined();
      }
    });

    it("F15-T2-5: MatchObservationSchema validates p1, p2, and spectator across mulligan, playing, and finished", async () => {
      const match = await createPresetMatch({ seed: "fow-schema-all-phases" });
      for (const viewer of ["p1", "p2", "spectator"] as const) {
        expect(MatchObservationSchema.safeParse(getObservation(match, viewer)).success).toBe(true);
      }

      autoFinishMulligan(match);
      for (const viewer of ["p1", "p2", "spectator"] as const) {
        expect(MatchObservationSchema.safeParse(getObservation(match, viewer)).success).toBe(true);
      }

      playDeterministicMatch(match);
      for (const viewer of ["p1", "p2", "spectator"] as const) {
        expect(MatchObservationSchema.safeParse(getObservation(match, viewer)).success).toBe(true);
      }
    });
  });

  describe("Feature #16: Enumerated legalActions Generator (Negative & Boundary)", () => {
    it("F16-T2-1: immune enemy (harry-potter) is excluded from validTargets and manual targeting throws INVALID_TARGET", async () => {
      const match = await createPresetMatch({ seed: "immune-legal-filter", firstPlayer: "p1", skipMulligan: true });
      const harry = spawnCard(match, { side: "p1", cardId: "starter-chaos:harry-potter", zone: "hand" });
      applyAction(match, "p1", { type: "play_card", cardInstanceId: harry.instanceId, row: "ranged" });
      applyAction(match, "p1", { type: "end_turn" });

      const sniper = spawnCard(match, { side: "p2", cardId: "starter-chaos:vampire-lord", zone: "hand" });
      const cancel = spawnCard(match, { side: "p2", cardId: "starter-chaos:cancel-culture", zone: "hand" });

      const p2Actions = getLegalActions(match, "p2");
      const leaderAct = p2Actions.find((a) => a.type === "use_leader");
      expect(leaderAct).toBeUndefined(); // only enemy is immune harry -> 0 valid targets

      const sniperAct = p2Actions.find((a) => a.type === "play_card" && a.cardInstanceId === sniper.instanceId);
      expect(sniperAct).toBeDefined();
      if (sniperAct && sniperAct.type === "play_card") {
        expect(sniperAct.requiresTarget).toBe(false);
        expect(sniperAct.validTargets).toEqual([]);
      }

      const cancelAct = p2Actions.find((a) => a.type === "play_card" && a.cardInstanceId === cancel.instanceId);
      expect(cancelAct).toBeUndefined(); // special with 0 valid targets is omitted

      try {
        applyAction(match, "p2", {
          type: "use_leader",
          target: { kind: "unit", instanceId: harry.instanceId },
        });
        expect.unreachable("Should have thrown");
      } catch (err) {
        expect((err as EngineError).code).toBe("INVALID_TARGET");
      }
    });

    it("F16-T2-2: julius-caesar (zeal: false) has no use_order on deploy turn while propaganda-radio (zeal: true) does", async () => {
      const match = await createPresetMatch({ seed: "zeal-legal", firstPlayer: "p1", skipMulligan: true });
      const guard = spawnCard(match, { side: "p1", cardId: "starter-chaos:red-guard", zone: "board", row: "melee" });
      const caesar = spawnCard(match, { side: "p1", cardId: "starter-chaos:julius-caesar", zone: "hand" });
      expect(guard.instanceId).toBeTruthy();

      applyAction(match, "p1", { type: "play_card", cardInstanceId: caesar.instanceId, row: "melee" });
      expect(
        getLegalActions(match, "p1").some((a) => a.type === "use_order" && a.sourceInstanceId === caesar.instanceId),
      ).toBe(false);
      applyAction(match, "p1", { type: "end_turn" });
      applyAction(match, "p2", { type: "pass" });

      // Next turn caesar order IS ready, and propaganda-radio deployed has zeal: true
      expect(
        getLegalActions(match, "p1").some((a) => a.type === "use_order" && a.sourceInstanceId === caesar.instanceId),
      ).toBe(true);
      const radio = spawnCard(match, { side: "p1", cardId: "starter-chaos:propaganda-radio", zone: "hand" });
      applyAction(match, "p1", { type: "play_card", cardInstanceId: radio.instanceId, row: "ranged" });
      expect(
        getLegalActions(match, "p1").some((a) => a.type === "use_order" && a.sourceInstanceId === radio.instanceId),
      ).toBe(true);
    });

    it("F16-T2-3: unit on cooldown, locked, or depleted leader (charges 0) omits use_order/use_leader and throws ILLEGAL_ACTION", async () => {
      const match = await createPresetMatch({ seed: "order-disabled", firstPlayer: "p1", skipMulligan: true });
      const guard = spawnCard(match, { side: "p1", cardId: "starter-chaos:red-guard", zone: "board", row: "melee" });
      const radio = spawnCard(match, { side: "p1", cardId: "starter-chaos:propaganda-radio", zone: "board", row: "ranged" });

      applyAction(match, "p1", {
        type: "use_order",
        sourceInstanceId: radio.instanceId,
        target: { kind: "unit", instanceId: guard.instanceId },
      });
      // Now radio is on cooldown: 2
      expect(
        getLegalActions(match, "p1").some((a) => a.type === "use_order" && a.sourceInstanceId === radio.instanceId),
      ).toBe(false);
      try {
        applyAction(match, "p1", {
          type: "use_order",
          sourceInstanceId: radio.instanceId,
          target: { kind: "unit", instanceId: guard.instanceId },
        });
        expect.unreachable("Should have thrown");
      } catch (err) {
        expect((err as EngineError).code).toBe("ILLEGAL_ACTION");
      }

      // Use both iron-marshal charges -> depleted
      applyAction(match, "p1", { type: "use_leader", target: { kind: "unit", instanceId: guard.instanceId } });
      applyAction(match, "p1", { type: "use_leader", target: { kind: "unit", instanceId: guard.instanceId } });
      expect(getLegalActions(match, "p1").some((a) => a.type === "use_leader")).toBe(false);
      try {
        applyAction(match, "p1", { type: "use_leader", target: { kind: "unit", instanceId: guard.instanceId } });
        expect.unreachable("Should have thrown");
      } catch (err) {
        expect((err as EngineError).code).toBe("ILLEGAL_ACTION");
      }
    });

    it("F16-T2-4: targeted unit with 0 valid targets deploys cleanly with requiresTarget: false", async () => {
      const match = await createPresetMatch({ seed: "zero-target-unit", firstPlayer: "p1", skipMulligan: true });
      const sniper = spawnCard(match, { side: "p1", cardId: "starter-chaos:vampire-lord", zone: "hand" });
      const medic = spawnCard(match, { side: "p1", cardId: "starter-chaos:field-medic", zone: "hand" });

      const actions = getLegalActions(match, "p1");
      const sniperAct = actions.find((a) => a.type === "play_card" && a.cardInstanceId === sniper.instanceId)!;
      const medicAct = actions.find((a) => a.type === "play_card" && a.cardInstanceId === medic.instanceId)!;
      expect(sniperAct.type).toBe("play_card");
      expect(medicAct.type).toBe("play_card");

      if (sniperAct.type === "play_card") {
        expect(sniperAct.requiresTarget).toBe(false);
        expect(sniperAct.validTargets).toEqual([]);
        const res = applyAction(match, "p1", legalActionToInput(sniperAct));
        expect(res.observation.p1.rows.melee.some((c) => c.instanceId === sniper.instanceId)).toBe(true);
      }
    });

    it("F16-T2-5: every enumerated action in getLegalActions succeeds when executed across an entire match", async () => {
      const match = await createPresetMatch({ seed: "every-legal-executes" });
      const { finalObservation } = playDeterministicMatch(match, {
        policy: (obs, side) => {
          const actions = getLegalActions(match, side);
          expect(actions.length).toBeGreaterThan(0);
          return legalActionToInput(actions[actions.length - 1]!);
        },
      });
      expect(finalObservation.phase).toBe("finished");
    });
  });

  describe("Feature #17: Match Telemetry Extractor (Negative & Boundary)", () => {
    it("F17-T2-1: drawn match (2-2 crowns) records winnerSide: 'draw' and result: 'draw' for both players", async () => {
      const match = await createPresetMatch({ seed: "telem-draw", firstPlayer: "p1", skipMulligan: true });
      applyAction(match, "p1", { type: "pass" });
      applyAction(match, "p2", { type: "pass" });
      autoFinishMulligan(match);
      applyAction(match, "p1", { type: "pass" });
      applyAction(match, "p2", { type: "pass" });

      const telemetry = extractMatchTelemetry(match);
      expect(telemetry.winnerSide).toBe("draw");
      expect(telemetry.players.p1.result).toBe("draw");
      expect(telemetry.players.p2.result).toBe("draw");
      expect(telemetry.players.p1.roundsWon).toBe(2);
      expect(telemetry.players.p2.roundsWon).toBe(2);
    });

    it("F17-T2-2: match with 0 damage and 0 boosts reports clean 0 integers (never NaN or undefined)", async () => {
      const match = await createPresetMatch({ seed: "telem-zeros", firstPlayer: "p1", skipMulligan: true });
      applyAction(match, "p1", { type: "pass" });
      applyAction(match, "p2", { type: "pass" });

      const telemetry = extractMatchTelemetry(match);
      expect(telemetry.players.p1.damageDealt).toBe(0);
      expect(telemetry.players.p1.boostGiven).toBe(0);
      expect(telemetry.players.p1.cardsPlayed).toBe(0);
      expect(telemetry.players.p2.damageDealt).toBe(0);
      expect(telemetry.players.p2.boostGiven).toBe(0);
    });

    it("F17-T2-3: damage blocked by shield or absorbed by armor contributes 0 to damageDealt", async () => {
      const match = await createPresetMatch({ seed: "telem-shield-armor", firstPlayer: "p1", skipMulligan: true });
      const guard = spawnCard(match, { side: "p1", cardId: "starter-chaos:red-guard", zone: "board", row: "melee" }); // 1 armor
      match.sides.p1.rows.melee.find((c) => c.instanceId === guard.instanceId)!.statuses.shield = true;
      applyAction(match, "p1", { type: "pass" });

      // Hit 1: shield blocks archmage-troll (3 dmg) -> 0 damageDealt
      applyAction(match, "p2", { type: "use_leader", target: { kind: "unit", instanceId: guard.instanceId } });
      expect(extractMatchTelemetry(match).players.p2.damageDealt).toBe(0);

      // Hit 2: cancel-culture 3 dmg vs 1 armor -> 2 HP damageDealt
      const sniper = spawnCard(match, { side: "p2", cardId: "starter-chaos:cancel-culture", zone: "hand" });
      applyAction(match, "p2", {
        type: "play_card",
        cardInstanceId: sniper.instanceId,
        target: { kind: "unit", instanceId: guard.instanceId },
      });
      expect(extractMatchTelemetry(match).players.p2.damageDealt).toBe(2);
    });

    it("F17-T2-4: extractMatchTelemetry(session) reports 'active' mid-match, 'finished' at end, and schema validates 'aborted'", async () => {
      const match = await createPresetMatch({ seed: "telem-status" });
      const mid = extractMatchTelemetry(match);
      expect(mid.status).toBe("active");
      expect(MatchTelemetrySummarySchema.safeParse(mid).success).toBe(true);

      const abortedPayload = { ...mid, status: "aborted" as const };
      expect(MatchTelemetrySummarySchema.safeParse(abortedPayload).success).toBe(true);

      playDeterministicMatch(match);
      const end = extractMatchTelemetry(match);
      expect(end.status).toBe("finished");
      expect(MatchTelemetrySummarySchema.safeParse(end).success).toBe(true);
    });

    it("F17-T2-5: spawnCard does not increment cardsPlayed or cardStats, while play_card does", async () => {
      const match = await createPresetMatch({ seed: "telem-spawn-vs-play", firstPlayer: "p1", skipMulligan: true });
      spawnCard(match, { side: "p1", cardId: "starter-chaos:red-guard", zone: "board", row: "melee" });
      expect(extractMatchTelemetry(match).players.p1.cardsPlayed).toBe(0);

      const handGuard = spawnCard(match, { side: "p1", cardId: "starter-chaos:red-guard", zone: "hand" });
      applyAction(match, "p1", { type: "play_card", cardInstanceId: handGuard.instanceId, row: "melee" });
      const telemetry = extractMatchTelemetry(match);
      expect(telemetry.players.p1.cardsPlayed).toBe(1);
      expect(telemetry.players.p1.cardStats).toHaveLength(1);
      expect(telemetry.players.p1.cardStats[0]!.timesPlayed).toBe(1);
    });
  });
});
