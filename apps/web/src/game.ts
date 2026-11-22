import type {
  ActionTarget,
  BoardRow,
  CardDefinition,
  LegalAction,
  MatchActionInput,
  MatchEvent,
  MatchObservation,
  ObservedBoardCard,
  ObservedHandCard,
  TargetSpec,
  ViewerSide,
} from "@opendeck/shared";

export type PlayCardAction = Extract<LegalAction, { type: "play_card" }>;
export type UseOrderAction = Extract<LegalAction, { type: "use_order" }>;
export type UseLeaderAction = Extract<LegalAction, { type: "use_leader" }>;

export type Selection =
  | { kind: "play"; action: PlayCardAction; row?: BoardRow; target?: TargetSpec }
  | { kind: "order"; action: UseOrderAction; target?: TargetSpec }
  | { kind: "leader"; action: UseLeaderAction; target?: TargetSpec };

export type CardDefinitionIndex = Record<string, CardDefinition>;

export function cardPackId(cardId: string): string {
  const split = cardId.indexOf(":");
  return split > 0 ? cardId.slice(0, split) : cardId;
}

export type AssetUrlResolver = (
  packId: string,
  relativePath: string,
) => string | null;

let devAssetUrlResolver: AssetUrlResolver | null = null;

/**
 * Development-only asset switch used by the kitchen sink. It is installed by
 * `src/dev/gallery-assets.ts` before the gallery mounts and never by the real
 * client, so normal pack art still goes through the authenticated asset API.
 * The resolver is allowlisted; returning null falls back to that API.
 */
export function setAssetUrlResolverForDev(
  resolver: AssetUrlResolver | null,
): void {
  devAssetUrlResolver = resolver;
}

export function assetUrl(packId: string, relativePath: string): string {
  const resolved = devAssetUrlResolver?.(packId, relativePath);
  if (resolved) return resolved;
  const safePath = relativePath
    .split("/")
    .filter((part) => part.length > 0)
    .map((part) => encodeURIComponent(part))
    .join("/");
  return `/api/v1/assets/${encodeURIComponent(packId)}/${safePath}`;
}

export function cardPortraitUrl(
  cardId: string,
  assets?: { portrait?: string },
): string | null {
  if (!assets?.portrait) return null;
  return assetUrl(cardPackId(cardId), assets.portrait);
}

export function targetKey(target: TargetSpec): string {
  return target.kind === "unit"
    ? `unit:${target.instanceId}`
    : `row:${target.side}:${target.row}`;
}

export function targetToActionTarget(target: TargetSpec): ActionTarget {
  return target.kind === "unit"
    ? { kind: "unit", instanceId: target.instanceId }
    : { kind: "row", side: target.side, row: target.row };
}

export function selectionTargets(selection: Selection | null): TargetSpec[] {
  if (!selection || selection.kind === "order" || selection.kind === "leader") {
    return selection?.action.validTargets ?? [];
  }
  return selection.action.validTargets ?? [];
}

export function selectionValidRows(selection: Selection | null): BoardRow[] {
  return selection?.kind === "play" ? selection.action.validRows : [];
}

export function findSelection(
  observation: MatchObservation | null,
  selection: Selection | null,
): Selection | null {
  if (!observation || !selection) return null;
  const { action } = selection;
  const legal = observation.legalActions.find((candidate) => {
    if (candidate.type !== action.type) return false;
    if (action.type === "play_card") {
      return candidate.type === "play_card" &&
        candidate.cardInstanceId === action.cardInstanceId;
    }
    if (action.type === "use_order") {
      return candidate.type === "use_order" &&
        candidate.sourceInstanceId === action.sourceInstanceId;
    }
    return candidate.type === "use_leader";
  });
  if (!legal) return null;
  let next: Selection;
  if (selection.kind === "play" && legal.type === "play_card") {
    next = { ...selection, action: legal };
    if (next.row && !legal.validRows.includes(next.row)) {
      next = { ...next, row: undefined };
    }
  } else if (selection.kind === "order" && legal.type === "use_order") {
    next = { ...selection, action: legal };
  } else if (selection.kind === "leader" && legal.type === "use_leader") {
    next = { ...selection, action: legal };
  } else {
    return null;
  }
  const validTargets =
    next.kind === "play" || next.kind === "order" || next.kind === "leader"
      ? next.action.validTargets ?? []
      : [];
  if (
    next.target &&
    !validTargets.some((target) => targetKey(target) === targetKey(next.target!))
  ) {
    next = { ...next, target: undefined };
  }
  return next;
}

