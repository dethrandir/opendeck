import type {
  ActionTarget,
  BoardRow,
  LegalAction,
  MatchActionInput,
  MatchObservation,
  ObservedHandCard,
  PlayerSide,
  TargetingType,
  TargetSpec,
} from "@opendeck/shared";

/**
 * Deterministic, public-information search budget.
 *
 * The search never receives a MatchSession or the opponent's hand: it only
 * sees the same MatchObservation a player/bot receives. `maxDepth` and
 * `maxNodes` are fixed decision budgets, not wall-clock limits, so the same
 * observation and budget always produce the same action.
 */
export interface StrategicSearchBudget {
  maxDepth: number;
  maxNodes: number;
  maxCandidates: number;
}

export const DEFAULT_STRATEGIC_BUDGET: Readonly<StrategicSearchBudget> =
  Object.freeze({
    maxDepth: 2,
    maxNodes: 160,
    maxCandidates: 32,
  });

export interface StrategicDecision {
  action: MatchActionInput;
  score: number;
  searchedNodes: number;
  budget: StrategicSearchBudget;
  strategy: "strategic";
}

interface Candidate {
  action: MatchActionInput;
  key: string;
  staticScore: number;
  type: LegalAction["type"];
}

interface SimUnit {
  instanceId: string;
  owner: PlayerSide;
  row: BoardRow;
  type: "unit" | "artifact";
  power: number;
  tags: string[];
  targeting?: TargetingType;
}

interface SimRows {
  melee: SimUnit[];
  ranged: SimUnit[];
}

interface SimSide {
  side: PlayerSide;
  crowns: number;
  passed: boolean;
  rows: SimRows;
  bonusPower: number;
  leaderCharges: number;
  handCount: number;
  handValue: number;
  deckCount: number;
}

interface SimPosition {
  round: number;
  me: SimSide;
  opp: SimSide;
  orderSpend: number;
  leaderSpend: number;
  cardPlayedThisTurn: boolean;
  turnActionTaken: boolean;
}

interface SearchContext {
  observation: MatchObservation;
  botSide: PlayerSide;
  oppSide: PlayerSide;
  ownHand: Map<string, ObservedHandCard>;
  orderTargeting: Map<string, TargetingType>;
  leaderTargeting: TargetingType;
  budget: StrategicSearchBudget;
  nodes: number;
}

type AllowedActionType = LegalAction["type"];

const TARGET_SAMPLE = 4;
const PRIOR_SWITCH_MARGIN = 15;

export function chooseStrategicAction(
  observation: MatchObservation,
  botSide: PlayerSide,
  budget: StrategicSearchBudget = DEFAULT_STRATEGIC_BUDGET,
  priorAction?: MatchActionInput,
): StrategicDecision | null {
  if (observation.phase === "finished") return null;
  const legal = observation.legalActions;
  if (legal.length === 0) return null;

  if (observation.phase === "mulligan") {
    const action = chooseStrategicMulligan(observation, botSide);
    return action
      ? {
          action,
          score: 0,
          searchedNodes: 1,
          budget: { ...budget },
          strategy: "strategic",
        }
      : null;
  }

  if (observation.activeSide !== botSide) return null;

  const oppSide: PlayerSide = botSide === "p1" ? "p2" : "p1";
  const ownHand = new Map(
    (observation[botSide].hand ?? []).map((card) => [card.instanceId, card]),
  );
  const ctx: SearchContext = {
    observation,
    botSide,
    oppSide,
    ownHand,
    orderTargeting: orderTargetingLookup(observation, botSide),
    leaderTargeting: observation[botSide].leader.ability.targeting,
    budget: sanitizeBudget(budget),
    nodes: 0,
  };

  const concession = firstRoundConcession(observation, botSide);
  if (concession) return concession;

  const position = buildPosition(observation, botSide, oppSide, ownHand);
  const candidates = buildCandidates(
    observation,
    botSide,
    ownHand,
    ctx.budget,
    undefined,
    position,
    priorAction,
  );
  if (candidates.length === 0) return null;

  // The heuristic is the recommended/default policy. The strategic search is
  // experimental, so it must beat the heuristic line by a clear margin before
  // replacing it. The prior is injected into the candidate set (not just
  // sampled) and is never pruned by the candidate or node budget.
  const priorKey = priorAction ? actionKey(priorAction) : null;
  let best: { action: MatchActionInput; key: string; score: number } | null =
    null;
  let priorScore: number | null = null;
  for (const candidate of candidates) {
    if (ctx.nodes >= ctx.budget.maxNodes) break;
    const next = simulateAction(position, candidate, ctx);
    ctx.nodes += 1;
    const score = searchFrom(
      next,
      ctx,
      ctx.budget.maxDepth - 1,
      followupTypes(candidate.type),
    );
    if (priorKey && candidate.key === priorKey) priorScore = score;
    if (!best || score > best.score) {
      best = { action: candidate.action, key: candidate.key, score };
    }
  }

  if (!best) return null;
  if (
    priorAction &&
    priorKey &&
    priorScore !== null &&
    best.key !== priorKey &&
    best.score - priorScore < PRIOR_SWITCH_MARGIN
  ) {
    return {
      action: priorAction,
      score: round(priorScore),
      searchedNodes: ctx.nodes,
      budget: { ...ctx.budget },
      strategy: "strategic",
    };
  }
  return {
    action: best.action,
    score: round(best.score),
    searchedNodes: ctx.nodes,
    budget: { ...ctx.budget },
    strategy: "strategic",
  };
}

