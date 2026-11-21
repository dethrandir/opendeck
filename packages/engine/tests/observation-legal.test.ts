import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  applyAction,
  createMatch,
  disposeMatch,
  getLegalActions,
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

describe("Fog-of-War MatchObservation & legalActions Enumerator", () => {
  it("redacts opponent hand and deck order for p1, p2, and spectator", async () => {
    const hist = registry.decks.get("starter-chaos:deck-historical")!;
    const meme = registry.decks.get("starter-chaos:deck-meme-wizards")!;

    const match = await createMatch({
      registry,
      seed: "fog-1",
      firstPlayer: "p1",
      skipMulligan: true,
      p1: { leaderCardId: hist.leaderCardId, cardIds: hist.cardIds },
      p2: { leaderCardId: meme.leaderCardId, cardIds: meme.cardIds },
    });
    sessions.push(match);

    const p1Obs = getObservation(match, "p1");
    expect(p1Obs.p1.hand).toHaveLength(10);
    expect(p1Obs.p2.hand).toBeUndefined();
    expect(p1Obs.p2.handCount).toBe(10);
    expect(p1Obs.p2.deckCount).toBe(5);
    expect(p1Obs.legalActions.length).toBeGreaterThan(0);

    const p2Obs = getObservation(match, "p2");
    expect(p2Obs.p2.hand).toHaveLength(10);
    expect(p2Obs.p1.hand).toBeUndefined();
    expect(p2Obs.legalActions).toEqual([]);

    const specObs = getObservation(match, "spectator");
    expect(specObs.p1.hand).toBeUndefined();
    expect(specObs.p2.hand).toBeUndefined();
    expect(specObs.legalActions).toEqual([]);
  });

  it("emits validRows: [] for special cards, row targets for meteor-strike, and excludes immune units from unit targets", async () => {
    const match = await createMatch({
      registry,
      seed: "legal-targets",
      firstPlayer: "p1",
      skipMulligan: true,
      p1: {
        leaderCardId: "starter-chaos:iron-marshal",
        cardIds: [
          "starter-chaos:meteor-strike", // special, enemy_row
          "starter-chaos:cancel-culture", // special, enemy_unit
          "starter-chaos:trench-sniper", // unit, enemy_unit
          ...Array(7).fill("starter-chaos:red-guard"),
        ],
      },
      p2: {
        leaderCardId: "starter-chaos:archmage-troll",
        cardIds: Array(10).fill("starter-chaos:red-guard"),
      },
    });
    sessions.push(match);

    // Empty enemy board: special enemy_unit (cancel-culture) should NOT be playable,
    // while unit enemy_unit (trench-sniper) IS playable with validTargets: [],
    // and special enemy_row (meteor-strike) IS playable with validRows: [] and 2 row targets!
    const p1Hand = getObservation(match, "p1").p1.hand!;
    const meteorId = p1Hand.find((c) => c.cardId === "starter-chaos:meteor-strike")!.instanceId;
    const cancelId = p1Hand.find((c) => c.cardId === "starter-chaos:cancel-culture")!.instanceId;
    const sniperId = p1Hand.find((c) => c.cardId === "starter-chaos:trench-sniper")!.instanceId;

    let actions = getLegalActions(match, "p1");
    const meteorAct = actions.find(
      (a) => a.type === "play_card" && a.cardInstanceId === meteorId,
    );
    expect(meteorAct?.type).toBe("play_card");
    if (meteorAct?.type === "play_card") {
      expect(meteorAct.validRows).toEqual([]);
      expect(meteorAct.validTargets).toEqual([
        { kind: "row", side: "p2", row: "melee" },
        { kind: "row", side: "p2", row: "ranged" },
      ]);
    }

    expect(
      actions.some((a) => a.type === "play_card" && a.cardInstanceId === cancelId),
    ).toBe(false);

    const sniperAct = actions.find(
      (a) => a.type === "play_card" && a.cardInstanceId === sniperId,
    );
    expect(sniperAct?.type).toBe("play_card");
    if (sniperAct?.type === "play_card") {
      expect(sniperAct.validTargets).toEqual([]);
      expect(sniperAct.validRows).toEqual(["ranged"]);
    }

    // Spawn a targetable red-guard and Harry Potter (with triggerOnPlay -> immune) on P2
    const targetable = spawnCard(match, {
      side: "p2",
      cardId: "starter-chaos:red-guard",
      zone: "board",
      row: "melee",
    });
    applyAction(match, "p1", {
      type: "play_card",
      cardInstanceId: p1Hand.find((c) => c.cardId === "starter-chaos:red-guard")!.instanceId,
      row: "melee",
    });
    applyAction(match, "p1", { type: "end_turn" });

    const hp = spawnCard(match, {
      side: "p2",
      cardId: "starter-chaos:harry-potter",
      zone: "board",
      row: "ranged",
      triggerOnPlay: true,
    });
    const p2c = getObservation(match, "p2").p2.hand![0]!;
    applyAction(match, "p2", { type: "play_card", cardInstanceId: p2c.instanceId, row: "melee" });
    applyAction(match, "p2", { type: "end_turn" });

    actions = getLegalActions(match, "p1");
    const cancelAct = actions.find(
      (a) => a.type === "play_card" && a.cardInstanceId === cancelId,
    );
    expect(cancelAct?.type).toBe("play_card");
    if (cancelAct?.type === "play_card") {
      const targetIds = (cancelAct.validTargets ?? []).map((t) =>
        t.kind === "unit" ? t.instanceId : "",
      );
      expect(targetIds).toContain(targetable.instanceId);
      expect(targetIds).not.toContain(hp.instanceId);
    }
  });

  it("checks opponent row capacity for spy units in legalActions", async () => {
    const match = await createMatch({
      registry,
      seed: "spy-cap",
      firstPlayer: "p1",
      skipMulligan: true,
      p1: {
        leaderCardId: "starter-chaos:iron-marshal",
        cardIds: [
          "starter-chaos:troll-spy",
          ...Array(9).fill("starter-chaos:red-guard"),
        ],
      },
      p2: {
        leaderCardId: "starter-chaos:archmage-troll",
        cardIds: Array(10).fill("starter-chaos:red-guard"),
      },
    });
    sessions.push(match);

    // Fill P2's melee row to 9 units
    for (let i = 0; i < 9; i++) {
      spawnCard(match, {
        side: "p2",
        cardId: "starter-chaos:red-guard",
        zone: "board",
        row: "melee",
      });
    }

    const spyId = getObservation(match, "p1").p1.hand!.find(
      (c) => c.cardId === "starter-chaos:troll-spy",
    )!.instanceId;
    const spyAct = getLegalActions(match, "p1").find(
      (a) => a.type === "play_card" && a.cardInstanceId === spyId,
    );
    expect(spyAct?.type).toBe("play_card");
    if (spyAct?.type === "play_card") {
      expect(spyAct.validRows).toEqual(["ranged"]);
    }
  });

  it("redacts cardId and private identities in recentEvents for card_drawn, hand card_spawned, and mulligan_card", async () => {
    const hist = registry.decks.get("starter-chaos:deck-historical")!;
    const meme = registry.decks.get("starter-chaos:deck-meme-wizards")!;

    const match = await createMatch({
      registry,
      seed: "fog-events-1",
      firstPlayer: "p1",
      skipMulligan: false,
      p1: { leaderCardId: hist.leaderCardId, cardIds: hist.cardIds },
      p2: { leaderCardId: meme.leaderCardId, cardIds: meme.cardIds },
    });
    sessions.push(match);

    // Perform mulligan for p1 and p2
    const p1Swap = getObservation(match, "p1").p1.hand![0]!;
    const p2Swap = getObservation(match, "p2").p2.hand![0]!;
    applyAction(match, "p1", { type: "mulligan", cardInstanceId: p1Swap.instanceId });
    applyAction(match, "p2", { type: "mulligan", cardInstanceId: p2Swap.instanceId });
    applyAction(match, "p1", { type: "finish_mulligan" });
    applyAction(match, "p2", { type: "finish_mulligan" });

    // Spawn a card into p1's hand and a public card onto p2's board
    spawnCard(match, {
      side: "p1",
      cardId: "starter-chaos:napoleon",
      zone: "hand",
    });
    spawnCard(match, {
      side: "p2",
      cardId: "starter-chaos:red-guard",
      zone: "board",
      row: "melee",
    });

    const p1Obs = getObservation(match, "p1");
    const p2Obs = getObservation(match, "p2");
    const specObs = getObservation(match, "spectator");

    const hiddenTypes = new Set(["card_drawn", "mulligan_card"]);
    const isHiddenEvent = (e: { type: string; payload: Record<string, unknown> }) =>
      hiddenTypes.has(e.type) || (e.type === "card_spawned" && e.payload.zone === "hand");

    // P1 sees P1's own drawn/mulliganed/hand-spawned cardIds, never P2's
    const p1OwnHandSpawn = p1Obs.recentEvents.find(
      (e) => e.type === "card_spawned" && e.actorSide === "p1" && e.payload.zone === "hand",
    );
    expect(p1OwnHandSpawn?.payload.cardId).toBe("starter-chaos:napoleon");

    const p1OwnMulligan = p1Obs.recentEvents.find(
      (e) => e.type === "mulligan_card" && e.actorSide === "p1",
    );
    expect(typeof p1OwnMulligan?.payload.returnedCardId).toBe("string");
    expect(typeof p1OwnMulligan?.payload.drawnCardId).toBe("string");

    // Ensure card_drawn events are actually present in recentEvents and non-vacuous
    expect(
      p1Obs.recentEvents.some(
        (e) => e.type === "card_drawn" && e.actorSide === "p1" && typeof e.payload.cardId === "string",
      ),
    ).toBe(true);
    expect(
      p1Obs.recentEvents.some((e) => e.type === "card_drawn" && e.actorSide === "p2"),
    ).toBe(true);

    for (const evt of p1Obs.recentEvents.filter((e) => isHiddenEvent(e) && e.actorSide !== "p1")) {
      expect(evt.payload.cardId).toBeUndefined();
      expect(evt.payload.instanceId).toBeUndefined();
      expect(evt.payload.returnedCardId).toBeUndefined();
      expect(evt.payload.drawnCardId).toBeUndefined();
      expect(evt.payload.returnedInstanceId).toBeUndefined();
      expect(evt.payload.drawnInstanceId).toBeUndefined();
    }

    // P2 sees P2's own mulligan/draw cardIds, never P1's
    const p2OwnMulligan = p2Obs.recentEvents.find(
      (e) => e.type === "mulligan_card" && e.actorSide === "p2",
    );
    expect(typeof p2OwnMulligan?.payload.returnedCardId).toBe("string");
    expect(typeof p2OwnMulligan?.payload.drawnCardId).toBe("string");

    for (const evt of p2Obs.recentEvents.filter((e) => isHiddenEvent(e) && e.actorSide !== "p2")) {
      expect(evt.payload.cardId).toBeUndefined();
      expect(evt.payload.instanceId).toBeUndefined();
      expect(evt.payload.returnedCardId).toBeUndefined();
      expect(evt.payload.drawnCardId).toBeUndefined();
      expect(evt.payload.returnedInstanceId).toBeUndefined();
      expect(evt.payload.drawnInstanceId).toBeUndefined();
    }

    // Spectator sees zero private cardIds on any hidden-hand event
    for (const evt of specObs.recentEvents.filter(isHiddenEvent)) {
      expect(evt.payload.cardId).toBeUndefined();
      expect(evt.payload.instanceId).toBeUndefined();
      expect(evt.payload.returnedCardId).toBeUndefined();
      expect(evt.payload.drawnCardId).toBeUndefined();
      expect(evt.payload.returnedInstanceId).toBeUndefined();
      expect(evt.payload.drawnInstanceId).toBeUndefined();
    }

    // Public board spawn remains visible to everyone including spectator
    const specBoardSpawn = specObs.recentEvents.find(
      (e) => e.type === "card_spawned" && e.payload.zone === "board",
    );
    expect(specBoardSpawn?.payload.cardId).toBe("starter-chaos:red-guard");
  });

  it("allows end_turn without softlock when turnActionTaken is true and hand has only unplayable cards (cancel-culture, coffee-buff, troll-spy, full-row unit)", async () => {
    // Scenario A: cancel-culture only in hand, opponent board empty, iron-marshal used
    const mA = await createMatch({
      registry,
      seed: "softlock-cancel",
      firstPlayer: "p1",
      skipMulligan: true,
      p1: {
        leaderCardId: "starter-chaos:iron-marshal",
        cardIds: Array(10).fill("starter-chaos:cancel-culture"),
      },
      p2: {
        leaderCardId: "starter-chaos:archmage-troll",
        cardIds: Array(10).fill("starter-chaos:red-guard"),
      },
    });
    sessions.push(mA);
    mA.sides.p1.hand.splice(1); // Keep exactly 1 unplayable cancel-culture in hand
    const allyA = spawnCard(mA, {
      side: "p1",
      cardId: "starter-chaos:red-guard",
      zone: "board",
      row: "melee",
    });
    applyAction(mA, "p1", {
      type: "use_leader",
      target: { kind: "unit", instanceId: allyA.instanceId },
    });
    applyAction(mA, "p1", {
      type: "use_leader",
      target: { kind: "unit", instanceId: allyA.instanceId },
    });

    let actionsA = getLegalActions(mA, "p1");
    expect(actionsA.some((a) => a.type === "play_card")).toBe(false);
    expect(actionsA.some((a) => a.type === "pass")).toBe(false);
    expect(actionsA.some((a) => a.type === "end_turn")).toBe(true);

    const afterA = applyAction(mA, "p1", { type: "end_turn" });
    expect(afterA.observation.activeSide).toBe("p2");
    expect(afterA.observation.p1.passed).toBe(false); // hand.length > 0 must NOT auto-pass

    // Scenario B: coffee-buff only in hand, ally board empty, archmage-troll used on enemy
    const mB = await createMatch({
      registry,
      seed: "softlock-coffee",
      firstPlayer: "p1",
      skipMulligan: true,
      p1: {
        leaderCardId: "starter-chaos:archmage-troll",
        cardIds: Array(10).fill("starter-chaos:coffee-buff"),
      },
      p2: {
        leaderCardId: "starter-chaos:iron-marshal",
        cardIds: Array(10).fill("starter-chaos:red-guard"),
      },
    });
    sessions.push(mB);
    mB.sides.p1.hand.splice(1); // Keep 1 coffee-buff
    const enemyB = spawnCard(mB, {
      side: "p2",
      cardId: "starter-chaos:red-guard",
      zone: "board",
      row: "melee",
    });
    applyAction(mB, "p1", {
      type: "use_leader",
      target: { kind: "unit", instanceId: enemyB.instanceId },
    });

    const actionsB = getLegalActions(mB, "p1");
    expect(actionsB).toEqual([{ type: "end_turn" }]);
    const afterB = applyAction(mB, "p1", { type: "end_turn" });
    expect(afterB.observation.activeSide).toBe("p2");
    expect(afterB.observation.p1.passed).toBe(false);

    // Scenario C: troll-spy only in hand, enemy melee & ranged rows both full (9 each)
    const mC = await createMatch({
      registry,
      seed: "softlock-spy",
      firstPlayer: "p1",
      skipMulligan: true,
      p1: {
        leaderCardId: "starter-chaos:iron-marshal",
        cardIds: Array(10).fill("starter-chaos:troll-spy"),
      },
      p2: {
        leaderCardId: "starter-chaos:archmage-troll",
        cardIds: Array(10).fill("starter-chaos:red-guard"),
      },
    });
    sessions.push(mC);
    mC.sides.p1.hand.splice(1);
    const allyC = spawnCard(mC, {
      side: "p1",
      cardId: "starter-chaos:red-guard",
      zone: "board",
      row: "melee",
    });
    for (let i = 0; i < 9; i++) {
      spawnCard(mC, { side: "p2", cardId: "starter-chaos:red-guard", zone: "board", row: "melee" });
      spawnCard(mC, { side: "p2", cardId: "starter-chaos:red-guard", zone: "board", row: "ranged" });
    }
    applyAction(mC, "p1", {
      type: "use_leader",
      target: { kind: "unit", instanceId: allyC.instanceId },
    });
    // Still has 1 leader charge left, so end_turn should ALREADY be available (no playable card)
    const actionsC = getLegalActions(mC, "p1");
    expect(actionsC.some((a) => a.type === "play_card")).toBe(false);
    expect(actionsC.some((a) => a.type === "end_turn")).toBe(true);
    const afterC = applyAction(mC, "p1", { type: "end_turn" });
    expect(afterC.observation.activeSide).toBe("p2");
    expect(afterC.observation.p1.passed).toBe(false);

    // Scenario D: When a playable card STILL exists after use_leader, end_turn must remain illegal
    const mD = await createMatch({
      registry,
      seed: "playable-blocks-end",
      firstPlayer: "p1",
      skipMulligan: true,
      p1: {
        leaderCardId: "starter-chaos:iron-marshal",
        cardIds: Array(10).fill("starter-chaos:red-guard"),
      },
      p2: {
        leaderCardId: "starter-chaos:archmage-troll",
        cardIds: Array(10).fill("starter-chaos:red-guard"),
      },
    });
    sessions.push(mD);
    const allyD = spawnCard(mD, {
      side: "p1",
      cardId: "starter-chaos:red-guard",
      zone: "board",
      row: "melee",
    });
    applyAction(mD, "p1", {
      type: "use_leader",
      target: { kind: "unit", instanceId: allyD.instanceId },
    });
    expect(getLegalActions(mD, "p1").some((a) => a.type === "end_turn")).toBe(false);
    expect(() => applyAction(mD, "p1", { type: "end_turn" })).toThrow();

    // Scenario E: row-locked unit (red-guard) when ally melee row is full (9 cards) -> end_turn allowed
    // and auto-pass still triggers strictly when hand.length === 0
    const mE = await createMatch({
      registry,
      seed: "softlock-row-full",
      firstPlayer: "p1",
      skipMulligan: true,
      p1: {
        leaderCardId: "starter-chaos:iron-marshal",
        cardIds: Array(10).fill("starter-chaos:red-guard"),
      },
      p2: {
        leaderCardId: "starter-chaos:archmage-troll",
        cardIds: Array(10).fill("starter-chaos:red-guard"),
      },
    });
    sessions.push(mE);
    mE.sides.p1.hand.splice(1); // 1 red-guard in hand
    const meleeIds: string[] = [];
    for (let i = 0; i < 9; i++) {
      meleeIds.push(
        spawnCard(mE, { side: "p1", cardId: "starter-chaos:red-guard", zone: "board", row: "melee" })
          .instanceId,
      );
    }
    applyAction(mE, "p1", {
      type: "use_leader",
      target: { kind: "unit", instanceId: meleeIds[0]! },
    });
    expect(getLegalActions(mE, "p1").some((a) => a.type === "play_card")).toBe(false);
    expect(getLegalActions(mE, "p1").some((a) => a.type === "end_turn")).toBe(true);
    const afterE1 = applyAction(mE, "p1", { type: "end_turn" });
    expect(afterE1.observation.p1.passed).toBe(false);

    // P1 empties hand, uses remaining leader charge, and ends turn -> auto-passes -> both passed -> Round 2 starts!
    applyAction(mE, "p2", { type: "pass" });
    mE.sides.p1.hand.splice(0);
    applyAction(mE, "p1", {
      type: "use_leader",
      target: { kind: "unit", instanceId: meleeIds[0]! },
    });
    const afterE2 = applyAction(mE, "p1", { type: "end_turn" });
    expect(
      afterE2.events.some(
        (e) => e.type === "player_passed" && e.actorSide === "p1" && e.payload.autoPass === true,
      ),
    ).toBe(true);
    expect(afterE2.observation.round).toBe(2);
  });

  it("hardens custom valid_targets against malformed, non-array, artifact, duplicate, and immune entries", async () => {
    const match = await createMatch({
      registry,
      seed: "custom-targets-hardening",
      firstPlayer: "p1",
      skipMulligan: true,
      p1: {
        leaderCardId: "starter-chaos:iron-marshal",
        cardIds: Array(10).fill("starter-chaos:red-guard"),
      },
      p2: {
        leaderCardId: "starter-chaos:archmage-troll",
        cardIds: Array(10).fill("starter-chaos:red-guard"),
      },
    });
    sessions.push(match);

    const validUnit = spawnCard(match, {
      side: "p2",
      cardId: "starter-chaos:red-guard",
      zone: "board",
      row: "melee",
    });
    const immuneUnit = spawnCard(match, {
      side: "p2",
      cardId: "starter-chaos:harry-potter",
      zone: "board",
      row: "ranged",
      triggerOnPlay: true,
    });
    const artifact = spawnCard(match, {
      side: "p2",
      cardId: "starter-chaos:propaganda-radio",
      zone: "board",
      row: "ranged",
    });

    const customDef = {
      ...registry.cards.get("starter-chaos:cancel-culture")!,
      id: "test:custom-mixed",
      name: "Custom Mixed",
      ability: {
        trigger: "deploy" as const,
        name: "Custom",
        description: "Test",
        targeting: "custom" as const,
      },
    };
    const customBadDef = {
      ...customDef,
      id: "test:custom-nonarray",
      name: "Custom NonArray",
    };

    registry.cards.set(customDef.id, customDef);
    registry.cards.set(customBadDef.id, customBadDef);
    registry.scripts.set(
      customDef.id,
      `function valid_targets(ctx, self, phase)
        return {
          "${validUnit.instanceId}",
          "${validUnit.instanceId}",
          "${immuneUnit.instanceId}",
          "${artifact.instanceId}",
          "nonexistent_id",
          { kind = "row", side = "p2", row = "ranged" },
          { kind = "row", side = "p2", row = "ranged" },
          { kind = "row", side = "p3", row = "siege" },
          { kind = "bogus", side = "p1", row = "melee" },
          123
        }
      end
      function on_play(ctx, self, target) end`,
    );
    registry.scripts.set(
      customBadDef.id,
      `function valid_targets(ctx, self, phase)
        return { foo = "not-an-array" }
      end
      function on_play(ctx, self, target) end`,
    );

    try {
      const mixedCard = spawnCard(match, { side: "p1", cardId: customDef.id, zone: "hand" });
      const badCard = spawnCard(match, { side: "p1", cardId: customBadDef.id, zone: "hand" });

      const actions = getLegalActions(match, "p1");
      const mixedAct = actions.find(
        (a) => a.type === "play_card" && a.cardInstanceId === mixedCard.instanceId,
      );
      expect(mixedAct?.type).toBe("play_card");
      if (mixedAct?.type === "play_card") {
        expect(mixedAct.validTargets).toEqual([
          {
            kind: "unit",
            instanceId: validUnit.instanceId,
            side: "p2",
            row: "melee",
            cardName: registry.cards.get("starter-chaos:red-guard")!.name,
          },
          {
            kind: "row",
            side: "p2",
            row: "ranged",
          },
        ]);
      }

      // Non-array valid_targets produces 0 targets cleanly -> special card omitted
      expect(
        actions.some((a) => a.type === "play_card" && a.cardInstanceId === badCard.instanceId),
      ).toBe(false);
    } finally {
      registry.cards.delete(customDef.id);
      registry.cards.delete(customBadDef.id);
      registry.scripts.delete(customDef.id);
      registry.scripts.delete(customBadDef.id);
    }
  });
});