export function handCardFor(
  observation: MatchObservation,
  viewerSide: ViewerSide,
  cardInstanceId: string,
): ObservedHandCard | undefined {
  if (viewerSide === "spectator") return undefined;
  return observation[viewerSide].hand?.find(
    (card) => card.instanceId === cardInstanceId,
  );
}

export function boardCardFor(
  observation: MatchObservation,
  instanceId: string,
): ObservedBoardCard | undefined {
  for (const side of ["p1", "p2"] as const) {
    for (const row of ["melee", "ranged"] as const) {
      const card = observation[side].rows[row].find(
        (candidate) => candidate.instanceId === instanceId,
      );
      if (card) return card;
    }
  }
  return undefined;
}

export function effectiveSideName(
  observation: MatchObservation,
  side: "p1" | "p2",
  viewerSide: ViewerSide,
): string {
  if (side === viewerSide) return "You";
  if (viewerSide === "spectator") return observation[side].displayName;
  return observation[side].displayName;
}

export function matchResultLabel(
  observation: MatchObservation,
  viewerSide: ViewerSide,
): { title: string; detail: string } {
  if (!observation.winnerSide || observation.winnerSide === "draw") {
    return {
      title: "A draw",
      detail: "Neither side gave ground. The table stays level.",
    };
  }
  if (viewerSide === "spectator") {
    const winnerSide = observation.winnerSide;
    const name =
      observation[winnerSide].displayName || winnerSide;
    return { title: `${name} wins`, detail: "The crown is claimed." };
  }
  if (observation.winnerSide === viewerSide) {
    return {
      title: "Victory",
      detail: "Two crowns are yours. The table is settled.",
    };
  }
  return {
    title: "Defeat",
    detail: "The last crown slips away. There is always a rematch.",
  };
}

export function describeEvent(
  event: MatchEvent,
  observation: MatchObservation | null,
  viewerSide: ViewerSide,
  cards: CardDefinitionIndex,
): string | null {
  const payload = event.payload ?? {};
  const actor =
    event.actorSide === null
      ? "The table"
      : event.actorSide === viewerSide
        ? "You"
        : observation
          ? observation[event.actorSide].displayName
          : event.actorSide;
  const cardName = (key = "cardId"): string => {
    const id = payload[key];
    if (typeof id !== "string") return "a card";
    return cards[id]?.name ?? id.split(":").pop() ?? "a card";
  };
  const unitName = (): string => {
    const id =
      typeof payload.instanceId === "string" ? payload.instanceId : null;
    if (id && observation) {
      const card = boardCardFor(observation, id);
      if (card) return card.name;
    }
    return cardName();
  };
  const count = (key = "amount"): number => {
    const value = payload[key];
    return typeof value === "number" ? value : 0;
  };

  switch (event.type) {
    case "match_started":
      return "The duel begins. Three rounds, two crowns.";
    case "round_started":
      return `Round ${event.round} begins.`;
    case "round_ended": {
      const winner = payload.winnerSide;
      return winner === "tie"
        ? `Round ${event.round} is tied. Both sides take a crown.`
        : `Round ${event.round} goes to ${
            winner === viewerSide
              ? "you"
              : winner === "p1" || winner === "p2"
                ? observation?.[winner]?.displayName ?? winner
                : "the table"
          }.`;
    }
    case "match_finished":
      return "The match is over.";
    case "mulligan_card":
      return `${actor} swaps a card.`;
    case "mulligan_finished":
      return `${actor} keep${actor === "You" ? "" : "s"} the hand.`;
    case "turn_started":
      return `${actor} ${actor === "You" ? "take" : "takes"} the turn.`;
    case "turn_ended":
      return `${actor} end${actor === "You" ? "" : "s"} the turn.`;
    case "player_passed":
      return `${actor} ${actor === "You" ? "pass" : "passes"}.`;
    case "card_played":
      return `${actor} deploy${actor === "You" ? "" : "s"} ${cardName()}.`;
    case "order_activated":
      return `${cardName()} uses its order.`;
    case "leader_activated":
      return `${actor} ${actor === "You" ? "call" : "calls"} ${cardName()}'s leader ability.`;
    case "card_drawn":
      return null;
    case "card_spawned":
      return `${cardName()} enters the board.`;
    case "card_moved":
      return `${unitName()} shifts rows.`;
    case "card_destroyed":
      return `${unitName()} is destroyed.`;
    case "card_banished":
      return `${unitName()} is banished.`;
    case "card_damaged":
      return `${unitName()} takes ${count() || "damage"}.`;
    case "card_boosted":
      return `${unitName()} gains ${count() || "power"}.`;
    case "card_healed":
      return `${unitName()} is healed.`;
    case "card_strengthened":
      return `${unitName()} is strengthened.`;
    case "card_weakened":
      return `${unitName()} is weakened.`;
    case "armor_gained":
      return `${unitName()} gains armor.`;
    case "status_applied": {
      const status = payload.status;
      return `${unitName()} gains ${typeof status === "string" ? status : "a status"}.`;
    }
    case "status_removed":
      return `${unitName()} is cleansed.`;
    case "aura_updated":
      return null;
    case "vfx_emitted":
    case "sfx_played":
      return null;
    case "lua_log":
      return null;
    case "lua_error":
      return `A card script stumbles: ${
        typeof payload.message === "string" ? payload.message : "unknown error"
      }`;
    default:
      return null;
  }
}

