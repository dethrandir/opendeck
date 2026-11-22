import {
  MatchActionInputSchema,
  type ActionTarget,
  type BoardRow,
  type MatchActionInput,
  type MatchEvent,
  type MatchObservation,
  type PlayerSide,
  type SandboxLogEntry,
  type TargetSpec,
} from "@opendeck/shared";
import { EngineError } from "./errors.js";
import {
  canActivateLeader,
  canActivateOrderEntity,
  canEndTurn,
  computeValidTargets,
} from "./legal-actions.js";
import { LuaSandbox } from "./lua-sandbox.js";
import { getObservation, redactEventForViewer } from "./observation.js";
import {
  applyBoost,
  applyDamage,
  buildLuaCtx,
  createCardSnapshot,
  createDefaultStatusMap,
  createLeaderSnapshot,
  drawCards,
  effectivePower,
  emitEvent,
  findBoardCard,
  instantiateCard,
  opponentSide,
  recomputeAuras,
  recordCardPlayedTelemetry,
  repositionRow,
  safeCallHook,
} from "./power-pipeline.js";
import { createPrng } from "./prng.js";
import type {
  CardInstance,
  CreateMatchOptions,
  LeaderInstance,
  MatchSession,
  MatchState,
  PlayerSetupInput,
  SideState,
  SpawnCardOptions,
} from "./types.js";

export interface ApplyActionResult {
  observation: MatchObservation;
  events: MatchEvent[];
}

function buildSideState(
  stateInit: {
    nextId: () => string;
  },
  side: PlayerSide,
  input: PlayerSetupInput,
  options: CreateMatchOptions,
  prng: ReturnType<typeof createPrng>,
): SideState {
  const leaderDef = options.registry.cards.get(input.leaderCardId);
  if (!leaderDef || leaderDef.type !== "leader") {
    throw new EngineError(
      "UNKNOWN_LEADER",
      `Invalid leader card for ${side}: ${input.leaderCardId}`,
    );
  }

  const leader: LeaderInstance = {
    instanceId: stateInit.nextId(),
    definition: leaderDef,
    owner: side,
    charges: leaderDef.ability.charges ?? 1,
    cooldown: 0,
    statuses: createDefaultStatusMap(leaderDef.keywords),
    tags: [...leaderDef.tags],
    meta: {},
  };

  const deckCards: CardInstance[] = [];
  for (const cid of input.cardIds) {
    const def = options.registry.cards.get(cid);
    if (!def || def.type === "leader") {
      throw new EngineError(
        "UNKNOWN_CARD",
        `Invalid deck card for ${side}: ${cid}`,
      );
    }
    const isOrder = def.ability?.trigger === "order";
    deckCards.push({
      instanceId: stateInit.nextId(),
      definition: def,
      owner: side,
      zone: "deck",
      row: null,
      position: 0,
      basePower: def.type === "unit" ? def.basePower : 0,
      boost: 0,
      damage: 0,
      auraModifier: 0,
      armor: def.type === "unit" ? def.armor : 0,
      statuses: createDefaultStatusMap(def.keywords),
      tags: [...def.tags],
      charges: isOrder ? (def.ability?.charges ?? 1) : 0,
      cooldown: 0,
      playedThisTurn: false,
      meta: {},
    });
  }

  const shuffled = prng.shuffle(deckCards);

  return {
    side,
    displayName: input.displayName ?? (side === "p1" ? "Player 1" : "Player 2"),
    deckId: input.deckId,
    leader,
    deck: shuffled,
    hand: [],
    rows: { melee: [], ranged: [] },
    graveyard: [],
    banished: [],
    crowns: 0,
    passed: false,
    mulligansRemaining: options.skipMulligan ? 0 : 3,
    mulliganFinished: Boolean(options.skipMulligan),
  };
}

function sideTotalPower(sideState: SideState): number {
  let total = 0;
  for (const r of ["melee", "ranged"] as const) {
    for (const c of sideState.rows[r]) {
      total += effectivePower(c);
    }
  }
  return total;
}

