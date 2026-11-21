import type {
  BoardRow,
  CardDefinition,
  LeaderCardDefinition,
  MatchEvent,
  MatchEventType,
  MatchMode,
  MatchPhase,
  PlayerSide,
  RoundResult,
  SandboxLogEntry,
  StatusMap,
} from "@opendeck/shared";
import type { LuaSandbox } from "./lua-sandbox.js";
import type { PackRegistry } from "./pack-loader.js";
import type { SeededPrng } from "./prng.js";

export interface CardInstance {
  instanceId: string;
  definition: Exclude<CardDefinition, LeaderCardDefinition>;
  owner: PlayerSide;
  zone: "deck" | "hand" | "board" | "graveyard" | "banished";
  row: BoardRow | null;
  position: number;
  basePower: number;
  boost: number;
  damage: number;
  auraModifier: number;
  armor: number;
  statuses: StatusMap;
  tags: string[];
  charges: number;
  cooldown: number;
  playedThisTurn: boolean;
  meta: Record<string, unknown>;
}

export interface LeaderInstance {
  instanceId: string;
  definition: LeaderCardDefinition;
  owner: PlayerSide;
  charges: number;
  cooldown: number;
  statuses: StatusMap;
  tags: string[];
  meta: Record<string, unknown>;
}

export interface SideState {
  side: PlayerSide;
  displayName: string;
  deckId?: string;
  leader: LeaderInstance;
  deck: CardInstance[];
  hand: CardInstance[];
  rows: {
    melee: CardInstance[];
    ranged: CardInstance[];
  };
  graveyard: CardInstance[];
  banished: CardInstance[];
  crowns: number;
  passed: boolean;
  mulligansRemaining: number;
  mulliganFinished: boolean;
}

export interface CardTelemetryMutable {
  timesPlayed: number;
  damageDealt: number;
  boostGiven: number;
}

export interface PlayerTelemetryMutable {
  roundsWon: number;
  roundsLost: number;
  highestRoundPower: number;
  damageDealt: number;
  boostGiven: number;
  cardsPlayed: number;
  emotesSent: number;
  cardStats: Map<string, CardTelemetryMutable>;
}

export interface MatchState {
  matchId: string;
  mode: MatchMode;
  registry: PackRegistry;
  sandbox: LuaSandbox;
  prng: SeededPrng;
  phase: MatchPhase;
  round: number;
  turn: number;
  roundStarterSide: PlayerSide;
  activeSide: PlayerSide | null;
  winnerSide: PlayerSide | "draw" | null;
  turnActionTaken: boolean;
  cardPlayedThisTurn: boolean;
  nextInstanceNum: number;
  nextEventSeq: number;
  rounds: RoundResult[];
  sides: {
    p1: SideState;
    p2: SideState;
  };
  events: MatchEvent[];
  pendingEvents: MatchEvent[];
  telemetry: {
    p1: PlayerTelemetryMutable;
    p2: PlayerTelemetryMutable;
  };
  startedAt: string;
  finishedAt?: string;
  auraRecomputing: boolean;
  disposed: boolean;
}

export type MatchSession = MatchState;

export interface PlayerSetupInput {
  deckId?: string;
  displayName?: string;
  leaderCardId: string;
  cardIds: string[];
}

export interface CreateMatchOptions {
  matchId?: string;
  mode?: MatchMode;
  seed?: string | number;
  firstPlayer?: PlayerSide | "coin_flip";
  skipMulligan?: boolean;
  registry: PackRegistry;
  p1: PlayerSetupInput;
  p2: PlayerSetupInput;
}

export interface SpawnCardOptions {
  side: PlayerSide;
  cardId: string;
  zone?: "board" | "hand";
  row?: BoardRow;
  position?: number;
  triggerOnPlay?: boolean;
}

export interface EmitEventFn {
  (
    type: MatchEventType,
    actorSide: PlayerSide | null,
    payload: Record<string, unknown>,
  ): MatchEvent;
}

export interface SandboxLogSink {
  getLogs(): SandboxLogEntry[];
}
