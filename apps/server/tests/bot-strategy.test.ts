import crypto from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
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
  chooseBaselineAction,
  chooseBotActionDetailed,
} from "../src/services/bot-ai.js";
import {
  chooseStrategicAction,
  chooseStrategicMulligan,
  DEFAULT_STRATEGIC_BUDGET,
} from "../src/services/bot-strategy.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const packsDir = process.env.OPENDECK_BENCH_PACKS_DIR
  ? path.resolve(process.env.OPENDECK_BENCH_PACKS_DIR)
  : path.resolve(__dirname, "../../../packs");
const PACK_CONTENT = hashPackDirectory(packsDir);
const PACK_CONTENT_HASH = PACK_CONTENT.hash;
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

  it("does not pass with only a small lead while the opponent can still act", async () => {
    const session = await createDuel("pass-risk");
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
    const observation = getObservation(session, "p1");
    expect(observation.activeSide).toBe("p1");
    expect(observation.p1.totalPower).toBeGreaterThan(observation.p2.totalPower);
    expect(observation.p2.passed).toBe(false);

    const decision = chooseStrategicAction(observation, "p1");
    expect(decision).not.toBeNull();
    expect(decision?.action.type).not.toBe("pass");
    assertLegalAction(observation, decision!.action);
  });

  it("does not spend a round-one leader charge without a clear round swing", async () => {
    const session = await createDuel("leader-tempo");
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
    const observation = getObservation(session, "p1");
    expect(observation.p1.leader.charges).toBeGreaterThan(0);
    expect(observation.p1.leader.available).toBe(true);

    const decision = chooseStrategicAction(observation, "p1");
    expect(decision).not.toBeNull();
    expect(decision?.action.type).not.toBe("use_leader");
    assertLegalAction(observation, decision!.action);
  });

  it("checks the hidden-information boundary for both seats", async () => {
    for (const botSide of ["p1", "p2"] as const) {
      const session = await createDuel(`hidden-information-${botSide}`);
      if (botSide === "p2") {
        applyAction(session, "p1", { type: "pass" });
      }
      const observation = getObservation(session, botSide);
      const oppSide = botSide === "p1" ? "p2" : "p1";
      const guarded = {
        ...observation,
        [oppSide]: new Proxy(observation[oppSide], {
          get(target, property) {
            if (property === "hand") {
              throw new Error(
                `strategic bot ${botSide} read hidden opponent hand`,
              );
            }
            return Reflect.get(target, property);
          },
        }),
      } as MatchObservation;

      const decision = chooseStrategicAction(guarded, botSide);
      expect(decision).not.toBeNull();
      assertLegalAction(observation, decision!.action);

      const repeated = chooseStrategicAction(observation, botSide);
      expect(repeated?.action).toEqual(decision?.action);
      expect(repeated?.searchedNodes).toBe(decision?.searchedNodes);
    }
  });

  it("injects the heuristic prior even when candidates and nodes are tightly capped", async () => {
    const session = await createDuel("prior-injection");
    const observation = getObservation(session, "p1");
    const prior = chooseBaselineAction(observation, "p1", "heuristic");
    expect(prior).not.toBeNull();

    const decision = chooseStrategicAction(
      observation,
      "p1",
      { maxDepth: 1, maxNodes: 1, maxCandidates: 1 },
      prior!,
    );
    expect(decision?.action).toEqual(prior);
    expect(decision?.searchedNodes).toBeLessThanOrEqual(1);
  });

  it("mulligans only a clear low-value outlier", async () => {
    const session = await createDuel("mulligan-outlier", "p1", false);
    const observation = getObservation(session, "p1");
    const first = observation.p1.hand?.[0];
    expect(first).toBeDefined();
    const weak = {
      ...first!,
      basePower: 0,
      provision: 0,
      ability: {
        ...first!.ability,
        trigger: "none" as const,
        targeting: "none" as const,
      },
    };
    const weakObservation = {
      ...observation,
      p1: {
        ...observation.p1,
        hand: [weak, ...(observation.p1.hand ?? []).slice(1)],
      },
    } as MatchObservation;

    expect(chooseStrategicMulligan(weakObservation, "p1")).toEqual({
      type: "mulligan",
      cardInstanceId: first!.instanceId,
    });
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
  firstPlayer: PlayerSide;
  p1DeckId: string;
  p2DeckId: string;
  policy: "strategic" | "heuristic";
  winnerSide: PlayerSide | "draw";
  winner: "strategic" | "baseline" | "draw";
  rounds: number;
  actions: number;
  decisions: number;
  fallbackCount: number;
  playingLatencyMs: number[];
  mulliganLatencyMs: number[];
  nodes: number[];
  strategicActionCounts: Record<string, number>;
  baselineActionCounts: Record<string, number>;
  strategicActionsByRound: Record<string, number>;
  baselineActionsByRound: Record<string, number>;
  passWithPlayable: number;
  passWhileAheadOpponentActive: number;
}

interface BenchmarkConfig {
  seed: string;
  strategicSide: PlayerSide;
  strategicDeckId: string;
  firstPlayer: PlayerSide;
  policy: "strategic" | "heuristic";
}

interface ControlResult {
  winnerSide: PlayerSide | "draw";
  p1DeckId: string;
}

async function playBenchmarkMatch(
  config: BenchmarkConfig,
): Promise<BenchmarkResult> {
  const strategicDeck = preset(config.strategicDeckId);
  const baselineDeckId =
    config.strategicDeckId === HISTORICAL ? MEME : HISTORICAL;
  const baselineDeck = preset(baselineDeckId);
  const p1Deck = config.strategicSide === "p1" ? strategicDeck : baselineDeck;
  const p2Deck = config.strategicSide === "p2" ? strategicDeck : baselineDeck;

  const session = await createMatch({
    registry,
    seed: config.seed,
    mode: "sandbox",
    firstPlayer: config.firstPlayer,
    skipMulligan: false,
    p1: {
      deckId: p1Deck.id,
      displayName: config.strategicSide === "p1" ? "Strategic" : "Baseline",
      leaderCardId: p1Deck.leaderCardId,
      cardIds: p1Deck.cardIds,
    },
    p2: {
      deckId: p2Deck.id,
      displayName: config.strategicSide === "p2" ? "Strategic" : "Baseline",
      leaderCardId: p2Deck.leaderCardId,
      cardIds: p2Deck.cardIds,
    },
  });
  sessions.push(session);

  const playingLatencyMs: number[] = [];
  const mulliganLatencyMs: number[] = [];
  const nodes: number[] = [];
  const strategicActionCounts: Record<string, number> = {};
  const baselineActionCounts: Record<string, number> = {};
  const strategicActionsByRound: Record<string, number> = {};
  const baselineActionsByRound: Record<string, number> = {};
  let actions = 0;
  let decisions = 0;
  let fallbackCount = 0;
  let passWithPlayable = 0;
  let passWhileAheadOpponentActive = 0;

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
    const isStrategicSide =
      config.policy === "strategic" && side === config.strategicSide;
    const started = performance.now();
    const decided = chooseBotActionDetailed(
      observation,
      side,
      isStrategicSide ? "strategic" : "heuristic",
    );
    const elapsed = performance.now() - started;
    if (session.phase === "mulligan") mulliganLatencyMs.push(elapsed);
    else playingLatencyMs.push(elapsed);

    const action = decided.action;
    if (!action) break;
    if (isStrategicSide) {
      decisions += 1;
      if (decided.fallback) {
        fallbackCount += 1;
      } else {
        nodes.push(decided.decision?.searchedNodes ?? 0);
      }
      strategicActionCounts[action.type] =
        (strategicActionCounts[action.type] ?? 0) + 1;
      const roundKey = `${session.round}:${action.type}`;
      strategicActionsByRound[roundKey] =
        (strategicActionsByRound[roundKey] ?? 0) + 1;
      if (
        action.type === "pass" &&
        observation.legalActions.some((candidate) => candidate.type === "play_card")
      ) {
        passWithPlayable += 1;
      }
      if (action.type === "pass") {
        const opponentSide = side === "p1" ? "p2" : "p1";
        if (
          !observation[opponentSide].passed &&
          observation[side].totalPower > observation[opponentSide].totalPower
        ) {
          passWhileAheadOpponentActive += 1;
        }
      }
    } else {
      baselineActionCounts[action.type] =
        (baselineActionCounts[action.type] ?? 0) + 1;
      const roundKey = `${session.round}:${action.type}`;
      baselineActionsByRound[roundKey] =
        (baselineActionsByRound[roundKey] ?? 0) + 1;
    }

    assertLegalAction(observation, action);
    applyAction(session, side, action);
    actions += 1;
  }

  if (session.phase !== "finished" || !session.winnerSide) {
    throw new Error(
      `Benchmark match ${config.seed}/${config.strategicSide}/${config.strategicDeckId}/${config.firstPlayer} did not finish`,
    );
  }

  const winnerSide = session.winnerSide;
  const winner =
    winnerSide === "draw"
      ? "draw"
      : winnerSide === config.strategicSide
        ? "strategic"
        : "baseline";

  return {
    ...config,
    p1DeckId: p1Deck.id,
    p2DeckId: p2Deck.id,
    winnerSide,
    winner,
    rounds: session.rounds.length,
    actions,
    decisions,
    fallbackCount,
    playingLatencyMs,
    mulliganLatencyMs,
    nodes,
    strategicActionCounts,
    baselineActionCounts,
    strategicActionsByRound,
    baselineActionsByRound,
    passWithPlayable,
    passWhileAheadOpponentActive,
  };
}