function resolveTargetArg(
  state: MatchState,
  validTargets: TargetSpec[],
  submitted: ActionTarget | undefined,
  required: boolean,
): unknown {
  if (validTargets.length === 0) {
    if (required) {
      throw new EngineError("INVALID_TARGET", "No valid targets available");
    }
    return undefined;
  }

  if (!submitted) {
    throw new EngineError("INVALID_TARGET", "Action requires a target");
  }

  if (submitted.kind === "unit") {
    const matched = validTargets.find(
      (t) => t.kind === "unit" && t.instanceId === submitted.instanceId,
    );
    if (!matched) {
      throw new EngineError(
        "INVALID_TARGET",
        `Invalid unit target: ${submitted.instanceId}`,
      );
    }
    const card = findBoardCard(state, submitted.instanceId);
    if (!card) {
      throw new EngineError(
        "INVALID_TARGET",
        `Target unit not on board: ${submitted.instanceId}`,
      );
    }
    return createCardSnapshot(card);
  }

  const matchedRow = validTargets.find(
    (t) =>
      t.kind === "row" &&
      t.side === submitted.side &&
      t.row === submitted.row,
  );
  if (!matchedRow) {
    throw new EngineError(
      "INVALID_TARGET",
      `Invalid row target: ${submitted.side}.${submitted.row}`,
    );
  }
  return Object.freeze({
    kind: "row",
    side: submitted.side,
    row: submitted.row,
  });
}

function startTurn(state: MatchState, side: PlayerSide): void {
  state.activeSide = side;
  state.turnActionTaken = false;
  state.cardPlayedThisTurn = false;

  const sideState = state.sides[side];
  emitEvent(state, "turn_started", side, { round: state.round, turn: state.turn });

  // Reset playedThisTurn & decrement cooldowns
  sideState.leader.cooldown = Math.max(0, sideState.leader.cooldown - 1);
  for (const row of ["melee", "ranged"] as const) {
    for (const card of sideState.rows[row]) {
      card.playedThisTurn = false;
      card.cooldown = Math.max(0, card.cooldown - 1);
    }
  }

  // Tick bleeding & vitality on owner's board units (left-to-right, melee then ranged)
  const unitSnapshotIds: string[] = [];
  for (const row of ["melee", "ranged"] as const) {
    for (const card of sideState.rows[row]) {
      if (card.definition.type === "unit") {
        unitSnapshotIds.push(card.instanceId);
      }
    }
  }

  for (const id of unitSnapshotIds) {
    const card = findBoardCard(state, id);
    if (!card) continue;
    if (card.statuses.bleeding > 0) {
      card.statuses.bleeding -= 1;
      applyDamage(state, id, 1, opponentSide(side), undefined);
    }
    const stillAlive = findBoardCard(state, id);
    if (stillAlive && stillAlive.statuses.vitality > 0) {
      stillAlive.statuses.vitality -= 1;
      applyBoost(state, id, 1, side, undefined);
    }
  }

  // Fire on_turn_start for unlocked entities & leader
  const turnStartTargets: Array<{
    cardId: string;
    instanceId: string;
    isLeader: boolean;
  }> = [];
  for (const row of ["melee", "ranged"] as const) {
    for (const card of sideState.rows[row]) {
      if (!card.statuses.locked) {
        turnStartTargets.push({
          cardId: card.definition.id,
          instanceId: card.instanceId,
          isLeader: false,
        });
      }
    }
  }
  if (!sideState.leader.statuses.locked) {
    turnStartTargets.push({
      cardId: sideState.leader.definition.id,
      instanceId: sideState.leader.instanceId,
      isLeader: true,
    });
  }

  for (const ent of turnStartTargets) {
    let snapshot: Record<string, unknown>;
    if (ent.isLeader) {
      const leader = state.sides[side].leader;
      if (leader.statuses.locked) continue;
      snapshot = createLeaderSnapshot(leader);
    } else {
      const live = findBoardCard(state, ent.instanceId);
      if (!live || live.statuses.locked) continue;
      snapshot = createCardSnapshot(live);
    }
    const ctx = buildLuaCtx(state, {
      owner: side,
      actorSide: side,
      selfInstanceId: ent.instanceId,
      sourceCardId: ent.cardId,
      mode: "normal",
    });
    safeCallHook(state, ent.cardId, "on_turn_start", ctx, snapshot);
  }

  recomputeAuras(state);
}

