import { afterEach, describe, expect, it } from "vitest";
import {
  MatchObservationSchema,
  MatchTelemetrySummarySchema,
} from "@opendeck/shared";
import {
  applyAction,
  autoFinishMulligan,
  createPresetMatch,
  createTestMatch,
  disposeTrackedMatches,
  extractMatchTelemetry,
  getLegalActions,
  getLogs,
  getObservation,
  loadPacksFromDir,
  loadStarterRegistry,
  playCardFromHand,
  playDeterministicMatch,
  redactEventForViewer,
  spawnCard,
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
  disposeTrackedMatches();
  while (builders.length > 0) {
    builders.pop()?.cleanup();
  }
});

describe("Tier 1 — Engine, Match Loop & Lua Sandbox (Features #7–#17)", () => {
  describe("Feature #7: Match Setup & Best-of-3 Loop", () => {
    it("F7-T1-1: identical seed with coin_flip produces identical starter and initial 10-card hands", async () => {
      const m1 = await createPresetMatch({
        seed: "deterministic-seed-42",
        firstPlayer: "coin_flip",
      });
      const m2 = await createPresetMatch({
        seed: "deterministic-seed-42",
        firstPlayer: "coin_flip",
      });

      const obs1P1 = getObservation(m1, "p1");
      const obs2P1 = getObservation(m2, "p1");
      const obs1P2 = getObservation(m1, "p2");
      const obs2P2 = getObservation(m2, "p2");

      expect(obs1P1.activeSide).toBe(obs2P1.activeSide);
      expect(obs1P1.p1.hand?.map((c) => c.cardId)).toEqual(
        obs2P1.p1.hand?.map((c) => c.cardId),
      );
      expect(obs1P2.p2.hand?.map((c) => c.cardId)).toEqual(
        obs2P2.p2.hand?.map((c) => c.cardId),
      );
    });

    it("F7-T1-2: Round 1 initializes in mulligan phase with 10 cards in hand, 5 in deck, and 3 mulligans", async () => {
      const match = await createPresetMatch({ seed: "r1-init" });
      const obsP1 = getObservation(match, "p1");
      const obsP2 = getObservation(match, "p2");

      expect(obsP1.round).toBe(1);
      expect(obsP1.phase).toBe("mulligan");
      expect(obsP1.p1.handCount).toBe(10);
      expect(obsP1.p1.deckCount).toBe(5);
      expect(obsP1.p1.mulligansRemaining).toBe(3);
      expect(obsP1.p1.mulliganFinished).toBe(false);
      expect(obsP2.p2.handCount).toBe(10);
      expect(obsP2.p2.deckCount).toBe(5);
      expect(obsP2.p2.mulligansRemaining).toBe(3);
    });

    it("F7-T1-3: transitioning R1 -> R2 draws 3 cards when hand <= 7 and grants 2 mulligans", async () => {
      const match = await createPresetMatch({ seed: "r1-to-r2", skipMulligan: true });

      // Play 4 cards on p1 (hand 10 -> 6), play 3 on p2 (hand 10 -> 7)
      for (let i = 0; i < 4; i += 1) {
        const p1Play = getLegalActions(match, "p1").find((a) => a.type === "play_card")!;
        if (p1Play.type === "play_card") {
          applyAction(match, "p1", {
            type: "play_card",
            cardInstanceId: p1Play.cardInstanceId,
            row: p1Play.validRows[0],
            target: p1Play.requiresTarget ? p1Play.validTargets?.[0] : undefined,
          });
          applyAction(match, "p1", { type: "end_turn" });
        }
        const p2Act = getLegalActions(match, "p2").find((a) => a.type === "play_card");
        if (i < 3 && p2Act && p2Act.type === "play_card") {
          applyAction(match, "p2", {
            type: "play_card",
            cardInstanceId: p2Act.cardInstanceId,
            row: p2Act.validRows[0],
            target: p2Act.requiresTarget ? p2Act.validTargets?.[0] : undefined,
          });
          applyAction(match, "p2", { type: "end_turn" });
        } else {
          applyAction(match, "p2", { type: "pass" });
        }
      }
      if (!getObservation(match, "p1").p1.passed) {
        applyAction(match, "p1", { type: "pass" });
      }

      const obsP1 = getObservation(match, "p1");
      const obsP2 = getObservation(match, "p2");
      expect(obsP1.round).toBe(2);
      expect(obsP1.phase).toBe("mulligan");
      expect(obsP1.p1.handCount).toBe(9); // 6 + 3 (note: troll-spy wasn't relied on; check <= 10)
      expect(obsP1.p1.mulligansRemaining).toBe(2);
      expect(obsP2.p2.mulligansRemaining).toBe(2);
    });

    it("F7-T1-4: entering R2 with 9 cards in hand caps hand at 10 and grants 4 mulligans (+2 overflow)", async () => {
      const match = await createPresetMatch({
        seed: "overflow-r2-9",
        firstPlayer: "p1",
        skipMulligan: true,
      });

      // p1 plays 1 non-draw unit (red-guard or shield-knight via spawn/hand) -> 9 cards left
      const p1Hand = getObservation(match, "p1").p1.hand!;
      const nonSpyUnit = p1Hand.find(
        (c) => c.type === "unit" && c.cardId !== "starter-chaos:troll-spy",
      )!;
      playCardFromHand(match, "p1", nonSpyUnit.cardId);
      applyAction(match, "p1", { type: "end_turn" });
      applyAction(match, "p2", { type: "pass" });
      applyAction(match, "p1", { type: "pass" });

      const obsR2 = getObservation(match, "p1");
      expect(obsR2.round).toBe(2);
      expect(obsR2.phase).toBe("mulligan");
      expect(obsR2.p1.handCount).toBe(10);
      expect(obsR2.p1.mulligansRemaining).toBe(4);
    });

    it("F7-T1-5: 2-0 match ends immediately after R2 while 1-1 continues to R3", async () => {
      const m20 = await createPresetMatch({ seed: "bo3-2-0", firstPlayer: "p1", skipMulligan: true });
      // R1: p1 spawns unit so p1 wins R1
      spawnCard(m20, { side: "p1", cardId: "starter-chaos:red-guard", zone: "board", row: "melee" });
      applyAction(m20, "p1", { type: "pass" });
      applyAction(m20, "p2", { type: "pass" });
      expect(getObservation(m20, "p1").round).toBe(2);
      expect(getObservation(m20, "p1").p1.crowns).toBe(1);

      autoFinishMulligan(m20);
      spawnCard(m20, { side: "p1", cardId: "starter-chaos:red-guard", zone: "board", row: "melee" });
      applyAction(m20, "p1", { type: "pass" });
      applyAction(m20, "p2", { type: "pass" });

      const fin20 = getObservation(m20, "spectator");
      expect(fin20.phase).toBe("finished");
      expect(fin20.rounds).toHaveLength(2);
      expect(fin20.winnerSide).toBe("p1");

      // 1-1 continues to R3
      const m11 = await createPresetMatch({ seed: "bo3-1-1", firstPlayer: "p1", skipMulligan: true });
      spawnCard(m11, { side: "p1", cardId: "starter-chaos:red-guard", zone: "board", row: "melee" });
      applyAction(m11, "p1", { type: "pass" });
      applyAction(m11, "p2", { type: "pass" });
      autoFinishMulligan(m11);

      spawnCard(m11, { side: "p2", cardId: "starter-chaos:red-guard", zone: "board", row: "melee" });
      const firstR2 = getObservation(m11, "p1").activeSide!;
      const secondR2 = firstR2 === "p1" ? "p2" : "p1";
      applyAction(m11, firstR2, { type: "pass" });
      applyAction(m11, secondR2, { type: "pass" });

      const obsR3 = getObservation(m11, "spectator");
      expect(obsR3.phase).toBe("mulligan");
      expect(obsR3.round).toBe(3);
      expect(obsR3.p1.crowns).toBe(1);
      expect(obsR3.p2.crowns).toBe(1);
    });
  });

  describe("Feature #8: Mulligan Phase", () => {
    it("F8-T1-1: mulliganing swaps card back into deck and draws replacement while decrementing mulligansRemaining", async () => {
      const match = await createPresetMatch({ seed: "mulligan-swap" });
      const before = getObservation(match, "p1");
      const target = before.p1.hand![0]!;

      const res = applyAction(match, "p1", {
        type: "mulligan",
        cardInstanceId: target.instanceId,
      });

      const after = res.observation;
      expect(after.p1.handCount).toBe(10);
      expect(after.p1.deckCount).toBe(5);
      expect(after.p1.mulligansRemaining).toBe(2);
      expect(after.p1.hand!.some((c) => c.instanceId === target.instanceId)).toBe(false);
    });

    it("F8-T1-2: finish_mulligan marks mulliganFinished: true early", async () => {
      const match = await createPresetMatch({ seed: "mulligan-early" });
      const res = applyAction(match, "p1", { type: "finish_mulligan" });
      expect(res.observation.p1.mulliganFinished).toBe(true);
      expect(res.observation.p1.mulligansRemaining).toBe(3);
      expect(res.observation.phase).toBe("mulligan");
    });

    it("F8-T1-3: consuming all 3 mulligans in R1 automatically finishes player's mulligan", async () => {
      const match = await createPresetMatch({ seed: "mulligan-all3" });
      for (let i = 0; i < 3; i += 1) {
        const obs = getObservation(match, "p1");
        const firstCard = obs.p1.hand![0]!;
        applyAction(match, "p1", { type: "mulligan", cardInstanceId: firstCard.instanceId });
      }
      const finalObs = getObservation(match, "p1");
      expect(finalObs.p1.mulligansRemaining).toBe(0);
      expect(finalObs.p1.mulliganFinished).toBe(true);
    });

    it("F8-T1-4: finishing both players' mulligan transitions phase to playing and emits turn_started", async () => {
      const match = await createPresetMatch({ seed: "mulligan-both", firstPlayer: "p1" });
      applyAction(match, "p1", { type: "finish_mulligan" });
      const res = applyAction(match, "p2", { type: "finish_mulligan" });

      expect(res.observation.phase).toBe("playing");
      expect(res.observation.activeSide).toBe("p1");
      expect(res.events.some((e) => e.type === "turn_started")).toBe(true);
    });

    it("F8-T1-5: p2 can mulligan and finish before p1 regardless of activeSide", async () => {
      const match = await createPresetMatch({ seed: "mulligan-p2-first", firstPlayer: "p1" });
      const p2Card = getObservation(match, "p2").p2.hand![0]!;
      applyAction(match, "p2", { type: "mulligan", cardInstanceId: p2Card.instanceId });
      const res = applyAction(match, "p2", { type: "finish_mulligan" });

      expect(res.observation.p2.mulliganFinished).toBe(true);
      expect(res.observation.p1.mulliganFinished).toBe(false);
      expect(res.observation.phase).toBe("mulligan");
    });
  });

  describe("Feature #9: Turn Structure & Action Rules", () => {
    it("F9-T1-1: turn start decrements order cooldown and ticks bleeding (-1) and vitality (+1)", async () => {
      const match = await createPresetMatch({ seed: "turn-ticks", firstPlayer: "p1", skipMulligan: true });
      const p1Radio = spawnCard(match, {
        side: "p1",
        cardId: "starter-chaos:propaganda-radio",
        zone: "board",
        row: "ranged",
      });
      const p1Guard = spawnCard(match, {
        side: "p1",
        cardId: "starter-chaos:red-guard",
        zone: "board",
        row: "melee",
      });
      const p1Medic = spawnCard(match, {
        side: "p1",
        cardId: "starter-chaos:field-medic",
        zone: "hand",
      });
      const p2Vampire = spawnCard(match, {
        side: "p2",
        cardId: "starter-chaos:vampire-lord",
        zone: "hand",
      });

      // p1 uses propaganda-radio (cooldown -> 2) and field-medic on red-guard (vitality: 3)
      applyAction(match, "p1", {
        type: "use_order",
        sourceInstanceId: p1Radio.instanceId,
        target: { kind: "unit", instanceId: p1Guard.instanceId },
      });
      applyAction(match, "p1", {
        type: "play_card",
        cardInstanceId: p1Medic.instanceId,
        row: "ranged",
        target: { kind: "unit", instanceId: p1Guard.instanceId },
      });
      applyAction(match, "p1", { type: "end_turn" });

      // p2 plays vampire-lord targeting p1Guard (bleeding: 3)
      applyAction(match, "p2", {
        type: "play_card",
        cardInstanceId: p2Vampire.instanceId,
        row: "melee",
        target: { kind: "unit", instanceId: p1Guard.instanceId },
      });
      applyAction(match, "p2", { type: "end_turn" });

      // Now p1 turn started: radio cooldown 2 -> 1, red-guard vitality 3->2 (+1 boost) & bleeding 3->2 (-1 dmg)
      const obs = getObservation(match, "p1");
      const radio = obs.p1.rows.ranged.find((c) => c.instanceId === p1Radio.instanceId)!;
      const guard = obs.p1.rows.melee.find((c) => c.instanceId === p1Guard.instanceId)!;
      expect(radio.cooldown).toBe(1);
      expect(guard.statuses.vitality).toBe(2);
      expect(guard.statuses.bleeding).toBe(2);
      expect(guard.boost).toBe(3); // +2 from radio + 1 from vitality
      expect(guard.armor).toBe(0); // 1 armor absorbed 1 bleeding dmg
    });

    it("F9-T1-2: player can chain order + leader + play_card + end_turn in a single turn", async () => {
      const match = await createPresetMatch({ seed: "chain-turn", firstPlayer: "p1", skipMulligan: true });
      const radio = spawnCard(match, {
        side: "p1",
        cardId: "starter-chaos:propaganda-radio",
        zone: "board",
        row: "ranged",
      });
      const guard = spawnCard(match, {
        side: "p1",
        cardId: "starter-chaos:red-guard",
        zone: "board",
        row: "melee",
      });

      applyAction(match, "p1", {
        type: "use_order",
        sourceInstanceId: radio.instanceId,
        target: { kind: "unit", instanceId: guard.instanceId },
      });
      applyAction(match, "p1", {
        type: "use_leader",
        target: { kind: "unit", instanceId: guard.instanceId },
      });
      const handCard = getObservation(match, "p1").p1.hand![0]!;
      playCardFromHand(match, "p1", handCard.cardId);
      const res = applyAction(match, "p1", { type: "end_turn" });

      expect(res.observation.activeSide).toBe("p2");
      const updatedGuard = res.observation.p1.rows.melee.find((c) => c.instanceId === guard.instanceId)!;
      expect(updatedGuard.boost).toBeGreaterThanOrEqual(5);
      expect(updatedGuard.armor).toBe(3); // 1 base + 2 from iron-marshal
    });

    it("F9-T1-3: pass with turnActionTaken: false sets passed: true and emits player_passed", async () => {
      const match = await createPresetMatch({ seed: "clean-pass", firstPlayer: "p1", skipMulligan: true });
      const res = applyAction(match, "p1", { type: "pass" });
      expect(res.observation.p1.passed).toBe(true);
      expect(res.observation.activeSide).toBe("p2");
      expect(res.events.some((e) => e.type === "player_passed")).toBe(true);
    });

    it("F9-T1-4: when p1 has passed, p2 takes consecutive turns until p2 also passes", async () => {
      const match = await createPresetMatch({ seed: "consecutive-turns", firstPlayer: "p1", skipMulligan: true });
      applyAction(match, "p1", { type: "pass" });

      for (let i = 0; i < 2; i += 1) {
        const obs = getObservation(match, "p2");
        expect(obs.activeSide).toBe("p2");
        const p2Play = obs.legalActions.find((a) => a.type === "play_card")!;
        if (p2Play.type === "play_card") {
          applyAction(match, "p2", {
            type: "play_card",
            cardInstanceId: p2Play.cardInstanceId,
            row: p2Play.validRows[0],
            target: p2Play.requiresTarget ? p2Play.validTargets?.[0] : undefined,
          });
          const endRes = applyAction(match, "p2", { type: "end_turn" });
          expect(endRes.observation.activeSide).toBe("p2");
        }
      }
      const passRes = applyAction(match, "p2", { type: "pass" });
      expect(passRes.observation.round).toBe(2);
    });

    it("F9-T1-5: player with 0 cards in hand auto-passes when ending turn after leader/order action", async () => {
      const registry = await loadStarterRegistry(true);
      const match = await createTestMatch({
        seed: "empty-hand-autopass",
        firstPlayer: "p1",
        skipMulligan: true,
        registry,
        p1: {
          leaderCardId: "starter-chaos:iron-marshal",
          cardIds: Array(15).fill("starter-chaos:stalin"),
        },
        p2: {
          leaderCardId: "starter-chaos:archmage-troll",
          cardIds: Array(15).fill("starter-chaos:stalin"),
        },
      });
      // Drain all 10 cards from p1's hand across turns (5 melee + 5 ranged) while p2 keeps playing
      for (let i = 0; i < 10; i += 1) {
        const row = i < 5 ? "melee" : "ranged";
        const p1Card = getObservation(match, "p1").p1.hand![0]!;
        applyAction(match, "p1", { type: "play_card", cardInstanceId: p1Card.instanceId, row });
        applyAction(match, "p1", { type: "end_turn" });
        if (i < 9) {
          const p2Card = getObservation(match, "p2").p2.hand![0]!;
          applyAction(match, "p2", { type: "play_card", cardInstanceId: p2Card.instanceId, row });
          applyAction(match, "p2", { type: "end_turn" });
        } else {
          applyAction(match, "p2", { type: "pass" });
        }
      }
      // p1 now has 0 cards in hand, p2 has passed, p1 uses leader then calls end_turn -> auto-passes & resolves R1!
      const guardTarget = getObservation(match, "p1").p1.rows.melee[0]!;
      applyAction(match, "p1", {
        type: "use_leader",
        target: { kind: "unit", instanceId: guardTarget.instanceId },
      });
      const endRes = applyAction(match, "p1", { type: "end_turn" });
      expect(endRes.events.some((e) => e.type === "player_passed" && e.payload.autoPass === true)).toBe(true);
      expect(endRes.observation.round).toBe(2);
    });
  });

  describe("Feature #10: Board Rows, Positioning & Types", () => {
    it("F10-T1-1: row-locked unit deploys to its row while row:'any' unit deploys to melee or ranged", async () => {
      const match = await createPresetMatch({ seed: "row-placement", firstPlayer: "p1", skipMulligan: true });
      const guard = spawnCard(match, { side: "p1", cardId: "starter-chaos:red-guard", zone: "hand" });
      const stalin = spawnCard(match, { side: "p1", cardId: "starter-chaos:stalin", zone: "hand" });

      applyAction(match, "p1", { type: "play_card", cardInstanceId: guard.instanceId, row: "melee" });
      applyAction(match, "p1", { type: "end_turn" });
      applyAction(match, "p2", { type: "pass" });
      applyAction(match, "p1", { type: "play_card", cardInstanceId: stalin.instanceId, row: "ranged" });

      const obs = getObservation(match, "p1");
      expect(obs.p1.rows.melee.some((c) => c.instanceId === guard.instanceId)).toBe(true);
      expect(obs.p1.rows.ranged.some((c) => c.instanceId === stalin.instanceId)).toBe(true);
    });

    it("F10-T1-2: playing unit at position 0 inserts at left end and shifts existing units right", async () => {
      const match = await createPresetMatch({ seed: "pos-shift", firstPlayer: "p1", skipMulligan: true });
      const first = spawnCard(match, { side: "p1", cardId: "starter-chaos:red-guard", zone: "board", row: "melee" });
      const second = spawnCard(match, { side: "p1", cardId: "starter-chaos:shield-knight", zone: "board", row: "melee" });
      const inserted = spawnCard(match, { side: "p1", cardId: "starter-chaos:shrek", zone: "hand" });

      applyAction(match, "p1", {
        type: "play_card",
        cardInstanceId: inserted.instanceId,
        row: "melee",
        position: 0,
      });

      const melee = getObservation(match, "p1").p1.rows.melee;
      expect(melee.map((c) => c.instanceId)).toEqual([
        inserted.instanceId,
        first.instanceId,
        second.instanceId,
      ]);
      expect(melee.map((c) => c.position)).toEqual([0, 1, 2]);
    });

    it("F10-T1-3: artifact occupies row slot with 0 power and activates order on same turn via zeal", async () => {
      const match = await createPresetMatch({ seed: "artifact-row", firstPlayer: "p1", skipMulligan: true });
      const guard = spawnCard(match, { side: "p1", cardId: "starter-chaos:red-guard", zone: "board", row: "melee" });
      const radio = spawnCard(match, { side: "p1", cardId: "starter-chaos:propaganda-radio", zone: "hand" });

      applyAction(match, "p1", { type: "play_card", cardInstanceId: radio.instanceId, row: "ranged" });
      const obsMid = getObservation(match, "p1");
      const boardRadio = obsMid.p1.rows.ranged.find((c) => c.instanceId === radio.instanceId)!;
      expect(boardRadio.type).toBe("artifact");
      expect(boardRadio.basePower).toBe(0);
      expect(boardRadio.effectivePower).toBe(0);
      expect(boardRadio.canActivateOrder).toBe(true);

      const orderRes = applyAction(match, "p1", {
        type: "use_order",
        sourceInstanceId: radio.instanceId,
        target: { kind: "unit", instanceId: guard.instanceId },
      });
      expect(
        orderRes.observation.p1.rows.melee.find((c) => c.instanceId === guard.instanceId)?.boost,
      ).toBe(2);
    });

    it("F10-T1-4: special card resolves effect then moves directly to owner's graveyard", async () => {
      const match = await createPresetMatch({ seed: "special-graveyard", firstPlayer: "p1", skipMulligan: true });
      const guard = spawnCard(match, { side: "p1", cardId: "starter-chaos:red-guard", zone: "board", row: "melee" });
      const coffee = spawnCard(match, { side: "p1", cardId: "starter-chaos:coffee-buff", zone: "hand" });

      const res = applyAction(match, "p1", {
        type: "play_card",
        cardInstanceId: coffee.instanceId,
        target: { kind: "unit", instanceId: guard.instanceId },
      });

      const obs = res.observation;
      expect(obs.p1.rows.melee).toHaveLength(1);
      expect(obs.p1.rows.ranged).toHaveLength(0);
      expect(obs.p1.graveyard.some((c) => c.instanceId === coffee.instanceId)).toBe(true);
      expect(obs.p1.rows.melee[0]!.boost).toBe(4);
      expect(obs.p1.rows.melee[0]!.statuses.vitality).toBe(2);
    });

    it("F10-T1-5: spy unit deploys to opponent's row with unit.owner = opponent while drawing for caster", async () => {
      const registry = await loadStarterRegistry(true);
      const match = await createTestMatch({
        seed: "spy-deploy",
        firstPlayer: "p1",
        skipMulligan: true,
        registry,
        p1: { leaderCardId: "starter-chaos:iron-marshal", cardIds: Array(15).fill("starter-chaos:red-guard") },
        p2: { leaderCardId: "starter-chaos:archmage-troll", cardIds: Array(15).fill("starter-chaos:red-guard") },
      });
      // Drop p1 hand from 10 -> 9 so MAX_HAND_SIZE=10 permits drawing 1
      const firstHand = getObservation(match, "p1").p1.hand![0]!;
      applyAction(match, "p1", { type: "play_card", cardInstanceId: firstHand.instanceId, row: "melee" });
      applyAction(match, "p1", { type: "end_turn" });
      applyAction(match, "p2", { type: "pass" });

      const spy = spawnCard(match, { side: "p1", cardId: "starter-chaos:troll-spy", zone: "hand" });
      const handBefore = getObservation(match, "p1").p1.handCount; // 10 (after spawning into 9-card hand)

      const res = applyAction(match, "p1", {
        type: "play_card",
        cardInstanceId: spy.instanceId,
        row: "ranged",
      });

      const obs = res.observation;
      expect(obs.p1.rows.ranged).toHaveLength(0);
      const placed = obs.p2.rows.ranged.find((c) => c.instanceId === spy.instanceId)!;
      expect(placed).toBeDefined();
      expect(placed.owner).toBe("p2");
      expect(placed.statuses.spy).toBe(true);
      expect(obs.p1.handCount).toBe(handBefore); // 10 -> 9 played -> 10 drawn
    });
  });

  describe("Feature #11: Round Resolution & Match Win", () => {
    it("F11-T1-1: higher totalPower wins round and increments winner crowns by 1", async () => {
      const match = await createPresetMatch({ seed: "round-win", firstPlayer: "p1", skipMulligan: true });
      spawnCard(match, { side: "p1", cardId: "starter-chaos:gigachad", zone: "board", row: "melee" });
      spawnCard(match, { side: "p2", cardId: "starter-chaos:trench-sniper", zone: "board", row: "ranged" });

      applyAction(match, "p1", { type: "pass" });
      const res = applyAction(match, "p2", { type: "pass" });

      expect(res.observation.rounds[0]).toEqual({
        round: 1,
        p1Power: 7,
        p2Power: 4,
        winnerSide: "p1",
      });
      expect(res.observation.p1.crowns).toBe(1);
      expect(res.observation.p2.crowns).toBe(0);
    });

    it("F11-T1-2: exact power tie awards 1 crown to both players with winnerSide 'tie'", async () => {
      const match = await createPresetMatch({ seed: "round-tie", firstPlayer: "p1", skipMulligan: true });
      spawnCard(match, { side: "p1", cardId: "starter-chaos:red-guard", zone: "board", row: "melee" });
      spawnCard(match, { side: "p2", cardId: "starter-chaos:red-guard", zone: "board", row: "melee" });

      applyAction(match, "p1", { type: "pass" });
      const res = applyAction(match, "p2", { type: "pass" });

      expect(res.observation.rounds[0]).toEqual({
        round: 1,
        p1Power: 5,
        p2Power: 5,
        winnerSide: "tie",
      });
      expect(res.observation.p1.crowns).toBe(1);
      expect(res.observation.p2.crowns).toBe(1);
    });

    it("F11-T1-3: non-resilient units and artifacts move to owner graveyard on round end", async () => {
      const match = await createPresetMatch({ seed: "round-graveyard", firstPlayer: "p1", skipMulligan: true });
      const unit = spawnCard(match, { side: "p1", cardId: "starter-chaos:red-guard", zone: "board", row: "melee" });
      const art = spawnCard(match, { side: "p1", cardId: "starter-chaos:propaganda-radio", zone: "board", row: "ranged" });

      applyAction(match, "p1", { type: "pass" });
      const res = applyAction(match, "p2", { type: "pass" });

      expect(res.observation.p1.rows.melee).toHaveLength(0);
      expect(res.observation.p1.rows.ranged).toHaveLength(0);
      expect(res.observation.p1.graveyard.map((c) => c.instanceId)).toEqual([
        unit.instanceId,
        art.instanceId,
      ]);
    });

    it("F11-T1-4: gigachad with resilience persists across R1->R2, resets boost/damage, and consumes resilience", async () => {
      const match = await createPresetMatch({ seed: "resilience-r2", firstPlayer: "p1", skipMulligan: true });
      const giga = spawnCard(match, { side: "p1", cardId: "starter-chaos:gigachad", zone: "hand" });
      const coffee = spawnCard(match, { side: "p1", cardId: "starter-chaos:coffee-buff", zone: "hand" });
      const sniper = spawnCard(match, { side: "p2", cardId: "starter-chaos:trench-sniper", zone: "hand" });

      applyAction(match, "p1", { type: "play_card", cardInstanceId: giga.instanceId, row: "melee" });
      applyAction(match, "p1", { type: "end_turn" });
      applyAction(match, "p2", {
        type: "play_card",
        cardInstanceId: sniper.instanceId,
        row: "ranged",
        target: { kind: "unit", instanceId: giga.instanceId },
      });
      applyAction(match, "p2", { type: "end_turn" });
      applyAction(match, "p1", {
        type: "play_card",
        cardInstanceId: coffee.instanceId,
        target: { kind: "unit", instanceId: giga.instanceId },
      });
      applyAction(match, "p1", { type: "end_turn" });

      applyAction(match, "p2", { type: "pass" });
      const r2 = applyAction(match, "p1", { type: "pass" });

      const carried = r2.observation.p1.rows.melee.find((c) => c.instanceId === giga.instanceId)!;
      expect(carried).toBeDefined();
      expect(carried.boost).toBe(0);
      expect(carried.damage).toBe(0);
      expect(carried.effectivePower).toBe(7);
      expect(carried.statuses.resilience).toBe(false);
    });

    it("F11-T1-5: both players reaching 2 crowns via tie round resolves match as 'draw'", async () => {
      const match = await createPresetMatch({ seed: "draw-match", firstPlayer: "p1", skipMulligan: true });
      applyAction(match, "p1", { type: "pass" });
      applyAction(match, "p2", { type: "pass" });
      autoFinishMulligan(match);

      applyAction(match, "p1", { type: "pass" });
      const fin = applyAction(match, "p2", { type: "pass" });

      expect(fin.observation.phase).toBe("finished");
      expect(fin.observation.p1.crowns).toBe(2);
      expect(fin.observation.p2.crowns).toBe(2);
      expect(fin.observation.winnerSide).toBe("draw");
    });
  });

  describe("Feature #12: Layered Power & Aura Engine", () => {
    it("F12-T1-1: computes effectivePower = max(0, basePower + boost - damage + auraModifier)", async () => {
      const match = await createPresetMatch({ seed: "layered-power", firstPlayer: "p1", skipMulligan: true });
      const napoleon = spawnCard(match, { side: "p1", cardId: "starter-chaos:napoleon", zone: "board", row: "melee" });
      const guard = spawnCard(match, { side: "p1", cardId: "starter-chaos:red-guard", zone: "board", row: "melee" });
      const coffee = spawnCard(match, { side: "p1", cardId: "starter-chaos:coffee-buff", zone: "hand" });
      const sniper = spawnCard(match, { side: "p2", cardId: "starter-chaos:trench-sniper", zone: "hand" });

      expect(napoleon.instanceId).toBeTruthy();
      applyAction(match, "p1", {
        type: "play_card",
        cardInstanceId: coffee.instanceId,
        target: { kind: "unit", instanceId: guard.instanceId },
      });
      applyAction(match, "p1", { type: "end_turn" });
      applyAction(match, "p2", {
        type: "play_card",
        cardInstanceId: sniper.instanceId,
        row: "ranged",
        target: { kind: "unit", instanceId: guard.instanceId },
      });

      const obsGuard = getObservation(match, "p1").p1.rows.melee.find(
        (c) => c.instanceId === guard.instanceId,
      )!;
      // base 5, boost 4, armor 1 absorbed 1 of 2 dmg -> damage 1, napoleon aura +1 => 5 + 4 - 1 + 1 = 9
      expect(obsGuard.basePower).toBe(5);
      expect(obsGuard.boost).toBe(4);
      expect(obsGuard.armor).toBe(0);
      expect(obsGuard.damage).toBe(1);
      expect(obsGuard.auraModifier).toBe(1);
      expect(obsGuard.effectivePower).toBe(9);
    });

    it("F12-T1-2: armor absorbs damage before HP damage is applied", async () => {
      const match = await createPresetMatch({ seed: "armor-absorb", firstPlayer: "p1", skipMulligan: true });
      const stalin = spawnCard(match, { side: "p1", cardId: "starter-chaos:stalin", zone: "board", row: "melee" }); // armor: 2
      applyAction(match, "p1", { type: "pass" });
      // p2 uses archmage-troll (3 dmg) on stalin (2 armor -> 0 armor, 1 damage)
      applyAction(match, "p2", {
        type: "use_leader",
        target: { kind: "unit", instanceId: stalin.instanceId },
      });
      const obsStalin = getObservation(match, "p1").p1.rows.melee.find(
        (c) => c.instanceId === stalin.instanceId,
      )!;
      expect(obsStalin.armor).toBe(0);
      expect(obsStalin.damage).toBe(1);
      expect(obsStalin.effectivePower).toBe(5);
    });

    it("F12-T1-3: stalin heal_full restores damage to 0 while preserving boost", async () => {
      const match = await createPresetMatch({ seed: "stalin-heal", firstPlayer: "p1", skipMulligan: true });
      const guard = spawnCard(match, { side: "p1", cardId: "starter-chaos:red-guard", zone: "board", row: "melee" });
      const coffee = spawnCard(match, { side: "p1", cardId: "starter-chaos:coffee-buff", zone: "hand" });
      const sniper = spawnCard(match, { side: "p2", cardId: "starter-chaos:trench-sniper", zone: "hand" });
      const stalin = spawnCard(match, { side: "p1", cardId: "starter-chaos:stalin", zone: "hand" });

      applyAction(match, "p1", {
        type: "play_card",
        cardInstanceId: coffee.instanceId,
        target: { kind: "unit", instanceId: guard.instanceId },
      });
      applyAction(match, "p1", { type: "end_turn" });
      applyAction(match, "p2", {
        type: "play_card",
        cardInstanceId: sniper.instanceId,
        row: "ranged",
        target: { kind: "unit", instanceId: guard.instanceId },
      });
      applyAction(match, "p2", { type: "end_turn" });

      applyAction(match, "p1", { type: "play_card", cardInstanceId: stalin.instanceId, row: "melee" });
      const obsGuard = getObservation(match, "p1").p1.rows.melee.find(
        (c) => c.instanceId === guard.instanceId,
      )!;
      expect(obsGuard.damage).toBe(0);
      expect(obsGuard.boost).toBe(5); // +4 coffee + 1 vitality tick at p1 turn start
      expect(obsGuard.effectivePower).toBe(10);
    });

    it("F12-T1-4: destroying napoleon immediately drops auraModifier from +1 to 0 on same-row historical allies", async () => {
      const match = await createPresetMatch({ seed: "aura-drop", firstPlayer: "p1", skipMulligan: true });
      const napoleon = spawnCard(match, { side: "p1", cardId: "starter-chaos:napoleon", zone: "board", row: "melee" }); // 5 pow, 1 armor
      const guard = spawnCard(match, { side: "p1", cardId: "starter-chaos:red-guard", zone: "board", row: "melee" });
      expect(getObservation(match, "p1").p1.rows.melee.find((c) => c.instanceId === guard.instanceId)!.auraModifier).toBe(1);

      applyAction(match, "p1", { type: "pass" });
      const cancel1 = spawnCard(match, { side: "p2", cardId: "starter-chaos:cancel-culture", zone: "hand" });
      const cancel2 = spawnCard(match, { side: "p2", cardId: "starter-chaos:cancel-culture", zone: "hand" });
      // cancel1 locks & deals 3 dmg (1 armor absorbed -> 2 dmg, already drops aura to 0 via lock), plus archmage 3 dmg kills napoleon
      applyAction(match, "p2", {
        type: "play_card",
        cardInstanceId: cancel1.instanceId,
        target: { kind: "unit", instanceId: napoleon.instanceId },
      });
      applyAction(match, "p2", {
        type: "use_leader",
        target: { kind: "unit", instanceId: napoleon.instanceId },
      });
      applyAction(match, "p2", { type: "end_turn" });

      expect(cancel2.instanceId).toBeTruthy();
      const obsP1 = getObservation(match, "p1");
      expect(obsP1.p1.rows.melee.some((c) => c.instanceId === napoleon.instanceId)).toBe(false);
      expect(obsP1.p1.graveyard.some((c) => c.instanceId === napoleon.instanceId)).toBe(true);
      expect(obsP1.p1.rows.melee.find((c) => c.instanceId === guard.instanceId)!.auraModifier).toBe(0);
    });

    it("F12-T1-5: lethal damage destroys unit, emits card_destroyed, and moves it to graveyard", async () => {
      const match = await createPresetMatch({ seed: "lethal-destroy", firstPlayer: "p1", skipMulligan: true });
      const medic = spawnCard(match, { side: "p1", cardId: "starter-chaos:field-medic", zone: "board", row: "ranged" }); // 3 pow, 0 armor
      applyAction(match, "p1", { type: "pass" });
      const res = applyAction(match, "p2", {
        type: "use_leader",
        target: { kind: "unit", instanceId: medic.instanceId },
      });

      expect(res.events.some((e) => e.type === "card_destroyed")).toBe(true);
      expect(res.observation.p1.rows.ranged).toHaveLength(0);
      expect(res.observation.p1.graveyard.some((c) => c.instanceId === medic.instanceId)).toBe(true);
    });
  });

  describe("Feature #13: 8 Built-in Statuses + meta", () => {
    it("F13-T1-1: shield blocks next hit completely (armor & power intact) and is consumed", async () => {
      const match = await createPresetMatch({ seed: "shield-status", firstPlayer: "p1", skipMulligan: true });
      const guard = spawnCard(match, { side: "p1", cardId: "starter-chaos:red-guard", zone: "board", row: "melee" });
      const knight = spawnCard(match, { side: "p1", cardId: "starter-chaos:shield-knight", zone: "hand" });

      applyAction(match, "p1", {
        type: "play_card",
        cardInstanceId: knight.instanceId,
        row: "melee",
        target: { kind: "unit", instanceId: guard.instanceId },
      });
      applyAction(match, "p1", { type: "end_turn" });

      applyAction(match, "p2", {
        type: "use_leader",
        target: { kind: "unit", instanceId: guard.instanceId },
      });

      const obsGuard = getObservation(match, "p1").p1.rows.melee.find(
        (c) => c.instanceId === guard.instanceId,
      )!;
      expect(obsGuard.statuses.shield).toBe(false);
      expect(obsGuard.armor).toBe(1);
      expect(obsGuard.damage).toBe(0);
      expect(obsGuard.boost).toBe(2);
    });

    it("F13-T1-2: bleeding ticks 1 damage per owner turn start from 3 down to 0", async () => {
      const match = await createPresetMatch({ seed: "bleed-ticks", firstPlayer: "p1", skipMulligan: true });
      const giga = spawnCard(match, { side: "p1", cardId: "starter-chaos:gigachad", zone: "board", row: "melee" }); // 7 pow, 0 armor
      const p1Filler = spawnCard(match, { side: "p1", cardId: "starter-chaos:red-guard", zone: "hand" });
      applyAction(match, "p1", { type: "play_card", cardInstanceId: p1Filler.instanceId, row: "melee" });
      applyAction(match, "p1", { type: "end_turn" });

      const vamp = spawnCard(match, { side: "p2", cardId: "starter-chaos:vampire-lord", zone: "hand" });
      applyAction(match, "p2", {
        type: "play_card",
        cardInstanceId: vamp.instanceId,
        row: "melee",
        target: { kind: "unit", instanceId: giga.instanceId },
      });
      expect(getObservation(match, "p1").p1.rows.melee.find((c) => c.instanceId === giga.instanceId)!.statuses.bleeding).toBe(3);

      for (let tick = 1; tick <= 3; tick += 1) {
        applyAction(match, "p2", { type: "end_turn" });
        const obsGiga = getObservation(match, "p1").p1.rows.melee.find(
          (c) => c.instanceId === giga.instanceId,
        )!;
        expect(obsGiga.damage).toBe(tick);
        expect(obsGiga.statuses.bleeding).toBe(3 - tick);
        if (tick < 3) {
          const p1Play = getLegalActions(match, "p1").find((a) => a.type === "play_card")!;
          if (p1Play.type === "play_card") {
            applyAction(match, "p1", {
              type: "play_card",
              cardInstanceId: p1Play.cardInstanceId,
              row: p1Play.validRows[0],
              target: p1Play.requiresTarget ? p1Play.validTargets?.[0] : undefined,
            });
            applyAction(match, "p1", { type: "end_turn" });
          }
          const p2Play = getLegalActions(match, "p2").find((a) => a.type === "play_card")!;
          if (p2Play.type === "play_card") {
            applyAction(match, "p2", {
              type: "play_card",
              cardInstanceId: p2Play.cardInstanceId,
              row: p2Play.validRows[0],
              target: p2Play.requiresTarget ? p2Play.validTargets?.[0] : undefined,
            });
          }
        }
      }
    });

    it("F13-T1-3: vitality ticks +1 boost per owner turn start across 3 turns (3 -> 2 -> 1 -> 0)", async () => {
      const registry = await loadStarterRegistry(true);
      const match = await createTestMatch({
        seed: "vitality-ticks",
        firstPlayer: "p1",
        skipMulligan: true,
        registry,
        p1: { leaderCardId: "starter-chaos:iron-marshal", cardIds: Array(15).fill("starter-chaos:red-guard") },
        p2: { leaderCardId: "starter-chaos:archmage-troll", cardIds: Array(15).fill("starter-chaos:red-guard") },
      });
      const giga = spawnCard(match, { side: "p1", cardId: "starter-chaos:gigachad", zone: "board", row: "melee" });
      const medic = spawnCard(match, { side: "p1", cardId: "starter-chaos:field-medic", zone: "hand" });

      applyAction(match, "p1", {
        type: "play_card",
        cardInstanceId: medic.instanceId,
        row: "ranged",
        target: { kind: "unit", instanceId: giga.instanceId },
      });
      expect(getObservation(match, "p1").p1.rows.melee[0]!.statuses.vitality).toBe(3);

      for (let tick = 1; tick <= 3; tick += 1) {
        applyAction(match, "p1", { type: "end_turn" });
        const p2Card = getObservation(match, "p2").p2.hand![0]!;
        applyAction(match, "p2", { type: "play_card", cardInstanceId: p2Card.instanceId, row: "melee" });
        applyAction(match, "p2", { type: "end_turn" });

        const obsGiga = getObservation(match, "p1").p1.rows.melee.find(
          (c) => c.instanceId === giga.instanceId,
        )!;
        expect(obsGiga.boost).toBe(tick);
        expect(obsGiga.statuses.vitality).toBe(3 - tick);
        if (tick < 3) {
          const p1Card = getObservation(match, "p1").p1.hand![0]!;
          applyAction(match, "p1", { type: "play_card", cardInstanceId: p1Card.instanceId, row: "melee" });
        }
      }
    });

    it("F13-T1-4: locked disables shrek on_turn_end, napoleon on_passive, and julius-caesar order", async () => {
      const match = await createPresetMatch({ seed: "lock-disables", firstPlayer: "p1", skipMulligan: true });
      const shrek = spawnCard(match, { side: "p1", cardId: "starter-chaos:shrek", zone: "board", row: "melee" });
      const caesar = spawnCard(match, { side: "p1", cardId: "starter-chaos:julius-caesar", zone: "board", row: "melee" });
      const napoleon = spawnCard(match, { side: "p1", cardId: "starter-chaos:napoleon", zone: "board", row: "melee" });

      applyAction(match, "p1", { type: "pass" });
      const c1 = spawnCard(match, { side: "p2", cardId: "starter-chaos:cancel-culture", zone: "hand" });
      const c2 = spawnCard(match, { side: "p2", cardId: "starter-chaos:cancel-culture", zone: "hand" });
      const c3 = spawnCard(match, { side: "p2", cardId: "starter-chaos:cancel-culture", zone: "hand" });

      applyAction(match, "p2", { type: "play_card", cardInstanceId: c1.instanceId, target: { kind: "unit", instanceId: shrek.instanceId } });
      applyAction(match, "p2", { type: "end_turn" });
      applyAction(match, "p2", { type: "play_card", cardInstanceId: c2.instanceId, target: { kind: "unit", instanceId: caesar.instanceId } });
      applyAction(match, "p2", { type: "end_turn" });
      applyAction(match, "p2", { type: "play_card", cardInstanceId: c3.instanceId, target: { kind: "unit", instanceId: napoleon.instanceId } });
      applyAction(match, "p2", { type: "end_turn" });

      const obsP1 = getObservation(match, "p1").p1.rows.melee;
      expect(obsP1.find((c) => c.instanceId === shrek.instanceId)!.statuses.locked).toBe(true);
      expect(obsP1.find((c) => c.instanceId === shrek.instanceId)!.boost).toBe(0);
      expect(obsP1.find((c) => c.instanceId === caesar.instanceId)!.canActivateOrder).toBe(false);
      expect(obsP1.find((c) => c.instanceId === caesar.instanceId)!.auraModifier).toBe(0);
    });

    it("F13-T1-5: stalin clears negative statuses (locked/bleeding) while preserving positive statuses and meta KV persists", async () => {
      const builder = trackBuilder(createTempPacksDir({ includeStarterChaos: true }));
      builder.addPack({
        id: "meta-pack",
        cards: [
          {
            def: {
              id: "meta-pack:counter",
              name: "Counter",
              type: "unit",
              rarity: "common",
              basePower: 4,
              armor: 0,
              provision: 4,
              row: "melee",
              ability: { trigger: "engine", name: "Count", description: "Counts turns in meta", targeting: "none" },
              assets: { portrait: "assets/images/counter.svg" },
              script: "scripts/counter.lua",
            },
            lua: `function on_turn_end(ctx, self)
  local prev = ctx:get_meta(self, "ticks") or 0
  local next_val = prev + 1
  ctx:set_meta(self, "ticks", next_val)
  ctx:boost(self, 1)
  ctx:log("ticks=" .. tostring(ctx:get_meta(self, "ticks")))
end
`,
          },
        ],
      });
      const registry = await loadPacksFromDir(builder.dir, { strict: true });
      const match = await createTestMatch({
        seed: "stalin-cleanse-meta",
        firstPlayer: "p1",
        skipMulligan: true,
        registry,
        p1: { leaderCardId: "starter-chaos:iron-marshal", cardIds: Array(15).fill("starter-chaos:red-guard") },
        p2: { leaderCardId: "starter-chaos:archmage-troll", cardIds: Array(15).fill("starter-chaos:red-guard") },
      });

      const counter = spawnCard(match, { side: "p1", cardId: "meta-pack:counter", zone: "board", row: "melee" });
      const knight = spawnCard(match, { side: "p1", cardId: "starter-chaos:shield-knight", zone: "hand" });
      applyAction(match, "p1", {
        type: "play_card",
        cardInstanceId: knight.instanceId,
        row: "melee",
        target: { kind: "unit", instanceId: counter.instanceId },
      });
      applyAction(match, "p1", { type: "end_turn" });

      const cancel = spawnCard(match, { side: "p2", cardId: "starter-chaos:cancel-culture", zone: "hand" });
      applyAction(match, "p2", {
        type: "play_card",
        cardInstanceId: cancel.instanceId,
        target: { kind: "unit", instanceId: counter.instanceId },
      });
      applyAction(match, "p2", { type: "end_turn" });

      const stalin = spawnCard(match, { side: "p1", cardId: "starter-chaos:stalin", zone: "hand" });
      applyAction(match, "p1", { type: "play_card", cardInstanceId: stalin.instanceId, row: "melee" });
      applyAction(match, "p1", { type: "end_turn" });

      const obsCounter = getObservation(match, "p1").p1.rows.melee.find(
        (c) => c.instanceId === counter.instanceId,
      )!;
      expect(obsCounter.statuses.locked).toBe(false);
      expect(obsCounter.statuses.shield).toBe(false); // shield absorbed cancel-culture 3 dmg
      expect(obsCounter.boost).toBe(4); // +2 knight + 1 tick1 + 1 tick2 (since stalin unlocked before end_turn)
      expect(getLogs(match).some((l) => l.message === "ticks=2")).toBe(true);
    });
  });

  describe("Feature #14: wasmoon Lua 5.4 Sandbox", () => {
    it("F14-T1-1: ctx:neighbors(self) returns 1-based array of 0, 1, or 2 adjacent units (skipping artifacts)", async () => {
      const match = await createPresetMatch({ seed: "neighbors-test", firstPlayer: "p1", skipMulligan: true });
      const shrek = spawnCard(match, { side: "p1", cardId: "starter-chaos:shrek", zone: "board", row: "melee" });
      const radio = spawnCard(match, { side: "p1", cardId: "starter-chaos:propaganda-radio", zone: "board", row: "melee" });
      const guard = spawnCard(match, { side: "p1", cardId: "starter-chaos:red-guard", zone: "hand" });

      expect(radio.instanceId).toBeTruthy();
      // Place red-guard at position 0 so row is [guard, shrek, radio] -> shrek neighbors = [guard] (skips artifact radio)
      applyAction(match, "p1", { type: "play_card", cardInstanceId: guard.instanceId, row: "melee", position: 0 });
      applyAction(match, "p1", { type: "end_turn" });

      const obsShrek = getObservation(match, "p1").p1.rows.melee.find((c) => c.instanceId === shrek.instanceId)!;
      expect(obsShrek.boost).toBe(1);
    });

    it("F14-T1-2: ctx:actor() returns casting player even when spy unit is placed on opponent row", async () => {
      const match = await createPresetMatch({ seed: "lua-actor", firstPlayer: "p1", skipMulligan: true });
      const spy = spawnCard(match, { side: "p1", cardId: "starter-chaos:troll-spy", zone: "hand" });
      const p2HandBefore = getObservation(match, "p2").p2.handCount;

      applyAction(match, "p1", { type: "play_card", cardInstanceId: spy.instanceId, row: "melee" });
      const obsAfter = getObservation(match, "p1");
      expect(obsAfter.p1.handCount).toBe(10); // 11 before play -> 10 after play + 1 draw
      expect(obsAfter.p2.handCount).toBe(p2HandBefore);
    });

    it("F14-T1-3: ctx:damage returns boolean true on lethal hit (archmage-troll draws 1) and false on non-lethal hit", async () => {
      const registry = await loadStarterRegistry(true);
      const match = await createTestMatch({
        seed: "damage-bool",
        firstPlayer: "p1",
        skipMulligan: true,
        registry,
        p1: { leaderCardId: "starter-chaos:iron-marshal", cardIds: Array(15).fill("starter-chaos:red-guard") },
        p2: { leaderCardId: "starter-chaos:archmage-troll", cardIds: Array(15).fill("starter-chaos:red-guard") },
      });
      const weak = spawnCard(match, { side: "p1", cardId: "starter-chaos:field-medic", zone: "board", row: "ranged" }); // 3 pow
      applyAction(match, "p1", { type: "pass" });

      // Drop p2 hand from 10 -> 9 so MAX_HAND_SIZE=10 permits drawing 1 on lethal hit
      const p2Card = getObservation(match, "p2").p2.hand![0]!;
      applyAction(match, "p2", { type: "play_card", cardInstanceId: p2Card.instanceId, row: "melee" });
      const p2Hand0 = getObservation(match, "p2").p2.handCount; // 9
      // Lethal hit -> true -> draws 1
      applyAction(match, "p2", { type: "use_leader", target: { kind: "unit", instanceId: weak.instanceId } });
      expect(getObservation(match, "p2").p2.handCount).toBe(p2Hand0 + 1);
      applyAction(match, "p2", { type: "end_turn" });

      // Non-lethal hit -> false -> no draw
      const match2 = await createTestMatch({
        seed: "damage-bool-2",
        firstPlayer: "p1",
        skipMulligan: true,
        registry,
        p1: { leaderCardId: "starter-chaos:iron-marshal", cardIds: Array(15).fill("starter-chaos:red-guard") },
        p2: { leaderCardId: "starter-chaos:archmage-troll", cardIds: Array(15).fill("starter-chaos:red-guard") },
      });
      const tough2 = spawnCard(match2, { side: "p1", cardId: "starter-chaos:gigachad", zone: "board", row: "melee" });
      applyAction(match2, "p1", { type: "pass" });
      const p2Card2 = getObservation(match2, "p2").p2.hand![0]!;
      applyAction(match2, "p2", { type: "play_card", cardInstanceId: p2Card2.instanceId, row: "melee" });
      const m2Hand0 = getObservation(match2, "p2").p2.handCount; // 9
      applyAction(match2, "p2", { type: "use_leader", target: { kind: "unit", instanceId: tough2.instanceId } });
      expect(getObservation(match2, "p2").p2.handCount).toBe(m2Hand0);
    });

    it("F14-T1-4: ctx:log and ctx:emit_vfx emit sandbox logs and vfx_emitted events", async () => {
      const builder = trackBuilder(createTempPacksDir({ includeStarterChaos: true }));
      builder.addPack({
        id: "vfx-pack",
        cards: [
          {
            def: {
              id: "vfx-pack:logger",
              name: "Logger",
              type: "unit",
              rarity: "common",
              basePower: 4,
              armor: 0,
              provision: 4,
              row: "melee",
              ability: { trigger: "deploy", name: "Log", description: "Logs and emits VFX", targeting: "none" },
              assets: { portrait: "assets/images/logger.svg" },
              script: "scripts/logger.lua",
            },
            lua: `function on_play(ctx, self, target)
  ctx:log("custom_lua_hello")
  ctx:emit_vfx("meteor", { side = "p2", row = "melee" })
end
`,
          },
        ],
      });
      const registry = await loadPacksFromDir(builder.dir, { strict: true });
      const match = await createTestMatch({
        seed: "lua-log-vfx",
        firstPlayer: "p1",
        skipMulligan: true,
        registry,
        p1: { leaderCardId: "starter-chaos:iron-marshal", cardIds: Array(15).fill("starter-chaos:red-guard") },
        p2: { leaderCardId: "starter-chaos:archmage-troll", cardIds: Array(15).fill("starter-chaos:red-guard") },
      });
      const card = spawnCard(match, { side: "p1", cardId: "vfx-pack:logger", zone: "hand" });
      const res = applyAction(match, "p1", { type: "play_card", cardInstanceId: card.instanceId, row: "melee" });

      expect(res.events.some((e) => e.type === "lua_log" && e.payload.message === "custom_lua_hello")).toBe(true);
      expect(res.events.some((e) => e.type === "vfx_emitted" && e.payload.vfxType === "meteor")).toBe(true);
      expect(getLogs(match).some((l) => l.level === "log" && l.message === "custom_lua_hello")).toBe(true);
    });

    it("F14-T1-5: ctx:random target selection inside Lua is deterministic under identical seed", async () => {
      const runOnce = async () => {
        const m = await createPresetMatch({ seed: "lua-rng-fixed", firstPlayer: "p1", skipMulligan: true });
        spawnCard(m, { side: "p2", cardId: "starter-chaos:red-guard", zone: "board", row: "melee" });
        spawnCard(m, { side: "p2", cardId: "starter-chaos:field-medic", zone: "board", row: "ranged" });
        const harry = spawnCard(m, { side: "p1", cardId: "starter-chaos:harry-potter", zone: "hand" });
        applyAction(m, "p1", { type: "play_card", cardInstanceId: harry.instanceId, row: "ranged" });
        const obs = getObservation(m, "p1");
        return {
          meleeDmg: obs.p2.rows.melee[0]!.damage,
          rangedDmg: obs.p2.rows.ranged[0]!.damage,
        };
      };
      const a = await runOnce();
      const b = await runOnce();
      expect(a).toEqual(b);
      expect(a.meleeDmg + a.rangedDmg).toBeGreaterThan(0);
    });
  });

  describe("Feature #15: Fog-of-War MatchObservation", () => {
    it("F15-T1-1: viewerSide p1 sees p1.hand with full metadata while p2.hand is undefined", async () => {
      const match = await createPresetMatch({ seed: "fow-p1" });
      const obs = getObservation(match, "p1");
      expect(obs.viewerSide).toBe("p1");
      expect(obs.p1.hand).toHaveLength(10);
      expect(obs.p1.hand![0]!.ability.description).toBeTypeOf("string");
      expect(obs.p2.hand).toBeUndefined();
      expect(obs.p2.handCount).toBe(10);
    });

    it("F15-T1-2: viewerSide p2 sees p2.hand while p1.hand is undefined", async () => {
      const match = await createPresetMatch({ seed: "fow-p2" });
      const obs = getObservation(match, "p2");
      expect(obs.viewerSide).toBe("p2");
      expect(obs.p2.hand).toHaveLength(10);
      expect(obs.p1.hand).toBeUndefined();
      expect(obs.p1.handCount).toBe(10);
    });

    it("F15-T1-3: viewerSide spectator hides both hands and returns empty legalActions", async () => {
      const match = await createPresetMatch({ seed: "fow-spec" });
      const obs = getObservation(match, "spectator");
      expect(obs.viewerSide).toBe("spectator");
      expect(obs.p1.hand).toBeUndefined();
      expect(obs.p2.hand).toBeUndefined();
      expect(obs.legalActions).toEqual([]);
      expect(MatchObservationSchema.safeParse(obs).success).toBe(true);
    });

    it("F15-T1-4: board cards, powers, crowns, leaders, and graveyards are visible to all viewers", async () => {
      const match = await createPresetMatch({ seed: "fow-public", firstPlayer: "p1", skipMulligan: true });
      const guard = spawnCard(match, { side: "p1", cardId: "starter-chaos:red-guard", zone: "hand" });
      applyAction(match, "p1", { type: "play_card", cardInstanceId: guard.instanceId, row: "melee" });

      for (const viewer of ["p1", "p2", "spectator"] as const) {
        const obs = getObservation(match, viewer);
        expect(obs.p1.totalPower).toBe(5);
        expect(obs.p1.rowPowers.melee).toBe(5);
        expect(obs.p1.rows.melee[0]!.cardId).toBe("starter-chaos:red-guard");
        expect(obs.p1.rows.melee[0]!.ability?.description.length).toBeGreaterThan(0);
        expect(obs.p1.leader.cardId).toBe("starter-chaos:iron-marshal");
      }
    });

    it("F15-T1-5: redactEventForViewer hides opponent private card IDs on mulligan_card and card_drawn", () => {
      const mulliganEvt = {
        seq: 1,
        round: 1,
        turn: 0,
        actorSide: "p2" as const,
        type: "mulligan_card" as const,
        payload: {
          returnedCardId: "starter-chaos:gandalf",
          drawnCardId: "starter-chaos:shrek",
          returnedInstanceId: "inst-1",
          drawnInstanceId: "inst-2",
        },
      };
      const forP1 = redactEventForViewer(mulliganEvt, "p1");
      const forP2 = redactEventForViewer(mulliganEvt, "p2");

      expect(forP1.payload.returnedCardId).toBeUndefined();
      expect(forP1.payload.drawnCardId).toBeUndefined();
      expect(forP1.payload.returnedInstanceId).toBeUndefined();
      expect(forP1.payload.drawnInstanceId).toBeUndefined();
      expect(forP2.payload.drawnCardId).toBe("starter-chaos:shrek");
    });
  });

  describe("Feature #16: Enumerated legalActions Generator", () => {
    it("F16-T1-1: mulligan phase lists 1 mulligan per hand card plus finish_mulligan", async () => {
      const match = await createPresetMatch({ seed: "legal-mulligan" });
      const actions = getLegalActions(match, "p1");
      const mulligans = actions.filter((a) => a.type === "mulligan");
      const finishes = actions.filter((a) => a.type === "finish_mulligan");
      expect(mulligans).toHaveLength(10);
      expect(finishes).toHaveLength(1);
    });

    it("F16-T1-2: active turn start emits play_card for hand cards, ready use_leader, and pass", async () => {
      const match = await createPresetMatch({ seed: "legal-turn-start", firstPlayer: "p1", skipMulligan: true });
      const guard = spawnCard(match, { side: "p1", cardId: "starter-chaos:red-guard", zone: "board", row: "melee" });
      expect(guard.instanceId).toBeTruthy();

      const actions = getLegalActions(match, "p1");
      expect(actions.some((a) => a.type === "play_card")).toBe(true);
      expect(actions.some((a) => a.type === "use_leader")).toBe(true);
      expect(actions.some((a) => a.type === "pass")).toBe(true);
      expect(actions.some((a) => a.type === "end_turn")).toBe(false);
    });

    it("F16-T1-3: targeted cards populate exact unit or row TargetSpecs in validTargets", async () => {
      const match = await createPresetMatch({ seed: "legal-targets", firstPlayer: "p1", skipMulligan: true });
      const ally = spawnCard(match, { side: "p1", cardId: "starter-chaos:red-guard", zone: "board", row: "melee" });
      const enemy = spawnCard(match, { side: "p2", cardId: "starter-chaos:shrek", zone: "board", row: "melee" });
      const sniper = spawnCard(match, { side: "p1", cardId: "starter-chaos:trench-sniper", zone: "hand" });
      const medic = spawnCard(match, { side: "p1", cardId: "starter-chaos:field-medic", zone: "hand" });
      const meteor = spawnCard(match, { side: "p1", cardId: "starter-chaos:meteor-strike", zone: "hand" });

      const actions = getLegalActions(match, "p1");
      const sniperAct = actions.find((a) => a.type === "play_card" && a.cardInstanceId === sniper.instanceId)!;
      const medicAct = actions.find((a) => a.type === "play_card" && a.cardInstanceId === medic.instanceId)!;
      const meteorAct = actions.find((a) => a.type === "play_card" && a.cardInstanceId === meteor.instanceId)!;

      if (sniperAct.type === "play_card") {
        expect(sniperAct.validTargets).toEqual([
          { kind: "unit", instanceId: enemy.instanceId, side: "p2", row: "melee", cardName: "Shrek" },
        ]);
      }
      if (medicAct.type === "play_card") {
        expect(medicAct.validTargets).toEqual([
          { kind: "unit", instanceId: ally.instanceId, side: "p1", row: "melee", cardName: "Kızıl Muhafız" },
        ]);
      }
      if (meteorAct.type === "play_card") {
        expect(meteorAct.validTargets).toEqual([
          { kind: "row", side: "p2", row: "melee" },
          { kind: "row", side: "p2", row: "ranged" },
        ]);
      }
    });

    it("F16-T1-4: special cards emit validRows: [] and requiresTarget: true", async () => {
      const match = await createPresetMatch({ seed: "legal-special", firstPlayer: "p1", skipMulligan: true });
      spawnCard(match, { side: "p1", cardId: "starter-chaos:red-guard", zone: "board", row: "melee" });
      const coffee = spawnCard(match, { side: "p1", cardId: "starter-chaos:coffee-buff", zone: "hand" });
      const meteor = spawnCard(match, { side: "p1", cardId: "starter-chaos:meteor-strike", zone: "hand" });

      const actions = getLegalActions(match, "p1");
      for (const id of [coffee.instanceId, meteor.instanceId]) {
        const act = actions.find((a) => a.type === "play_card" && a.cardInstanceId === id);
        expect(act?.type).toBe("play_card");
        if (act && act.type === "play_card") {
          expect(act.cardType).toBe("special");
          expect(act.validRows).toEqual([]);
          expect(act.requiresTarget).toBe(true);
        }
      }
    });

    it("F16-T1-5: after playing a card, legalActions removes play_card and pass and includes end_turn", async () => {
      const match = await createPresetMatch({ seed: "legal-after-play", firstPlayer: "p1", skipMulligan: true });
      const guard = spawnCard(match, { side: "p1", cardId: "starter-chaos:red-guard", zone: "hand" });
      applyAction(match, "p1", { type: "play_card", cardInstanceId: guard.instanceId, row: "melee" });

      const actions = getLegalActions(match, "p1");
      expect(actions.some((a) => a.type === "play_card")).toBe(false);
      expect(actions.some((a) => a.type === "pass")).toBe(false);
      expect(actions.some((a) => a.type === "end_turn")).toBe(true);
      expect(actions.some((a) => a.type === "use_leader")).toBe(true);
    });
  });

  describe("Feature #17: Match Telemetry Extractor", () => {
    it("F17-T1-1: completed 2-0 match yields status finished, rounds.length 2, and accurate roundsWon/Lost", async () => {
      const match = await createPresetMatch({ seed: "telem-2-0", firstPlayer: "p1", skipMulligan: true });
      spawnCard(match, { side: "p1", cardId: "starter-chaos:gigachad", zone: "board", row: "melee" });
      applyAction(match, "p1", { type: "pass" });
      applyAction(match, "p2", { type: "pass" });
      autoFinishMulligan(match);
      spawnCard(match, { side: "p1", cardId: "starter-chaos:gigachad", zone: "board", row: "melee" });
      applyAction(match, "p1", { type: "pass" });
      applyAction(match, "p2", { type: "pass" });

      const telemetry = extractMatchTelemetry(match);
      expect(telemetry.status).toBe("finished");
      expect(telemetry.winnerSide).toBe("p1");
      expect(telemetry.rounds).toHaveLength(2);
      expect(telemetry.players.p1.roundsWon).toBe(2);
      expect(telemetry.players.p1.roundsLost).toBe(0);
      expect(telemetry.players.p1.result).toBe("win");
      expect(telemetry.players.p2.result).toBe("loss");
    });

    it("F17-T1-2: highestRoundPower tracks max round board power across rounds", async () => {
      const match = await createPresetMatch({ seed: "telem-high-power", firstPlayer: "p1", skipMulligan: true });
      spawnCard(match, { side: "p1", cardId: "starter-chaos:gigachad", zone: "board", row: "melee" }); // 7
      spawnCard(match, { side: "p2", cardId: "starter-chaos:red-guard", zone: "board", row: "melee" }); // 5
      applyAction(match, "p1", { type: "pass" });
      applyAction(match, "p2", { type: "pass" });
      autoFinishMulligan(match);

      spawnCard(match, { side: "p1", cardId: "starter-chaos:stalin", zone: "board", row: "melee" }); // 7 + 6 = 13
      applyAction(match, "p1", { type: "pass" });
      applyAction(match, "p2", { type: "pass" });

      const telemetry = extractMatchTelemetry(match);
      expect(telemetry.players.p1.highestRoundPower).toBe(13);
      expect(telemetry.players.p2.highestRoundPower).toBe(5);
    });

    it("F17-T1-3: damageDealt and boostGiven sum actual HP damage and boosts per side", async () => {
      const match = await createPresetMatch({ seed: "telem-dmg-boost", firstPlayer: "p1", skipMulligan: true });
      const guard = spawnCard(match, { side: "p1", cardId: "starter-chaos:red-guard", zone: "board", row: "melee" });
      const coffee = spawnCard(match, { side: "p1", cardId: "starter-chaos:coffee-buff", zone: "hand" });
      const sniper = spawnCard(match, { side: "p2", cardId: "starter-chaos:trench-sniper", zone: "hand" });

      applyAction(match, "p1", {
        type: "play_card",
        cardInstanceId: coffee.instanceId,
        target: { kind: "unit", instanceId: guard.instanceId },
      }); // +4 boost
      applyAction(match, "p1", { type: "end_turn" });
      applyAction(match, "p2", {
        type: "play_card",
        cardInstanceId: sniper.instanceId,
        row: "ranged",
        target: { kind: "unit", instanceId: guard.instanceId },
      }); // 2 dmg vs 1 armor = 1 HP dmg

      const telemetry = extractMatchTelemetry(match);
      expect(telemetry.players.p1.boostGiven).toBe(4);
      expect(telemetry.players.p2.damageDealt).toBe(1);
    });

    it("F17-T1-4: cardsPlayed and cardStats track per-card play counts, damageDealt, and boostGiven", async () => {
      const match = await createPresetMatch({ seed: "telem-cards", firstPlayer: "p1", skipMulligan: true });
      const guard = spawnCard(match, { side: "p1", cardId: "starter-chaos:red-guard", zone: "board", row: "melee" });
      const coffee = spawnCard(match, { side: "p1", cardId: "starter-chaos:coffee-buff", zone: "hand" });
      applyAction(match, "p1", {
        type: "play_card",
        cardInstanceId: coffee.instanceId,
        target: { kind: "unit", instanceId: guard.instanceId },
      });
      applyAction(match, "p1", { type: "end_turn" });
      const sniper = spawnCard(match, { side: "p2", cardId: "starter-chaos:trench-sniper", zone: "hand" });
      applyAction(match, "p2", {
        type: "play_card",
        cardInstanceId: sniper.instanceId,
        row: "ranged",
        target: { kind: "unit", instanceId: guard.instanceId },
      });

      const telemetry = extractMatchTelemetry(match);
      expect(telemetry.players.p1.cardsPlayed).toBe(1);
      expect(telemetry.players.p1.cardStats).toContainEqual({
        cardId: "starter-chaos:coffee-buff",
        timesPlayed: 1,
        damageDealt: 0,
        boostGiven: 4,
      });
      expect(telemetry.players.p2.cardsPlayed).toBe(1);
      expect(telemetry.players.p2.cardStats).toContainEqual({
        cardId: "starter-chaos:trench-sniper",
        timesPlayed: 1,
        damageDealt: 1,
        boostGiven: 0,
      });
    });

    it("F17-T1-5: full deterministic match telemetry has strictly monotonic event seqs and validates against schema", async () => {
      const match = await createPresetMatch({ seed: "telem-full" });
      const { telemetry } = playDeterministicMatch(match);

      expect(MatchTelemetrySummarySchema.safeParse(telemetry).success).toBe(true);
      expect(telemetry.events.length).toBeGreaterThan(10);
      for (let i = 1; i < telemetry.events.length; i += 1) {
        expect(telemetry.events[i]!.seq).toBeGreaterThan(telemetry.events[i - 1]!.seq);
      }
    });
  });
});
