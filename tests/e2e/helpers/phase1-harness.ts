import {
  ENGINE_VERSION,
  EngineError,
  LuaSandbox,
  applyAction,
  createMatch,
  createPrng,
  disposeMatch,
  extractMatchTelemetry,
  getLegalActions,
  getLogs,
  getObservation,
  getSharedLuaWasm,
  hashSeed,
  loadPacksFromDir,
  redactEventForViewer,
  spawnCard,
  validateDeck,
  type ApplyActionResult,
  type CardInstance,
  type CreateMatchOptions,
  type DeckValidationOptions,
  type LeaderInstance,
  type LoadedPack,
  type LuaSandboxOptions,
  type MatchSession,
  type MatchState,
  type PackLoadError,
  type PackRegistry,
  type PlayerSetupInput,
  type SeededPrng,
  type SideState,
  type SpawnCardOptions,
} from "@opendeck/engine";
import type {
  ActionTarget,
  BoardRow,
  LegalAction,
  MatchActionInput,
  MatchEvent,
  MatchObservation,
  MatchTelemetrySummary,
  PlayerSide,
} from "@opendeck/shared";
import { PACKS_DIR } from "./env.js";

export {
  ENGINE_VERSION,
  EngineError,
  LuaSandbox,
  applyAction,
  createMatch,
  createPrng,
  disposeMatch,
  extractMatchTelemetry,
  getLegalActions,
  getLogs,
  getObservation,
  getSharedLuaWasm,
  hashSeed,
  loadPacksFromDir,
  redactEventForViewer,
  spawnCard,
  validateDeck,
  type ApplyActionResult,
  type CardInstance,
  type CreateMatchOptions,
  type DeckValidationOptions,
  type LeaderInstance,
  type LoadedPack,
  type LuaSandboxOptions,
  type MatchSession,
  type MatchState,
  type PackLoadError,
  type PackRegistry,
  type PlayerSetupInput,
  type SeededPrng,
  type SideState,
  type SpawnCardOptions,
};

const trackedMatches = new Set<MatchSession>();

export function trackMatch(session: MatchSession): MatchSession {
  trackedMatches.add(session);
  return session;
}

export function disposeTrackedMatches(): void {
  for (const session of trackedMatches) {
    if (!session.disposed) {
      disposeMatch(session);
    }
  }
  trackedMatches.clear();
}

export async function loadStarterRegistry(strict = true): Promise<PackRegistry> {
  return loadPacksFromDir(PACKS_DIR, { strict });
}

export function getPresetDeckInput(
  registry: PackRegistry,
  deckId: string,
  displayName?: string,
): PlayerSetupInput {
  const deck = registry.decks.get(deckId);
  if (!deck) {
    const available = Array.from(registry.decks.keys()).join(", ");
    throw new Error(
      `Preset deck "${deckId}" not found in registry. Available: [${available}]`,
    );
  }
  return {
    deckId: deck.id,
    displayName: displayName ?? deck.name,
    leaderCardId: deck.leaderCardId,
    cardIds: [...deck.cardIds],
  };
}

export async function createTestMatch(
  options: CreateMatchOptions,
): Promise<MatchSession> {
  const session = await createMatch(options);
  return trackMatch(session);
}

export interface CreatePresetMatchOptions
  extends Partial<Omit<CreateMatchOptions, "registry">> {
  registry?: PackRegistry;
  p1DeckId?: string;
  p2DeckId?: string;
}

export async function createPresetMatch(
  options: CreatePresetMatchOptions = {},
): Promise<MatchSession> {
  const registry = options.registry ?? (await loadStarterRegistry(true));
  const p1DeckId = options.p1DeckId ?? "starter-chaos:deck-historical";
  const p2DeckId = options.p2DeckId ?? "starter-chaos:deck-meme-wizards";

  return createTestMatch({
    matchId: options.matchId,
    mode: options.mode ?? "pvp",
    seed: options.seed ?? "e2e-seed-1",
    firstPlayer: options.firstPlayer ?? "p1",
    skipMulligan: options.skipMulligan ?? false,
    registry,
    p1: options.p1 ?? getPresetDeckInput(registry, p1DeckId, "Player 1"),
    p2: options.p2 ?? getPresetDeckInput(registry, p2DeckId, "Player 2"),
  });
}

export function autoFinishMulligan(session: MatchSession): MatchEvent[] {
  const collected: MatchEvent[] = [];
  if (session.phase !== "mulligan") {
    return collected;
  }
  for (const side of ["p1", "p2"] as const) {
    if (session.phase !== "mulligan") break;
    const obs = getObservation(session, side);
    if (!obs[side].mulliganFinished) {
      const res = applyAction(session, side, { type: "finish_mulligan" });
      collected.push(...res.events);
    }
  }
  return collected;
}