function resolveRound(state: MatchState): void {
  recomputeAuras(state);

  const p1Power = sideTotalPower(state.sides.p1);
  const p2Power = sideTotalPower(state.sides.p2);

  state.telemetry.p1.highestRoundPower = Math.max(
    state.telemetry.p1.highestRoundPower,
    p1Power,
  );
  state.telemetry.p2.highestRoundPower = Math.max(
    state.telemetry.p2.highestRoundPower,
    p2Power,
  );

  let roundWinner: PlayerSide | "tie";
  if (p1Power > p2Power) {
    roundWinner = "p1";
    state.sides.p1.crowns += 1;
    state.telemetry.p1.roundsWon += 1;
    state.telemetry.p2.roundsLost += 1;
    state.roundStarterSide = "p1";
  } else if (p2Power > p1Power) {
    roundWinner = "p2";
    state.sides.p2.crowns += 1;
    state.telemetry.p2.roundsWon += 1;
    state.telemetry.p1.roundsLost += 1;
    state.roundStarterSide = "p2";
  } else {
    roundWinner = "tie";
    state.sides.p1.crowns += 1;
    state.sides.p2.crowns += 1;
    state.telemetry.p1.roundsWon += 1;
    state.telemetry.p2.roundsWon += 1;
  }

  state.rounds.push({
    round: state.round,
    p1Power,
    p2Power,
    winnerSide: roundWinner,
  });

  emitEvent(state, "round_ended", null, {
    round: state.round,
    p1Power,
    p2Power,
    winnerSide: roundWinner,
  });

  // Fire on_round_end hooks
  for (const side of ["p1", "p2"] as const) {
    const ss = state.sides[side];
    for (const row of ["melee", "ranged"] as const) {
      for (const card of [...ss.rows[row]]) {
        if (!card.statuses.locked) {
          const ctx = buildLuaCtx(state, {
            owner: side,
            actorSide: side,
            selfInstanceId: card.instanceId,
            sourceCardId: card.definition.id,
            mode: "normal",
          });
          safeCallHook(
            state,
            card.definition.id,
            "on_round_end",
            ctx,
            createCardSnapshot(card),
          );
        }
      }
    }
    if (!ss.leader.statuses.locked) {
      const ctx = buildLuaCtx(state, {
        owner: side,
        actorSide: side,
        selfInstanceId: ss.leader.instanceId,
        sourceCardId: ss.leader.definition.id,
        mode: "normal",
      });
      safeCallHook(
        state,
        ss.leader.definition.id,
        "on_round_end",
        ctx,
        createLeaderSnapshot(ss.leader),
      );
    }
  }

  // Board cleanup: resilience survives (consumed, boost/damage/aura/cooldown reset), doomed banished, rest to graveyard
  for (const side of ["p1", "p2"] as const) {
    const ss = state.sides[side];
    for (const row of ["melee", "ranged"] as const) {
      const surviving: CardInstance[] = [];
      for (const card of ss.rows[row]) {
        if (card.statuses.resilience && card.definition.type === "unit") {
          card.statuses.resilience = false;
          card.boost = 0;
          card.damage = 0;
          card.auraModifier = 0;
          card.cooldown = 0;
          card.playedThisTurn = false;
          surviving.push(card);
        } else {
          card.row = null;
          card.position = 0;
          card.auraModifier = 0;
          if (card.statuses.doomed) {
            card.zone = "banished";
            ss.banished.push(card);
            emitEvent(state, "card_banished", null, {
              instanceId: card.instanceId,
              cardId: card.definition.id,
              owner: side,
              reason: "round_cleanup",
            });
          } else {
            card.zone = "graveyard";
            ss.graveyard.push(card);
          }
        }
      }
      ss.rows[row] = surviving;
      repositionRow(ss.rows[row]);
    }
  }

  recomputeAuras(state);

  // Check match completion
  const p1C = state.sides.p1.crowns;
  const p2C = state.sides.p2.crowns;
  if (p1C >= 2 || p2C >= 2 || state.round >= 3) {
    state.phase = "finished";
    state.activeSide = null;
    if (p1C > p2C) {
      state.winnerSide = "p1";
    } else if (p2C > p1C) {
      state.winnerSide = "p2";
    } else {
      state.winnerSide = "draw";
    }
    state.finishedAt = new Date().toISOString();
    emitEvent(state, "match_finished", null, {
      winnerSide: state.winnerSide,
      p1Crowns: p1C,
      p2Crowns: p2C,
    });
    return;
  }

  // Start next round
  state.round += 1;
  state.turn = 1;
  state.sides.p1.passed = false;
  state.sides.p2.passed = false;
  state.turnActionTaken = false;
  state.cardPlayedThisTurn = false;

  for (const side of ["p1", "p2"] as const) {
    const ss = state.sides[side];
    ss.mulligansRemaining = 2;
    ss.mulliganFinished = false;
    drawCards(state, side, 3, { convertExcessToMulligan: true });
  }

  state.phase = "mulligan";
  state.activeSide = state.roundStarterSide;

  emitEvent(state, "round_started", null, {
    round: state.round,
    starterSide: state.roundStarterSide,
  });
}

