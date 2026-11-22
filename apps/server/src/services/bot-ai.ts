import type {
  ActionTarget,
  BotDifficulty,
  LegalAction,
  MatchActionInput,
  MatchObservation,
  PlayerSide,
  TargetSpec,
} from "@opendeck/shared";
import {
  chooseStrategicAction,
  type StrategicDecision,
  type StrategicSearchBudget,
} from "./bot-strategy.js";

function toActionTarget(spec: TargetSpec | undefined): ActionTarget | undefined {
  if (!spec) return undefined;
  if (spec.kind === "unit") {
    return {
      kind: "unit",
      instanceId: spec.instanceId,
      side: spec.side,
      row: spec.row,
      cardName: spec.cardName,
    };
  }
  return {
    kind: "row",
    side: spec.side,
    row: spec.row,
  };
}

export interface BotActionDecision {
  action: MatchActionInput | null;
  decision: StrategicDecision | null;
  fallback: boolean;
}

export function chooseBotActionDetailed(
  observation: MatchObservation,
  botSide: PlayerSide,
  difficulty: BotDifficulty = "heuristic",
  budget?: StrategicSearchBudget,
): BotActionDecision {
  if (difficulty === "strategic") {
    const decision = chooseBotDecision(observation, botSide, difficulty, budget);
    if (decision) {
      return { action: decision.action, decision, fallback: false };
    }
    return {
      action: chooseBaselineAction(observation, botSide, "heuristic"),
      decision: null,
      fallback: true,
    };
  }
  return {
    action: chooseBaselineAction(observation, botSide, difficulty),
    decision: null,
    fallback: false,
  };
}

export function chooseBotAction(
  observation: MatchObservation,
  botSide: PlayerSide,
  difficulty: BotDifficulty = "heuristic",
): MatchActionInput | null {
  return chooseBotActionDetailed(observation, botSide, difficulty).action;
}

/**
 * Existing policies, retained as baselines and as a fallback path. They are
 * intentionally simple and remain selectable from the sandbox/room APIs.
 */
export function chooseBaselineAction(
  observation: MatchObservation,
  botSide: PlayerSide,
  difficulty: "heuristic" | "random" = "heuristic",
): MatchActionInput | null {
  if (observation.phase === "finished") return null;
  const legal = observation.legalActions;
  if (legal.length === 0) return null;

  if (observation.phase === "mulligan") {
    if (observation[botSide].mulliganFinished) return null;
    // Heuristic: finish mulligan cleanly (or swap 1 high/low card if desired)
    const finish = legal.find((a) => a.type === "finish_mulligan");
    return finish ? { type: "finish_mulligan" } : null;
  }

  if (observation.activeSide !== botSide) return null;

  if (difficulty === "random") {
    const chosen = legal[Math.floor(Math.random() * legal.length)] ?? legal[0];
    if (!chosen) return null;
    return legalActionToInput(chosen);
  }

  // Heuristic strategy:
  // 1. If card already played this turn, use available orders/leader or end_turn.
  const endTurn = legal.find((a) => a.type === "end_turn");
  if (endTurn) {
    const order = legal.find((a) => a.type === "use_order");
    if (order) return legalActionToInput(order);
    return { type: "end_turn" };
  }

  // 2. If opponent already passed and bot is strictly ahead on power, pass to save cards!
  const oppSide: PlayerSide = botSide === "p1" ? "p2" : "p1";
  const myState = observation[botSide];
  const oppState = observation[oppSide];
  const passAction = legal.find((a) => a.type === "pass");
  if (
    passAction &&
    oppState.passed &&
    myState.totalPower > oppState.totalPower
  ) {
    return { type: "pass" };
  }

  // 3. Play a card (prefer units/artifacts, then specials with valid targets)
  const playActions = legal.filter(
    (a): a is Extract<LegalAction, { type: "play_card" }> =>
      a.type === "play_card",
  );
  if (playActions.length > 0) {
    const handById = new Map(
      (myState.hand ?? []).map((c) => [c.instanceId, c]),
    );
    const sorted = [...playActions].sort((a, b) => {
      const ca = handById.get(a.cardInstanceId);
      const cb = handById.get(b.cardInstanceId);
      const pa = (ca?.basePower ?? 0) + (ca?.provision ?? 0);
      const pb = (cb?.basePower ?? 0) + (cb?.provision ?? 0);
      return pb - pa;
    });
    const best = sorted[0];
    if (best) {
      return legalActionToInput(best);
    }
  }

  // 4. Use leader or order if no card play was chosen
  const leader = legal.find((a) => a.type === "use_leader");
  if (leader) return legalActionToInput(leader);
  const order = legal.find((a) => a.type === "use_order");
  if (order) return legalActionToInput(order);

  // 5. Fallback pass
  if (passAction) return { type: "pass" };
  const first = legal[0];
  return first ? legalActionToInput(first) : null;
}

export function chooseBotDecision(
  observation: MatchObservation,
  botSide: PlayerSide,
  difficulty: BotDifficulty = "heuristic",
  budget?: StrategicSearchBudget,
): StrategicDecision | null {
  if (difficulty !== "strategic") return null;
  const prior =
    observation.phase === "playing"
      ? chooseBaselineAction(observation, botSide, "heuristic")
      : undefined;
  return chooseStrategicAction(
    observation,
    botSide,
    budget,
    prior ?? undefined,
  );
}

function legalActionToInput(action: LegalAction): MatchActionInput {
  switch (action.type) {
    case "mulligan":
      return { type: "mulligan", cardInstanceId: action.cardInstanceId };
    case "finish_mulligan":
      return { type: "finish_mulligan" };
    case "play_card":
      return {
        type: "play_card",
        cardInstanceId: action.cardInstanceId,
        row: action.validRows[0],
        target: action.requiresTarget
          ? toActionTarget(action.validTargets?.[0])
          : undefined,
      };
    case "use_order":
      return {
        type: "use_order",
        sourceInstanceId: action.sourceInstanceId,
        target: action.requiresTarget
          ? toActionTarget(action.validTargets?.[0])
          : undefined,
      };
    case "use_leader":
      return {
        type: "use_leader",
        target: action.requiresTarget
          ? toActionTarget(action.validTargets?.[0])
          : undefined,
      };
    case "pass":
      return { type: "pass" };
    case "end_turn":
      return { type: "end_turn" };
  }
}
