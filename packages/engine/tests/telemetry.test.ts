import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { MatchTelemetrySummarySchema } from "@opendeck/shared";
import {
  applyAction,
  createMatch,
  disposeMatch,
  extractMatchTelemetry,
  getLogs,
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

describe("Match Telemetry Extractor", () => {
  it("extracts valid MatchTelemetrySummary with rounds, damage, boost, highestRoundPower, and per-card stats", async () => {
    const match = await createMatch({
      registry,
      seed: "telemetry-1",
      mode: "pvp",
      firstPlayer: "p1",
      skipMulligan: true,
      p1: {
        deckId: "starter-chaos:deck-historical",
        leaderCardId: "starter-chaos:iron-marshal",
        cardIds: [
          "starter-chaos:red-guard",
          "starter-chaos:red-guard",
          ...Array(13).fill("starter-chaos:trench-sniper"),
        ],
      },
      p2: {
        deckId: "starter-chaos:deck-meme-wizards",
        leaderCardId: "starter-chaos:archmage-troll",
        cardIds: Array(15).fill("starter-chaos:trench-sniper"),
      },
    });
    sessions.push(match);

    // R1: P1 plays trench-sniper (4 power, 0 armor), boosts with Iron Marshal (+3 -> 7 power, 2 armor)
    // Wait: let's spawn an unarmored target or play trench-sniper without armor so P2 deals HP damage!
    const p1Sniper = getObservation(match, "p1").p1.hand!.find(
      (c) => c.cardId === "starter-chaos:trench-sniper",
    )!;
    applyAction(match, "p1", {
      type: "play_card",
      cardInstanceId: p1Sniper.instanceId,
      row: "ranged",
    });
    const p1RG = getObservation(match, "p1").p1.hand!.find(
      (c) => c.cardId === "starter-chaos:red-guard",
    )!;
    applyAction(match, "p1", {
      type: "use_leader",
      target: { kind: "unit", instanceId: p1Sniper.instanceId },
    });
    applyAction(match, "p1", { type: "end_turn" });

    // P2 plays trench-sniper hitting P1's sniper (2 armor absorbed) -> wait: let P2 also use Archmage Troll (3 dmg) on P1 sniper -> 3 HP dmg!
    const p2Sniper = getObservation(match, "p2").p2.hand![0]!;
    applyAction(match, "p2", {
      type: "play_card",
      cardInstanceId: p2Sniper.instanceId,
      row: "ranged",
      target: { kind: "unit", instanceId: p1Sniper.instanceId },
    });
    applyAction(match, "p2", {
      type: "use_leader",
      target: { kind: "unit", instanceId: p1Sniper.instanceId },
    });
    applyAction(match, "p2", { type: "end_turn" });

    applyAction(match, "p1", { type: "pass" });
    applyAction(match, "p2", { type: "pass" });

    // R2: finish mulligan, P1 wins R2 as well
    applyAction(match, "p1", { type: "finish_mulligan" });
    applyAction(match, "p2", { type: "finish_mulligan" });

    const r2Active = getObservation(match, "p1").activeSide!;
    if (r2Active === "p2") {
      applyAction(match, "p2", { type: "pass" });
    }
    const p1Next = getObservation(match, "p1").p1.hand!.find(
      (c) => c.instanceId === p1RG.instanceId,
    ) ?? getObservation(match, "p1").p1.hand![0]!;
    applyAction(match, "p1", {
      type: "play_card",
      cardInstanceId: p1Next.instanceId,
      row: p1Next.row === "ranged" ? "ranged" : "melee",
    });
    applyAction(match, "p1", { type: "end_turn" });
    if (r2Active === "p1") {
      applyAction(match, "p2", { type: "pass" });
    }
    if (getObservation(match, "p1").phase === "playing") {
      applyAction(match, "p1", { type: "pass" });
    }

    const summary = extractMatchTelemetry(match);
    expect(() => MatchTelemetrySummarySchema.parse(summary)).not.toThrow();
    expect(summary.status).toBe("finished");
    expect(summary.winnerSide).toBe("p1");
    expect(summary.players.p1.result).toBe("win");
    expect(summary.players.p2.result).toBe("loss");
    expect(summary.players.p1.roundsWon).toBe(2);
    expect(summary.players.p1.boostGiven).toBeGreaterThanOrEqual(3);
    expect(summary.players.p2.damageDealt).toBeGreaterThanOrEqual(1);
    expect(summary.players.p1.highestRoundPower).toBeGreaterThanOrEqual(4);
    expect(summary.players.p1.cardsPlayed).toBe(2);
    expect(Array.isArray(getLogs(match))).toBe(true);
  });
});