function controlRelative(result: BenchmarkResult, control: ControlResult) {
  if (control.winnerSide === "draw") return "draw";
  return control.winnerSide === result.strategicSide
    ? "strategic"
    : "baseline";
}

interface SeedClusterSummary {
  seed: string;
  wins: number;
  losses: number;
  draws: number;
  improved: number;
  worsened: number;
  neutral: number;
}

interface PairedAnalysis {
  label: string;
  pack: PackContentSnapshot;
  seeds: number;
  firstPlayerVariants: number;
  matches: number;
  uniqueControls: number;
  fallbackCount: number;
  strategicWins: number;
  baselineWins: number;
  draws: number;
  winRateDecisive: number;
  statistics: {
    independenceAssuming: {
      wilson95: [number, number];
      binomialP: number;
      mcnemarP: number;
      note: string;
    };
    clusterAware: {
      method: string;
      clusters: number;
      replicates: number;
      winRateCI95: [number, number];
      pairedNetRatioCI95: [number, number];
      pairedPermutationP: number;
      seedsPositive: number;
      seedsNegative: number;
    };
  };
  paired: {
    improved: number;
    worsened: number;
    neutral: number;
  };
  seatDeck: Array<{
    seat: PlayerSide;
    deck: string;
    wins: number;
    losses: number;
    draws: number;
    improved: number;
    worsened: number;
  }>;
  firstPlayer: Array<{
    firstPlayer: PlayerSide;
    wins: number;
    losses: number;
    draws: number;
    improved: number;
    worsened: number;
  }>;
  latency: {
    playing: LatencySummary;
    mulligan: LatencySummary;
    nodes: { average: number; max: number; budget: number };
  };
  strategicActionsByRound: Record<string, number>;
  baselineActionsByRound: Record<string, number>;
  passWithPlayable: number;
  passWhileAheadOpponentActive: number;
}