function endTurn(state: MatchState, actorSide: PlayerSide): void {
  const ss = state.sides[actorSide];

  const turnEndTargets: Array<{
    cardId: string;
    instanceId: string;
    isLeader: boolean;
  }> = [];
  for (const row of ["melee", "ranged"] as const) {
    for (const card of ss.rows[row]) {
      if (!card.statuses.locked) {
        turnEndTargets.push({
          cardId: card.definition.id,
          instanceId: card.instanceId,
          isLeader: false,
        });
      }
    }
  }
  if (!ss.leader.statuses.locked) {
    turnEndTargets.push({
      cardId: ss.leader.definition.id,
      instanceId: ss.leader.instanceId,
      isLeader: true,
    });
  }

  for (const ent of turnEndTargets) {
    let snapshot: Record<string, unknown>;
    if (ent.isLeader) {
      const leader = state.sides[actorSide].leader;
      if (leader.statuses.locked) continue;
      snapshot = createLeaderSnapshot(leader);
    } else {
      const live = findBoardCard(state, ent.instanceId);
      if (!live || live.statuses.locked) continue;
      snapshot = createCardSnapshot(live);
    }
    const ctx = buildLuaCtx(state, {
      owner: actorSide,
      actorSide,
      selfInstanceId: ent.instanceId,
      sourceCardId: ent.cardId,
      mode: "normal",
    });
    safeCallHook(state, ent.cardId, "on_turn_end", ctx, snapshot);
  }

  recomputeAuras(state);

  emitEvent(state, "turn_ended", actorSide, {
    round: state.round,
    turn: state.turn,
  });

  // Auto-pass if no card played this turn and hand is empty
  if (!state.cardPlayedThisTurn && ss.hand.length === 0) {
    ss.passed = true;
    emitEvent(state, "player_passed", actorSide, { autoPass: true });
    if (state.sides.p1.passed && state.sides.p2.passed) {
      resolveRound(state);
      return;
    }
  }

  const opp = opponentSide(actorSide);
  const nextSide = state.sides[opp].passed ? actorSide : opp;
  state.turn += 1;
  startTurn(state, nextSide);
}

