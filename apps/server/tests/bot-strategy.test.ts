import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import type {
  LegalAction,
  MatchActionInput,
  MatchObservation,
  PlayerSide,
} from "@opendeck/shared";
import {
  applyAction,
  createMatch,
  disposeMatch,
  getObservation,
  loadPacksFromDir,
  spawnCard,
  type MatchSession,
  type PackRegistry,
} from "@opendeck/engine";
import {
  chooseBotAction,
  chooseBotDecision,
} from "../src/services/bot-ai.js";
import {
  chooseStrategicAction,
  DEFAULT_STRATEGIC_BUDGET,
} from "../src/services/bot-strategy.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const packsDir = path.resolve(__dirname, "../../../packs");
const HISTORICAL = "starter-chaos:deck-historical";
const MEME = "starter-chaos:deck-meme-wizards";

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

function preset(deckId: string) {
  const deck = registry.decks.get(deckId);
  if (!deck) throw new Error(`Missing preset deck ${deckId}`);
  return deck;
}

async function createDuel(
  seed: string,
  firstPlayer: PlayerSide = "p1",
  skipMulligan = true,
): Promise<MatchSession> {
  const p1 = preset(HISTORICAL);
  const p2 = preset(MEME);
  const session = await createMatch({
    registry,
    seed,
    mode: "sandbox",
    firstPlayer,
    skipMulligan,
    p1: {
      deckId: p1.id,
      displayName: "P1",
      leaderCardId: p1.leaderCardId,
      cardIds: p1.cardIds,
    },
    p2: {
      deckId: p2.id,
      displayName: "P2",
      leaderCardId: p2.leaderCardId,
      cardIds: p2.cardIds,
    },
  });
  sessions.push(session);
  return session;
}

async function createKnownDuel(
  seed: string,
  p1CardIds: string[],
  p2CardIds: string[],
): Promise<MatchSession> {
  const session = await createMatch({
    registry,
    seed,
    mode: "sandbox",
    firstPlayer: "p1",
    skipMulligan: true,
    p1: {
      deckId: "test:p1",
      displayName: "P1",
      leaderCardId: "starter-chaos:iron-marshal",
      cardIds: p1CardIds,
    },
    p2: {
      deckId: "test:p2",
      displayName: "P2",
      leaderCardId: "starter-chaos:archmage-troll",
      cardIds: p2CardIds,
    },
  });
  sessions.push(session);
  return session;
}

function finishMulligans(session: MatchSession): void {
  for (const side of ["p1", "p2"] as const) {
    if (
      session.phase === "mulligan" &&
      !session.sides[side].mulliganFinished
    ) {
      applyAction(session, side, { type: "finish_mulligan" });
    }
  }
}

function assertLegalAction(
  observation: MatchObservation,
  action: MatchActionInput,
): void {
  const legal = observation.legalActions;
  const found = legal.some((candidate) => matchesLegal(candidate, action));
  if (!found) {
    throw new Error(
      `Bot returned an action outside legalActions: ${JSON.stringify(action)}`,
    );
  }
}

function matchesLegal(
  legal: LegalAction,
  action: MatchActionInput,
): boolean {
  if (legal.type !== action.type) return false;
  switch (action.type) {
    case "mulligan":
      return (
        legal.type === "mulligan" &&
        legal.cardInstanceId === action.cardInstanceId
      );
    case "play_card": {
      if (legal.type !== "play_card") return false;
      if (legal.cardInstanceId !== action.cardInstanceId) return false;
      if (action.row && !legal.validRows.includes(action.row)) return false;
      if (legal.requiresTarget) {
        if (!action.target) return false;
        return Boolean(
          legal.validTargets?.some((target) => matchesTarget(target, action.target)),
        );
      }
      return action.target === undefined || legal.validTargets === undefined;
    }
    case "use_order":
    case "use_leader": {
      if (legal.type !== action.type) return false;
      if (
        action.type === "use_order" &&
        legal.type === "use_order" &&
        legal.sourceInstanceId !== action.sourceInstanceId
      ) {
        return false;
      }
      if (legal.requiresTarget) {
        if (!action.target) return false;
        return Boolean(
          legal.validTargets?.some((target) => matchesTarget(target, action.target)),
        );
      }
      return action.target === undefined;
    }
    case "finish_mulligan":
    case "pass":
    case "end_turn":
      return true;
  }
}