interface LatencySummary {
  count: number;
  averageMs: number;
  p95Ms: number;
  maxMs: number;
}

async function runPairedBenchmark(
  label: string,
  seeds: string[],
  firstPlayerVariants: PlayerSide[],
): Promise<PairedAnalysis> {
  const results: BenchmarkResult[] = [];
  const controls = new Map<string, ControlResult>();
  const controlKeys = new Set<string>();

  for (const seed of seeds) {
    for (const firstPlayer of firstPlayerVariants) {
      // Two unique both-heuristic games cover both deck seatings. The other
      // labelings are the same games and must not be counted twice.
      for (const p1DeckId of [HISTORICAL, MEME]) {
        const key = `${seed}|${firstPlayer}|${p1DeckId}`;
        if (controls.has(key)) continue;
        controlKeys.add(key);
        const control = await playBenchmarkMatch({
          seed,
          strategicSide: "p1",
          strategicDeckId: p1DeckId,
          firstPlayer,
          policy: "heuristic",
        });
        controls.set(key, control);
      }

      for (const strategicDeckId of [HISTORICAL, MEME]) {
        for (const strategicSide of ["p1", "p2"] as const) {
          results.push(
            await playBenchmarkMatch({
              seed,
              strategicSide,
              strategicDeckId,
              firstPlayer,
              policy: "strategic",
            }),
          );
        }
      }
    }
  }

  const paired = results.map((result) => {
    const key = `${result.seed}|${result.firstPlayer}|${result.p1DeckId}`;
    const control = controls.get(key);
    if (!control) throw new Error(`Missing unique control ${key}`);
    return { result, control, controlResult: controlRelative(result, control) };
  });
  const clusters = buildSeedClusters(paired);
  const clusterAware = clusterAwareInference(label, clusters);

  const strategicWins = results.filter(
    (result) => result.winner === "strategic",
  ).length;
  const baselineWins = results.filter(
    (result) => result.winner === "baseline",
  ).length;
  const draws = results.filter((result) => result.winner === "draw").length;
  const decisive = strategicWins + baselineWins;
  const improved = paired.filter(
    (entry) =>
      entry.result.winner === "strategic" &&
      entry.controlResult === "baseline",
  ).length;
  const worsened = paired.filter(
    (entry) =>
      entry.result.winner === "baseline" &&
      entry.controlResult === "strategic",
  ).length;
  const neutral = paired.length - improved - worsened;

  const playingLatency = results.flatMap((result) => result.playingLatencyMs);
  const mulliganLatency = results.flatMap((result) => result.mulliganLatencyMs);
  const nodes = results.flatMap((result) => result.nodes);

  const strategicActionsByRound: Record<string, number> = {};
  const baselineActionsByRound: Record<string, number> = {};
  for (const result of results) {
    mergeCounts(strategicActionsByRound, result.strategicActionsByRound);
    mergeCounts(baselineActionsByRound, result.baselineActionsByRound);
  }

  return {
    label,
    pack: PACK_CONTENT,
    seeds: seeds.length,
    firstPlayerVariants: firstPlayerVariants.length,
    matches: results.length,
    uniqueControls: controlKeys.size,
    fallbackCount: results.reduce(
      (sum, result) => sum + result.fallbackCount,
      0,
    ),
    strategicWins,
    baselineWins,
    draws,
    winRateDecisive: decisive > 0 ? strategicWins / decisive : 0,
    statistics: {
      independenceAssuming: {
        wilson95: wilsonInterval(strategicWins, decisive),
        binomialP: exactBinomialTwoSided(strategicWins, baselineWins),
        mcnemarP: exactMcNemar(improved, worsened),
        note: "Descriptive only: arms/controls reuse seeds and decks.",
      },
      clusterAware,
    },
    paired: {
      improved,
      worsened,
      neutral,
    },
    seatDeck: (["p1", "p2"] as const).flatMap((seat) =>
      [HISTORICAL, MEME].map((deck) => {
        const subset = paired.filter(
          (entry) =>
            entry.result.strategicSide === seat &&
            entry.result.strategicDeckId === deck,
        );
        return {
          seat,
          deck,
          wins: subset.filter((entry) => entry.result.winner === "strategic")
            .length,
          losses: subset.filter((entry) => entry.result.winner === "baseline")
            .length,
          draws: subset.filter((entry) => entry.result.winner === "draw")
            .length,
          improved: subset.filter(
            (entry) =>
              entry.result.winner === "strategic" &&
              entry.controlResult === "baseline",
          ).length,
          worsened: subset.filter(
            (entry) =>
              entry.result.winner === "baseline" &&
              entry.controlResult === "strategic",
          ).length,
        };
      }),
    ),
    firstPlayer: firstPlayerVariants.map((firstPlayer) => {
      const subset = paired.filter(
        (entry) => entry.result.firstPlayer === firstPlayer,
      );
      return {
        firstPlayer,
        wins: subset.filter((entry) => entry.result.winner === "strategic")
          .length,
        losses: subset.filter((entry) => entry.result.winner === "baseline")
          .length,
        draws: subset.filter((entry) => entry.result.winner === "draw").length,
        improved: subset.filter(
          (entry) =>
            entry.result.winner === "strategic" &&
            entry.controlResult === "baseline",
        ).length,
        worsened: subset.filter(
          (entry) =>
            entry.result.winner === "baseline" &&
            entry.controlResult === "strategic",
        ).length,
      };
    }),
    latency: {
      playing: latencySummary(playingLatency),
      mulligan: latencySummary(mulliganLatency),
      nodes: {
        average: round(average(nodes)),
        max: Math.max(...nodes),
        budget: DEFAULT_STRATEGIC_BUDGET.maxNodes,
      },
    },
    strategicActionsByRound,
    baselineActionsByRound,
    passWithPlayable: results.reduce(
      (sum, result) => sum + result.passWithPlayable,
      0,
    ),
    passWhileAheadOpponentActive: results.reduce(
      (sum, result) => sum + result.passWhileAheadOpponentActive,
      0,
    ),
  };
}