export function legalActionToInput(
  legal: LegalAction,
  opts?: { row?: BoardRow; position?: number; targetIndex?: number },
): MatchActionInput {
  const targetIndex = opts?.targetIndex ?? 0;
  switch (legal.type) {
    case "mulligan":
      return { type: "mulligan", cardInstanceId: legal.cardInstanceId };
    case "finish_mulligan":
      return { type: "finish_mulligan" };
    case "play_card": {
      const target =
        legal.requiresTarget && legal.validTargets && legal.validTargets.length > 0
          ? legal.validTargets[targetIndex] ?? legal.validTargets[0]
          : undefined;
      return {
        type: "play_card",
        cardInstanceId: legal.cardInstanceId,
        row: opts?.row ?? legal.validRows[0],
        position: opts?.position,
        target,
      };
    }
    case "use_order": {
      const target =
        legal.requiresTarget && legal.validTargets && legal.validTargets.length > 0
          ? legal.validTargets[targetIndex] ?? legal.validTargets[0]
          : undefined;
      return {
        type: "use_order",
        sourceInstanceId: legal.sourceInstanceId,
        target,
      };
    }
    case "use_leader": {
      const target =
        legal.requiresTarget && legal.validTargets && legal.validTargets.length > 0
          ? legal.validTargets[targetIndex] ?? legal.validTargets[0]
          : undefined;
      return {
        type: "use_leader",
        target,
      };
    }
    case "pass":
      return { type: "pass" };
    case "end_turn":
      return { type: "end_turn" };
  }
}

export function playCardFromHand(
  session: MatchSession,
  side: PlayerSide,
  cardId: string,
  opts?: {
    row?: BoardRow;
    position?: number;
    target?: ActionTarget;
    targetIndex?: number;
    spawnIfMissing?: boolean;
  },
): ApplyActionResult {
  let obs = getObservation(session, side);
  let handCard = obs[side].hand?.find((c) => c.cardId === cardId);

  if (!handCard && opts?.spawnIfMissing) {
    spawnCard(session, { side, cardId, zone: "hand" });
    obs = getObservation(session, side);
    handCard = obs[side].hand?.find((c) => c.cardId === cardId);
  }

  if (!handCard) {
    throw new Error(`Card "${cardId}" is not in ${side}'s hand`);
  }

  const legal = obs.legalActions.find(
    (a): a is Extract<LegalAction, { type: "play_card" }> =>
      a.type === "play_card" && a.cardInstanceId === handCard.instanceId,
  );

  if (!legal) {
    throw new Error(
      `No legal play_card action for "${cardId}" (${handCard.instanceId}) on side ${side}`,
    );
  }

  const resolvedRow = opts?.row ?? legal.validRows[0];
  const resolvedTarget =
    opts?.target ??
    (legal.requiresTarget && legal.validTargets && legal.validTargets.length > 0
      ? legal.validTargets[opts?.targetIndex ?? 0] ?? legal.validTargets[0]
      : undefined);

  return applyAction(session, side, {
    type: "play_card",
    cardInstanceId: handCard.instanceId,
    row: resolvedRow,
    position: opts?.position,
    target: resolvedTarget,
  });
}

function defaultPolicy(obs: MatchObservation, side: PlayerSide): MatchActionInput {
  if (obs.phase === "mulligan") {
    return { type: "finish_mulligan" };
  }
  const actions = obs.legalActions;
  if (actions.length === 0) {
    throw new Error(`No legalActions available for side ${side} in phase ${obs.phase}`);
  }

  const playCard = actions.find((a) => a.type === "play_card");
  if (playCard) {
    return legalActionToInput(playCard);
  }

  if (!obs.turnActionTaken) {
    const useOrder = actions.find((a) => a.type === "use_order");
    if (useOrder) return legalActionToInput(useOrder);
    const useLeader = actions.find((a) => a.type === "use_leader");
    if (useLeader) return legalActionToInput(useLeader);
  }

  const endTurn = actions.find((a) => a.type === "end_turn");
  if (endTurn) return { type: "end_turn" };

  const pass = actions.find((a) => a.type === "pass");
  if (pass) return { type: "pass" };

  return legalActionToInput(actions[0]!);
}

export function playDeterministicMatch(
  session: MatchSession,
  opts?: {
    maxSteps?: number;
    policy?: (obs: MatchObservation, side: PlayerSide) => MatchActionInput;
  },
): {
  events: MatchEvent[];
  steps: number;
  telemetry: MatchTelemetrySummary;
  finalObservation: MatchObservation;
} {
  const maxSteps = opts?.maxSteps ?? 500;
  const policy = opts?.policy ?? defaultPolicy;
  const events: MatchEvent[] = [];
  let steps = 0;

  while (session.phase !== "finished") {
    if (steps >= maxSteps) {
      throw new Error(
        `playDeterministicMatch exceeded maxSteps=${maxSteps} (phase=${session.phase}, round=${session.round}, turn=${session.turn})`,
      );
    }

    if (session.phase === "mulligan") {
      const p1Obs = getObservation(session, "p1");
      const actingSide: PlayerSide = !p1Obs.p1.mulliganFinished ? "p1" : "p2";
      const obs = actingSide === "p1" ? p1Obs : getObservation(session, "p2");
      const action = policy(obs, actingSide);
      const res = applyAction(session, actingSide, action);
      events.push(...res.events);
      steps += 1;
      continue;
    }

    const active = session.activeSide;
    if (!active) {
      throw new Error(
        `Match activeSide is null while phase=${session.phase} at step ${steps}`,
      );
    }
    const obs = getObservation(session, active);
    const action = policy(obs, active);
    const res = applyAction(session, active, action);
    events.push(...res.events);
    steps += 1;
  }

  return {
    events,
    steps,
    telemetry: extractMatchTelemetry(session),
    finalObservation: getObservation(session, "spectator"),
  };
}