export async function createMatch(
  options: CreateMatchOptions,
): Promise<MatchSession> {
  const seed = options.seed ?? `${Date.now()}-${Math.random()}`;
  const prng = createPrng(seed);
  const sandbox = await LuaSandbox.create();

  let seq = 1;
  const nextId = () => `c_${seq++}`;

  const starter: PlayerSide =
    options.firstPlayer === "p1" || options.firstPlayer === "p2"
      ? options.firstPlayer
      : prng.nextInt(0, 1) === 0
        ? "p1"
        : "p2";

  const p1State = buildSideState({ nextId }, "p1", options.p1, options, prng);
  const p2State = buildSideState({ nextId }, "p2", options.p2, options, prng);

  const matchId =
    options.matchId ?? `match_${Date.now().toString(36)}_${prng.nextInt(100, 999)}`;

  const state: MatchState = {
    matchId,
    mode: options.mode ?? "pvp",
    registry: options.registry,
    sandbox,
    prng,
    phase: options.skipMulligan ? "playing" : "mulligan",
    round: 1,
    turn: 1,
    roundStarterSide: starter,
    activeSide: starter,
    winnerSide: null,
    turnActionTaken: false,
    cardPlayedThisTurn: false,
    nextInstanceNum: seq,
    nextEventSeq: 1,
    rounds: [],
    sides: {
      p1: p1State,
      p2: p2State,
    },
    events: [],
    pendingEvents: [],
    telemetry: {
      p1: {
        roundsWon: 0,
        roundsLost: 0,
        highestRoundPower: 0,
        damageDealt: 0,
        boostGiven: 0,
        cardsPlayed: 0,
        emotesSent: 0,
        cardStats: new Map(),
      },
      p2: {
        roundsWon: 0,
        roundsLost: 0,
        highestRoundPower: 0,
        damageDealt: 0,
        boostGiven: 0,
        cardsPlayed: 0,
        emotesSent: 0,
        cardStats: new Map(),
      },
    },
    startedAt: new Date().toISOString(),
    auraRecomputing: false,
    disposed: false,
  };

  emitEvent(state, "match_started", null, {
    matchId,
    starterSide: starter,
  });

  drawCards(state, "p1", 10);
  drawCards(state, "p2", 10);

  if (options.skipMulligan) {
    startTurn(state, starter);
  }

  state.pendingEvents = [];
  return state;
}

