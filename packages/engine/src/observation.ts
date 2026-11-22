import type {
  MatchEvent,
  MatchObservation,
  ObservedAbility,
  ObservedBoardCard,
  ObservedHandCard,
  ObservedLeader,
  ObservedSide,
  ViewerSide,
} from "@opendeck/shared";
import { canActivateLeader, canActivateOrderEntity, getLegalActions } from "./legal-actions.js";
import { effectivePower } from "./power-pipeline.js";
import type { CardInstance, LeaderInstance, MatchState, SideState } from "./types.js";

function toObservedAbility(
  ab: CardInstance["definition"]["ability"],
): ObservedAbility | undefined {
  if (!ab) return undefined;
  return {
    trigger: ab.trigger,
    name: ab.name,
    description: ab.description,
    targeting: ab.targeting,
    charges: ab.charges,
    cooldown: ab.cooldown,
    zeal: ab.zeal,
  };
}

function toObservedBoardCard(
  card: CardInstance,
  isOwnerTurn: boolean,
): ObservedBoardCard {
  return {
    instanceId: card.instanceId,
    cardId: card.definition.id,
    name: card.definition.name,
    title: card.definition.title,
    quote: card.definition.quote,
    type: card.definition.type === "artifact" ? "artifact" : "unit",
    rarity: card.definition.rarity,
    frame: card.definition.frame,
    tags: [...card.tags],
    owner: card.owner,
    row: card.row ?? "melee",
    position: card.position,
    basePower: card.basePower,
    boost: card.boost,
    damage: card.damage,
    auraModifier: card.auraModifier,
    effectivePower: effectivePower(card),
    armor: card.armor,
    statuses: { ...card.statuses },
    charges: card.charges,
    cooldown: card.cooldown,
    locked: card.statuses.locked,
    zeal: Boolean(card.definition.ability?.zeal),
    canActivateOrder: isOwnerTurn && canActivateOrderEntity(card),
    ability: toObservedAbility(card.definition.ability),
    assets: { ...card.definition.assets },
  };
}

function toObservedHandCard(card: CardInstance): ObservedHandCard {
  const def = card.definition;
  return {
    instanceId: card.instanceId,
    cardId: def.id,
    name: def.name,
    title: def.title,
    quote: def.quote,
    type: def.type,
    rarity: def.rarity,
    frame: def.frame,
    tags: [...card.tags],
    keywords: [...def.keywords],
    basePower: def.type === "unit" ? def.basePower : undefined,
    armor: def.type === "unit" ? def.armor : undefined,
    provision: def.provision,
    row: def.type === "special" ? undefined : def.row,
    ability: toObservedAbility(def.ability),
    assets: { ...def.assets },
  };
}

function toObservedLeader(
  leader: LeaderInstance,
  isOwnerTurn: boolean,
): ObservedLeader {
  return {
    instanceId: leader.instanceId,
    cardId: leader.definition.id,
    name: leader.definition.name,
    title: leader.definition.title,
    quote: leader.definition.quote,
    rarity: leader.definition.rarity,
    frame: leader.definition.frame,
    tags: [...leader.tags],
    provisionBonus: leader.definition.provisionBonus,
    ability: toObservedAbility(leader.definition.ability)!,
    charges: leader.charges,
    cooldown: leader.cooldown,
    available: isOwnerTurn && canActivateLeader(leader),
    assets: { ...leader.definition.assets },
  };
}

function toObservedSide(
  state: MatchState,
  sideState: SideState,
  includeHand: boolean,
): ObservedSide {
  const isOwnerTurn =
    state.phase === "playing" &&
    state.activeSide === sideState.side &&
    !sideState.passed;

  const meleeCards = sideState.rows.melee.map((c) =>
    toObservedBoardCard(c, isOwnerTurn),
  );
  const rangedCards = sideState.rows.ranged.map((c) =>
    toObservedBoardCard(c, isOwnerTurn),
  );

  const meleePower = meleeCards.reduce((sum, c) => sum + c.effectivePower, 0);
  const rangedPower = rangedCards.reduce((sum, c) => sum + c.effectivePower, 0);

  return {
    side: sideState.side,
    displayName: sideState.displayName,
    crowns: sideState.crowns,
    passed: sideState.passed,
    totalPower: meleePower + rangedPower,
    rowPowers: {
      melee: meleePower,
      ranged: rangedPower,
    },
    rows: {
      melee: meleeCards,
      ranged: rangedCards,
    },
    leader: toObservedLeader(sideState.leader, isOwnerTurn),
    handCount: sideState.hand.length,
    hand: includeHand ? sideState.hand.map(toObservedHandCard) : undefined,
    deckCount: sideState.deck.length,
    graveyard: sideState.graveyard.map(toObservedHandCard),
    mulligansRemaining: sideState.mulligansRemaining,
    mulliganFinished: sideState.mulliganFinished,
  };
}

const PRIVATE_HAND_EVENT_KEYS = [
  "cardId",
  "cardName",
  "instanceId",
  "returnedCardId",
  "drawnCardId",
  "returnedInstanceId",
  "drawnInstanceId",
] as const;

function isHiddenHandEvent(evt: MatchEvent): boolean {
  if (evt.type === "card_drawn" || evt.type === "mulligan_card") {
    return true;
  }
  if (evt.type === "card_spawned" && evt.payload.zone === "hand") {
    return true;
  }
  return false;
}

export function redactEventForViewer(
  evt: MatchEvent,
  viewerSide: ViewerSide,
): MatchEvent {
  const payload = { ...evt.payload };
  if (
    isHiddenHandEvent(evt) &&
    (evt.actorSide === null || viewerSide !== evt.actorSide)
  ) {
    for (const key of PRIVATE_HAND_EVENT_KEYS) {
      delete payload[key];
    }
  }
  return {
    ...evt,
    payload,
  };
}

export function getObservation(
  state: MatchState,
  viewerSide: ViewerSide,
): MatchObservation {
  const legalActions =
    viewerSide === "spectator" ? [] : getLegalActions(state, viewerSide);

  return {
    matchId: state.matchId,
    round: state.round,
    turn: state.turn,
    phase: state.phase,
    activeSide: state.activeSide,
    viewerSide,
    winnerSide: state.winnerSide,
    turnActionTaken: state.turnActionTaken,
    cardPlayedThisTurn: state.cardPlayedThisTurn,
    rounds: state.rounds.map((r) => ({ ...r })),
    p1: toObservedSide(state, state.sides.p1, viewerSide === "p1"),
    p2: toObservedSide(state, state.sides.p2, viewerSide === "p2"),
    legalActions,
    recentEvents: state.events
      .slice(-25)
      .map((evt) => redactEventForViewer(evt, viewerSide)),
  };
}