function matchesTarget(
  target: {
    kind: "unit" | "row";
    instanceId?: string;
    side?: PlayerSide;
    row?: string;
  },
  actionTarget: {
    kind: "unit" | "row";
    instanceId?: string;
    side?: PlayerSide;
    row?: string;
  },
): boolean {
  if (target.kind !== actionTarget.kind) return false;
  if (target.kind === "unit") {
    return target.instanceId === actionTarget.instanceId;
  }
  return target.side === actionTarget.side && target.row === actionTarget.row;
}

describe("strategic PvE decisions", () => {
  it("passes to take a round at minimum cost when the opponent has passed and the bot is ahead", async () => {
    const session = await createDuel("minimum-cost");
    spawnCard(session, {
      side: "p1",
      cardId: "starter-chaos:red-guard",
      row: "melee",
    });
    spawnCard(session, {
      side: "p2",
      cardId: "starter-chaos:field-medic",
      row: "ranged",
    });

    // Spend one turn without passing, then let P2 pass. P1 is now ahead with
    // the opponent out of the round.
    const opening = getObservation(session, "p1");
    const play = opening.legalActions.find(
      (candidate): candidate is Extract<LegalAction, { type: "play_card" }> =>
        candidate.type === "play_card" &&
        (!candidate.requiresTarget || (candidate.validTargets?.length ?? 0) > 0),
    );
    expect(play).toBeDefined();
    const target = play?.validTargets?.[0];
    applyAction(session, "p1", {
      type: "play_card",
      cardInstanceId: play!.cardInstanceId,
      row: play!.validRows[0],
      ...(target
        ? {
            target:
              target.kind === "unit"
                ? { kind: "unit", instanceId: target.instanceId }
                : { kind: "row", side: target.side, row: target.row },
          }
        : {}),
    });
    applyAction(session, "p1", { type: "end_turn" });
    applyAction(session, "p2", { type: "pass" });

    const observation = getObservation(session, "p1");
    expect(observation.activeSide).toBe("p1");
    expect(observation.p2.passed).toBe(true);
    expect(observation.p1.totalPower).toBeGreaterThan(observation.p2.totalPower);

    const decision = chooseStrategicAction(observation, "p1");
    expect(decision?.action).toEqual({ type: "pass" });
    expect(decision?.searchedNodes).toBeLessThanOrEqual(
      DEFAULT_STRATEGIC_BUDGET.maxNodes,
    );
  });

  it("spends when the opponent has passed but the bot is behind", async () => {
    const session = await createKnownDuel(
      "must-spend",
      Array.from({ length: 15 }, () => "starter-chaos:field-medic"),
      Array.from({ length: 15 }, () => "starter-chaos:red-guard"),
    );
    spawnCard(session, {
      side: "p2",
      cardId: "starter-chaos:red-guard",
      row: "melee",
    });

    const opening = getObservation(session, "p1");
    const play = opening.legalActions.find(
      (candidate): candidate is Extract<LegalAction, { type: "play_card" }> =>
        candidate.type === "play_card",
    );
    expect(play).toBeDefined();
    applyAction(session, "p1", {
      type: "play_card",
      cardInstanceId: play!.cardInstanceId,
      row: play!.validRows[0],
    });
    applyAction(session, "p1", { type: "end_turn" });
    applyAction(session, "p2", { type: "pass" });

    const observation = getObservation(session, "p1");
    expect(observation.p2.passed).toBe(true);
    expect(observation.p1.totalPower).toBeLessThan(observation.p2.totalPower);

    const decision = chooseStrategicAction(observation, "p1");
    expect(decision).not.toBeNull();
    expect(decision?.action.type).not.toBe("pass");
    assertLegalAction(observation, decision!.action);
  });

  it("concedes a costly first round instead of emptying the hand into a blowout", async () => {
    const session = await createDuel("concede-first");
    for (let index = 0; index < 3; index += 1) {
      spawnCard(session, {
        side: "p2",
        cardId: "starter-chaos:gigachad",
        row: "melee",
      });
    }
    const observation = getObservation(session, "p1");
    expect(observation.round).toBe(1);
    expect(observation.p1.crowns).toBe(0);
    expect(observation.p2.crowns).toBe(0);
    expect(observation.p2.totalPower - observation.p1.totalPower).toBeGreaterThan(10);

    const decision = chooseStrategicAction(observation, "p1");
    expect(decision).not.toBeNull();
    expect(decision?.action).toEqual({ type: "pass" });
  });

  it("spends to survive a deciding third round at 1-1 crowns", async () => {
    const session = await createDuel("deciding-round");
    spawnCard(session, {
      side: "p1",
      cardId: "starter-chaos:red-guard",
      row: "melee",
    });
    applyAction(session, "p1", { type: "pass" });
    applyAction(session, "p2", { type: "pass" });
    expect(session.round).toBe(2);
    finishMulligans(session);

    spawnCard(session, {
      side: "p2",
      cardId: "starter-chaos:red-guard",
      row: "melee",
    });
    applyAction(session, "p1", { type: "pass" });
    applyAction(session, "p2", { type: "pass" });
    expect(session.round).toBe(3);
    expect(session.sides.p1.crowns).toBe(1);
    expect(session.sides.p2.crowns).toBe(1);
    finishMulligans(session);

    spawnCard(session, {
      side: "p1",
      cardId: "starter-chaos:red-guard",
      row: "melee",
    });
    const observation = getObservation(session, "p2");
    expect(observation.activeSide).toBe("p2");
    expect(observation.p2.totalPower).toBeLessThan(observation.p1.totalPower);

    const decision = chooseStrategicAction(observation, "p2");
    expect(decision).not.toBeNull();
    expect(decision?.action.type).not.toBe("pass");
    assertLegalAction(observation, decision!.action);
  });

  it("never reads the opponent hand and always returns a legal action", async () => {
    const session = await createDuel("hidden-information");
    const observation = getObservation(session, "p1");
    const guarded = {
      ...observation,
      p2: new Proxy(observation.p2, {
        get(target, property) {
          if (property === "hand") {
            throw new Error("strategic bot read hidden opponent hand");
          }
          return Reflect.get(target, property);
        },
      }),
    } as MatchObservation;

    const decision = chooseStrategicAction(guarded, "p1");
    expect(decision).not.toBeNull();
    assertLegalAction(observation, decision!.action);

    const repeated = chooseStrategicAction(observation, "p1");
    expect(repeated?.action).toEqual(decision?.action);
    expect(repeated?.searchedNodes).toBe(decision?.searchedNodes);
  });

  it("keeps deterministic fixed search budgets on repeated observations", async () => {
    const session = await createDuel("deterministic");
    spawnCard(session, {
      side: "p2",
      cardId: "starter-chaos:gigachad",
      row: "melee",
    });
    const observation = getObservation(session, "p1");

    const first = chooseStrategicAction(observation, "p1", {
      maxDepth: 2,
      maxNodes: 40,
      maxCandidates: 12,
    });
    const second = chooseStrategicAction(observation, "p1", {
      maxDepth: 2,
      maxNodes: 40,
      maxCandidates: 12,
    });
    expect(first?.action).toEqual(second?.action);
    expect(first?.searchedNodes).toBe(second?.searchedNodes);
    expect(first?.searchedNodes).toBeLessThanOrEqual(40);
    expect(first?.budget).toEqual({
      maxDepth: 2,
      maxNodes: 40,
      maxCandidates: 12,
    });
  });
});

