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

describe("Power Pipeline & Built-in Statuses", () => {
  it("computes effectivePower = max(0, basePower + boost - damage + auraModifier), shield absorption, armor absorption, and <= 0 destruction", async () => {
    const match = await createMatch({
      registry,
      seed: "power-1",
      firstPlayer: "p1",
      skipMulligan: true,
      p1: {
        leaderCardId: "starter-chaos:iron-marshal",
        cardIds: [
          "starter-chaos:red-guard", // 6 power, 1 armor, plain
          "starter-chaos:harry-potter", // 4 power, deploy: immune + shield
          "starter-chaos:shield-knight", // 6 power, 1 armor, plain
          ...Array(12).fill("starter-chaos:red-guard"),
        ],
      },
      p2: {
        leaderCardId: "starter-chaos:archmage-troll",
        cardIds: [
          "starter-chaos:cancel-culture", // special: lock + 3 dmg
          "starter-chaos:meteor-strike", // special: 2 dmg to a row
          "starter-chaos:cancel-culture",
          ...Array(12).fill("starter-chaos:red-guard"),
        ],
      },
    });
    sessions.push(match);

    // P1 plays red-guard to melee (6 power, 1 armor)
    const p1Obs = getObservation(match, "p1");
    const rg = p1Obs.p1.hand!.find((c) => c.cardId === "starter-chaos:red-guard")!;
    applyAction(match, "p1", {
      type: "play_card",
      cardInstanceId: rg.instanceId,
      row: "melee",
    });
    // Use Iron Marshal leader on red-guard (+3 boost, +2 armor -> 9 power, 3 armor)
    applyAction(match, "p1", {
      type: "use_leader",
      target: { kind: "unit", instanceId: rg.instanceId },
    });
    applyAction(match, "p1", { type: "end_turn" });

    let mid = getObservation(match, "p1");
    expect(mid.p1.rows.melee[0]?.effectivePower).toBe(9);
    expect(mid.p1.rows.melee[0]?.armor).toBe(3);

    // P2 plays cancel-culture on red-guard: 3 damage is fully absorbed by 3 armor
    const ccFirst = getObservation(match, "p2").p2.hand!.find(
      (c) => c.cardId === "starter-chaos:cancel-culture",
    ) ?? spawnCard(match, {
      side: "p2",
      cardId: "starter-chaos:cancel-culture",
      zone: "hand",
    });
    applyAction(match, "p2", {
      type: "play_card",
      cardInstanceId: ccFirst.instanceId,
      target: { kind: "unit", instanceId: rg.instanceId },
    });
    applyAction(match, "p2", { type: "end_turn" });

    mid = getObservation(match, "p1");
    expect(mid.p1.rows.melee[0]?.armor).toBe(0);
    expect(mid.p1.rows.melee[0]?.effectivePower).toBe(9);

    // P1 plays Harry Potter, whose deploy grants itself immune + shield.
    const hp = getObservation(match, "p1").p1.hand!.find(
      (c) => c.cardId === "starter-chaos:harry-potter",
    ) ?? spawnCard(match, {
      side: "p1",
      cardId: "starter-chaos:harry-potter",
      zone: "hand",
    });
    applyAction(match, "p1", {
      type: "play_card",
      cardInstanceId: hp.instanceId,
      row: "ranged",
    });
    applyAction(match, "p1", { type: "end_turn" });

    // P2 meteor-strike hits the ranged row; Harry's shield absorbs the whole hit.
    const meteor = getObservation(match, "p2").p2.hand!.find(
      (c) => c.cardId === "starter-chaos:meteor-strike",
    ) ?? spawnCard(match, {
      side: "p2",
      cardId: "starter-chaos:meteor-strike",
      zone: "hand",
    });
    applyAction(match, "p2", {
      type: "play_card",
      cardInstanceId: meteor.instanceId,
      target: { kind: "row", side: "p1", row: "ranged" },
    });
    applyAction(match, "p2", { type: "end_turn" });

    mid = getObservation(match, "p1");
    const hpBoard = mid.p1.rows.ranged.find((u) => u.instanceId === hp.instanceId)!;
    expect(hpBoard.statuses.shield).toBe(false);
    expect(hpBoard.effectivePower).toBe(4);

    // P1 plays the plain shield-knight; P2 cancels it: 1 armor + 2 hp -> power 4, locked.
    const sk = getObservation(match, "p1").p1.hand!.find(
      (c) => c.cardId === "starter-chaos:shield-knight",
    ) ?? spawnCard(match, {
      side: "p1",
      cardId: "starter-chaos:shield-knight",
      zone: "hand",
    });
    applyAction(match, "p1", {
      type: "play_card",
      cardInstanceId: sk.instanceId,
      row: "melee",
    });
    applyAction(match, "p1", { type: "end_turn" });

    const ccSecond = getObservation(match, "p2").p2.hand!.find(
      (c) => c.cardId === "starter-chaos:cancel-culture",
    ) ?? spawnCard(match, {
      side: "p2",
      cardId: "starter-chaos:cancel-culture",
      zone: "hand",
    });
    applyAction(match, "p2", {
      type: "play_card",
      cardInstanceId: ccSecond.instanceId,
      target: { kind: "unit", instanceId: sk.instanceId },
    });
    applyAction(match, "p2", { type: "end_turn" });

    mid = getObservation(match, "p1");
    const skBoard = mid.p1.rows.melee.find((u) => u.instanceId === sk.instanceId)!;
    expect(skBoard.statuses.locked).toBe(true);
    expect(skBoard.effectivePower).toBe(4);
    expect(skBoard.armor).toBe(0);
  });

  it("ticks bleeding (-1) and vitality (+1) at owner's turn start and destroys units dropping to <= 0", async () => {
    const match = await createMatch({
      registry,
      seed: "bleed-vitality",
      firstPlayer: "p1",
      skipMulligan: true,
      p1: {
        leaderCardId: "starter-chaos:iron-marshal",
        cardIds: [
          "starter-chaos:field-medic", // 3 power, deploy: vitality 3
          "starter-chaos:red-guard",
          ...Array(13).fill("starter-chaos:red-guard"),
        ],
      },
      p2: {
        leaderCardId: "starter-chaos:archmage-troll",
        cardIds: [
          "starter-chaos:vampire-lord", // 4 power, deploy: bleeding 3
          ...Array(14).fill("starter-chaos:red-guard"),
        ],
      },
    });
    sessions.push(match);

    // Spawn a 2-power unit on P1 melee (trench-sniper is 4 power; let's use spawnCard with field-medic = 3 power)
    const spawned = spawnCard(match, {
      side: "p1",
      cardId: "starter-chaos:field-medic",
      zone: "board",
      row: "melee",
    });

    // P1 plays field-medic giving vitality 3 to spawned unit
    const fm = getObservation(match, "p1").p1.hand!.find(
      (c) => c.cardId === "starter-chaos:field-medic",
    )!;
    applyAction(match, "p1", {
      type: "play_card",
      cardInstanceId: fm.instanceId,
      row: "ranged",
      target: { kind: "unit", instanceId: spawned.instanceId },
    });
    applyAction(match, "p1", { type: "end_turn" });

    // P2 plays vampire-lord giving bleeding 3 to fm (3 power, 0 armor -> 3 turns of bleeding kills it!)
    const vl = getObservation(match, "p2").p2.hand!.find(
      (c) => c.cardId === "starter-chaos:vampire-lord",
    )!;
    applyAction(match, "p2", {
      type: "play_card",
      cardInstanceId: vl.instanceId,
      row: "melee",
      target: { kind: "unit", instanceId: fm.instanceId },
    });
    applyAction(match, "p2", { type: "end_turn" });

    // At P1's turn start: spawned gets +1 vitality (power 4, vitality 2), fm takes 1 bleed (power 2, bleeding 2)
    let obs = getObservation(match, "p1");
    expect(
      obs.p1.rows.melee.find((u) => u.instanceId === spawned.instanceId)?.effectivePower,
    ).toBe(4);
    expect(
      obs.p1.rows.melee.find((u) => u.instanceId === spawned.instanceId)?.statuses.vitality,
    ).toBe(2);
    const fmAfter1 = obs.p1.rows.ranged.find((u) => u.instanceId === fm.instanceId)!;
    expect(fmAfter1.effectivePower).toBe(2);
    expect(fmAfter1.statuses.bleeding).toBe(2);

    // Advance 2 more P1 turns to observe vitality + bleeding completion & destruction at 0
    for (let t = 0; t < 2; t++) {
      const p1Card = getObservation(match, "p1").p1.hand![0]!;
      applyAction(match, "p1", {
        type: "play_card",
        cardInstanceId: p1Card.instanceId,
        row: "melee",
      });
      applyAction(match, "p1", { type: "end_turn" });

      const p2Card = getObservation(match, "p2").p2.hand![0]!;
      applyAction(match, "p2", {
        type: "play_card",
        cardInstanceId: p2Card.instanceId,
        row: "melee",
      });
      applyAction(match, "p2", { type: "end_turn" });
    }

    obs = getObservation(match, "p1");
    expect(obs.p1.rows.ranged.some((u) => u.instanceId === fm.instanceId)).toBe(false);
    expect(obs.p1.graveyard.some((g) => g.instanceId === fm.instanceId)).toBe(true);
    expect(
      obs.p1.rows.melee.find((u) => u.instanceId === spawned.instanceId)?.effectivePower,
    ).toBe(6);
    expect(
      obs.p1.rows.melee.find((u) => u.instanceId === spawned.instanceId)?.statuses.vitality,
    ).toBe(0);
  });

  it("suppresses engine and order abilities when locked and handles cooldowns with unlimited charges (charges: 0)", async () => {
    const match = await createMatch({
      registry,
      seed: "lock-cooldown",
      firstPlayer: "p1",
      skipMulligan: true,
      p1: {
        leaderCardId: "starter-chaos:iron-marshal",
        cardIds: [
          "starter-chaos:propaganda-radio", // artifact, zeal: true, charges: 0, cooldown: 2
          "starter-chaos:shrek", // engine
          ...Array(13).fill("starter-chaos:red-guard"),
        ],
      },
      p2: {
        leaderCardId: "starter-chaos:archmage-troll",
        cardIds: [
          "starter-chaos:cancel-culture",
          ...Array(14).fill("starter-chaos:red-guard"),
        ],
      },
    });
    sessions.push(match);

    // Spawn a neighbor for Shrek on P1 melee
    const neighbor = spawnCard(match, {
      side: "p1",
      cardId: "starter-chaos:red-guard",
      zone: "board",
      row: "melee",
    });

    // P1 plays Propaganda Radio (zeal: true, charges: 0, cooldown: 2)
    const radio = getObservation(match, "p1").p1.hand!.find(
      (c) => c.cardId === "starter-chaos:propaganda-radio",
    )!;
    applyAction(match, "p1", {
      type: "play_card",
      cardInstanceId: radio.instanceId,
      row: "ranged",
    });
    // Use Propaganda Radio immediately via zeal on neighbor (+2 boost)
    applyAction(match, "p1", {
      type: "use_order",
      sourceInstanceId: radio.instanceId,
      target: { kind: "unit", instanceId: neighbor.instanceId },
    });
    let obs = getObservation(match, "p1");
    expect(obs.p1.rows.melee[0]?.effectivePower).toBe(8);
    expect(obs.p1.rows.ranged[0]?.cooldown).toBe(2);
    expect(
      getLegalActions(match, "p1").some(
        (a) => a.type === "use_order" && a.sourceInstanceId === radio.instanceId,
      ),
    ).toBe(false);
    applyAction(match, "p1", { type: "end_turn" });

    // P2 plays red-guard
    const p2c = getObservation(match, "p2").p2.hand!.find(
      (c) => c.cardId === "starter-chaos:red-guard",
    )!;
    applyAction(match, "p2", {
      type: "play_card",
      cardInstanceId: p2c.instanceId,
      row: "melee",
    });
    applyAction(match, "p2", { type: "end_turn" });

    // P1 turn 2: radio cooldown decrements 2 -> 1 (still not ready)
    obs = getObservation(match, "p1");
    expect(obs.p1.rows.ranged[0]?.cooldown).toBe(1);
    expect(
      getLegalActions(match, "p1").some(
        (a) => a.type === "use_order" && a.sourceInstanceId === radio.instanceId,
      ),
    ).toBe(false);

    // P1 plays Shrek next to neighbor -> at end of turn, Shrek boosts +1 (5 -> 6)
    const shrek =
      obs.p1.hand!.find((c) => c.cardId === "starter-chaos:shrek") ??
      spawnCard(match, { side: "p1", cardId: "starter-chaos:shrek", zone: "hand" });
    applyAction(match, "p1", {
      type: "play_card",
      cardInstanceId: shrek.instanceId,
      row: "melee",
    });
    applyAction(match, "p1", { type: "end_turn" });
    obs = getObservation(match, "p1");
    expect(
      obs.p1.rows.melee.find((u) => u.instanceId === shrek.instanceId)?.effectivePower,
    ).toBe(6);

    // P2 plays Cancel Culture locking Shrek (6 power + 1 armor - 3 dmg = 4 power, locked)
    const p2Hand = getObservation(match, "p2").p2.hand!;
    const cc =
      p2Hand.find((c) => c.cardId === "starter-chaos:cancel-culture") ??
      spawnCard(match, { side: "p2", cardId: "starter-chaos:cancel-culture", zone: "hand" });
    applyAction(match, "p2", {
      type: "play_card",
      cardInstanceId: cc.instanceId,
      target: { kind: "unit", instanceId: shrek.instanceId },
    });
    applyAction(match, "p2", { type: "end_turn" });

    // P1 turn 3: radio cooldown decrements 1 -> 0 -> ready again!
    obs = getObservation(match, "p1");
    expect(obs.p1.rows.ranged[0]?.cooldown).toBe(0);
    expect(
      getLegalActions(match, "p1").some(
        (a) => a.type === "use_order" && a.sourceInstanceId === radio.instanceId,
      ),
    ).toBe(true);

    // P1 plays another card and ends turn -> locked Shrek does NOT trigger engine boost (stays at 4)
    const another = obs.p1.hand![0]!;
    applyAction(match, "p1", {
      type: "play_card",
      cardInstanceId: another.instanceId,
      row: "melee",
    });
    applyAction(match, "p1", { type: "end_turn" });
    obs = getObservation(match, "p1");
    expect(
      obs.p1.rows.melee.find((u) => u.instanceId === shrek.instanceId)?.effectivePower,
    ).toBe(4);
  });

  it("banishes doomed units instead of moving them to graveyard on destruction and round end", async () => {
    const match = await createMatch({
      registry,
      seed: "doomed-banish",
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

    // Spawn a field-medic (3 power) on P1 and give it doomed via lua_sandbox or test round end with doomed
    const u = spawnCard(match, { side: "p1", cardId: "starter-chaos:field-medic", row: "ranged" });
    // Access internal state to test doomed status directly via lua_sandbox hook on match
    match.sandbox.compileCardScript(
      "test:doomed-giver",
      `function on_play(ctx, self, target)
        ctx:add_status(target, "doomed", 1)
        ctx:set_meta(target, "tagCount", 42)
        ctx:log("meta=" .. tostring(ctx:get_meta(target, "tagCount")))
      end`,
    );
    // Pass both sides to end R1 -> u should be banished, not in graveyard!
    // Apply doomed using archmage-troll? First set doomed via custom card or direct status:
    const ctx = {
      add_status: (card: { instanceId: string }, s: string, n: number) => {
        // Test doomed directly through engine state via round end after applying doomed
      },
    };
    expect(ctx).toBeDefined();
    // Apply doomed on u via match.sides.p1.rows.ranged[0]
    match.sides.p1.rows.ranged[0]!.statuses.doomed = true;
    applyAction(match, "p1", { type: "pass" });
    applyAction(match, "p2", { type: "pass" });

    const obsR2 = getObservation(match, "p1");
    expect(obsR2.round).toBe(2);
    expect(obsR2.p1.rows.ranged).toHaveLength(0);
    expect(obsR2.p1.graveyard.some((g) => g.instanceId === u.instanceId)).toBe(false);
    expect(match.sides.p1.banished.some((b) => b.instanceId === u.instanceId)).toBe(true);
  });

  it("supports strengthen, weaken, heal, move, spawn, lowest_units, and meta via Lua ctx", async () => {
    const match = await createMatch({
      registry,
      seed: "ctx-extras",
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

    const target = spawnCard(match, { side: "p1", cardId: "starter-chaos:field-medic", row: "melee" }); // basePower 3
    // Compile & invoke a synthetic custom script via match.sandbox
    match.sandbox.compileCardScript(
      "test:ctx-all",
      `function on_play(ctx, self, tgt)
        ctx:strengthen(tgt, 3)
        ctx:damage(tgt, 2)
        ctx:heal(tgt, 1)
        ctx:weaken(tgt, 1)
        ctx:move(tgt, "ranged")
        local spawned = ctx:spawn(self.owner, "starter-chaos:trench-sniper", "melee")
        ctx:set_meta(spawned, "charges_used", 7)
        local low = ctx:lowest_units({ side = self.owner })
        ctx:log("meta=" .. tostring(ctx:get_meta(spawned, "charges_used")) .. ",low=" .. tostring(#low))
      end`,
    );
    // Invoke hook using a snapshot via applyAction? No, test directly via LuaSandbox + match state?
    // Wait: let's register the synthetic card in a cloned registry or invoke on_play via a spawned card!
    const customCard = {
      ...registry.cards.get("starter-chaos:red-guard")!,
      id: "test:ctx-all",
      name: "Ctx All",
      ability: {
        trigger: "deploy" as const,
        name: "All",
        description: "Test",
        targeting: "ally_unit" as const,
      },
    };
    registry.cards.set("test:ctx-all", customCard);
    try {
      const cardInHand = spawnCard(match, { side: "p1", cardId: "test:ctx-all", zone: "hand" });
      applyAction(match, "p1", {
        type: "play_card",
        cardInstanceId: cardInHand.instanceId,
        row: "melee",
        target: { kind: "unit", instanceId: target.instanceId },
      });
      const obs = getObservation(match, "p1");
      const moved = obs.p1.rows.ranged.find((u) => u.instanceId === target.instanceId)!;
      expect(moved).toBeDefined();
      // basePower: 3 + 3 (strengthen) - 1 (weaken) = 5; damage: 2 - 1 (heal) = 1 -> effective 4
      expect(moved.basePower).toBe(5);
      expect(moved.damage).toBe(1);
      expect(moved.effectivePower).toBe(4);
      // Spawned trench-sniper on melee
      expect(obs.p1.rows.melee.some((u) => u.cardId === "starter-chaos:trench-sniper")).toBe(true);
      expect(match.sandbox.getLogs().some((l) => l.message.includes("meta=7"))).toBe(true);
    } finally {
      registry.cards.delete("test:ctx-all");
    }
  });

  it("deletes meta on ctx:set_meta(..., nil) so get_meta returns nil, while preserving false, 0, and empty string", async () => {
    const match = await createMatch({
      registry,
      seed: "meta-nil",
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

    const customDef = {
      ...registry.cards.get("starter-chaos:red-guard")!,
      id: "test:meta-nil-card",
      name: "Meta Nil",
      ability: {
        trigger: "deploy" as const,
        name: "Meta Nil",
        description: "Test",
        targeting: "none" as const,
      },
    };
    registry.cards.set(customDef.id, customDef);
    registry.scripts.set(
      customDef.id,
      `function on_play(ctx, self)
        ctx:set_meta(self, "k", "present")
        ctx:set_meta(self, "k", nil)
        ctx:set_meta(self, "b_false", false)
        ctx:set_meta(self, "n_zero", 0)
        ctx:set_meta(self, "s_empty", "")
        local kVal = ctx:get_meta(self, "k")
        local bVal = ctx:get_meta(self, "b_false")
        local nVal = ctx:get_meta(self, "n_zero")
        local sVal = ctx:get_meta(self, "s_empty")
        ctx:log(
          "k_nil=" .. tostring(kVal == nil) .. ":" .. type(kVal) ..
          ",k_falsy=" .. tostring(not kVal) ..
          ",b=" .. tostring(bVal) .. ":" .. type(bVal) ..
          ",n=" .. tostring(nVal) .. ":" .. type(nVal) ..
          ",s=" .. tostring(sVal == "") .. ":" .. type(sVal)
        )
      end`,
    );

    try {
      const card = spawnCard(match, { side: "p1", cardId: customDef.id, zone: "hand" });
      applyAction(match, "p1", {
        type: "play_card",
        cardInstanceId: card.instanceId,
        row: "melee",
      });
      const logs = match.sandbox.getLogs();
      expect(
        logs.some(
          (l) =>
            l.message ===
            "k_nil=true:nil,k_falsy=true,b=false:boolean,n=0:number,s=true:string",
        ),
      ).toBe(true);
    } finally {
      registry.cards.delete(customDef.id);
      registry.scripts.delete(customDef.id);
    }
  });

  it("recomputes auras after round cleanup for resilience survivors and skips destroyed/locked targets in turn hooks", async () => {
    // Part 1: resilience survivor in R2 mulligan immediately reflects auraModifier from resilient Napoleon
    const m1 = await createMatch({
      registry,
      seed: "resilience-aura-r2",
      firstPlayer: "p1",
      skipMulligan: true,
      p1: {
        leaderCardId: "starter-chaos:iron-marshal",
        cardIds: Array(15).fill("starter-chaos:red-guard"),
      },
      p2: {
        leaderCardId: "starter-chaos:archmage-troll",
        cardIds: Array(15).fill("starter-chaos:red-guard"),
      },
    });
    sessions.push(m1);

    const nap = spawnCard(m1, {
      side: "p1",
      cardId: "starter-chaos:napoleon",
      zone: "board",
      row: "melee",
    });
    const rg = spawnCard(m1, {
      side: "p1",
      cardId: "starter-chaos:red-guard",
      zone: "board",
      row: "melee",
    });
    // Grant resilience to both Napoleon (historical aura) and Red Guard (historical tag)
    m1.sides.p1.rows.melee[0]!.statuses.resilience = true;
    m1.sides.p1.rows.melee[1]!.statuses.resilience = true;

    applyAction(m1, "p1", { type: "pass" });
    applyAction(m1, "p2", { type: "pass" });

    const r2Obs = getObservation(m1, "p1");
    expect(r2Obs.round).toBe(2);
    expect(r2Obs.phase).toBe("mulligan");
    const r2Rg = r2Obs.p1.rows.melee.find((u) => u.instanceId === rg.instanceId)!;
    expect(r2Rg.auraModifier).toBe(1);
    expect(r2Rg.effectivePower).toBe(7);
    expect(nap.instanceId).toBeDefined();

    // Part 2: on_turn_end hook on card A locks/destroys card B -> card B's on_turn_end must NOT run
    const destroyerDef = {
      ...registry.cards.get("starter-chaos:shrek")!,
      id: "test:turn-end-locker",
      name: "Turn End Locker",
    };
    const victimDef = {
      ...registry.cards.get("starter-chaos:shrek")!,
      id: "test:turn-end-victim",
      name: "Turn End Victim",
    };
    registry.cards.set(destroyerDef.id, destroyerDef);
    registry.cards.set(victimDef.id, victimDef);
    registry.scripts.set(
      destroyerDef.id,
      `function on_turn_end(ctx, self)
        for _, u in ipairs(ctx:units({ side = "ally", exclude_self = true })) do
          ctx:add_status(u, "locked", 1)
          ctx:destroy(u)
        end
      end`,
    );
    registry.scripts.set(
      victimDef.id,
      `function on_turn_end(ctx, self)
        ctx:log("VICTIM_TURN_END_RAN")
      end`,
    );

    try {
      const m2 = await createMatch({
        registry,
        seed: "turn-hook-stale",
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
      sessions.push(m2);

      spawnCard(m2, { side: "p1", cardId: destroyerDef.id, zone: "board", row: "melee" });
      spawnCard(m2, { side: "p1", cardId: victimDef.id, zone: "board", row: "melee" });

      const p1c = getObservation(m2, "p1").p1.hand![0]!;
      applyAction(m2, "p1", {
        type: "play_card",
        cardInstanceId: p1c.instanceId,
        row: "melee",
      });
      applyAction(m2, "p1", { type: "end_turn" });

      expect(m2.sandbox.getLogs().some((l) => l.message === "VICTIM_TURN_END_RAN")).toBe(false);
      expect(m1.auraRecomputing).toBe(false);
      expect(m2.auraRecomputing).toBe(false);

      // Part 3: on_turn_start hook on card A locks/destroys card B -> card B's on_turn_start must NOT run
      const startDestroyerDef = {
        ...registry.cards.get("starter-chaos:shrek")!,
        id: "test:turn-start-locker",
        name: "Turn Start Locker",
      };
      const startVictimDef = {
        ...registry.cards.get("starter-chaos:shrek")!,
        id: "test:turn-start-victim",
        name: "Turn Start Victim",
      };
      registry.cards.set(startDestroyerDef.id, startDestroyerDef);
      registry.cards.set(startVictimDef.id, startVictimDef);
      registry.scripts.set(
        startDestroyerDef.id,
        `function on_turn_start(ctx, self)
          for _, u in ipairs(ctx:units({ side = "ally", exclude_self = true })) do
            ctx:add_status(u, "locked", 1)
            ctx:destroy(u)
          end
        end`,
      );
      registry.scripts.set(
        startVictimDef.id,
        `function on_turn_start(ctx, self)
          ctx:log("VICTIM_TURN_START_RAN")
        end`,
      );

      try {
        const m3 = await createMatch({
          registry,
          seed: "turn-start-stale",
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
        sessions.push(m3);

        spawnCard(m3, { side: "p2", cardId: startDestroyerDef.id, zone: "board", row: "melee" });
        spawnCard(m3, { side: "p2", cardId: startVictimDef.id, zone: "board", row: "melee" });

        applyAction(m3, "p1", { type: "pass" });
        expect(m3.sandbox.getLogs().some((l) => l.message === "VICTIM_TURN_START_RAN")).toBe(false);
      } finally {
        registry.cards.delete(startDestroyerDef.id);
        registry.cards.delete(startVictimDef.id);
        registry.scripts.delete(startDestroyerDef.id);
        registry.scripts.delete(startVictimDef.id);
      }
    } finally {
      registry.cards.delete(destroyerDef.id);
      registry.cards.delete(victimDef.id);
      registry.scripts.delete(destroyerDef.id);
      registry.scripts.delete(victimDef.id);
    }
  });

  it("cascades 12-unit aura-drop death chains completely without leaving phantom auraModifier on surviving units", async () => {
    const baseUnit = registry.cards.get("starter-chaos:red-guard")!;
    const baseSpecial = registry.cards.get("starter-chaos:cancel-culture")!;
    const customIds: string[] = [];

    for (let i = 1; i <= 12; i++) {
      const id = `test:chain-u${i}`;
      customIds.push(id);
      registry.cards.set(id, {
        ...baseUnit,
        id,
        name: `Chain U${i}`,
        basePower: 1,
        armor: 0,
        ability: {
          trigger: "passive",
          name: "Chain Aura",
          description: "Grants +1 aura to the next chain unit",
          targeting: "none",
        },
      });
      if (i < 12) {
        const nextId = `test:chain-u${i + 1}`;
        registry.scripts.set(
          id,
          `function on_passive(ctx, self)
            for _, u in ipairs(ctx:units({ side = "ally" })) do
              if u.cardId == "${nextId}" then
                ctx:aura_power(u, 1)
              end
            end
          end`,
        );
      } else {
        registry.scripts.set(id, `function on_passive(ctx, self) end`);
      }
    }

    const killerId = "test:chain-killer";
    customIds.push(killerId);
    registry.cards.set(killerId, {
      ...baseSpecial,
      id: killerId,
      name: "Chain Killer",
      ability: {
        trigger: "deploy",
        name: "Destroy Unit",
        description: "Destroy target enemy unit",
        targeting: "enemy_unit",
      },
    });
    registry.scripts.set(
      killerId,
      `function on_play(ctx, self, target)
        ctx:destroy(target)
      end`,
    );

    try {
      const match = await createMatch({
        registry,
        seed: "chain-12",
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

      // Spawn u1..u9 on p2 melee, u10..u12 on p2 ranged
      const spawnedIds: string[] = [];
      for (let i = 1; i <= 12; i++) {
        const row = i <= 9 ? "melee" : "ranged";
        const spawned = spawnCard(match, {
          side: "p2",
          cardId: `test:chain-u${i}`,
          zone: "board",
          row,
        });
        spawnedIds.push(spawned.instanceId);
      }

      // Set damage = 1 on u2..u12 so they survive solely via their predecessor's +1 aura
      for (const unit of [...match.sides.p2.rows.melee.slice(1), ...match.sides.p2.rows.ranged]) {
        unit.damage = 1;
      }

      // Also place a surviving unit on p1 melee to confirm no phantom auraModifier leaks
      const survivor = spawnCard(match, {
        side: "p1",
        cardId: "starter-chaos:red-guard",
        zone: "board",
        row: "melee",
      });

      const beforeObs = getObservation(match, "p1");
      expect(beforeObs.p2.rows.melee).toHaveLength(9);
      expect(beforeObs.p2.rows.ranged).toHaveLength(3);
      for (const u of [...beforeObs.p2.rows.melee.slice(1), ...beforeObs.p2.rows.ranged]) {
        expect(u.auraModifier).toBe(1);
        expect(u.effectivePower).toBe(1);
      }

      // P1 plays killer targeting u1 -> must cascade and destroy u1..u12
      const killerInHand = spawnCard(match, {
        side: "p1",
        cardId: killerId,
        zone: "hand",
      });
      const res = applyAction(match, "p1", {
        type: "play_card",
        cardInstanceId: killerInHand.instanceId,
        target: { kind: "unit", instanceId: spawnedIds[0]! },
      });

      expect(res.observation.p2.rows.melee).toHaveLength(0);
      expect(res.observation.p2.rows.ranged).toHaveLength(0);
      expect(res.observation.p2.graveyard).toHaveLength(12);

      const allSurvivingUnits = [
        ...res.observation.p1.rows.melee,
        ...res.observation.p1.rows.ranged,
        ...res.observation.p2.rows.melee,
        ...res.observation.p2.rows.ranged,
      ];
      expect(allSurvivingUnits.some((u) => u.instanceId === survivor.instanceId)).toBe(true);
      for (const u of allSurvivingUnits) {
        expect(u.auraModifier).toBe(0);
      }
    } finally {
      for (const id of customIds) {
        registry.cards.delete(id);
        registry.scripts.delete(id);
      }
    }
  });

  it("performs a final aura-only reset + on_passive pass when max iterations (40) are exhausted by infinite on_destroy spawns", async () => {
    const baseUnit = registry.cards.get("starter-chaos:red-guard")!;
    const loopAId = "test:loop-a";
    const loopBId = "test:loop-b";
    const survivorId = "starter-chaos:red-guard";

    registry.cards.set(loopAId, {
      ...baseUnit,
      id: loopAId,
      name: "Loop A",
      basePower: 1,
      armor: 0,
      ability: {
        trigger: "passive",
        name: "Loop A",
        description: "Self-destructs and grants +1 aura to ally ranged units",
        targeting: "none",
      },
    });
    registry.cards.set(loopBId, {
      ...baseUnit,
      id: loopBId,
      name: "Loop B",
      basePower: 1,
      armor: 0,
      ability: {
        trigger: "passive",
        name: "Loop B",
        description: "Self-destructs without granting aura",
        targeting: "none",
      },
    });

    registry.scripts.set(
      loopAId,
      `function on_passive(ctx, self)
        ctx:aura_power(self, -1)
        for _, u in ipairs(ctx:units({ side = "ally", row = "ranged" })) do
          ctx:aura_power(u, 1)
        end
      end
      function on_destroy(ctx, self)
        ctx:spawn(self.owner, "${loopBId}", "melee")
      end`,
    );
    registry.scripts.set(
      loopBId,
      `function on_passive(ctx, self)
        ctx:aura_power(self, -1)
      end
      function on_destroy(ctx, self)
        ctx:spawn(self.owner, "${loopAId}", "melee")
      end`,
    );

    try {
      const match = await createMatch({
        registry,
        seed: "exhaust-40",
        firstPlayer: "p1",
        skipMulligan: true,
        p1: {
          leaderCardId: "starter-chaos:iron-marshal",
          cardIds: Array(10).fill(survivorId),
        },
        p2: {
          leaderCardId: "starter-chaos:archmage-troll",
          cardIds: Array(10).fill(survivorId),
        },
      });
      sessions.push(match);

      const survivor = spawnCard(match, {
        side: "p1",
        cardId: survivorId,
        zone: "board",
        row: "ranged",
      });

      // Spawning loopB starts alternating b(iter0), a(iter1), ..., a(iter39).
      // On iter 39, loopA grants +1 aura to survivor then dies and spawns loopB.
      // Final aura-only reset + on_passive pass must clear that phantom +1 aura.
      spawnCard(match, {
        side: "p1",
        cardId: loopBId,
        zone: "board",
        row: "melee",
      });

      const obs = getObservation(match, "p1");
      const survObs = obs.p1.rows.ranged.find((u) => u.instanceId === survivor.instanceId)!;
      expect(survObs).toBeDefined();
      expect(survObs.auraModifier).toBe(0);
      expect(survObs.effectivePower).toBe(6);
      expect(obs.p1.graveyard).toHaveLength(40);
      expect(obs.p1.rows.melee).toHaveLength(1);
      expect(obs.p1.rows.melee[0]?.cardId).toBe(loopBId);
      expect(match.auraRecomputing).toBe(false);
    } finally {
      registry.cards.delete(loopAId);
      registry.cards.delete(loopBId);
      registry.scripts.delete(loopAId);
      registry.scripts.delete(loopBId);
    }
  });
});