/**
 * Mulligans only a clear low-value outlier. The replacement and future deck
 * order remain unknown, so this uses the bot's own public hand only.
 */
export function chooseStrategicMulligan(
  observation: MatchObservation,
  botSide: PlayerSide,
): MatchActionInput | null {
  const legal = observation.legalActions;
  const finish = legal.find(
    (action): action is Extract<LegalAction, { type: "finish_mulligan" }> =>
      action.type === "finish_mulligan",
  );
  if (!finish) return null;

  const side = observation[botSide];
  const hand = side.hand ?? [];
  if (side.mulligansRemaining <= 0 || hand.length < 4) {
    return { type: "finish_mulligan" };
  }

  const values = hand.map((card) => ({
    card,
    value: estimateHandCardValue(card),
  }));
  const average =
    values.reduce((sum, entry) => sum + entry.value, 0) / values.length;
  const worst = values.reduce((lowest, entry) =>
    entry.value < lowest.value ? entry : lowest,
  );
  const mulligan = legal.find(
    (action): action is Extract<LegalAction, { type: "mulligan" }> =>
      action.type === "mulligan" &&
      action.cardInstanceId === worst.card.instanceId,
  );

  // Swap the clear outlier only. A neutral/equal hand keeps the opening hand
  // instead of churning cards with no public information gain.
  if (mulligan && worst.value < 3 && worst.value < average - 2.5) {
    return { type: "mulligan", cardInstanceId: mulligan.cardInstanceId };
  }
  return { type: "finish_mulligan" };
}

function firstRoundConcession(
  observation: MatchObservation,
  botSide: PlayerSide,
): StrategicDecision | null {
  const pass = observation.legalActions.find(
    (action): action is Extract<LegalAction, { type: "pass" }> =>
      action.type === "pass",
  );
  if (!pass) return null;
  const oppSide = botSide === "p1" ? "p2" : "p1";
  const myPower = observation[botSide].totalPower;
  const oppPower = observation[oppSide].totalPower;
  if (
    observation.round === 1 &&
    observation[botSide].crowns === 0 &&
    observation[oppSide].crowns === 0 &&
    !observation[oppSide].passed &&
    oppPower - myPower >= 12
  ) {
    return {
      action: { type: "pass" },
      score: 0,
      searchedNodes: 1,
      budget: { ...DEFAULT_STRATEGIC_BUDGET },
      strategy: "strategic",
    };
  }
  return null;
}

function sanitizeBudget(budget: StrategicSearchBudget): StrategicSearchBudget {
  return {
    maxDepth: Math.max(1, Math.min(4, Math.floor(budget.maxDepth))),
    maxNodes: Math.max(1, Math.min(2_000, Math.floor(budget.maxNodes))),
    maxCandidates: Math.max(1, Math.min(128, Math.floor(budget.maxCandidates))),
  };
}

