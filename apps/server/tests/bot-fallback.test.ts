import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  createMatch,
  disposeMatch,
  getObservation,
  loadPacksFromDir,
  type MatchSession,
  type PackRegistry,
} from "@opendeck/engine";
import {
  chooseBaselineAction,
  chooseBotAction,
  chooseBotActionDetailed,
} from "../src/services/bot-ai.js";

// Force the strategic search to return nothing. The production dispatcher must
// then use the existing heuristic rather than dropping the turn.
vi.mock("../src/services/bot-strategy.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../src/services/bot-strategy.js")>();
  return {
    ...actual,
    chooseStrategicAction: vi.fn(() => null),
  };
});

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const packsDir = path.resolve(__dirname, "../../../packs");
let registry: PackRegistry;
const sessions: MatchSession[] = [];

beforeAll(async () => {
  registry = await loadPacksFromDir(packsDir, { strict: true });
});

afterEach(() => {
  while (sessions.length > 0) {
    const session = sessions.pop();
    if (session) disposeMatch(session);
  }
});

describe("strategic PvE fallback", () => {
  it("uses the heuristic action when the strategic search returns null", async () => {
    const deck = registry.decks.get("starter-chaos:deck-historical");
    if (!deck) throw new Error("Missing starter deck");
    const session = await createMatch({
      registry,
      seed: "forced-fallback",
      mode: "sandbox",
      firstPlayer: "p1",
      skipMulligan: true,
      p1: {
        deckId: deck.id,
        displayName: "P1",
        leaderCardId: deck.leaderCardId,
        cardIds: deck.cardIds,
      },
      p2: {
        deckId: deck.id,
        displayName: "P2",
        leaderCardId: deck.leaderCardId,
        cardIds: deck.cardIds,
      },
    });
    sessions.push(session);
    const observation = getObservation(session, "p1");

    const baseline = chooseBaselineAction(observation, "p1", "heuristic");
    expect(chooseBotAction(observation, "p1", "strategic")).toEqual(baseline);
    expect(chooseBotActionDetailed(observation, "p1", "strategic")).toMatchObject({
      action: baseline,
      decision: null,
      fallback: true,
    });
  });
});
