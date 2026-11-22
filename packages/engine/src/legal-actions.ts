import type {
  BoardRow,
  LegalAction,
  PlayerSide,
  TargetSpec,
  TargetingType,
} from "@opendeck/shared";
import {
  buildLuaCtx,
  createCardSnapshot,
  createLeaderSnapshot,
  findBoardCard,
  opponentSide,
  safeCallHook,
} from "./power-pipeline.js";
import type { CardInstance, LeaderInstance, MatchState } from "./types.js";

function unitTargetSpecsForSides(
  state: MatchState,
  sides: PlayerSide[],
): TargetSpec[] {
  const out: TargetSpec[] = [];
  for (const s of sides) {
    for (const r of ["melee", "ranged"] as const) {
      for (const card of state.sides[s].rows[r]) {
        if (card.definition.type !== "unit") continue;
        if (card.statuses.immune) continue;
        out.push({
          kind: "unit",
          instanceId: card.instanceId,
          side: s,
          row: r,
          cardName: card.definition.name,
        });
      }
    }
  }
  return out;
}

export function computeValidTargets(
  state: MatchState,
  actorSide: PlayerSide,
  entity: CardInstance | LeaderInstance,
  targeting: TargetingType,
  phase: "play" | "active",
): TargetSpec[] {
  const opp = opponentSide(actorSide);
  switch (targeting) {
    case "none":
      return [];
    case "ally_unit":
      return unitTargetSpecsForSides(state, [actorSide]);
    case "enemy_unit":
      return unitTargetSpecsForSides(state, [opp]);
    case "any_unit":
      return unitTargetSpecsForSides(state, [actorSide, opp]);
    case "ally_row":
      return [
        { kind: "row", side: actorSide, row: "melee" },
        { kind: "row", side: actorSide, row: "ranged" },
      ];
    case "enemy_row":
      return [
        { kind: "row", side: opp, row: "melee" },
        { kind: "row", side: opp, row: "ranged" },
      ];
    case "any_row":
      return [
        { kind: "row", side: actorSide, row: "melee" },
        { kind: "row", side: actorSide, row: "ranged" },
        { kind: "row", side: opp, row: "melee" },
        { kind: "row", side: opp, row: "ranged" },
      ];
    case "custom": {
      const ctx = buildLuaCtx(state, {
        owner: actorSide,
        actorSide,
        selfInstanceId: entity.instanceId,
        sourceCardId: entity.definition.id,
        mode: "normal",
      });
      const selfSnap =
        "zone" in entity
          ? createCardSnapshot(entity)
          : createLeaderSnapshot(entity);
      const raw = safeCallHook(
        state,
        entity.definition.id,
        "valid_targets",
        ctx,
        selfSnap,
        phase,
      );
      if (!Array.isArray(raw)) return [];
      const specs: TargetSpec[] = [];
      const seen = new Set<string>();
      const pushUnit = (found: CardInstance | undefined) => {
        if (
          !found ||
          !found.row ||
          found.definition.type !== "unit" ||
          found.statuses.immune
        ) {
          return;
        }
        const key = `unit:${found.instanceId}`;
        if (seen.has(key)) return;
        seen.add(key);
        specs.push({
          kind: "unit",
          instanceId: found.instanceId,
          side: found.owner,
          row: found.row,
          cardName: found.definition.name,
        });
      };
      const pushRow = (side: PlayerSide, row: BoardRow) => {
        const key = `row:${side}:${row}`;
        if (seen.has(key)) return;
        seen.add(key);
        specs.push({ kind: "row", side, row });
      };
      for (const item of raw) {
        if (typeof item === "string") {
          pushUnit(findBoardCard(state, item));
        } else if (item && typeof item === "object") {
          const obj = item as Record<string, unknown>;
          if (
            (obj.kind === "row" ||
              (obj.kind === undefined && !obj.instanceId && obj.row !== undefined)) &&
            (obj.side === "p1" || obj.side === "p2") &&
            (obj.row === "melee" || obj.row === "ranged")
          ) {
            pushRow(obj.side, obj.row);
          } else if (
            (obj.kind === undefined || obj.kind === "unit") &&
            typeof obj.instanceId === "string"
          ) {
            pushUnit(findBoardCard(state, obj.instanceId));
          }
        }
      }
      return specs;
    }
  }
}

export function canActivateOrderEntity(card: CardInstance): boolean {
  const ab = card.definition.ability;
  if (!ab || ab.trigger !== "order") return false;
  if (card.statuses.locked) return false;
  if (card.cooldown > 0) return false;
  if (ab.charges !== 0 && card.charges <= 0) return false;
  if (card.playedThisTurn && !ab.zeal) return false;
  return true;
}

export function canActivateLeader(leader: LeaderInstance): boolean {
  const ab = leader.definition.ability;
  if (ab.trigger !== "order") return false;
  if (leader.statuses.locked) return false;
  if (leader.cooldown > 0) return false;
  if (ab.charges !== 0 && leader.charges <= 0) return false;
  return true;
}

