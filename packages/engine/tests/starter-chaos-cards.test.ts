import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  applyAction,
  createMatch,
  disposeMatch,
  getLegalActions,
  getLogs,
  getObservation,
  loadPacksFromDir,
  spawnCard,
  type MatchSession,
  type PackRegistry,
} from "../src/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const packsDir = path.resolve(__dirname, "../../../packs");

let registry: PackRegistry;
const sessions: MatchSession[] = [];

beforeAll(async () => {
  registry = await loadPacksFromDir(packsDir, { strict: true });
});

afterEach(() => {
  while (sessions.length > 0) {
    const s = sessions.pop();
    if (s) disposeMatch(s);
  }
});

async function createTestDuel(
  p1Cards: string[],
  p2Cards: string[],
  p1Leader = "starter-chaos:iron-marshal",
  p2Leader = "starter-chaos:archmage-troll",
): Promise<MatchSession> {
  const pad = (arr: string[]) => {
    const copy = [...arr];
    while (copy.length < 15) copy.push("starter-chaos:red-guard");
    return copy;
  };
  const m = await createMatch({
    registry,
    seed: "card-test-seed",
    mode: "sandbox",
    firstPlayer: "p1",
    skipMulligan: true,
    p1: { leaderCardId: p1Leader, cardIds: pad(p1Cards) },
    p2: { leaderCardId: p2Leader, cardIds: pad(p2Cards) },
  });
  sessions.push(m);
  return m;
}