export function applyAction(
  state: MatchSession,
  side: PlayerSide,
  rawAction: MatchActionInput,
): ApplyActionResult {
  if (state.disposed) {
    throw new EngineError("MATCH_DISPOSED", "Match session has been disposed");
  }
  const parsed = MatchActionInputSchema.safeParse(rawAction);
  if (!parsed.success) {
    throw new EngineError("INVALID_ACTION", "Malformed match action", parsed.error);
  }
  const action = parsed.data;

  if (state.phase === "finished") {
    throw new EngineError("INVALID_PHASE", "Match is already finished");
  }

  state.pendingEvents = [];

  if (state.phase === "mulligan") {
    const ss = state.sides[side];
    if (ss.mulliganFinished) {
      throw new EngineError("INVALID_PHASE", `${side} already finished mulligan`);
    }

    if (action.type === "mulligan") {
      if (ss.mulligansRemaining <= 0) {
        throw new EngineError("ILLEGAL_ACTION", "No mulligans remaining");
      }
      if (ss.deck.length === 0) {
        throw new EngineError("ILLEGAL_ACTION", "Deck is empty");
      }
      const idx = ss.hand.findIndex((c) => c.instanceId === action.cardInstanceId);
      if (idx === -1) {
        throw new EngineError(
          "CARD_NOT_IN_HAND",
          `Card ${action.cardInstanceId} not in hand`,
        );
      }

      const [returned] = ss.hand.splice(idx, 1);
      const replacement = ss.deck.shift()!;
      replacement.zone = "hand";
      ss.hand.splice(idx, 0, replacement);

      returned!.zone = "deck";
      const insertAt = state.prng.nextInt(0, ss.deck.length);
      ss.deck.splice(insertAt, 0, returned!);

      ss.mulligansRemaining -= 1;
      emitEvent(state, "mulligan_card", side, {
        returnedInstanceId: returned!.instanceId,
        returnedCardId: returned!.definition.id,
        drawnInstanceId: replacement.instanceId,
        drawnCardId: replacement.definition.id,
      });

      if (ss.mulligansRemaining === 0) {
        ss.mulliganFinished = true;
        emitEvent(state, "mulligan_finished", side, {});
      }
    } else if (action.type === "finish_mulligan") {
      ss.mulliganFinished = true;
      emitEvent(state, "mulligan_finished", side, {});
    } else {
      throw new EngineError(
        "INVALID_PHASE",
        `Action ${action.type} is not allowed during mulligan`,
      );
    }

    if (state.sides.p1.mulliganFinished && state.sides.p2.mulliganFinished) {
      state.phase = "playing";
      startTurn(state, state.roundStarterSide);
    } else if (state.activeSide === side && ss.mulliganFinished) {
      state.activeSide = opponentSide(side);
    }

    const events = state.pendingEvents.map((e) => redactEventForViewer(e, side));
    state.pendingEvents = [];
    return {
      observation: getObservation(state, side),
      events,
    };
  }

  // Playing phase
  if (state.activeSide !== side) {
    throw new EngineError("NOT_YOUR_TURN", `Active side is ${state.activeSide}`);
  }
  const ss = state.sides[side];
  if (ss.passed) {
    throw new EngineError("ILLEGAL_ACTION", `${side} has already passed`);
  }

  switch (action.type) {
    case "play_card": {
      if (state.cardPlayedThisTurn) {
        throw new EngineError(
          "ILLEGAL_ACTION",
          "Already played a card this turn",
        );
      }
      const handIdx = ss.hand.findIndex(
        (c) => c.instanceId === action.cardInstanceId,
      );
      if (handIdx === -1) {
        throw new EngineError(
          "CARD_NOT_IN_HAND",
          `Card ${action.cardInstanceId} not in hand`,
        );
      }
      const card = ss.hand[handIdx]!;
      const ability = card.definition.ability;
      const targeting =
        ability?.trigger === "deploy" ? ability.targeting : "none";
      const validTargets =
        targeting === "none"
          ? []
          : computeValidTargets(state, side, card, targeting, "play");

      if (card.definition.type === "special") {
        const resolvedTarget =
          targeting === "none"
            ? undefined
            : resolveTargetArg(state, validTargets, action.target, true);

        ss.hand.splice(handIdx, 1);
        recordCardPlayedTelemetry(state, side, card.definition.id);
        state.cardPlayedThisTurn = true;
        state.turnActionTaken = true;

        emitEvent(state, "card_played", side, {
          instanceId: card.instanceId,
          cardId: card.definition.id,
          cardType: "special",
        });

        const ctx = buildLuaCtx(state, {
          owner: side,
          actorSide: side,
          selfInstanceId: card.instanceId,
          sourceCardId: card.definition.id,
          mode: "normal",
        });
        safeCallHook(
          state,
          card.definition.id,
          "on_play",
          ctx,
          createCardSnapshot(card),
          resolvedTarget,
        );

        if (card.statuses.doomed) {
          card.zone = "banished";
          ss.banished.push(card);
          emitEvent(state, "card_banished", side, {
            instanceId: card.instanceId,
            cardId: card.definition.id,
            owner: side,
          });
        } else {
          card.zone = "graveyard";
          ss.graveyard.push(card);
        }

        recomputeAuras(state);
        break;
      }

      // Unit or Artifact
      const allowedRows: BoardRow[] =
        card.definition.row === "any"
          ? ["melee", "ranged"]
          : [card.definition.row];
      const chosenRow: BoardRow = action.row ?? allowedRows[0]!;
      if (!allowedRows.includes(chosenRow)) {
        throw new EngineError(
          "ILLEGAL_ACTION",
          `Card ${card.definition.name} cannot be played on row ${chosenRow}`,
        );
      }

      const deploySide = card.definition.keywords.includes("spy")
        ? opponentSide(side)
        : side;
      const targetRowArr = state.sides[deploySide].rows[chosenRow];
      if (targetRowArr.length >= 9) {
        throw new EngineError(
          "ROW_FULL",
          `Row ${deploySide}.${chosenRow} is at capacity (9)`,
        );
      }

      const resolvedTarget =
        targeting === "none"
          ? undefined
          : resolveTargetArg(state, validTargets, action.target, false);

      ss.hand.splice(handIdx, 1);
      card.zone = "board";
      card.owner = deploySide;
      card.row = chosenRow;
      card.playedThisTurn = true;

      const insertIdx =
        action.position !== undefined
          ? Math.max(0, Math.min(targetRowArr.length, action.position))
          : targetRowArr.length;
      targetRowArr.splice(insertIdx, 0, card);
      repositionRow(targetRowArr);

      recordCardPlayedTelemetry(state, side, card.definition.id);
      state.cardPlayedThisTurn = true;
      state.turnActionTaken = true;

      emitEvent(state, "card_played", side, {
        instanceId: card.instanceId,
        cardId: card.definition.id,
        cardType: card.definition.type,
        boardSide: deploySide,
        row: chosenRow,
        position: card.position,
      });

      const ctx = buildLuaCtx(state, {
        owner: deploySide,
        actorSide: side,
        selfInstanceId: card.instanceId,
        sourceCardId: card.definition.id,
        mode: "normal",
      });
      safeCallHook(
        state,
        card.definition.id,
        "on_play",
        ctx,
        createCardSnapshot(card),
        resolvedTarget,
      );

      recomputeAuras(state);
      break;
    }

    case "use_order": {
      const card = findBoardCard(state, action.sourceInstanceId);
      if (!card || card.owner !== side) {
        throw new EngineError(
          "ILLEGAL_ACTION",
          `Order source not controlled by ${side}: ${action.sourceInstanceId}`,
        );
      }
      if (!canActivateOrderEntity(card)) {
        throw new EngineError(
          "ILLEGAL_ACTION",
          `Order ability on ${card.definition.name} is not ready`,
        );
      }
      const ability = card.definition.ability;
      if (!ability) {
        throw new EngineError(
          "ILLEGAL_ACTION",
          `${card.definition.name} has no order ability`,
        );
      }
      const targeting = ability.targeting;
      const validTargets =
        targeting === "none"
          ? []
          : computeValidTargets(state, side, card, targeting, "active");
      const resolvedTarget =
        targeting === "none"
          ? undefined
          : resolveTargetArg(state, validTargets, action.target, true);

      if (ability.charges !== 0) {
        card.charges = Math.max(0, card.charges - 1);
      }
      card.cooldown = ability.cooldown ?? 0;
      state.turnActionTaken = true;

      emitEvent(state, "order_activated", side, {
        instanceId: card.instanceId,
        cardId: card.definition.id,
      });

      const ctx = buildLuaCtx(state, {
        owner: side,
        actorSide: side,
        selfInstanceId: card.instanceId,
        sourceCardId: card.definition.id,
        mode: "normal",
      });
      safeCallHook(
        state,
        card.definition.id,
        "on_active",
        ctx,
        createCardSnapshot(card),
        resolvedTarget,
      );

      recomputeAuras(state);
      break;
    }

    case "use_leader": {
      const leader = ss.leader;
      if (!canActivateLeader(leader)) {
        throw new EngineError(
          "ILLEGAL_ACTION",
          `Leader ability ${leader.definition.name} is not ready`,
        );
      }
      const targeting = leader.definition.ability.targeting;
      const validTargets =
        targeting === "none"
          ? []
          : computeValidTargets(state, side, leader, targeting, "active");
      const resolvedTarget =
        targeting === "none"
          ? undefined
          : resolveTargetArg(state, validTargets, action.target, true);

      if (leader.definition.ability.charges !== 0) {
        leader.charges = Math.max(0, leader.charges - 1);
      }
      leader.cooldown = leader.definition.ability.cooldown ?? 0;
      state.turnActionTaken = true;

      emitEvent(state, "leader_activated", side, {
        instanceId: leader.instanceId,
        cardId: leader.definition.id,
      });

      const ctx = buildLuaCtx(state, {
        owner: side,
        actorSide: side,
        selfInstanceId: leader.instanceId,
        sourceCardId: leader.definition.id,
        mode: "normal",
      });
      safeCallHook(
        state,
        leader.definition.id,
        "on_active",
        ctx,
        createLeaderSnapshot(leader),
        resolvedTarget,
      );

      recomputeAuras(state);
      break;
    }

    case "pass": {
      if (state.cardPlayedThisTurn || state.turnActionTaken) {
        throw new EngineError(
          "ILLEGAL_ACTION",
          "Cannot pass after taking an action this turn; use end_turn",
        );
      }
      ss.passed = true;
      emitEvent(state, "player_passed", side, { autoPass: false });

      if (state.sides.p1.passed && state.sides.p2.passed) {
        resolveRound(state);
      } else {
        state.turn += 1;
        startTurn(state, opponentSide(side));
      }
      break;
    }

    case "end_turn": {
      if (!canEndTurn(state, side)) {
        throw new EngineError(
          "ILLEGAL_ACTION",
          "Must play a card before ending turn (or pass)",
        );
      }
      endTurn(state, side);
      break;
    }

    default:
      throw new EngineError(
        "INVALID_ACTION",
        `Action ${(action as { type: string }).type} not valid in playing phase`,
      );
  }

  const events = state.pendingEvents.map((e) => redactEventForViewer(e, side));
  state.pendingEvents = [];
  return {
    observation: getObservation(state, side),
    events,
  };
}