function searchFrom(
  position: SimPosition,
  ctx: SearchContext,
  depthLeft: number,
  allowed: AllowedActionType[],
): number {
  if (depthLeft <= 0 || allowed.length === 0) {
    return evaluatePosition(position);
  }
  if (ctx.nodes >= ctx.budget.maxNodes) {
    return evaluatePosition(position);
  }

  const candidates = buildCandidates(
    ctx.observation,
    ctx.botSide,
    ctx.ownHand,
    ctx.budget,
    allowed,
    position,
  );
  let best = evaluatePosition(position);
  for (const candidate of candidates) {
    if (ctx.nodes >= ctx.budget.maxNodes) break;
    const next = simulateAction(position, candidate, ctx);
    ctx.nodes += 1;
    const score = searchFrom(
      next,
      ctx,
      depthLeft - 1,
      followupTypes(candidate.type),
    );
    if (score > best) best = score;
  }
  return best;
}

function followupTypes(type: LegalAction["type"]): AllowedActionType[] {
  switch (type) {
    case "play_card":
      return ["use_order", "use_leader", "end_turn"];
    case "use_order":
      return ["use_leader", "play_card", "end_turn"];
    case "use_leader":
      return ["use_order", "play_card", "end_turn"];
    default:
      return [];
  }
}