export function getLegalPlayCardActions(
  state: MatchState,
  side: PlayerSide,
): Array<Extract<LegalAction, { type: "play_card" }>> {
  if (state.cardPlayedThisTurn) return [];
  const sideState = state.sides[side];
  const actions: Array<Extract<LegalAction, { type: "play_card" }>> = [];

  for (const card of sideState.hand) {
    const ability = card.definition.ability;
    const targeting =
      ability?.trigger === "deploy" ? ability.targeting : "none";
    if (card.definition.type === "special") {
      if (targeting === "none") {
        actions.push({
          type: "play_card",
          cardInstanceId: card.instanceId,
          cardName: card.definition.name,
          cardType: "special",
          validRows: [],
          requiresTarget: false,
        });
      } else {
        const targets = computeValidTargets(state, side, card, targeting, "play");
        if (targets.length > 0) {
          actions.push({
            type: "play_card",
            cardInstanceId: card.instanceId,
            cardName: card.definition.name,
            cardType: "special",
            validRows: [],
            requiresTarget: true,
            validTargets: targets,
          });
        }
      }
      continue;
    }

    // Unit or Artifact
    const deploySide = card.definition.keywords.includes("spy")
      ? opponentSide(side)
      : side;
    const candidateRows: BoardRow[] =
      card.definition.row === "any"
        ? ["melee", "ranged"]
        : [card.definition.row];
    const validRows = candidateRows.filter(
      (r) => state.sides[deploySide].rows[r].length < 9,
    );
    if (validRows.length === 0) continue;

    if (targeting === "none") {
      actions.push({
        type: "play_card",
        cardInstanceId: card.instanceId,
        cardName: card.definition.name,
        cardType: card.definition.type,
        validRows,
        requiresTarget: false,
      });
    } else {
      const targets = computeValidTargets(state, side, card, targeting, "play");
      actions.push({
        type: "play_card",
        cardInstanceId: card.instanceId,
        cardName: card.definition.name,
        cardType: card.definition.type,
        validRows,
        requiresTarget: targets.length > 0,
        validTargets: targets,
      });
    }
  }

  return actions;
}

export function canEndTurn(
  state: MatchState,
  side: PlayerSide,
  hasPlayableCard?: boolean,
): boolean {
  if (state.cardPlayedThisTurn) return true;
  if (!state.turnActionTaken) return false;
  const anyPlayable =
    hasPlayableCard ?? getLegalPlayCardActions(state, side).length > 0;
  return !anyPlayable;
}

export function getLegalActions(
  state: MatchState,
  side: PlayerSide,
): LegalAction[] {
  if (state.phase === "finished") return [];

  const sideState = state.sides[side];

  if (state.phase === "mulligan") {
    if (sideState.mulliganFinished) return [];
    const actions: LegalAction[] = [];
    if (sideState.mulligansRemaining > 0 && sideState.deck.length > 0) {
      for (const card of sideState.hand) {
        actions.push({
          type: "mulligan",
          cardInstanceId: card.instanceId,
          cardName: card.definition.name,
        });
      }
    }
    actions.push({ type: "finish_mulligan" });
    return actions;
  }

  // Playing phase
  if (state.activeSide !== side || sideState.passed) return [];

  const actions: LegalAction[] = [];

  // Orders on board
  for (const row of ["melee", "ranged"] as const) {
    for (const card of sideState.rows[row]) {
      if (!canActivateOrderEntity(card)) continue;
      const targeting = card.definition.ability?.targeting ?? "none";
      if (targeting === "none") {
        actions.push({
          type: "use_order",
          sourceInstanceId: card.instanceId,
          cardName: card.definition.name,
          requiresTarget: false,
        });
      } else {
        const targets = computeValidTargets(state, side, card, targeting, "active");
        if (targets.length > 0) {
          actions.push({
            type: "use_order",
            sourceInstanceId: card.instanceId,
            cardName: card.definition.name,
            requiresTarget: true,
            validTargets: targets,
          });
        }
      }
    }
  }

  // Leader ability
  if (canActivateLeader(sideState.leader)) {
    const targeting = sideState.leader.definition.ability.targeting;
    if (targeting === "none") {
      actions.push({
        type: "use_leader",
        cardName: sideState.leader.definition.name,
        requiresTarget: false,
      });
    } else {
      const targets = computeValidTargets(
        state,
        side,
        sideState.leader,
        targeting,
        "active",
      );
      if (targets.length > 0) {
        actions.push({
          type: "use_leader",
          cardName: sideState.leader.definition.name,
          requiresTarget: true,
          validTargets: targets,
        });
      }
    }
  }

  // Play card from hand
  const playCardActions = getLegalPlayCardActions(state, side);
  actions.push(...playCardActions);

  // Pass (only if no card played and no order/leader used this turn)
  if (!state.cardPlayedThisTurn && !state.turnActionTaken) {
    actions.push({ type: "pass" });
  }

  // End turn
  if (canEndTurn(state, side, playCardActions.length > 0)) {
    actions.push({ type: "end_turn" });
  }

  return actions;
}