function buildSeedClusters(
  paired: Array<{
    result: BenchmarkResult;
    controlResult: "strategic" | "baseline" | "draw";
  }>,
): SeedClusterSummary[] {
  const clusters = new Map<string, SeedClusterSummary>();
  for (const entry of paired) {
    const cluster = clusters.get(entry.result.seed) ?? {
      seed: entry.result.seed,
      wins: 0,
      losses: 0,
      draws: 0,
      improved: 0,
      worsened: 0,
      neutral: 0,
    };
    if (entry.result.winner === "strategic") cluster.wins += 1;
    else if (entry.result.winner === "baseline") cluster.losses += 1;
    else cluster.draws += 1;
    if (
      entry.result.winner === "strategic" &&
      entry.controlResult === "baseline"
    ) {
      cluster.improved += 1;
    } else if (
      entry.result.winner === "baseline" &&
      entry.controlResult === "strategic"
    ) {
      cluster.worsened += 1;
    } else {
      cluster.neutral += 1;
    }
    clusters.set(entry.result.seed, cluster);
  }
  return [...clusters.values()].sort((a, b) => compareCodepoints(a.seed, b.seed));
}

function compareCodepoints(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function clusterAwareInference(
  label: string,
  clusters: SeedClusterSummary[],
): PairedAnalysis["statistics"]["clusterAware"] {
  const replicates = 4_000;
  const rng = mulberry32(seedFromString(`${label}|${clusters.map((c) => c.seed).join("|")}`));
  const winRates: number[] = [];
  const netRatios: number[] = [];
  const observedNet = clusters.reduce(
    (sum, cluster) => sum + cluster.improved - cluster.worsened,
    0,
  );

  for (let replicate = 0; replicate < replicates; replicate += 1) {
    let wins = 0;
    let losses = 0;
    let net = 0;
    let discordant = 0;
    for (let draw = 0; draw < clusters.length; draw += 1) {
      const cluster = clusters[Math.floor(rng() * clusters.length)];
      if (!cluster) continue;
      wins += cluster.wins;
      losses += cluster.losses;
      net += cluster.improved - cluster.worsened;
      discordant += cluster.improved + cluster.worsened;
    }
    if (wins + losses > 0) winRates.push(wins / (wins + losses));
    if (discordant > 0) netRatios.push(net / discordant);
  }

  let extreme = 0;
  for (let replicate = 0; replicate < replicates; replicate += 1) {
    let permuted = 0;
    for (const cluster of clusters) {
      const net = cluster.improved - cluster.worsened;
      permuted += (rng() < 0.5 ? -1 : 1) * net;
    }
    if (Math.abs(permuted) >= Math.abs(observedNet)) extreme += 1;
  }

  return {
    method:
      "seed-cluster percentile bootstrap (win rate, paired net ratio) and seed-level sign-flip permutation",
    clusters: clusters.length,
    replicates,
    winRateCI95: [
      round(percentile(winRates, 0.025)),
      round(percentile(winRates, 0.975)),
    ],
    pairedNetRatioCI95: [
      round(percentile(netRatios, 0.025)),
      round(percentile(netRatios, 0.975)),
    ],
    pairedPermutationP: round((extreme + 1) / (replicates + 1)),
    seedsPositive: clusters.filter(
      (cluster) => cluster.improved > cluster.worsened,
    ).length,
    seedsNegative: clusters.filter(
      (cluster) => cluster.worsened > cluster.improved,
    ).length,
  };
}

function seedFromString(value: string): number {
  let hash = 2_166_136_261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16_777_619);
  }
  return hash >>> 0;
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
}