function buildCandidates(
  observation: MatchObservation,
  botSide: PlayerSide,
  ownHand: Map<string, ObservedHandCard>,
  budget: StrategicSearchBudget,
  allowed?: AllowedActionType[],
  position?: SimPosition,
  priorAction?: MatchActionInput,
): Candidate[] {
  const allow = (type: LegalAction["type"]): boolean =>
    !allowed || allowed.includes(type);
  const unitPower = unitPowerLookup(observation, botSide);
  const candidates: Candidate[] = [];
  const seen = new Set<string>();

  const push = (candidate: Candidate): void => {
    if (seen.has(candidate.key)) return;
    if (position && !candidateApplies(candidate, position, ownHand)) return;
    seen.add(candidate.key);
    candidates.push(candidate);
  };

  for (const action of observation.legalActions) {
    if (!allow(action.type)) continue;
    switch (action.type) {
      case "play_card": {
        const handCard = ownHand.get(action.cardInstanceId);
        const rows: Array<BoardRow | undefined> =
          action.validRows.length > 0 ? [...action.validRows] : [undefined];
        const targets: Array<TargetSpec | undefined> = action.requiresTarget
          ? topTargets(action.validTargets ?? [], botSide, unitPower)
          : [undefined];
        for (const row of rows) {
          for (const target of targets) {
            const input: MatchActionInput = {
              type: "play_card",
              cardInstanceId: action.cardInstanceId,
              ...(row ? { row } : {}),
              ...(target ? { target: toActionTarget(target) } : {}),
            };
            push({
              action: input,
              key: actionKey(input),
              type: "play_card",
              staticScore: staticPlayScore(handCard, target),
            });
          }
        }
        break;
      }
      case "use_order": {
        const targets: Array<TargetSpec | undefined> = action.requiresTarget
          ? topTargets(action.validTargets ?? [], botSide, unitPower)
          : [undefined];
        for (const target of targets) {
          const input: MatchActionInput = {
            type: "use_order",
            sourceInstanceId: action.sourceInstanceId,
            ...(target
              ? { target: toActionTarget(target) }
              : {}),
          };
          push({
            action: input,
            key: actionKey(input),
            type: "use_order",
            staticScore: 2.2 + targetStaticScore(target, unitPower),
          });
        }
        break;
      }
      case "use_leader": {
        const targets: Array<TargetSpec | undefined> = action.requiresTarget
          ? topTargets(action.validTargets ?? [], botSide, unitPower)
          : [undefined];
        for (const target of targets) {
          const input: MatchActionInput = {
            type: "use_leader",
            ...(target ? { target: toActionTarget(target) } : {}),
          };
          push({
            action: input,
            key: actionKey(input),
            type: "use_leader",
            staticScore: 2.8 + targetStaticScore(target, unitPower),
          });
        }
        break;
      }
      case "mulligan": {
        const input: MatchActionInput = {
          type: "mulligan",
          cardInstanceId: action.cardInstanceId,
        };
        push({
          action: input,
          key: actionKey(input),
          type: "mulligan",
          staticScore: 0,
        });
        break;
      }
      case "finish_mulligan":
      case "pass":
      case "end_turn": {
        const input: MatchActionInput = { type: action.type };
        push({
          action: input,
          key: actionKey(input),
          type: action.type,
          staticScore:
            action.type === "pass"
              ? observation[botSide === "p1" ? "p2" : "p1"].passed &&
                observation[botSide].totalPower >
                  observation[botSide === "p1" ? "p2" : "p1"].totalPower
                ? 12
                : 0.4
              : 0.2,
        });
        break;
      }
    }
  }

  // End-turn is legal after a card was played even though the root legal list
  // did not contain it. Add it from the simulated post-action state.
  if (position && allow("end_turn")) {
    const hasPlayCard = candidates.some(
      (candidate) => candidate.type === "play_card",
    );
    if (
      position.cardPlayedThisTurn ||
      (position.turnActionTaken && !hasPlayCard)
    ) {
      const input: MatchActionInput = { type: "end_turn" };
      push({
        action: input,
        key: actionKey(input),
        type: "end_turn",
        staticScore: 0.2,
      });
    }
  }

  // The heuristic prior must survive candidate and target pruning. Inject it
  // explicitly and keep it mandatory under the budget.
  const priorKey = priorAction ? actionKey(priorAction) : null;
  let priorCandidate =
    priorKey === null
      ? undefined
      : candidates.find((candidate) => candidate.key === priorKey);
  if (priorAction && !priorCandidate && priorKey) {
    priorCandidate = {
      action: priorAction,
      key: priorKey,
      type: priorAction.type,
      staticScore: 0,
    };
    candidates.push(priorCandidate);
  }

  // Keep pass/end-turn and the prior even when the candidate budget is tight.
  // The remaining slots are deterministic: highest static estimate, then a
  // codepoint-stable action key.
  const mandatory = candidates.filter(
    (candidate) =>
      candidate === priorCandidate ||
      candidate.type === "pass" ||
      candidate.type === "end_turn" ||
      candidate.type === "finish_mulligan",
  );
  const optional = candidates
    .filter((candidate) => !mandatory.includes(candidate))
    .sort(
      (a, b) =>
        b.staticScore - a.staticScore || compareCodepoints(a.key, b.key),
    );
  const limited = [
    ...(priorCandidate ? [priorCandidate] : []),
    ...mandatory.filter((candidate) => candidate !== priorCandidate),
  ];
  for (const candidate of optional) {
    if (limited.length >= budget.maxCandidates) break;
    limited.push(candidate);
  }
  return limited;
}

function candidateApplies(
  candidate: Candidate,
  position: SimPosition,
  ownHand: Map<string, ObservedHandCard>,
): boolean {
  const action = candidate.action;
  switch (action.type) {
    case "play_card": {
      if (!ownHand.has(action.cardInstanceId)) return false;
      return targetStillExists(action.target, position);
    }
    case "use_order": {
      const sourceExists =
        position.me.rows.melee.some(
          (unit) => unit.instanceId === action.sourceInstanceId,
        ) ||
        position.me.rows.ranged.some(
          (unit) => unit.instanceId === action.sourceInstanceId,
        );
      if (!sourceExists) return false;
      return targetStillExists(action.target, position);
    }
    case "use_leader":
      if (position.me.leaderCharges <= 0) return false;
      return targetStillExists(action.target, position);
    default:
      return true;
  }
}

function targetStillExists(
  target: ActionTarget | undefined,
  position: SimPosition,
): boolean {
  if (!target || target.kind === "row") return true;
  for (const side of [position.me, position.opp]) {
    for (const row of ["melee", "ranged"] as const) {
      if (
        side.rows[row].some((unit) => unit.instanceId === target.instanceId)
      ) {
        return true;
      }
    }
  }
  return false;
}

