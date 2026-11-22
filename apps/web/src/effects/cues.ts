import type {
  BoardRow,
  CardDefinition,
  MatchEvent,
  MatchObservation,
  ObservedBoardCard,
  PlayerSide,
} from "@opendeck/shared";
import type { CardVoiceTrigger } from "./audio.js";
import { rarityPresentation, type RarityPresentation } from "./rarity.js";

export type CueKind =
  | "play"
  | "damage"
  | "boost"
  | "heal"
  | "destroy"
  | "banish"
  | "move"
  | "status"
  | "leader"
  | "order"
  | "round"
  | "match"
  | "vfx"
  | "sfx";

export interface EffectCue {
  id: string;
  seq: number;
  kind: CueKind;
  side: PlayerSide | null;
  /** A card instance that is already public on the board, when there is one. */
  targetId?: string;
  /** Row anchor for effects that target a whole row. */
  row?: BoardRow;
  vfxType?: string;
  soundKey: string;
  cardId?: string;
  voiceTrigger?: CardVoiceTrigger;
  rarity: RarityPresentation;
  /** 0..1, used to scale the particle burst. */
  intensity: number;
}

export type CardDefinitionIndex = Record<string, CardDefinition>;

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function asSide(value: unknown): PlayerSide | undefined {
  return value === "p1" || value === "p2" ? value : undefined;
}

function asRow(value: unknown): BoardRow | undefined {
  return value === "melee" || value === "ranged" ? value : undefined;
}

export function visibleBoardCard(
  observation: MatchObservation | null,
  instanceId: string | undefined,
): ObservedBoardCard | undefined {
  if (!observation || !instanceId) return undefined;
  for (const side of ["p1", "p2"] as const) {
    for (const row of ["melee", "ranged"] as const) {
      const found = observation[side].rows[row].find(
        (card) => card.instanceId === instanceId,
      );
      if (found) return found;
    }
  }
  return undefined;
}

function cardRarity(
  cardId: string | undefined,
  observation: MatchObservation | null,
  cards: CardDefinitionIndex,
  targetId?: string,
): RarityPresentation {
  const boardCard = visibleBoardCard(observation, targetId);
  if (boardCard) return rarityPresentation(boardCard.rarity);
  if (cardId && cards[cardId]) return rarityPresentation(cards[cardId].rarity);
  return rarityPresentation("common");
}

interface CueSeed {
  kind: CueKind;
  side: PlayerSide | null;
  targetId?: string;
  row?: BoardRow;
  vfxType?: string;
  soundKey: string;
  cardId?: string;
  voiceTrigger?: CardVoiceTrigger;
  intensity?: number;
}

function cueFromEvent(
  event: MatchEvent,
  observation: MatchObservation | null,
  cards: CardDefinitionIndex,
): CueSeed | null {
  const payload = event.payload ?? {};
  const targetId = asString(payload.instanceId) ?? asString(payload.targetId);
  const cardId = asString(payload.cardId);
  const payloadSide =
    asSide(payload.boardSide) ??
    asSide(payload.side) ??
    asSide(payload.owner) ??
    undefined;
  const side = event.actorSide ?? payloadSide ?? null;
  const row = asRow(payload.row);

  switch (event.type) {
    case "card_played":
      return {
        kind: "play",
        side,
        targetId,
        row,
        soundKey: "card:play",
        cardId,
        voiceTrigger: "play",
        intensity: 0.7,
      };
    case "card_spawned":
      // Hand spawns are hidden from the opponent. Only a public board spawn
      // deserves a table cue.
      if (payload.zone !== "board") return null;
      return {
        kind: "play",
        side,
        targetId,
        row,
        soundKey: "card:play",
        cardId,
        intensity: 0.55,
      };
    case "order_activated":
      return {
        kind: "order",
        side,
        targetId,
        soundKey: "order:activate",
        cardId,
        voiceTrigger: "active",
        intensity: 0.55,
      };
    case "leader_activated":
      return {
        kind: "leader",
        side,
        targetId,
        soundKey: "leader:activate",
        cardId,
        voiceTrigger: "active",
        intensity: 0.8,
      };
    case "card_destroyed":
      return {
        kind: "destroy",
        side,
        targetId,
        soundKey: "card:destroy",
        cardId,
        voiceTrigger: "destroy",
        intensity: 0.9,
      };
    case "card_banished":
      return {
        kind: "banish",
        side,
        targetId,
        soundKey: "card:destroy",
        cardId,
        intensity: 0.75,
      };
    case "card_damaged":
      return {
        kind: "damage",
        side,
        targetId,
        soundKey: "card:damage",
        cardId,
        intensity: 0.45,
      };
    case "card_boosted":
      return {
        kind: "boost",
        side,
        targetId,
        soundKey: "card:boost",
        cardId,
        intensity: 0.4,
      };
    case "card_healed":
      return {
        kind: "heal",
        side,
        targetId,
        soundKey: "card:heal",
        cardId,
        intensity: 0.4,
      };
    case "card_strengthened":
    case "card_weakened":
    case "armor_gained":
      return {
        kind: "status",
        side,
        targetId,
        soundKey: "card:boost",
        cardId,
        intensity: 0.35,
      };
    case "card_moved":
      return {
        kind: "move",
        side,
        targetId,
        row,
        soundKey: "card:draw",
        cardId,
        intensity: 0.3,
      };
    case "status_applied":
      return {
        kind: "status",
        side,
        targetId,
        soundKey:
          payload.status === "shield" ? "vfx:shield_pop" : "card:boost",
        cardId,
        intensity: 0.35,
      };
    case "status_removed":
      return {
        kind: "status",
        side,
        targetId,
        soundKey: "vfx:shield_pop",
        cardId,
        intensity: 0.35,
      };
    case "round_started":
      return {
        kind: "round",
        side: null,
        soundKey: "round:start",
        intensity: 0.9,
      };
    case "round_ended":
      return {
        kind: "round",
        side: null,
        soundKey: "round:end",
        intensity: 1,
      };
    case "match_finished":
      return {
        kind: "match",
        side: null,
        soundKey: "match:finish",
        intensity: 1,
      };
    case "vfx_emitted": {
      const vfxType = asString(payload.vfxType);
      if (!vfxType) return null;
      const large =
        vfxType === "meteor" || vfxType === "lightning" || vfxType === "rally_wave";
      return {
        kind: "vfx",
        side,
        targetId,
        row,
        vfxType,
        soundKey: `vfx:${vfxType}`,
        intensity: large ? 1 : 0.55,
      };
    }
    case "sfx_played": {
      const soundKey = asString(payload.soundKey);
      if (!soundKey) return null;
      return {
        kind: "sfx",
        side,
        targetId,
        soundKey,
        cardId,
        intensity: 0.4,
      };
    }
    // Draws, mulligans, auras and script logs carry no table cue. In
    // particular, a hidden draw must not create an asset request or a sound.
    case "card_drawn":
    case "mulligan_card":
    case "mulligan_finished":
    case "aura_updated":
    case "lua_log":
    case "lua_error":
    case "match_started":
    case "turn_started":
    case "turn_ended":
    case "player_passed":
    default:
      return null;
  }
}