export function spawnCard(
  state: MatchSession,
  options: SpawnCardOptions,
): { instanceId: string; events: MatchEvent[] } {
  if (state.disposed) {
    throw new EngineError("MATCH_DISPOSED", "Match session has been disposed");
  }
  const def = state.registry.cards.get(options.cardId);
  if (!def || def.type === "leader") {
    throw new EngineError(
      "UNKNOWN_CARD",
      `Cannot spawn unknown or leader card: ${options.cardId}`,
    );
  }

  state.pendingEvents = [];
  const zone = options.zone ?? "board";

  if (zone === "hand") {
    const inst = instantiateCard(state, def, options.side, "hand");
    state.sides[options.side].hand.push(inst);
    emitEvent(state, "card_spawned", options.side, {
      instanceId: inst.instanceId,
      cardId: def.id,
      side: options.side,
      zone: "hand",
    });
    const events = [...state.pendingEvents];
    state.pendingEvents = [];
    return { instanceId: inst.instanceId, events };
  }

  if (def.type === "special") {
    throw new EngineError(
      "ILLEGAL_ACTION",
      `Special card ${def.id} cannot be spawned directly onto board`,
    );
  }

  const row: BoardRow =
    options.row ?? (def.row === "ranged" ? "ranged" : "melee");
  const rowArr = state.sides[options.side].rows[row];
  if (rowArr.length >= 9) {
    throw new EngineError(
      "ROW_FULL",
      `Row ${options.side}.${row} is at capacity (9)`,
    );
  }

  const inst = instantiateCard(state, def, options.side, "board");
  inst.row = row;
  const insertIdx =
    options.position !== undefined
      ? Math.max(0, Math.min(rowArr.length, options.position))
      : rowArr.length;
  rowArr.splice(insertIdx, 0, inst);
  repositionRow(rowArr);

  emitEvent(state, "card_spawned", options.side, {
    instanceId: inst.instanceId,
    cardId: def.id,
    side: options.side,
    zone: "board",
    row,
    position: inst.position,
  });

  if (options.triggerOnPlay) {
    const ctx = buildLuaCtx(state, {
      owner: options.side,
      actorSide: options.side,
      selfInstanceId: inst.instanceId,
      sourceCardId: def.id,
      mode: "normal",
    });
    safeCallHook(state, def.id, "on_play", ctx, createCardSnapshot(inst));
  }

  recomputeAuras(state);

  const events = [...state.pendingEvents];
  state.pendingEvents = [];
  return { instanceId: inst.instanceId, events };
}

export function getLogs(state: MatchSession): SandboxLogEntry[] {
  return state.sandbox.getLogs();
}

export function disposeMatch(state: MatchSession): void {
  if (state.disposed) return;
  state.disposed = true;
  state.sandbox.dispose();
}
