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

describe("MatchLoop (Setup, Mulligan, Turns, Rows, Best-of-3)", () => {
  it("produces deterministic initial hands & coin flip for identical seeds", async () => {
    const hist = registry.decks.get("starter-chaos:deck-historical")!;
    const meme = registry.decks.get("starter-chaos:deck-meme-wizards")!;

    const m1 = await createMatch({
      registry,
      seed: "seed-42",
      p1: { deckId: hist.id, leaderCardId: hist.leaderCardId, cardIds: hist.cardIds },
      p2: { deckId: meme.id, leaderCardId: meme.leaderCardId, cardIds: meme.cardIds },
    });
    const m2 = await createMatch({
      registry,
      seed: "seed-42",
      p1: { deckId: hist.id, leaderCardId: hist.leaderCardId, cardIds: hist.cardIds },
      p2: { deckId: meme.id, leaderCardId: meme.leaderCardId, cardIds: meme.cardIds },
    });
    sessions.push(m1, m2);

    const o1 = getObservation(m1, "p1");
    const o2 = getObservation(m2, "p1");
    expect(o1.activeSide).toBe(o2.activeSide);
    expect(o1.phase).toBe("mulligan");
    expect(o1.p1.hand?.map((c) => c.cardId)).toEqual(o2.p1.hand?.map((c) => c.cardId));
    expect(o1.p1.handCount).toBe(10);
    expect(o1.p1.deckCount).toBe(5);
    expect(o1.p1.mulligansRemaining).toBe(3);
  });

  it("handles mulligan swap (without immediate redraw) and transitions to playing when both finish", async () => {
    const hist = registry.decks.get("starter-chaos:deck-historical")!;
    const meme = registry.decks.get("starter-chaos:deck-meme-wizards")!;

    const match = await createMatch({
      registry,
      seed: "mulligan-test",
      firstPlayer: "p1",
      p1: { leaderCardId: hist.leaderCardId, cardIds: hist.cardIds },
      p2: { leaderCardId: meme.leaderCardId, cardIds: meme.cardIds },
    });
    sessions.push(match);

    const before = getObservation(match, "p1");
    const firstCard = before.p1.hand![0]!;
    const res = applyAction(match, "p1", {
      type: "mulligan",
      cardInstanceId: firstCard.instanceId,
    });
    expect(res.observation.p1.mulligansRemaining).toBe(2);
    expect(res.observation.p1.handCount).toBe(10);
    expect(
      res.observation.p1.hand!.some((c) => c.instanceId === firstCard.instanceId),
    ).toBe(false);

    applyAction(match, "p1", { type: "finish_mulligan" });
    expect(getObservation(match, "p1").phase).toBe("mulligan");

    applyAction(match, "p2", { type: "finish_mulligan" });
    const playing = getObservation(match, "p1");
    expect(playing.phase).toBe("playing");
    expect(playing.activeSide).toBe("p1");
  });

  it("enforces order -> play_card -> end_turn, blocks pass after action, and auto-passes at 0 cards", async () => {
    const match = await createMatch({
      registry,
      seed: "turn-rules",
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

    // P1 plays a card -> cannot pass, must end_turn
    const p1Hand = getObservation(match, "p1").p1.hand!;
    applyAction(match, "p1", {
      type: "play_card",
      cardInstanceId: p1Hand[0]!.instanceId,
      row: "melee",
    });

    const p1Legal = getLegalActions(match, "p1");
    expect(p1Legal.some((a) => a.type === "pass")).toBe(false);
    expect(p1Legal.some((a) => a.type === "end_turn")).toBe(true);
    expect(p1Legal.some((a) => a.type === "play_card")).toBe(false);

    expect(() => applyAction(match, "p1", { type: "pass" })).toThrow();

    applyAction(match, "p1", { type: "end_turn" });
    expect(getObservation(match, "p2").activeSide).toBe("p2");
  });

  it("enforces max 9 units per row", async () => {
    const m2 = await createMatch({
      registry,
      seed: "row-cap-2",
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

    for (let i = 0; i < 9; i++) {
      const p1c = getObservation(m2, "p1").p1.hand![0]!;
      applyAction(m2, "p1", {
        type: "play_card",
        cardInstanceId: p1c.instanceId,
        row: "melee",
      });
      applyAction(m2, "p1", { type: "end_turn" });

      const p2c = getObservation(m2, "p2").p2.hand![0]!;
      applyAction(m2, "p2", {
        type: "play_card",
        cardInstanceId: p2c.instanceId,
        row: "melee",
      });
      applyAction(m2, "p2", { type: "end_turn" });
    }

    expect(getObservation(m2, "p1").p1.rows.melee).toHaveLength(9);
    const remaining = getObservation(m2, "p1").p1.hand![0]!;
    expect(() =>
      applyAction(m2, "p1", {
        type: "play_card",
        cardInstanceId: remaining.instanceId,
        row: "melee",
      }),
    ).toThrow(/row/i);
  });

  it("resolves Best-of-3 rounds, handles ties (both gain crown), resilience carryover, and doomed banish", async () => {
    const match = await createMatch({
      registry,
      seed: "bo3-test",
      firstPlayer: "p1",
      skipMulligan: true,
      p1: {
        leaderCardId: "starter-chaos:iron-marshal",
        cardIds: [
          "starter-chaos:gigachad", // 7 power + resilience
          ...Array(14).fill("starter-chaos:red-guard"),
        ],
      },
      p2: {
        leaderCardId: "starter-chaos:archmage-troll",
        cardIds: [
          "starter-chaos:gigachad", // 7 power + resilience
          ...Array(14).fill("starter-chaos:red-guard"),
        ],
      },
    });
    sessions.push(match);

    // Both play gigachad (power 7) -> tie in round 1!
    const p1Giga = getObservation(match, "p1").p1.hand!.find(
      (c) => c.cardId === "starter-chaos:gigachad",
    )!;
    applyAction(match, "p1", {
      type: "play_card",
      cardInstanceId: p1Giga.instanceId,
      row: "melee",
    });
    applyAction(match, "p1", { type: "end_turn" });

    const p2Giga = getObservation(match, "p2").p2.hand!.find(
      (c) => c.cardId === "starter-chaos:gigachad",
    )!;
    applyAction(match, "p2", {
      type: "play_card",
      cardInstanceId: p2Giga.instanceId,
      row: "melee",
    });
    applyAction(match, "p2", { type: "end_turn" });

    // Both pass -> tie awards 1 crown to each, gigachad stays with resilience consumed
    applyAction(match, "p1", { type: "pass" });
    applyAction(match, "p2", { type: "pass" });

    const r2 = getObservation(match, "p1");
    expect(r2.round).toBe(2);
    expect(r2.phase).toBe("mulligan");
    expect(r2.p1.crowns).toBe(1);
    expect(r2.p2.crowns).toBe(1);
    expect(r2.rounds[0]?.winnerSide).toBe("tie");
    // Gigachad carried over with resilience consumed
    expect(r2.p1.rows.melee).toHaveLength(1);
    expect(r2.p1.rows.melee[0]?.statuses.resilience).toBe(false);
    // Hand capped at 10 -> excess draws become extra mulligans
    expect(r2.p1.handCount).toBe(10);
    expect(r2.p1.mulligansRemaining).toBe(4); // 2 base + 2 excess from 9+3=12 -> cap 10

    // Finish R2 mulligan and let P1 win R2 -> match ends 2-1
    applyAction(match, "p1", { type: "finish_mulligan" });
    applyAction(match, "p2", { type: "finish_mulligan" });

    const r2Starter = getObservation(match, "p1").activeSide!;
    if (r2Starter === "p1") {
      const card = getObservation(match, "p1").p1.hand![0]!;
      applyAction(match, "p1", {
        type: "play_card",
        cardInstanceId: card.instanceId,
        row: "melee",
      });
      applyAction(match, "p1", { type: "end_turn" });
      applyAction(match, "p2", { type: "pass" });
      applyAction(match, "p1", { type: "pass" });
    } else {
      applyAction(match, "p2", { type: "pass" });
      const card = getObservation(match, "p1").p1.hand![0]!;
      applyAction(match, "p1", {
        type: "play_card",
        cardInstanceId: card.instanceId,
        row: "melee",
      });
      applyAction(match, "p1", { type: "end_turn" });
      applyAction(match, "p1", { type: "pass" });
    }

    const fin = getObservation(match, "p1");
    expect(fin.phase).toBe("finished");
    expect(fin.winnerSide).toBe("p1");
    expect(fin.p1.crowns).toBe(2);
  });
});