function compareCodepoints(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function topTargets(
  targets: TargetSpec[],
  botSide: PlayerSide,
  unitPower: Map<string, number>,
): TargetSpec[] {
  if (targets.length === 0) return [];
  const scored = targets.map((target, index) => ({
    target,
    index,
    score: targetStaticScore(target, unitPower, botSide),
  }));
  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  return scored.slice(0, TARGET_SAMPLE).map((entry) => entry.target);
}

function targetStaticScore(
  target: TargetSpec | undefined,
  unitPower: Map<string, number>,
  botSide?: PlayerSide,
): number {
  if (!target) return 0;
  if (target.kind === "unit") {
    const power = unitPower.get(target.instanceId) ?? 1;
    const friendly = botSide !== undefined && target.side === botSide;
    return power + (friendly ? 0.8 : 0.4);
  }
  const sideBias =
    botSide === undefined || target.side === botSide ? 0.2 : 0.6;
  return sideBias;
}

function staticPlayScore(
  card: ObservedHandCard | undefined,
  target: TargetSpec | undefined,
): number {
  if (!card) return 1;
  const power = card.type === "unit" ? (card.basePower ?? 0) : 2;
  const spy = card.keywords.includes("spy") ? -4 : 0;
  return power + card.provision * 0.12 + (target ? 1 : 0) + spy;
}

function actionKey(action: MatchActionInput): string {
  switch (action.type) {
    case "mulligan":
      return `mulligan:${action.cardInstanceId}`;
    case "play_card":
      return `play:${action.cardInstanceId}:${action.row ?? ""}:${targetKey(action.target)}`;
    case "use_order":
      return `order:${action.sourceInstanceId}:${targetKey(action.target)}`;
    case "use_leader":
      return `leader:${targetKey(action.target)}`;
    default:
      return action.type;
  }
}

function targetKey(target: ActionTarget | undefined): string {
  if (!target) return "";
  if (target.kind === "unit") return `u:${target.instanceId}`;
  return `r:${target.side}:${target.row}`;
}

function toActionTarget(spec: TargetSpec): ActionTarget {
  if (spec.kind === "unit") {
    return {
      kind: "unit",
      instanceId: spec.instanceId,
      side: spec.side,
      row: spec.row,
      cardName: spec.cardName,
    };
  }
  return { kind: "row", side: spec.side, row: spec.row };
}

function unitPowerLookup(
  observation: MatchObservation,
  botSide: PlayerSide,
): Map<string, number> {
  const lookup = new Map<string, number>();
  const sides: PlayerSide[] = [botSide, botSide === "p1" ? "p2" : "p1"];
  for (const side of sides) {
    for (const row of ["melee", "ranged"] as const) {
      for (const card of observation[side].rows[row]) {
        lookup.set(card.instanceId, card.effectivePower);
      }
    }
  }
  return lookup;
}

function buildPosition(
  observation: MatchObservation,
  botSide: PlayerSide,
  oppSide: PlayerSide,
  ownHand: Map<string, ObservedHandCard>,
): SimPosition {
  return {
    round: observation.round,
    me: buildSimSide(observation, botSide, ownHand),
    opp: buildSimSide(observation, oppSide, undefined),
    orderSpend: 0,
    leaderSpend: 0,
    cardPlayedThisTurn: false,
    turnActionTaken: false,
  };
}

function buildSimSide(
  observation: MatchObservation,
  side: PlayerSide,
  ownHand: Map<string, ObservedHandCard> | undefined,
): SimSide {
  const observed = observation[side];
  const rows: SimRows = { melee: [], ranged: [] };
  for (const row of ["melee", "ranged"] as const) {
    rows[row] = observed.rows[row].map((card) => ({
      instanceId: card.instanceId,
      owner: side,
      row,
      type: card.type,
      power: card.effectivePower,
      tags: [...card.tags],
      targeting: card.ability?.targeting,
    }));
  }
  const hand = ownHand ? Array.from(ownHand.values()) : [];
  return {
    side,
    crowns: observed.crowns,
    passed: observed.passed,
    rows,
    bonusPower: 0,
    leaderCharges: observed.leader.charges,
    handCount: observed.handCount,
    handValue: hand.reduce(
      (sum, card) => sum + estimateHandCardValue(card),
      0,
    ),
    deckCount: observed.deckCount,
  };
}

function estimateHandCardValue(card: ObservedHandCard): number {
  let value =
    (card.type === "unit" ? (card.basePower ?? 0) : 2) +
    card.provision * 0.18;
  if ((card.ability?.targeting ?? "none") !== "none") value += 1.1;
  if (card.ability?.trigger === "deploy") value += 0.7;
  if (card.ability?.trigger === "order") value += 0.6;
  if (card.keywords.includes("resilience")) value += 1.2;
  if (card.keywords.includes("spy")) value -= 2.2;
  return Math.max(0, value);
}

function clonePosition(position: SimPosition): SimPosition {
  return {
    round: position.round,
    me: cloneSimSide(position.me),
    opp: cloneSimSide(position.opp),
    orderSpend: position.orderSpend,
    leaderSpend: position.leaderSpend,
    cardPlayedThisTurn: position.cardPlayedThisTurn,
    turnActionTaken: position.turnActionTaken,
  };
}

function cloneSimSide(side: SimSide): SimSide {
  return {
    ...side,
    rows: {
      melee: side.rows.melee.map((unit) => ({ ...unit })),
      ranged: side.rows.ranged.map((unit) => ({ ...unit })),
    },
  };
}

function simulateAction(
  position: SimPosition,
  candidate: Candidate,
  ctx: SearchContext,
): SimPosition {
  const next = clonePosition(position);
  const action = candidate.action;
  switch (action.type) {
    case "play_card": {
      const card = ctx.ownHand.get(action.cardInstanceId);
      if (!card) return next;
      next.me.handCount = Math.max(0, next.me.handCount - 1);
      next.me.handValue = Math.max(
        0,
        next.me.handValue - estimateHandCardValue(card),
      );

      next.cardPlayedThisTurn = true;
      next.turnActionTaken = true;

      if (card.type === "special") {
        const specialTargeting = card.ability?.targeting ?? "none";
        if (action.target && specialTargeting !== "none") {
          applyTargetEffect(
            next,
            ctx.botSide,
            action.target,
            abilityEffectMagnitude(
              specialTargeting,
              "special",
              action.target,
              ctx.botSide,
            ),
          );
        }
        break;
      }

      const deploySide: PlayerSide = card.keywords.includes("spy")
        ? ctx.oppSide
        : ctx.botSide;
      const row = action.row ?? (card.row === "ranged" ? "ranged" : "melee");
      const targetSide = deploySide === ctx.botSide ? next.me : next.opp;
      targetSide.rows[row].push({
        instanceId: card.instanceId,
        owner: deploySide,
        row,
        type: card.type === "artifact" ? "artifact" : "unit",
        power: card.type === "unit" ? (card.basePower ?? 0) : 0,
        tags: [...card.tags],
      });
      if (action.target && card.ability?.trigger === "deploy") {
        applyTargetEffect(
          next,
          ctx.botSide,
          action.target,
          abilityEffectMagnitude(
            card.ability.targeting,
            "deploy",
            action.target,
            ctx.botSide,
          ),
        );
      }
      break;
    }
    case "use_order": {
      next.orderSpend += 1;
      next.turnActionTaken = true;
      const targeting =
        ctx.orderTargeting.get(action.sourceInstanceId) ?? "none";
      if (action.target) {
        applyTargetEffect(
          next,
          ctx.botSide,
          action.target,
          abilityEffectMagnitude(
            targeting,
            "order",
            action.target,
            ctx.botSide,
          ),
        );
      } else {
        next.me.bonusPower += 1;
      }
      break;
    }
    case "use_leader": {
      next.me.leaderCharges = Math.max(0, next.me.leaderCharges - 1);
      next.leaderSpend += 1;
      next.turnActionTaken = true;
      if (action.target) {
        applyTargetEffect(
          next,
          ctx.botSide,
          action.target,
          abilityEffectMagnitude(
            ctx.leaderTargeting,
            "leader",
            action.target,
            ctx.botSide,
          ),
        );
      } else {
        next.me.bonusPower += 2;
      }
      break;
    }
    case "pass": {
      next.me.passed = true;
      break;
    }
    case "end_turn":
    case "mulligan":
    case "finish_mulligan":
      break;
  }
  return next;
}

function orderTargetingLookup(
  observation: MatchObservation,
  botSide: PlayerSide,
): Map<string, TargetingType> {
  const lookup = new Map<string, TargetingType>();
  for (const row of ["melee", "ranged"] as const) {
    for (const card of observation[botSide].rows[row]) {
      lookup.set(card.instanceId, card.ability?.targeting ?? "none");
    }
  }
  return lookup;
}

/**
 * Conservative public-metadata estimate, not a card-name lookup. Exact Lua
 * effects are not replayed; the search only distinguishes row/unit and
 * friendly/enemy effects and scales them by action source.
 */
function abilityEffectMagnitude(
  targeting: TargetingType,
  source: "deploy" | "order" | "leader" | "special",
  target: ActionTarget,
  botSide: PlayerSide,
): number {
  const friendly = target.side === botSide;
  const base =
    target.kind === "unit"
      ? friendly
        ? 1.25
        : 2
      : friendly
        ? 1
        : 2;
  const scale =
    source === "leader"
      ? 1.3
      : source === "order"
        ? 1
        : source === "special"
          ? 1.1
          : 0.8;
  switch (targeting) {
    case "none":
      return 0;
    case "ally_unit":
    case "ally_row":
      return friendly ? base * scale : 0;
    case "enemy_unit":
    case "enemy_row":
      return friendly ? 0 : base * scale;
    case "any_unit":
    case "any_row":
    case "custom":
      return base * scale;
  }
}

function applyTargetEffect(
  position: SimPosition,
  botSide: PlayerSide,
  target: ActionTarget,
  magnitude: number,
): void {
  if (magnitude <= 0) return;
  // Public card metadata tells us whether the effect is targeted, but not its
  // exact scripted magnitude. Use a conservative swing by action type; exact
  // Lua effects are intentionally outside a public-observation simulation.
  if (target.kind === "unit") {
    const side = target.side === botSide ? position.me : position.opp;
    for (const row of ["melee", "ranged"] as const) {
      const unit = side.rows[row].find(
        (candidate) => candidate.instanceId === target.instanceId,
      );
      if (!unit) continue;
      if (target.side === botSide) {
        unit.power += magnitude;
      } else {
        unit.power -= magnitude;
        if (unit.power <= 0) {
          side.rows[row] = side.rows[row].filter(
            (candidate) => candidate.instanceId !== unit.instanceId,
          );
        }
      }
      return;
    }
    return;
  }

  const side = target.side === botSide ? position.me : position.opp;
  const row = side.rows[target.row];
  if (target.side === botSide) {
    for (const unit of row) unit.power += 1;
  } else {
    for (const unit of row) unit.power -= 2;
    side.rows[target.row] = row.filter((unit) => unit.power > 0);
  }
}

function evaluatePosition(position: SimPosition): number {
  const myPower = sidePower(position.me);
  const oppPower = sidePower(position.opp);
  const powerDiff = myPower - oppPower;
  const winProbability = estimateWinProbability(position, powerDiff);

  const equityIfWin = matchEquity(
    position.me.crowns + 1,
    position.opp.crowns,
    position.round,
  );
  const equityIfLose = matchEquity(
    position.me.crowns,
    position.opp.crowns + 1,
    position.round,
  );
  const expectedEquity =
    winProbability * equityIfWin + (1 - winProbability) * equityIfLose;

  // Once the opponent has passed and we are ahead, extra power cannot change
  // the round. Keeping that margin capped is what makes "take the round at
  // minimum cost" prefer a pass over a pointless expensive card.
  const scoredPowerDiff =
    position.opp.passed &&
    !position.me.passed &&
    powerDiff > 0
      ? Math.min(powerDiff, 1)
      : powerDiff;

  // Material only matters to the extent it can still influence the round.
  // In a hopeless first round, spending cards for raw power is a net loss.
  const materialRelevance = clamp(0.2 + winProbability, 0, 1.2);
  let score =
    expectedEquity * 100 + scoredPowerDiff * 0.7 * materialRelevance;
  // Card advantage is primarily a count resource. Card quality already lives
  // in the board/potential estimate; charging a large extra cost for playing a
  // strong card made the search hoard bombs instead of using them.
  score += (position.me.handCount - position.opp.handCount) * 1.2;
  score += position.me.handValue * 0.05;
  score += (position.me.leaderCharges - position.opp.leaderCharges) * 1.8;
  score += (position.me.deckCount - position.opp.deckCount) * 0.03;
  score -= position.orderSpend * 1.2;
  // A leader charge is a scarce, match-long resource. Round-one use without a
  // clear round swing is a common way to waste it, so charge extra tempo now.
  score -= position.leaderSpend * (position.round === 1 ? 4.5 : 1.5);
  if (position.me.passed && !position.opp.passed) {
    score -= 0.5;
    // Passing while still holding cards hands the last action to the
    // opponent. Add a conservative tempo penalty; it is not a free bank.
    if (position.me.handCount > 0) score -= 4;
  }

  // A first-round blowout is a resource decision, not a power race. When the
  // public position is effectively lost, bank the hand for the remaining
  // rounds instead of feeding a hopeless board.
  if (
    position.me.passed &&
    !position.opp.passed &&
    position.round === 1 &&
    position.me.crowns === 0 &&
    position.opp.crowns === 0 &&
    powerDiff < -8 &&
    winProbability < 0.2
  ) {
    score += 5;
  }
  return score;
}

function estimateWinProbability(
  position: SimPosition,
  powerDiff: number,
): number {
  const me = position.me;
  const opp = position.opp;

  if (me.passed && opp.passed) {
    if (powerDiff > 0) return 1;
    if (powerDiff < 0) return 0;
    return 0.5;
  }

  if (opp.passed && !me.passed) {
    if (powerDiff > 0) return 1;
    if (powerDiff < 0) return 0;
    return 0.5;
  }

  // Use the bot's own visible hand average as the per-card prior for the
  // unknown opponent hand. This is symmetric when hand counts match rather
  // than assuming the opponent's cards are weaker than the bot's.
  const perCardPotential =
    me.handCount > 0
      ? clamp(me.handValue / me.handCount, 2.5, 6)
      : 3.2;
  const leaderPotential = 2;
  const opponentPotential =
    opp.handCount * perCardPotential +
    (opp.leaderCharges > 0 ? leaderPotential : 0);

  if (me.passed && !opp.passed) {
    // Passing hands the last action to the opponent. Require a larger margin
    // than a simple potential estimate would suggest before treating the
    // round as secure.
    return sigmoid((powerDiff - opponentPotential) / 3);
  }

  // Both sides can still act. Own hand contents are public to the bot; the
  // opponent contributes only visible handCount/leader charges, never cards
  // or deck order.
  const ownPotential =
    me.handValue + (me.leaderCharges > 0 ? leaderPotential : 0);
  let probability = sigmoid(
    (powerDiff + (ownPotential - opponentPotential) * 0.5) / 7,
  );

  // A first-round blowout is a legitimate concession: spending the remaining
  // hand rarely changes the result and costs the later rounds.
  if (
    position.round === 1 &&
    me.crowns === 0 &&
    opp.crowns === 0 &&
    powerDiff < -10 &&
    probability < 0.25
  ) {
    probability *= 0.5;
  }
  return probability;
}

function matchEquity(
  myCrowns: number,
  oppCrowns: number,
  round: number,
): number {
  if (myCrowns >= 2 && oppCrowns < 2) return 1;
  if (oppCrowns >= 2 && myCrowns < 2) return 0;
  if (round >= 3) {
    if (myCrowns > oppCrowns) return 1;
    if (oppCrowns > myCrowns) return 0;
    return 0.5;
  }
  return clamp(0.5 + (myCrowns - oppCrowns) * 0.22, 0.05, 0.95);
}

function sidePower(side: SimSide): number {
  let total = side.bonusPower;
  for (const row of ["melee", "ranged"] as const) {
    for (const unit of side.rows[row]) total += unit.power;
  }
  return total;
}

function sigmoid(value: number): number {
  return 1 / (1 + Math.exp(-value));
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}