export function eventTone(event: MatchEvent): string {
  switch (event.type) {
    case "card_destroyed":
    case "card_banished":
    case "card_damaged":
    case "lua_error":
      return "danger";
    case "card_boosted":
    case "card_healed":
    case "round_ended":
    case "match_finished":
      return "gold";
    case "card_played":
    case "order_activated":
    case "leader_activated":
      return "bright";
    default:
      return "muted";
  }
}

export function sidePower(observation: MatchObservation, side: "p1" | "p2"): number {
  return observation[side].totalPower;
}

export interface PendingActionState {
  action: MatchActionInput;
  matchId: string;
  viewerSide: ViewerSide;
  sinceSeq: number;
  turn: number;
}

const EXPECTED_ACTION_EVENTS: Record<
  MatchActionInput["type"],
  MatchEvent["type"][]
> = {
  mulligan: ["mulligan_card", "mulligan_finished"],
  finish_mulligan: ["mulligan_finished"],
  play_card: ["card_played"],
  use_order: ["order_activated"],
  use_leader: ["leader_activated"],
  pass: ["player_passed"],
  end_turn: ["turn_ended", "round_ended", "round_started", "match_finished"],
};

export function pendingActionHasOwnEvent(
  pending: PendingActionState,
  events: MatchEvent[],
): boolean {
  const expected = EXPECTED_ACTION_EVENTS[pending.action.type];
  return events.some(
    (event) =>
      event.seq > pending.sinceSeq &&
      event.actorSide === pending.viewerSide &&
      expected.includes(event.type),
  );
}

/**
 * The action lock must survive state broadcasts caused by the other player.
 * It clears only when the viewer's own action event appears, or when the
 * viewer-specific observation proves the action landed.
 */
export function pendingActionResolved(
  pending: PendingActionState,
  observation: MatchObservation,
): boolean {
  if (pending.matchId !== observation.matchId) return true;
  if (pendingActionHasOwnEvent(pending, observation.recentEvents ?? [])) {
    return true;
  }
  if (observation.viewerSide === "spectator") return true;
  const side = observation.viewerSide;
  const own = observation[side];
  const action = pending.action;
  switch (action.type) {
    case "mulligan":
      return (
        own.mulliganFinished ||
        !(own.hand ?? []).some(
          (card) => card.instanceId === action.cardInstanceId,
        )
      );
    case "finish_mulligan":
      return own.mulliganFinished;
    case "play_card":
      return !(own.hand ?? []).some(
        (card) => card.instanceId === action.cardInstanceId,
      );
    case "pass":
      return own.passed;
    case "end_turn":
      return (
        observation.activeSide !== side ||
        observation.turn !== pending.turn
      );
    default:
      return false;
  }
}