interface BenchmarkResult {
  seed: string;
  strategicSide: PlayerSide;
  strategicDeckId: string;
  winner: "strategic" | "baseline" | "draw";
  rounds: number;
  actions: number;
  decisions: number;
  latenciesMs: number[];
  nodes: number[];
  actionCounts: Record<string, number>;
}

async function playBenchmarkMatch(
  seed: string,
  strategicSide: PlayerSide,
  strategicDeckId: string = HISTORICAL,
  strategicPolicy: "strategic" | "heuristic" = "strategic",
): Promise<BenchmarkResult> {
  const strategicDeck = preset(strategicDeckId);
  const baselineDeck = preset(
    strategicDeckId === HISTORICAL ? MEME : HISTORICAL,
  );
  const session = await createMatch({
    registry,
    seed,
    mode: "sandbox",
    firstPlayer: "p1",
    skipMulligan: false,
    p1:
      strategicSide === "p1"
        ? {
            deckId: strategicDeck.id,
            displayName: "Strategic",
            leaderCardId: strategicDeck.leaderCardId,
            cardIds: strategicDeck.cardIds,
          }
        : {
            deckId: baselineDeck.id,
            displayName: "Baseline",
            leaderCardId: baselineDeck.leaderCardId,
            cardIds: baselineDeck.cardIds,
          },
    p2:
      strategicSide === "p2"
        ? {
            deckId: strategicDeck.id,
            displayName: "Strategic",
            leaderCardId: strategicDeck.leaderCardId,
            cardIds: strategicDeck.cardIds,
          }
        : {
            deckId: baselineDeck.id,
            displayName: "Baseline",
            leaderCardId: baselineDeck.leaderCardId,
            cardIds: baselineDeck.cardIds,
          },
  });
  sessions.push(session);

  const latenciesMs: number[] = [];
  const nodes: number[] = [];
  const actionCounts: Record<string, number> = {};
  let actions = 0;
  let decisions = 0;

  for (let step = 0; step < 800 && session.phase !== "finished"; step += 1) {
    const side =
      session.phase === "mulligan"
        ? session.sides.p1.mulliganFinished
          ? "p2"
          : "p1"
        : session.activeSide;
    if (!side) break;
    if (session.phase === "mulligan" && session.sides[side].mulliganFinished) {
      break;
    }

    const observation = getObservation(session, side);
    let action: MatchActionInput | null;
    if (side === strategicSide) {
      if (strategicPolicy === "strategic") {
        const started = performance.now();
        const decision = chooseBotDecision(observation, side, "strategic");
        latenciesMs.push(performance.now() - started);
        if (!decision) break;
        action = decision.action;
        nodes.push(decision.searchedNodes);
        decisions += 1;
      } else {
        action = chooseBotAction(observation, side, "heuristic");
      }
      if (action) {
        actionCounts[action.type] = (actionCounts[action.type] ?? 0) + 1;
      }
    } else {
      action = chooseBotAction(observation, side, "heuristic");
      if (!action) break;
    }

    assertLegalAction(observation, action);
    applyAction(session, side, action);
    actions += 1;
  }

  if (session.phase !== "finished") {
    throw new Error(`Benchmark match ${seed}/${strategicSide} did not finish`);
  }

  const winner =
    session.winnerSide === "draw"
      ? "draw"
      : session.winnerSide === strategicSide
        ? "strategic"
        : "baseline";

  return {
    seed,
    strategicSide,
    strategicDeckId,
    winner,
    rounds: session.rounds.length,
    actions,
    decisions,
    latenciesMs,
    nodes,
    actionCounts,
  };
}