describe("packs/starter-chaos — All 21 Cards & Preset Decks Integration", () => {
  it("1. iron-marshal (leader): +3 boost and +2 armor on ally unit (2 charges, zeal)", async () => {
    const m = await createTestDuel([], []);
    const ally = spawnCard(m, { side: "p1", cardId: "starter-chaos:trench-sniper", row: "ranged" });
    applyAction(m, "p1", {
      type: "use_leader",
      target: { kind: "unit", instanceId: ally.instanceId },
    });
    const obs = getObservation(m, "p1");
    expect(obs.p1.rows.ranged[0]?.effectivePower).toBe(9);
    expect(obs.p1.rows.ranged[0]?.armor).toBe(2);
    expect(obs.p1.leader.charges).toBe(1);
  });

  it("2. archmage-troll (leader): 3 damage to enemy unit and draws 1 card if killed", async () => {
    const m2 = await createTestDuel([], []);
    const v2 = spawnCard(m2, { side: "p1", cardId: "starter-chaos:field-medic", row: "ranged" });
    const p1c = getObservation(m2, "p1").p1.hand![0]!;
    applyAction(m2, "p1", { type: "play_card", cardInstanceId: p1c.instanceId, row: "melee" });
    applyAction(m2, "p1", { type: "end_turn" });
    // Play 1 card first so P2 has 9 cards in hand (< 10 cap) before archmage-troll draws
    const p2c = getObservation(m2, "p2").p2.hand![0]!;
    applyAction(m2, "p2", { type: "play_card", cardInstanceId: p2c.instanceId, row: "melee" });

    const beforeHand = getObservation(m2, "p2").p2.handCount;
    const beforeDeck = getObservation(m2, "p2").p2.deckCount;
    applyAction(m2, "p2", {
      type: "use_leader",
      target: { kind: "unit", instanceId: v2.instanceId },
    });
    const after = getObservation(m2, "p2");
    expect(after.p1.rows.ranged).toHaveLength(0);
    expect(after.p2.handCount).toBe(beforeHand + 1);
    expect(after.p2.deckCount).toBe(beforeDeck - 1);
  });

  it("3. stalin: clears negative statuses & heals all allies, +1 boost if 3+ historical allies", async () => {
    const m = await createTestDuel([], []);
    const a1 = spawnCard(m, { side: "p1", cardId: "starter-chaos:red-guard", row: "melee" });
    const a2 = spawnCard(m, { side: "p1", cardId: "starter-chaos:field-medic", row: "ranged" });
    const stalinInHand = spawnCard(m, { side: "p1", cardId: "starter-chaos:stalin", zone: "hand" });
    const p1Filler = getObservation(m, "p1").p1.hand![0]!;
    applyAction(m, "p1", { type: "play_card", cardInstanceId: p1Filler.instanceId, row: "melee" });
    applyAction(m, "p1", { type: "end_turn" });
    const cc = spawnCard(m, { side: "p2", cardId: "starter-chaos:cancel-culture", zone: "hand" });
    applyAction(m, "p2", {
      type: "play_card",
      cardInstanceId: cc.instanceId,
      target: { kind: "unit", instanceId: a1.instanceId },
    });
    applyAction(m, "p2", { type: "end_turn" });

    // Now a1 has locked=true and damage=2 (3 power left)
    let obs = getObservation(m, "p1");
    expect(obs.p1.rows.melee.find((u) => u.instanceId === a1.instanceId)?.statuses.locked).toBe(true);
    expect(obs.p1.rows.melee.find((u) => u.instanceId === a1.instanceId)?.damage).toBe(2);

    applyAction(m, "p1", {
      type: "play_card",
      cardInstanceId: stalinInHand.instanceId,
      row: "melee",
    });
    obs = getObservation(m, "p1");
    const a1After = obs.p1.rows.melee.find((u) => u.instanceId === a1.instanceId)!;
    const a2After = obs.p1.rows.ranged.find((u) => u.instanceId === a2.instanceId)!;
    const stalinBoard = obs.p1.rows.melee.find((u) => u.instanceId === stalinInHand.instanceId)!;
    expect(a1After.statuses.locked).toBe(false);
    expect(a1After.damage).toBe(0);
    expect(a1After.boost).toBe(1);
    expect(a2After.boost).toBe(1);
    expect(stalinBoard.boost).toBe(1);
  });

  it("4. napoleon: passive +1 aura_power to other historical allies on the same row", async () => {
    const m = await createTestDuel([], []);
    const rgSameRow = spawnCard(m, { side: "p1", cardId: "starter-chaos:red-guard", row: "melee" });
    const rgOtherRow = spawnCard(m, { side: "p1", cardId: "starter-chaos:red-guard", row: "ranged" });
    const nap = spawnCard(m, { side: "p1", cardId: "starter-chaos:napoleon", zone: "hand" });

    applyAction(m, "p1", { type: "play_card", cardInstanceId: nap.instanceId, row: "melee" });
    const obs = getObservation(m, "p1");
    expect(obs.p1.rows.melee.find((u) => u.instanceId === rgSameRow.instanceId)?.auraModifier).toBe(1);
    expect(obs.p1.rows.melee.find((u) => u.instanceId === nap.instanceId)?.auraModifier).toBe(0);
    expect(obs.p1.rows.ranged.find((u) => u.instanceId === rgOtherRow.instanceId)?.auraModifier).toBe(0);
  });

  it("5. julius-caesar: order (no zeal, charges: 0, cooldown: 2) +2 boost and +1 armor if historical", async () => {
    const m = await createTestDuel([], []);
    const caesar = spawnCard(m, { side: "p1", cardId: "starter-chaos:julius-caesar", zone: "hand" });
    const ally = spawnCard(m, { side: "p1", cardId: "starter-chaos:red-guard", row: "melee" });

    applyAction(m, "p1", { type: "play_card", cardInstanceId: caesar.instanceId, row: "melee" });
    // No zeal -> cannot activate on play turn
    expect(
      getLegalActions(m, "p1").some(
        (a) => a.type === "use_order" && a.sourceInstanceId === caesar.instanceId,
      ),
    ).toBe(false);
    applyAction(m, "p1", { type: "end_turn" });
    const p2c = getObservation(m, "p2").p2.hand![0]!;
    applyAction(m, "p2", { type: "play_card", cardInstanceId: p2c.instanceId, row: "melee" });
    applyAction(m, "p2", { type: "end_turn" });

    // Turn 2: can activate Julius Caesar on historical ally
    applyAction(m, "p1", {
      type: "use_order",
      sourceInstanceId: caesar.instanceId,
      target: { kind: "unit", instanceId: ally.instanceId },
    });
    const obs = getObservation(m, "p1");
    const allyBoard = obs.p1.rows.melee.find((u) => u.instanceId === ally.instanceId)!;
    expect(allyBoard.effectivePower).toBe(8);
    expect(allyBoard.armor).toBe(2);
    expect(obs.p1.rows.melee.find((u) => u.instanceId === caesar.instanceId)?.cooldown).toBe(2);
  });

  it("6. gigachad: deploys with resilience and gains +2 armor if another meme unit is on board", async () => {
    const m = await createTestDuel([], []);
    spawnCard(m, { side: "p1", cardId: "starter-chaos:shrek", row: "melee" });
    const giga = spawnCard(m, { side: "p1", cardId: "starter-chaos:gigachad", zone: "hand" });
    applyAction(m, "p1", { type: "play_card", cardInstanceId: giga.instanceId, row: "melee" });
    const obs = getObservation(m, "p1");
    const gigaBoard = obs.p1.rows.melee.find((u) => u.instanceId === giga.instanceId)!;
    expect(gigaBoard.statuses.resilience).toBe(true);
    expect(gigaBoard.armor).toBe(2);
  });

  it("7. gandalf: damages highest enemy melee unit by 3 and locks it", async () => {
    const m = await createTestDuel([], []);
    const small = spawnCard(m, { side: "p2", cardId: "starter-chaos:field-medic", row: "melee" }); // 3
    const big = spawnCard(m, { side: "p2", cardId: "starter-chaos:gigachad", row: "melee" }); // 7
    const gandalf = spawnCard(m, { side: "p1", cardId: "starter-chaos:gandalf", zone: "hand" });

    applyAction(m, "p1", { type: "play_card", cardInstanceId: gandalf.instanceId, row: "ranged" });
    const obs = getObservation(m, "p1");
    const bigBoard = obs.p2.rows.melee.find((u) => u.instanceId === big.instanceId)!;
    expect(bigBoard.effectivePower).toBe(4);
    expect(bigBoard.statuses.locked).toBe(true);
    expect(obs.p2.rows.melee.find((u) => u.instanceId === small.instanceId)?.effectivePower).toBe(3);
  });

  it("8. harry-potter: gains immune + shield and deals 2 damage to random enemy", async () => {
    const m = await createTestDuel([], []);
    const enemy = spawnCard(m, { side: "p2", cardId: "starter-chaos:gigachad", row: "melee" }); // 7
    const hp = spawnCard(m, { side: "p1", cardId: "starter-chaos:harry-potter", zone: "hand" });

    applyAction(m, "p1", { type: "play_card", cardInstanceId: hp.instanceId, row: "ranged" });
    const obs = getObservation(m, "p1");
    const hpBoard = obs.p1.rows.ranged.find((u) => u.instanceId === hp.instanceId)!;
    expect(hpBoard.statuses.immune).toBe(true);
    expect(hpBoard.statuses.shield).toBe(true);
    expect(obs.p2.rows.melee.find((u) => u.instanceId === enemy.instanceId)?.effectivePower).toBe(5);
  });

  it("9. shrek: engine boosts self by #neighbors at turn end", async () => {
    const m = await createTestDuel([], []);
    spawnCard(m, { side: "p1", cardId: "starter-chaos:red-guard", row: "melee" });
    const shrek = spawnCard(m, { side: "p1", cardId: "starter-chaos:shrek", zone: "hand" });
    applyAction(m, "p1", { type: "play_card", cardInstanceId: shrek.instanceId, row: "melee" });
    applyAction(m, "p1", { type: "end_turn" });

    const obs = getObservation(m, "p1");
    expect(obs.p1.rows.melee.find((u) => u.instanceId === shrek.instanceId)?.effectivePower).toBe(6);
  });

  it("10. toxic-streamer: engine deals 1 damage to random enemy at turn end", async () => {
    const m = await createTestDuel([], []);
    const enemy = spawnCard(m, { side: "p2", cardId: "starter-chaos:gigachad", row: "melee" });
    const ts = spawnCard(m, { side: "p1", cardId: "starter-chaos:toxic-streamer", zone: "hand" });
    applyAction(m, "p1", { type: "play_card", cardInstanceId: ts.instanceId, row: "ranged" });
    applyAction(m, "p1", { type: "end_turn" });

    const obs = getObservation(m, "p1");
    expect(obs.p2.rows.melee.find((u) => u.instanceId === enemy.instanceId)?.effectivePower).toBe(6);
  });

  it.each([
    ["starter-chaos:red-guard", 6, 1],
    ["starter-chaos:shield-knight", 6, 1],
    ["starter-chaos:trench-sniper", 6, 0],
    ["starter-chaos:keyboard-warrior", 6, 0],
  ] as const)(
    "plain unit %s: printed stats only, no ability, script or Lua hook",
    async (cardId, basePower, armor) => {
      const def = registry.cards.get(cardId);
      expect(def?.type).toBe("unit");
      if (def?.type !== "unit") return;
      expect(def.basePower).toBe(basePower);
      expect(def.armor).toBe(armor);
      expect(def.ability).toBeUndefined();
      expect(def.script).toBeUndefined();
      expect(def.keywords).toEqual([]);
      expect(registry.scripts.has(cardId)).toBe(false);

      const m = await createTestDuel([], []);
      const plain = spawnCard(m, { side: "p1", cardId, zone: "hand" });
      applyAction(m, "p1", {
        type: "play_card",
        cardInstanceId: plain.instanceId,
        row: def.row === "any" ? "melee" : def.row,
      });
      const obs = getObservation(m, "p1");
      const board = [
        ...obs.p1.rows.melee,
        ...obs.p1.rows.ranged,
      ].find((u) => u.instanceId === plain.instanceId)!;
      expect(board.effectivePower).toBe(basePower);
      expect(board.armor).toBe(armor);
      expect(board.ability).toBeUndefined();
      expect(board.zeal).toBe(false);
      expect(getLogs(m).filter((entry) => entry.level === "error")).toEqual([]);
    },
  );

  it("12. red-guard plain body stays 6/1 beside another historical ally; tag counting lives on Stalin/Napoleon", async () => {
    const m = await createTestDuel([], []);
    spawnCard(m, { side: "p1", cardId: "starter-chaos:field-medic", row: "ranged" });
    const rg = spawnCard(m, { side: "p1", cardId: "starter-chaos:red-guard", zone: "hand" });
    applyAction(m, "p1", { type: "play_card", cardInstanceId: rg.instanceId, row: "melee" });
    const board = getObservation(m, "p1").p1.rows.melee[0]!;
    expect(board.effectivePower).toBe(6);
    expect(board.armor).toBe(1);
    expect(board.ability).toBeUndefined();
  });

  it("13. shield-knight plain body grants no shield; Harry remains the shield source", async () => {
    const m = await createTestDuel([], []);
    const ally = spawnCard(m, { side: "p1", cardId: "starter-chaos:trench-sniper", row: "ranged" });
    const sk = spawnCard(m, { side: "p1", cardId: "starter-chaos:shield-knight", zone: "hand" });
    applyAction(m, "p1", { type: "play_card", cardInstanceId: sk.instanceId, row: "melee" });
    const obs = getObservation(m, "p1");
    expect(obs.p1.rows.ranged.find((u) => u.instanceId === ally.instanceId)?.statuses.shield).toBe(false);
    expect(obs.p1.rows.melee.find((u) => u.instanceId === sk.instanceId)?.effectivePower).toBe(6);
  });

  it("14. field-medic: applies 3 vitality to ally unit", async () => {
    const m = await createTestDuel([], []);
    const ally = spawnCard(m, { side: "p1", cardId: "starter-chaos:trench-sniper", row: "ranged" });
    const fm = spawnCard(m, { side: "p1", cardId: "starter-chaos:field-medic", zone: "hand" });
    applyAction(m, "p1", {
      type: "play_card",
      cardInstanceId: fm.instanceId,
      row: "ranged",
      target: { kind: "unit", instanceId: ally.instanceId },
    });
    expect(getObservation(m, "p1").p1.rows.ranged[0]?.statuses.vitality).toBe(3);
  });

  it("15. trench-sniper plain body deals no deploy damage and needs no target", async () => {
    const m = await createTestDuel([], []);
    const enemy = spawnCard(m, { side: "p2", cardId: "starter-chaos:gigachad", row: "melee" });
    const ts = spawnCard(m, { side: "p1", cardId: "starter-chaos:trench-sniper", zone: "hand" });
    applyAction(m, "p1", {
      type: "play_card",
      cardInstanceId: ts.instanceId,
      row: "ranged",
    });
    const obs = getObservation(m, "p1");
    expect(obs.p2.rows.melee.find((u) => u.instanceId === enemy.instanceId)?.effectivePower).toBe(7);
    expect(obs.p1.rows.ranged[0]?.effectivePower).toBe(6);
  });

  it("16. vampire-lord: applies 3 bleeding to target enemy unit", async () => {
    const m = await createTestDuel([], []);
    const enemy = spawnCard(m, { side: "p2", cardId: "starter-chaos:gigachad", row: "melee" });
    const vl = spawnCard(m, { side: "p1", cardId: "starter-chaos:vampire-lord", zone: "hand" });
    applyAction(m, "p1", {
      type: "play_card",
      cardInstanceId: vl.instanceId,
      row: "melee",
      target: { kind: "unit", instanceId: enemy.instanceId },
    });
    expect(getObservation(m, "p1").p2.rows.melee[0]?.statuses.bleeding).toBe(3);
  });

  it("17. troll-spy: deploys onto opponent board with spy status and draws 1 card for actor", async () => {
    const m = await createTestDuel([], []);
    // Play 1 card first so P1 hand is 9 (< 10 cap) on turn 2 before troll-spy draws
    const p1c = getObservation(m, "p1").p1.hand![0]!;
    applyAction(m, "p1", { type: "play_card", cardInstanceId: p1c.instanceId, row: "melee" });
    applyAction(m, "p1", { type: "end_turn" });
    const p2c = getObservation(m, "p2").p2.hand![0]!;
    applyAction(m, "p2", { type: "play_card", cardInstanceId: p2c.instanceId, row: "melee" });
    applyAction(m, "p2", { type: "end_turn" });

    const spy = spawnCard(m, { side: "p1", cardId: "starter-chaos:troll-spy", zone: "hand" });
    const handBefore = getObservation(m, "p1").p1.handCount; // 10 (9 + spawned spy)
    const deckBefore = getObservation(m, "p1").p1.deckCount;

    applyAction(m, "p1", {
      type: "play_card",
      cardInstanceId: spy.instanceId,
      row: "melee",
    });
    const obs = getObservation(m, "p1");
    expect(obs.p2.rows.melee.some((u) => u.instanceId === spy.instanceId)).toBe(true);
    expect(obs.p2.rows.melee.find((u) => u.instanceId === spy.instanceId)?.statuses.spy).toBe(true);
    expect(obs.p1.handCount).toBe(handBefore); // -1 played + 1 drawn (9 -> 10)
    expect(obs.p1.deckCount).toBe(deckBefore - 1);
  });

  it("18. meteor-strike (special): damages all units on target enemy row by 2", async () => {
    const m = await createTestDuel([], []);
    spawnCard(m, { side: "p2", cardId: "starter-chaos:gigachad", row: "ranged" }); // 7
    spawnCard(m, { side: "p2", cardId: "starter-chaos:trench-sniper", row: "ranged" }); // 4
    const ms = spawnCard(m, { side: "p1", cardId: "starter-chaos:meteor-strike", zone: "hand" });

    applyAction(m, "p1", {
      type: "play_card",
      cardInstanceId: ms.instanceId,
      target: { kind: "row", side: "p2", row: "ranged" },
    });
    const obs = getObservation(m, "p1");
    expect(obs.p2.rows.ranged.map((u) => u.effectivePower)).toEqual([5, 4]);
    expect(obs.p1.graveyard.some((g) => g.instanceId === ms.instanceId)).toBe(true);
  });

  it("19. cancel-culture (special): locks and deals 3 damage to target enemy unit", async () => {
    const m = await createTestDuel([], []);
    const enemy = spawnCard(m, { side: "p2", cardId: "starter-chaos:gigachad", row: "melee" });
    const cc = spawnCard(m, { side: "p1", cardId: "starter-chaos:cancel-culture", zone: "hand" });

    applyAction(m, "p1", {
      type: "play_card",
      cardInstanceId: cc.instanceId,
      target: { kind: "unit", instanceId: enemy.instanceId },
    });
    const e = getObservation(m, "p1").p2.rows.melee[0]!;
    expect(e.statuses.locked).toBe(true);
    expect(e.effectivePower).toBe(4);
  });

  it("20. coffee-buff (special): +4 boost and 2 vitality to target ally unit", async () => {
    const m = await createTestDuel([], []);
    const ally = spawnCard(m, { side: "p1", cardId: "starter-chaos:trench-sniper", row: "ranged" });
    const cb = spawnCard(m, { side: "p1", cardId: "starter-chaos:coffee-buff", zone: "hand" });

    applyAction(m, "p1", {
      type: "play_card",
      cardInstanceId: cb.instanceId,
      target: { kind: "unit", instanceId: ally.instanceId },
    });
    const a = getObservation(m, "p1").p1.rows.ranged[0]!;
    expect(a.effectivePower).toBe(10);
    expect(a.statuses.vitality).toBe(2);
  });

  it("21. propaganda-radio (artifact): zeal + unlimited charges with cooldown 2, +2 boost to ally", async () => {
    const m = await createTestDuel([], []);
    const ally = spawnCard(m, { side: "p1", cardId: "starter-chaos:trench-sniper", row: "ranged" });
    const radio = spawnCard(m, { side: "p1", cardId: "starter-chaos:propaganda-radio", zone: "hand" });

    applyAction(m, "p1", {
      type: "play_card",
      cardInstanceId: radio.instanceId,
      row: "ranged",
    });
    applyAction(m, "p1", {
      type: "use_order",
      sourceInstanceId: radio.instanceId,
      target: { kind: "unit", instanceId: ally.instanceId },
    });
    const obs = getObservation(m, "p1");
    expect(obs.p1.rows.ranged.find((u) => u.instanceId === ally.instanceId)?.effectivePower).toBe(8);
    expect(obs.p1.rows.ranged.find((u) => u.instanceId === radio.instanceId)?.cooldown).toBe(2);
  });

  it("simulates a full end-to-end match between deck-historical and deck-meme-wizards using legalActions", async () => {
    const hist = registry.decks.get("starter-chaos:deck-historical")!;
    const meme = registry.decks.get("starter-chaos:deck-meme-wizards")!;

    const match = await createMatch({
      registry,
      seed: "e2e-full-match",
      p1: { deckId: hist.id, leaderCardId: hist.leaderCardId, cardIds: hist.cardIds },
      p2: { deckId: meme.id, leaderCardId: meme.leaderCardId, cardIds: meme.cardIds },
    });
    sessions.push(match);

    let safety = 0;
    while (getObservation(match, "spectator").phase !== "finished" && safety < 500) {
      safety++;
      const obsSpec = getObservation(match, "spectator");
      if (obsSpec.phase === "mulligan") {
        if (!obsSpec.p1.mulliganFinished) {
          applyAction(match, "p1", { type: "finish_mulligan" });
        } else if (!obsSpec.p2.mulliganFinished) {
          applyAction(match, "p2", { type: "finish_mulligan" });
        }
        continue;
      }

      const active = obsSpec.activeSide!;
      const legal = getLegalActions(match, active);
      expect(legal.length).toBeGreaterThan(0);

      const play = legal.find((a) => a.type === "play_card");
      if (play && play.type === "play_card") {
        applyAction(match, active, {
          type: "play_card",
          cardInstanceId: play.cardInstanceId,
          row: play.validRows[0],
          target: play.validTargets?.[0],
        });
        continue;
      }

      const endTurn = legal.find((a) => a.type === "end_turn");
      if (endTurn) {
        applyAction(match, active, { type: "end_turn" });
        continue;
      }

      const pass = legal.find((a) => a.type === "pass");
      expect(pass).toBeDefined();
      applyAction(match, active, { type: "pass" });
    }

    const fin = getObservation(match, "spectator");
    expect(fin.phase).toBe("finished");
    expect(["p1", "p2", "draw"]).toContain(fin.winnerSide);
    expect(fin.rounds.length).toBeGreaterThanOrEqual(2);
  });
});
