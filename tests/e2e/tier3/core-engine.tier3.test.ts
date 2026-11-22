import { afterEach, describe, expect, it } from "vitest";
import {
  CardDefinitionSchema,
  MatchObservationSchema,
  PackManifestSchema,
} from "@opendeck/shared";
import {
  EngineError,
  applyAction,
  autoFinishMulligan,
  createPresetMatch,
  createTestMatch,
  disposeTrackedMatches,
  extractMatchTelemetry,
  getLegalActions,
  getObservation,
  loadPacksFromDir,
  loadStarterRegistry,
  spawnCard,
  validateDeck,
} from "../helpers/phase1-harness.js";
import {
  type PackFixtureBuilder,
  createDoomedCardFixture,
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

describe("Tier 3 — Pairwise Cross-Feature Combinations (Features #1–#17)", () => {
  it("T3-01 (#5 Pack Loader × #6 Deck Validator): custom pack provisionBonus and rarity copy limits validated against loaded registry", async () => {
    const builder = trackBuilder(createTempPacksDir({ includeStarterChaos: true }));
    builder.addPack({
      id: "pair-pack",
      cards: [
        {
          def: {
            id: "pair-pack:custom-leader",
            name: "Custom Leader",
            type: "leader",
            rarity: "legendary",
            provisionBonus: 20,
            ability: { trigger: "none", name: "Bonus", description: "+20 budget", targeting: "none" },
            assets: { portrait: "assets/images/leader.svg" },
          },
        },
        {
          def: {
            id: "pair-pack:custom-epic",
            name: "Custom Epic",
            type: "unit",
            rarity: "epic",
            basePower: 8,
            armor: 0,
            provision: 12,
            row: "melee",
            ability: { trigger: "none", name: "Heavy", description: "", targeting: "none" },
            assets: { portrait: "assets/images/epic.svg" },
          },
        },
      ],
    });

    const registry = await loadPacksFromDir(builder.dir, { strict: true });
    const baseCards = registry.decks.get("starter-chaos:deck-historical")!.cardIds;

    const validRes = validateDeck(
      {
        leaderCardId: "pair-pack:custom-leader",
        cardIds: ["pair-pack:custom-epic", ...baseCards.slice(1)],
      },
      registry,
    );
    expect(validRes.valid).toBe(true);
    expect(validRes.provisionBudget).toBe(170);

    const dupEpicRes = validateDeck(
      {
        leaderCardId: "pair-pack:custom-leader",
        cardIds: ["pair-pack:custom-epic", "pair-pack:custom-epic", ...baseCards.slice(2)],
      },
      registry,
    );
    expect(dupEpicRes.valid).toBe(false);
    expect(dupEpicRes.errors.some((e) => e.code === "COPY_LIMIT_EXCEEDED")).toBe(true);
  });

  it("T3-02 (#7 Match Loop × #8 Mulligan): R2 hand-cap overflow converts extra draws into usable mulligans", async () => {
    const match = await createPresetMatch({
      seed: "t3-02-overflow",
      firstPlayer: "p1",
      skipMulligan: true,
    });

    const p1Play = getLegalActions(match, "p1").find(
      (a) => a.type === "play_card" && !a.cardName.includes("Trol"),
    )!;
    if (p1Play.type === "play_card") {
      applyAction(match, "p1", {
        type: "play_card",
        cardInstanceId: p1Play.cardInstanceId,
        row: p1Play.validRows[0],
        target: p1Play.requiresTarget ? p1Play.validTargets?.[0] : undefined,
      });
    }
    applyAction(match, "p1", { type: "end_turn" });
    applyAction(match, "p2", { type: "pass" });
    applyAction(match, "p1", { type: "pass" });

    const r2 = getObservation(match, "p1");
    expect(r2.round).toBe(2);
    expect(r2.phase).toBe("mulligan");
    expect(r2.p1.handCount).toBe(10);
    expect(r2.p1.mulligansRemaining).toBe(4);

    // Actually execute all 4 mulligans cleanly
    for (let i = 0; i < 4; i += 1) {
      const mAct = getLegalActions(match, "p1").find((a) => a.type === "mulligan")!;
      if (mAct.type === "mulligan") {
        applyAction(match, "p1", { type: "mulligan", cardInstanceId: mAct.cardInstanceId });
      }
    }
    const after4 = getObservation(match, "p1");
    expect(after4.p1.mulligansRemaining).toBe(0);
    expect(after4.p1.mulliganFinished).toBe(true);
  });

  it("T3-03 (#9 Turn Rules × #16 LegalActions): playing a card drops play_card & pass and exposes end_turn while keeping unused orders", async () => {
    const match = await createPresetMatch({ seed: "t3-03-turn-legal", firstPlayer: "p1", skipMulligan: true });
    const guard = spawnCard(match, { side: "p1", cardId: "starter-chaos:red-guard", zone: "board", row: "melee" });
    const radio = spawnCard(match, { side: "p1", cardId: "starter-chaos:propaganda-radio", zone: "board", row: "ranged" });
    const medic = spawnCard(match, { side: "p1", cardId: "starter-chaos:field-medic", zone: "hand" });

    const before = getLegalActions(match, "p1");
    expect(before.some((a) => a.type === "play_card")).toBe(true);
    expect(before.some((a) => a.type === "pass")).toBe(true);
    expect(before.some((a) => a.type === "end_turn")).toBe(false);

    applyAction(match, "p1", {
      type: "play_card",
      cardInstanceId: medic.instanceId,
      row: "ranged",
      target: { kind: "unit", instanceId: guard.instanceId },
    });

    const afterPlay = getLegalActions(match, "p1");
    expect(afterPlay.some((a) => a.type === "play_card")).toBe(false);
    expect(afterPlay.some((a) => a.type === "pass")).toBe(false);
    expect(afterPlay.some((a) => a.type === "end_turn")).toBe(true);
    expect(afterPlay.some((a) => a.type === "use_order" && a.sourceInstanceId === radio.instanceId)).toBe(true);
    expect(afterPlay.some((a) => a.type === "use_leader")).toBe(true);
  });

  it("T3-04 (#10 Spy/Rows × #14 Lua ctx:actor()): troll-spy occupies opponent row cap while ctx:actor() draws for caster", async () => {
    const registry = await loadStarterRegistry(true);
    const match = await createTestMatch({
      seed: "t3-04-spy-actor",
      firstPlayer: "p1",
      skipMulligan: true,
      registry,
      p1: { leaderCardId: "starter-chaos:iron-marshal", cardIds: Array(15).fill("starter-chaos:red-guard") },
      p2: { leaderCardId: "starter-chaos:archmage-troll", cardIds: Array(15).fill("starter-chaos:red-guard") },
    });
    // Drop p1 hand 10 -> 9 so MAX_HAND_SIZE=10 allows troll-spy draw
    const p1Card = getObservation(match, "p1").p1.hand![0]!;
    applyAction(match, "p1", { type: "play_card", cardInstanceId: p1Card.instanceId, row: "melee" });
    applyAction(match, "p1", { type: "end_turn" });
    applyAction(match, "p2", { type: "pass" });

    for (let i = 0; i < 8; i += 1) {
      spawnCard(match, { side: "p2", cardId: "starter-chaos:red-guard", zone: "board", row: "melee" });
    }
    const spy = spawnCard(match, { side: "p1", cardId: "starter-chaos:troll-spy", zone: "hand" });
    const p1HandBefore = getObservation(match, "p1").p1.handCount; // 10
    const p2HandBefore = getObservation(match, "p2").p2.handCount; // 10

    applyAction(match, "p1", { type: "play_card", cardInstanceId: spy.instanceId, row: "melee" });

    const obs = getObservation(match, "p1");
    expect(obs.p2.rows.melee).toHaveLength(9);
    expect(obs.p1.handCount).toBe(p1HandBefore); // 10 -> 9 played -> 10 drawn
    expect(obs.p2.handCount).toBe(p2HandBefore);

    // 2nd spy onto full p2 melee row fails with ROW_FULL
    const spy2 = spawnCard(match, { side: "p1", cardId: "starter-chaos:troll-spy", zone: "hand" });
    expect(() =>
      applyAction(match, "p1", { type: "play_card", cardInstanceId: spy2.instanceId, row: "melee" }),
    ).toThrowError(EngineError);
  });

  it("T3-05 (#11 Round End × #12 Power/Auras): gigachad resilience resets boost/damage on R1->R2 as napoleon leaves and aura drops to 0", async () => {
    const match = await createPresetMatch({ seed: "t3-05-round-aura", firstPlayer: "p1", skipMulligan: true });
    const napoleon = spawnCard(match, { side: "p1", cardId: "starter-chaos:napoleon", zone: "board", row: "melee" });
    const giga = spawnCard(match, { side: "p1", cardId: "starter-chaos:gigachad", zone: "board", row: "melee" });
    const coffee = spawnCard(match, { side: "p1", cardId: "starter-chaos:coffee-buff", zone: "hand" });
    const sniper = spawnCard(match, { side: "p2", cardId: "starter-chaos:trench-sniper", zone: "hand" });

    applyAction(match, "p1", { type: "play_card", cardInstanceId: coffee.instanceId, target: { kind: "unit", instanceId: giga.instanceId } });
    applyAction(match, "p1", { type: "end_turn" });
    applyAction(match, "p2", { type: "play_card", cardInstanceId: sniper.instanceId, row: "ranged", target: { kind: "unit", instanceId: giga.instanceId } });
    applyAction(match, "p2", { type: "end_turn" });

    applyAction(match, "p1", { type: "pass" });
    const r2 = applyAction(match, "p2", { type: "pass" });

    expect(r2.observation.p1.graveyard.some((c) => c.instanceId === napoleon.instanceId)).toBe(true);
    const carriedGiga = r2.observation.p1.rows.melee.find((c) => c.instanceId === giga.instanceId)!;
    expect(carriedGiga.boost).toBe(0);
    expect(carriedGiga.damage).toBe(0);
    expect(carriedGiga.auraModifier).toBe(0);
    expect(carriedGiga.effectivePower).toBe(7);
  });

  it("T3-06 (#12 Layered Power × #13 Shield/Armor/Locked): shield blocks first hit, armor absorbs next, lock drops napoleon aura killing 1-power unit", async () => {
    const match = await createPresetMatch({ seed: "t3-06-shield-armor-lock", firstPlayer: "p1", skipMulligan: true });
    const napoleon = spawnCard(match, { side: "p1", cardId: "starter-chaos:napoleon", zone: "board", row: "melee" });
    const guard = spawnCard(match, { side: "p1", cardId: "starter-chaos:red-guard", zone: "board", row: "melee" }); // 5 pow, 1 arm, +1 aura
    const knight = spawnCard(match, { side: "p1", cardId: "starter-chaos:shield-knight", zone: "hand" });

    applyAction(match, "p1", { type: "play_card", cardInstanceId: knight.instanceId, row: "melee", target: { kind: "unit", instanceId: guard.instanceId } });
    applyAction(match, "p1", { type: "end_turn" });
    // guard now: 5 base + 2 boost + 1 armor + 1 aura + shield

    // Hit 1: archmage-troll (3 dmg) blocked by shield
    applyAction(match, "p2", { type: "use_leader", target: { kind: "unit", instanceId: guard.instanceId } });
    const p2Filler = spawnCard(match, { side: "p2", cardId: "starter-chaos:red-guard", zone: "hand" });
    applyAction(match, "p2", { type: "play_card", cardInstanceId: p2Filler.instanceId, row: "melee" });
    applyAction(match, "p2", { type: "end_turn" });
    applyAction(match, "p1", { type: "pass" });
    let obsGuard = getObservation(match, "p1").p1.rows.melee.find((c) => c.instanceId === guard.instanceId)!;
    expect(obsGuard.statuses.shield).toBe(false);
    expect(obsGuard.armor).toBe(1);
    expect(obsGuard.damage).toBe(0);

    // Hit 2..5: 4x trench-sniper (8 dmg total vs 1 armor = 7 HP dmg -> 5+2-7+1 = 1 effectivePower!)
    for (let i = 0; i < 4; i += 1) {
      const sn = spawnCard(match, { side: "p2", cardId: "starter-chaos:trench-sniper", zone: "hand" });
      applyAction(match, "p2", { type: "play_card", cardInstanceId: sn.instanceId, row: "ranged", target: { kind: "unit", instanceId: guard.instanceId } });
      applyAction(match, "p2", { type: "end_turn" });
    }
    obsGuard = getObservation(match, "p1").p1.rows.melee.find((c) => c.instanceId === guard.instanceId)!;
    expect(obsGuard.armor).toBe(0);
    expect(obsGuard.damage).toBe(7);
    expect(obsGuard.effectivePower).toBe(1);

    // Lock napoleon -> aura drops 1->0 -> guard dies!
    const cancel = spawnCard(match, { side: "p2", cardId: "starter-chaos:cancel-culture", zone: "hand" });
    const res = applyAction(match, "p2", { type: "play_card", cardInstanceId: cancel.instanceId, target: { kind: "unit", instanceId: napoleon.instanceId } });
    expect(res.events.some((e) => e.type === "card_destroyed" && e.payload.instanceId === guard.instanceId)).toBe(true);
  });

  it("T3-07 (#13 Immune × #16 LegalActions): immune harry-potter excluded from unit targeting yet hit by meteor-strike row targeting", async () => {
    const match = await createPresetMatch({ seed: "t3-07-immune-row", firstPlayer: "p1", skipMulligan: true });
    const harry = spawnCard(match, { side: "p1", cardId: "starter-chaos:harry-potter", zone: "hand" });
    applyAction(match, "p1", { type: "play_card", cardInstanceId: harry.instanceId, row: "ranged" });
    applyAction(match, "p1", { type: "end_turn" });

    const sniper = spawnCard(match, { side: "p2", cardId: "starter-chaos:trench-sniper", zone: "hand" });
    const meteor = spawnCard(match, { side: "p2", cardId: "starter-chaos:meteor-strike", zone: "hand" });
    const meteor2 = spawnCard(match, { side: "p2", cardId: "starter-chaos:meteor-strike", zone: "hand" });

    const actions = getLegalActions(match, "p2");
    expect(actions.some((a) => a.type === "use_leader")).toBe(false);
    const sniperAct = actions.find((a) => a.type === "play_card" && a.cardInstanceId === sniper.instanceId)!;
    if (sniperAct.type === "play_card") {
      expect(sniperAct.validTargets).toEqual([]);
    }

    const meteorAct = actions.find((a) => a.type === "play_card" && a.cardInstanceId === meteor.instanceId)!;
    expect(meteorAct.type).toBe("play_card");
    if (meteorAct.type === "play_card") {
      expect(meteorAct.validTargets).toContainEqual({ kind: "row", side: "p1", row: "ranged" });
    }

    // Pop shield with meteor 1, then hit HP with meteor 2
    applyAction(match, "p2", { type: "play_card", cardInstanceId: meteor.instanceId, target: { kind: "row", side: "p1", row: "ranged" } });
    applyAction(match, "p2", { type: "end_turn" });
    applyAction(match, "p1", { type: "pass" });
    applyAction(match, "p2", { type: "play_card", cardInstanceId: meteor2.instanceId, target: { kind: "row", side: "p1", row: "ranged" } });

    const obsHarry = getObservation(match, "p1").p1.rows.ranged.find((c) => c.instanceId === harry.instanceId)!;
    expect(obsHarry.damage).toBe(2);
  });

  it("T3-08 (#13 Doomed × #11 Round End): doomed unit banished on destroy and round cleanup, excluded from graveyard", async () => {
    const builder = trackBuilder(createTempPacksDir({ includeStarterChaos: true }));
    builder.addPack({
      id: "t3-doomed-pack",
      cards: [createDoomedCardFixture("t3-doomed-pack")],
    });
    const registry = await loadPacksFromDir(builder.dir, { strict: true });
    const match = await createTestMatch({
      seed: "t3-08-doomed",
      firstPlayer: "p1",
      skipMulligan: true,
      registry,
      p1: { leaderCardId: "starter-chaos:iron-marshal", cardIds: Array(15).fill("starter-chaos:red-guard") },
      p2: { leaderCardId: "starter-chaos:archmage-troll", cardIds: Array(15).fill("starter-chaos:red-guard") },
    });

    const d1 = spawnCard(match, { side: "p1", cardId: "t3-doomed-pack:doomed-agent", zone: "board", row: "melee" });
    const d2 = spawnCard(match, { side: "p1", cardId: "t3-doomed-pack:doomed-agent", zone: "board", row: "melee" });
    applyAction(match, "p1", { type: "pass" });

    // Destroy d1 via cancel-culture + archmage-troll
    const cancel = spawnCard(match, { side: "p2", cardId: "starter-chaos:cancel-culture", zone: "hand" });
    applyAction(match, "p2", { type: "play_card", cardInstanceId: cancel.instanceId, target: { kind: "unit", instanceId: d1.instanceId } });
    const killRes = applyAction(match, "p2", { type: "use_leader", target: { kind: "unit", instanceId: d1.instanceId } });
    expect(killRes.events.some((e) => e.type === "card_banished" && e.payload.instanceId === d1.instanceId)).toBe(true);
    applyAction(match, "p2", { type: "end_turn" });

    // Pass p2 -> round cleanup banishes d2
    const endRes = applyAction(match, "p2", { type: "pass" });
    expect(endRes.events.some((e) => e.type === "card_banished" && e.payload.instanceId === d2.instanceId)).toBe(true);
    expect(endRes.observation.p1.graveyard.some((c) => c.instanceId === d1.instanceId || c.instanceId === d2.instanceId)).toBe(false);
  });

  it("T3-09 (#14 Lua Sandbox × #17 Telemetry): archmage-troll lethal ctx:damage -> true draws 1 and increments damageDealt accurately", async () => {
    const registry = await loadStarterRegistry(true);
    const match = await createTestMatch({
      seed: "t3-09-lua-telem",
      firstPlayer: "p1",
      skipMulligan: true,
      registry,
      p1: { leaderCardId: "starter-chaos:iron-marshal", cardIds: Array(15).fill("starter-chaos:red-guard") },
      p2: { leaderCardId: "starter-chaos:archmage-troll", cardIds: Array(15).fill("starter-chaos:red-guard") },
    });
    const medic = spawnCard(match, { side: "p1", cardId: "starter-chaos:field-medic", zone: "board", row: "ranged" }); // 3 pow
    applyAction(match, "p1", { type: "pass" });

    // Drop p2 hand 10 -> 9 so archmage-troll draw is not blocked by MAX_HAND_SIZE=10
    const p2Card = getObservation(match, "p2").p2.hand![0]!;
    applyAction(match, "p2", { type: "play_card", cardInstanceId: p2Card.instanceId, row: "melee" });
    const handBefore = getObservation(match, "p2").p2.handCount; // 9
    applyAction(match, "p2", { type: "use_leader", target: { kind: "unit", instanceId: medic.instanceId } });

    expect(getObservation(match, "p2").p2.handCount).toBe(handBefore + 1);
    const telemetry = extractMatchTelemetry(match);
    expect(telemetry.players.p2.damageDealt).toBe(3);
  });

  it("T3-P10 (#1/#2 Schemas × #5 Pack Loader): loaded starter-chaos manifests/cards validate against Zod schemas and corrupt JSON fails cleanly", async () => {
    const registry = await loadStarterRegistry(true);
    for (const pack of registry.packs.values()) {
      expect(PackManifestSchema.safeParse(pack.manifest).success).toBe(true);
    }
    for (const card of registry.cards.values()) {
      expect(CardDefinitionSchema.safeParse(card).success).toBe(true);
    }

    const builder = trackBuilder(createTempPacksDir({ includeStarterChaos: true }));
    builder.addPack({
      id: "bad-card-schema",
      cards: [
        {
          fileName: "broken.json",
          def: {
            id: "invalid_no_colon",
            name: "Bad",
            type: "unit",
            rarity: "common",
            basePower: 3,
            provision: 4,
            row: "melee",
            ability: { trigger: "none", name: "N", description: "", targeting: "none" },
            assets: { portrait: "assets/images/bad.svg" },
          },
        },
      ],
    });
    const nonStrict = await loadPacksFromDir(builder.dir, { strict: false });
    expect(nonStrict.packs.has("starter-chaos")).toBe(true);
    expect(nonStrict.errors.some((e) => e.packId.includes("bad-card-schema"))).toBe(true);
  });

  it("T3-P11 (#8 Mulligan × #15 Fog-of-War): mulligan updates actor hand while redacting returned/drawn card identities from opponent and spectator", async () => {
    const match = await createPresetMatch({ seed: "t3-p11-mulligan-fow" });
    const p1Card = getObservation(match, "p1").p1.hand![0]!;
    const res = applyAction(match, "p1", { type: "mulligan", cardInstanceId: p1Card.instanceId });

    const ownEvt = res.events.find((e) => e.type === "mulligan_card")!;
    expect(ownEvt.payload.returnedCardId).toBe(p1Card.cardId);
    expect(ownEvt.payload.drawnCardId).toBeTypeOf("string");

    for (const viewer of ["p2", "spectator"] as const) {
      const obs = getObservation(match, viewer);
      expect(MatchObservationSchema.safeParse(obs).success).toBe(true);
      const evt = obs.recentEvents.find((e) => e.type === "mulligan_card")!;
      expect(evt.payload.returnedCardId).toBeUndefined();
      expect(evt.payload.drawnCardId).toBeUndefined();
      expect(evt.payload.returnedInstanceId).toBeUndefined();
      expect(evt.payload.drawnInstanceId).toBeUndefined();
    }
  });

  it("T3-P12 (#10 Rows/Spy × #16 LegalActions): filling opponent melee row drops 'melee' from troll-spy validRows; filling both drops validRows to []", async () => {
    const match = await createPresetMatch({ seed: "t3-p12-spy-legal", firstPlayer: "p1", skipMulligan: true });
    for (let i = 0; i < 9; i += 1) {
      spawnCard(match, { side: "p2", cardId: "starter-chaos:red-guard", zone: "board", row: "melee" });
    }
    const spy = spawnCard(match, { side: "p1", cardId: "starter-chaos:troll-spy", zone: "hand" });

    let spyAct = getLegalActions(match, "p1").find(
      (a) => a.type === "play_card" && a.cardInstanceId === spy.instanceId,
    );
    expect(spyAct?.type).toBe("play_card");
    if (spyAct && spyAct.type === "play_card") {
      expect(spyAct.validRows).toEqual(["ranged"]);
    }

    for (let i = 0; i < 9; i += 1) {
      spawnCard(match, { side: "p2", cardId: "starter-chaos:field-medic", zone: "board", row: "ranged" });
    }
    spyAct = getLegalActions(match, "p1").find(
      (a) => a.type === "play_card" && a.cardInstanceId === spy.instanceId,
    );
    if (spyAct && spyAct.type === "play_card") {
      expect(spyAct.validRows).toEqual([]);
    }
  });

  it("T3-P13 (#13 Bleeding/Vitality × #17 Telemetry): turn-start status ticks credit damageDealt & boostGiven without inflating cardStats play counts", async () => {
    const match = await createPresetMatch({ seed: "t3-p13-status-telem", firstPlayer: "p1", skipMulligan: true });
    const giga = spawnCard(match, { side: "p1", cardId: "starter-chaos:gigachad", zone: "board", row: "melee" });
    const medic = spawnCard(match, { side: "p1", cardId: "starter-chaos:field-medic", zone: "hand" });

    applyAction(match, "p1", {
      type: "play_card",
      cardInstanceId: medic.instanceId,
      row: "ranged",
      target: { kind: "unit", instanceId: giga.instanceId },
    });
    applyAction(match, "p1", { type: "end_turn" });

    const vamp = spawnCard(match, { side: "p2", cardId: "starter-chaos:vampire-lord", zone: "hand" });
    applyAction(match, "p2", {
      type: "play_card",
      cardInstanceId: vamp.instanceId,
      row: "melee",
      target: { kind: "unit", instanceId: giga.instanceId },
    });
    applyAction(match, "p2", { type: "end_turn" }); // Triggers p1 turn start: +1 vitality boost & 1 bleeding dmg

    const telemetry = extractMatchTelemetry(match);
    expect(telemetry.players.p1.boostGiven).toBe(1);
    expect(telemetry.players.p1.cardsPlayed).toBe(1);
    expect(telemetry.players.p1.cardStats[0]!.boostGiven).toBe(0); // vitality tick had no sourceCardId
    expect(telemetry.players.p2.damageDealt).toBe(1);
    expect(telemetry.players.p2.cardsPlayed).toBe(1);
    expect(telemetry.players.p2.cardStats[0]!.damageDealt).toBe(0);
  });
});