function percentile(values: number[], fraction: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil(sorted.length * fraction) - 1),
  );
  return sorted[index] ?? 0;
}

describe("strategic PvE seeded benchmark", () => {
  it("plays paired seeded matches against the heuristic baseline with seats swapped", async () => {
    const seeds = [
      "strategy-bench-01",
      "strategy-bench-02",
      "strategy-bench-03",
      "strategy-bench-04",
      "strategy-bench-05",
      "strategy-bench-06",
      "strategy-bench-07",
      "strategy-bench-08",
    ];
    const results: BenchmarkResult[] = [];
    const control: BenchmarkResult[] = [];
    for (const seed of seeds) {
      for (const deckId of [HISTORICAL, MEME]) {
        results.push(await playBenchmarkMatch(seed, "p1", deckId));
        results.push(await playBenchmarkMatch(seed, "p2", deckId));
        control.push(
          await playBenchmarkMatch(seed, "p1", deckId, "heuristic"),
        );
        control.push(
          await playBenchmarkMatch(seed, "p2", deckId, "heuristic"),
        );
      }
    }

    const strategicWins = results.filter(
      (result) => result.winner === "strategic",
    ).length;
    const baselineWins = results.filter(
      (result) => result.winner === "baseline",
    ).length;
    const draws = results.filter((result) => result.winner === "draw").length;
    const latencies = results.flatMap((result) => result.latenciesMs);
    const nodes = results.flatMap((result) => result.nodes);
    const actionCounts: Record<string, number> = {};
    for (const result of results) {
      for (const [type, count] of Object.entries(result.actionCounts)) {
        actionCounts[type] = (actionCounts[type] ?? 0) + count;
      }
    }
    const summary = {
      budget: DEFAULT_STRATEGIC_BUDGET,
      matches: results.length,
      strategicWins,
      baselineWins,
      draws,
      decisions: latencies.length,
      averageLatencyMs: round(
        latencies.reduce((sum, value) => sum + value, 0) / latencies.length,
      ),
      p95LatencyMs: round(percentile(latencies, 0.95)),
      maxLatencyMs: round(Math.max(...latencies)),
      averageNodes: round(
        nodes.reduce((sum, value) => sum + value, 0) / nodes.length,
      ),
      maxNodesObserved: Math.max(...nodes),
      strategicActionCounts: actionCounts,
      baselineControl: {
        matches: control.length,
        seatWins: control.filter((result) => result.winner === "strategic")
          .length,
        otherWins: control.filter((result) => result.winner === "baseline")
          .length,
        draws: control.filter((result) => result.winner === "draw").length,
        breakdown: [
          ["p1", HISTORICAL],
          ["p2", HISTORICAL],
          ["p1", MEME],
          ["p2", MEME],
        ].map(([side, deckId]) => {
          const subset = control.filter(
            (result) =>
              result.strategicSide === side &&
              result.strategicDeckId === deckId,
          );
          return {
            seat: side,
            deck: deckId,
            wins: subset.filter((result) => result.winner === "strategic")
              .length,
            losses: subset.filter((result) => result.winner === "baseline")
              .length,
            draws: subset.filter((result) => result.winner === "draw").length,
          };
        }),
      },
      seatDeckBreakdown: [
        ["p1", HISTORICAL],
        ["p2", HISTORICAL],
        ["p1", MEME],
        ["p2", MEME],
      ].map(([side, deckId]) => {
        const subset = results.filter(
          (result) =>
            result.strategicSide === side &&
            result.strategicDeckId === deckId,
        );
        return {
          seat: side,
          deck: deckId,
          wins: subset.filter((result) => result.winner === "strategic").length,
          losses: subset.filter((result) => result.winner === "baseline").length,
          draws: subset.filter((result) => result.winner === "draw").length,
        };
      }),
      pairedOutcomes: seeds.map((seed) => {
        const pair = results.filter((result) => result.seed === seed);
        return `${seed}: ${pair
          .map(
            (result) =>
              `strategic@${result.strategicSide}/${result.strategicDeckId.endsWith("historical") ? "historical" : "meme"} ${result.winner} (${result.rounds}R)`,
          )
          .join(" | ")}`;
      }),
    };
    console.log("[strategic-benchmark]", JSON.stringify(summary, null, 2));

    expect(results).toHaveLength(seeds.length * 4);
    expect(draws).toBeGreaterThanOrEqual(0);
    expect(strategicWins + baselineWins + draws).toBe(results.length);
    expect(summary.maxNodesObserved).toBeLessThanOrEqual(
      DEFAULT_STRATEGIC_BUDGET.maxNodes,
    );
    expect(summary.averageLatencyMs).toBeLessThan(250);
  }, 120_000);
});

function round(value: number): number {
  return Math.round(value * 100) / 100;
}