/**
 * Convert authoritative match events into presentation cues. The events are
 * already redacted for the viewer by the server; this function deliberately
 * ignores hidden-information events and never looks inside an opponent hand.
 */
export function deriveEffectCues(
  events: MatchEvent[],
  observation: MatchObservation | null,
  cards: CardDefinitionIndex,
): EffectCue[] {
  const cues: EffectCue[] = [];
  const sorted = [...events].sort((a, b) => a.seq - b.seq);
  for (const event of sorted) {
    const seed = cueFromEvent(event, observation, cards);
    if (!seed) continue;
    const rarity = cardRarity(seed.cardId, observation, cards, seed.targetId);
    cues.push({
      id: `${event.seq}:${event.type}:${seed.targetId ?? seed.vfxType ?? ""}`,
      seq: event.seq,
      kind: seed.kind,
      side: seed.side,
      targetId: seed.targetId,
      row: seed.row,
      vfxType: seed.vfxType,
      soundKey: seed.soundKey,
      cardId: seed.cardId,
      voiceTrigger: seed.voiceTrigger,
      rarity,
      intensity: Math.max(0, Math.min(1, seed.intensity ?? 0.5)),
    });
  }
  return cues;
}

export function newestSeq(events: MatchEvent[]): number {
  return events.reduce((max, event) => Math.max(max, event.seq), -1);
}

/** Cues are cheap; a short cap keeps a spam burst from flooding the layer. */
export const MAX_LIVE_CUES = 16;

/**
 * Per-match cursor for presentation cues. The first call for a match treats
 * the supplied events as on-screen history; only later event sequences can
 * produce effects. A new match id starts a new cursor, so a reload never
 * replays old sounds or spends reveal budget on earlier hidden draws.
 */
export class CueTimeline {
  private matchId: string | null = null;
  private lastSeq: number | null = null;

  get activeMatchId(): string | null {
    return this.matchId;
  }

  reset(): void {
    this.matchId = null;
    this.lastSeq = null;
  }

  take(
    observation: MatchObservation | null,
    events: MatchEvent[],
    cards: CardDefinitionIndex,
  ): EffectCue[] {
    const nextMatchId = observation?.matchId ?? null;
    if (this.matchId !== nextMatchId) {
      this.matchId = nextMatchId;
      this.lastSeq = newestSeq(events);
      return [];
    }
    if (this.lastSeq === null) {
      this.lastSeq = newestSeq(events);
      return [];
    }
    const cutoff = this.lastSeq;
    const fresh = events.filter((event) => event.seq > cutoff);
    if (fresh.length === 0) return [];
    this.lastSeq = Math.max(cutoff, newestSeq(fresh));
    return deriveEffectCues(fresh, observation, cards);
  }
}