interface PackContentSnapshot {
  dir: string;
  hash: string;
  fileCount: number;
  byteCount: number;
}

function hashPackDirectory(dir: string): PackContentSnapshot {
  const hash = crypto.createHash("sha256");
  let fileCount = 0;
  let byteCount = 0;
  const visit = (relative: string): void => {
    const absolute = path.join(dir, relative);
    for (const entry of readdirSync(absolute).sort()) {
      const childRelative = relative ? `${relative}/${entry}` : entry;
      const childAbsolute = path.join(dir, childRelative);
      const stats = statSync(childAbsolute);
      if (stats.isDirectory()) {
        visit(childRelative);
        continue;
      }
      const bytes = readFileSync(childAbsolute);
      hash.update(childRelative);
      hash.update("\0");
      hash.update(bytes);
      fileCount += 1;
      byteCount += bytes.length;
    }
  };
  visit("");
  return {
    dir,
    hash: hash.digest("hex"),
    fileCount,
    byteCount,
  };
}

function mergeCounts(
  into: Record<string, number>,
  from: Record<string, number>,
): void {
  for (const [key, count] of Object.entries(from)) {
    into[key] = (into[key] ?? 0) + count;
  }
}

function average(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function latencySummary(values: number[]): LatencySummary {
  return {
    count: values.length,
    averageMs: round(average(values)),
    p95Ms: round(percentile(values, 0.95)),
    maxMs: round(values.length > 0 ? Math.max(...values) : 0),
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

function wilsonInterval(wins: number, total: number): [number, number] {
  if (total === 0) return [0, 1];
  const z = 1.96;
  const p = wins / total;
  const denominator = 1 + (z * z) / total;
  const centre = (p + (z * z) / (2 * total)) / denominator;
  const margin =
    (z * Math.sqrt((p * (1 - p)) / total + (z * z) / (4 * total * total))) /
    denominator;
  return [
    Math.round(Math.max(0, centre - margin) * 1000) / 1000,
    Math.round(Math.min(1, centre + margin) * 1000) / 1000,
  ];
}

function exactBinomialTwoSided(wins: number, losses: number): number {
  const n = wins + losses;
  if (n === 0) return 1;
  const tail = binomialTail(n, Math.min(wins, losses));
  return Math.round(Math.min(1, 2 * tail) * 1e6) / 1e6;
}

function exactMcNemar(improved: number, worsened: number): number {
  const n = improved + worsened;
  if (n === 0) return 1;
  const tail = binomialTail(n, Math.min(improved, worsened));
  return Math.round(Math.min(1, 2 * tail) * 1e6) / 1e6;
}

function binomialTail(n: number, k: number): number {
  let sum = 0;
  for (let i = 0; i <= k; i += 1) {
    sum += Math.exp(logChoose(n, i) - n * Math.log(2));
  }
  return sum;
}

function logChoose(n: number, k: number): number {
  let sum = 0;
  for (let i = 1; i <= k; i += 1) {
    sum += Math.log(n - (k - i)) - Math.log(i);
  }
  return sum;
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}

const CALIBRATION_SEEDS = Array.from(
  { length: 16 },
  (_, index) => `strategy-cal-${String(index + 1).padStart(2, "0")}`,
);

// Historical final set, already evaluated once on the base starter pack.
// Do not reuse for tuning. This test is gated so a checkout with transitional
// pack/engine changes cannot silently spend the set again.
const HISTORICAL_FINAL_SEEDS = Array.from(
  { length: 64 },
  (_, index) => `strategy-final-${String(index + 1).padStart(3, "0")}`,
);
const HISTORICAL_FINAL_PACK_HASH =
  "a8977e5051e4733d73aadb7a8ffbbab7c489c3fc327564f769fdd257cfd09bf1";
const RUN_HISTORICAL_FINAL =
  process.env.OPENDECK_RUN_HISTORICAL_FINAL_EVAL === "1";

// Pre-registered for after the approved rebalance. This set has never been
// run. It uses both first-player directions and requires an explicit approved
// pack hash so a transitional checkout cannot spend it accidentally.
const POST_REBALANCE_SEEDS = Array.from(
  { length: 64 },
  (_, index) => `strategy-postrebalance-${String(index + 1).padStart(3, "0")}`,
);
const RUN_POST_REBALANCE_EVAL =
  process.env.OPENDECK_RUN_POST_REBALANCE_EVAL === "1";
const APPROVED_REBALANCE_HASH =
  process.env.OPENDECK_APPROVED_PACK_HASH ?? "";

describe("strategic PvE calibration benchmark", () => {
  it("uses unique controls, paired seat/deck results and first-player swaps", async () => {
    const analysis = await runPairedBenchmark(
      "calibration",
      CALIBRATION_SEEDS,
      ["p1", "p2"],
    );
    console.log("[strategic-calibration]", JSON.stringify(analysis, null, 2));

    expect(analysis.matches).toBe(CALIBRATION_SEEDS.length * 8);
    expect(analysis.uniqueControls).toBe(CALIBRATION_SEEDS.length * 4);
    expect(analysis.paired.improved + analysis.paired.worsened).toBeLessThanOrEqual(
      analysis.matches,
    );
    expect(analysis.fallbackCount).toBe(0);
    expect(analysis.statistics.clusterAware.clusters).toBe(
      CALIBRATION_SEEDS.length,
    );
    expect(analysis.latency.nodes.max).toBeLessThanOrEqual(
      DEFAULT_STRATEGIC_BUDGET.maxNodes,
    );
  }, 120_000);
});

const describeHistoricalFinal = RUN_HISTORICAL_FINAL ? describe : describe.skip;
describeHistoricalFinal("strategic PvE historical final held-out (already run)", () => {
  it("reproduces the recorded base-pack result", async () => {
    expect(PACK_CONTENT_HASH).toBe(HISTORICAL_FINAL_PACK_HASH);
    const analysis = await runPairedBenchmark(
      "historical-final-held-out",
      HISTORICAL_FINAL_SEEDS,
      ["p1"],
    );
    console.log("[strategic-final]", JSON.stringify(analysis, null, 2));

    expect(analysis.matches).toBe(HISTORICAL_FINAL_SEEDS.length * 4);
    expect(analysis.uniqueControls).toBe(HISTORICAL_FINAL_SEEDS.length * 2);
    expect(analysis.fallbackCount).toBe(0);
    expect(analysis.latency.nodes.max).toBeLessThanOrEqual(
      DEFAULT_STRATEGIC_BUDGET.maxNodes,
    );
  }, 180_000);
});

const describePostRebalance = RUN_POST_REBALANCE_EVAL
  ? describe
  : describe.skip;
describePostRebalance("strategic PvE post-rebalance evaluation (pre-registered, not yet run)", () => {
  it("runs once on the approved rebalance pack with both first-player directions", async () => {
    expect(APPROVED_REBALANCE_HASH).not.toBe("");
    expect(PACK_CONTENT_HASH).toBe(APPROVED_REBALANCE_HASH);
    const analysis = await runPairedBenchmark(
      "post-rebalance-held-out",
      POST_REBALANCE_SEEDS,
      ["p1", "p2"],
    );
    console.log("[strategic-postrebalance]", JSON.stringify(analysis, null, 2));

    expect(analysis.matches).toBe(POST_REBALANCE_SEEDS.length * 8);
    expect(analysis.uniqueControls).toBe(POST_REBALANCE_SEEDS.length * 4);
    expect(analysis.fallbackCount).toBe(0);
    expect(analysis.statistics.clusterAware.clusters).toBe(
      POST_REBALANCE_SEEDS.length,
    );
    expect(analysis.latency.nodes.max).toBeLessThanOrEqual(
      DEFAULT_STRATEGIC_BUDGET.maxNodes,
    );
  }, 300_000);
});
