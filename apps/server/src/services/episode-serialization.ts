import crypto from "node:crypto";
import {
  canonicalJson,
  ENGINE_VERSION,
  type MatchSession,
  type MatchState,
} from "@opendeck/engine";
import {
  MatchEventTypeSchema,
  type MatchEvent,
  type MatchObservation,
  type PlayerSide,
  type ViewerSide,
} from "@opendeck/shared";
import type {
  EpisodeEventRow,
  EpisodeRow,
  EpisodeSeatRow,
} from "../db/repos/episodes-repo.js";
import { SERVER_VERSION } from "../version.js";

export const DATASET_SCHEMA_VERSION = 1;
export const DATASET_FORMAT = "opendeck-episode-jsonl";
export const RULES_VERSION = 1;
export const BOT_POLICY_VERSION = 1;

export function sha256Hex(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

export function canonicalSha256(value: unknown): string {
  return `sha256:${sha256Hex(canonicalJson(value))}`;
}

export function newEpisodeId(): string {
  return `ep_${crypto.randomUUID()}`;
}

export function playerPseudonym(saltHex: string, userId: string): string {
  return `pl_${crypto
    .createHmac("sha256", Buffer.from(saltHex, "hex"))
    .update(userId)
    .digest("hex")
    .slice(0, 24)}`;
}

function sanitizeSide(
  observation: MatchObservation,
  side: "p1" | "p2",
): void {
  observation[side] = {
    ...observation[side],
    displayName: side === "p1" ? "P1" : "P2",
  };
}

/**
 * Remove the only user-authored strings and the duplicated recent-event tail.
 * Everything the viewer could see at decision time remains.
 */
export function sanitizeObservation(
  observation: MatchObservation,
): MatchObservation {
  const copy = JSON.parse(JSON.stringify(observation)) as MatchObservation;
  sanitizeSide(copy, "p1");
  sanitizeSide(copy, "p2");
  copy.recentEvents = [];
  return copy;
}

export interface DecisionObservations {
  p1: MatchObservation;
  p2: MatchObservation;
  sha256: string;
}

export function captureDecisionObservations(
  session: MatchSession,
  getObservation: (session: MatchSession, viewer: ViewerSide) => MatchObservation,
): DecisionObservations {
  const p1 = sanitizeObservation(getObservation(session, "p1"));
  const p2 = sanitizeObservation(getObservation(session, "p2"));
  return {
    p1,
    p2,
    sha256: canonicalSha256({ p1, p2 }),
  };
}

function projectCard(card: MatchState["sides"]["p1"]["deck"][number]) {
  return {
    instanceId: card.instanceId,
    cardId: card.definition.id,
    row: card.row,
    position: card.position,
    basePower: card.basePower,
    boost: card.boost,
    damage: card.damage,
    auraModifier: card.auraModifier,
    armor: card.armor,
    statuses: { ...card.statuses },
    tags: [...card.tags],
    charges: card.charges,
    cooldown: card.cooldown,
  };
}

function projectLeader(leader: MatchState["sides"]["p1"]["leader"]) {
  return {
    instanceId: leader.instanceId,
    cardId: leader.definition.id,
    charges: leader.charges,
    cooldown: leader.cooldown,
    statuses: { ...leader.statuses },
  };
}

function projectSide(side: MatchState["sides"]["p1"]) {
  return {
    leader: projectLeader(side.leader),
    deck: side.deck.map(projectCard),
    hand: side.hand.map(projectCard),
    rows: {
      melee: side.rows.melee.map(projectCard),
      ranged: side.rows.ranged.map(projectCard),
    },
    graveyard: side.graveyard.map(projectCard),
    banished: side.banished.map(projectCard),
    crowns: side.crowns,
    passed: side.passed,
    mulligansRemaining: side.mulligansRemaining,
    mulliganFinished: side.mulliganFinished,
  };
}

/**
 * Stable replay projection. Excludes wall-clock timestamps, telemetry, the
 * registry and path-bearing fields so hashes compare across processes.
 */
export function projectFinalState(session: MatchSession): Record<string, unknown> {
  return {
    phase: session.phase,
    round: session.round,
    turn: session.turn,
    winnerSide: session.winnerSide,
    activeSide: session.activeSide,
    turnActionTaken: session.turnActionTaken,
    cardPlayedThisTurn: session.cardPlayedThisTurn,
    rounds: session.rounds.map((round) => ({ ...round })),
    nextInstanceNum: session.nextInstanceNum,
    nextEventSeq: session.nextEventSeq,
    prngState: session.prng.getState(),
    p1: projectSide(session.sides.p1),
    p2: projectSide(session.sides.p2),
  };
}

export function finalStateHash(session: MatchSession): string {
  return canonicalSha256(projectFinalState(session));
}

export interface EpisodeRules {
  engineVersion: string;
  serverVersion: string;
  buildId: string;
  rulesVersion: number;
  datasetSchemaVersion: number;
  contentSha256: string;
}

export function buildRules(contentSha256: string, buildId: string): EpisodeRules {
  return {
    engineVersion: ENGINE_VERSION,
    serverVersion: SERVER_VERSION,
    buildId,
    rulesVersion: RULES_VERSION,
    datasetSchemaVersion: DATASET_SCHEMA_VERSION,
    contentSha256,
  };
}

export interface InitialStateInput {
  episodeId: string;
  matchId: string;
  kind: "pvp" | "bot" | "sandbox";
  mode: "pvp" | "bot" | "sandbox";
  seed: string;
  firstPlayer: PlayerSide | "coin_flip";
  resolvedStarterSide: PlayerSide;
  skipMulligan: boolean;
  p1: {
    deckId?: string;
    leaderCardId: string;
    cardIds: string[];
  };
  p2: {
    deckId?: string;
    leaderCardId: string;
    cardIds: string[];
  };
  contentSha256: string;
  rules: EpisodeRules;
  startedAt: string;
  sandboxMode?: "control_both" | "vs_bot";
}

export function buildInitialState(input: InitialStateInput): Record<string, unknown> {
  return {
    schemaVersion: DATASET_SCHEMA_VERSION,
    episodeId: input.episodeId,
    matchId: input.matchId,
    kind: input.kind,
    mode: input.mode,
    ...(input.kind === "sandbox" && input.sandboxMode
      ? { sandboxMode: input.sandboxMode }
      : {}),
    seed: input.seed,
    firstPlayer: input.firstPlayer,
    resolvedStarterSide: input.resolvedStarterSide,
    skipMulligan: input.skipMulligan,
    p1: {
      deckId: input.p1.deckId ?? null,
      displayName: "P1",
      leaderCardId: input.p1.leaderCardId,
      cardIds: [...input.p1.cardIds],
    },
    p2: {
      deckId: input.p2.deckId ?? null,
      displayName: "P2",
      leaderCardId: input.p2.leaderCardId,
      cardIds: [...input.p2.cardIds],
    },
    contentSha256: input.contentSha256,
    rules: input.rules,
    startedAt: input.startedAt,
  };
}

export interface EpisodeOutcome {
  winnerSide: PlayerSide | "draw" | null;
  result: Record<PlayerSide, "win" | "loss" | "draw">;
  crowns: Record<PlayerSide, number>;
  rounds: unknown[];
  finishedAt: string | null;
}

function resultFor(
  winnerSide: PlayerSide | "draw" | null,
  side: PlayerSide,
): "win" | "loss" | "draw" {
  if (winnerSide === "draw" || winnerSide === null) return "draw";
  return winnerSide === side ? "win" : "loss";
}

export function buildOutcome(session: MatchSession): EpisodeOutcome {
  return {
    winnerSide: session.winnerSide,
    result: {
      p1: resultFor(session.winnerSide, "p1"),
      p2: resultFor(session.winnerSide, "p2"),
    },
    crowns: {
      p1: session.sides.p1.crowns,
      p2: session.sides.p2.crowns,
    },
    rounds: session.rounds.map((round) => ({ ...round })),
    finishedAt: session.finishedAt ?? null,
  };
}

export function terminalObservations(
  session: MatchSession,
  getObservation: (session: MatchSession, viewer: ViewerSide) => MatchObservation,
): { p1: MatchObservation; p2: MatchObservation; spectator: MatchObservation } {
  return {
    p1: sanitizeObservation(getObservation(session, "p1")),
    p2: sanitizeObservation(getObservation(session, "p2")),
    spectator: sanitizeObservation(getObservation(session, "spectator")),
  };
}

export interface EpisodeView {
  view: "truth" | "seat";
  seat?: "p1" | "p2" | "spectator";
}

export function labelStatus(row: EpisodeRow): "completed" | "partial" | "interrupted" {
  if (row.status === "completed") return "completed";
  if (row.status === "interrupted") return "interrupted";
  return "partial";
}

function seatRecord(seat: EpisodeSeatRow, view: EpisodeView): Record<string, unknown> {
  if (view.view === "truth") {
    return {
      seat: seat.seat,
      role: seat.role,
      playerPseudonym: seat.playerPseudonym,
      deckId: seat.deckId,
      leaderCardId: seat.leaderCardId,
      cardIds: JSON.parse(seat.cardIdsJson) as string[],
      ...(seat.botPolicy ? { botPolicy: seat.botPolicy } : {}),
      ...(seat.botPolicyVersion !== null
        ? { botPolicyVersion: seat.botPolicyVersion }
        : {}),
      ...(seat.botDifficulty ? { botDifficulty: seat.botDifficulty } : {}),
    };
  }
  // Seat view must not expose the other seat's deck, and never needs card ids.
  return {
    seat: seat.seat,
    role: seat.role,
    ...(seat.botPolicy ? { botPolicy: seat.botPolicy } : {}),
    ...(seat.botPolicyVersion !== null
      ? { botPolicyVersion: seat.botPolicyVersion }
      : {}),
  };
}

export function buildEpisodeRecord(
  row: EpisodeRow,
  seats: EpisodeSeatRow[],
  view: EpisodeView,
): Record<string, unknown> {
  return {
    type: "episode",
    schemaVersion: row.schemaVersion,
    episodeId: row.id,
    matchId: row.matchId,
    kind: row.kind,
    mode: row.kind,
    parentEpisodeId: row.parentEpisodeId,
    status: labelStatus(row),
    interruptionReason: row.interruptionReason,
    rankedEligible: row.rankedEligible,
    recordingStatus: row.recordingStatus,
    recordingError: row.recordingError,
    startedAt: row.startedAt,
    endedAt: row.endedAt,
    ...(view.view === "truth"
      ? {
          seed: row.seed,
          firstPlayer: initialFirstPlayer(row),
          rules: JSON.parse(row.rulesJson) as unknown,
        }
      : {}),
    seats: seats.map((seat) => seatRecord(seat, view)),
  };
}

function initialFirstPlayer(row: EpisodeRow): unknown {
  try {
    return (JSON.parse(row.initialStateJson) as { firstPlayer?: unknown })
      .firstPlayer;
  } catch {
    return null;
  }
}

export function buildInitialStateRecord(row: EpisodeRow): Record<string, unknown> {
  const state = JSON.parse(row.initialStateJson) as unknown;
  const observations = JSON.parse(row.initialObservationsJson) as Record<
    "p1" | "p2",
    MatchObservation
  >;
  return {
    type: "initial_state",
    schemaVersion: row.schemaVersion,
    episodeId: row.id,
    initialStateSha256: row.initialStateSha256,
    initialObservationsSha256: canonicalSha256({
      p1: observations.p1,
      p2: observations.p2,
    }),
    state,
  };
}

export function buildInitialObservationRecord(
  row: EpisodeRow,
  viewer: "p1" | "p2" | "spectator",
): Record<string, unknown> {
  const observations = JSON.parse(row.initialObservationsJson) as Record<
    string,
    MatchObservation
  >;
  const pair = {
    p1: observations.p1,
    p2: observations.p2,
  };
  return {
    type: "initial_observation",
    schemaVersion: row.schemaVersion,
    episodeId: row.id,
    viewer,
    observationsSha256: canonicalSha256(pair),
    observation: observations[viewer],
  };
}

export function buildStepRecord(
  step: {
    episodeId: string;
    ordinal: number;
    actorSeat: "p1" | "p2";
    actorKind: string;
    stepKind: string;
    actionJson: string;
    observationsSha256: string;
    acceptedAt: string;
    eventSeqFirst: number | null;
    eventSeqLast: number | null;
  },
  view: EpisodeView,
  schemaVersion = DATASET_SCHEMA_VERSION,
): Record<string, unknown> | null {
  if (view.view === "seat") {
    // A seat may train on its own decision only. The opponent's action can
    // contain private hand instance ids, targets or mulligan choices.
    if (
      (view.seat !== "p1" && view.seat !== "p2") ||
      step.actorSeat !== view.seat
    ) {
      return null;
    }
    return {
      type: "step",
      schemaVersion,
      episodeId: step.episodeId,
      ordinal: step.ordinal,
      seat: step.actorSeat,
      actorKind: step.actorKind,
      kind: step.stepKind,
      action: JSON.parse(step.actionJson) as unknown,
      acceptedAt: step.acceptedAt,
      eventSeq: { first: step.eventSeqFirst, last: step.eventSeqLast },
    };
  }
  return {
    type: "step",
    schemaVersion,
    episodeId: step.episodeId,
    ordinal: step.ordinal,
    seat: step.actorSeat,
    actorKind: step.actorKind,
    kind: step.stepKind,
    action: JSON.parse(step.actionJson) as unknown,
    observationsSha256: step.observationsSha256,
    acceptedAt: step.acceptedAt,
    eventSeq: { first: step.eventSeqFirst, last: step.eventSeqLast },
  };
}

export function buildObservationRecords(
  step: {
    episodeId: string;
    ordinal: number;
    actorSeat: "p1" | "p2";
    observationsJson: string;
  },
  view: EpisodeView,
  schemaVersion = DATASET_SCHEMA_VERSION,
): Array<Record<string, unknown>> {
  const observations = JSON.parse(step.observationsJson) as Record<
    "p1" | "p2",
    MatchObservation
  >;
  const viewers: Array<"p1" | "p2"> =
    view.view === "truth"
      ? ["p1", "p2"]
      : view.seat === "p1" || view.seat === "p2"
        ? [view.seat]
        : [];
  return viewers.map((viewer) => ({
    type: "observation",
    schemaVersion,
    episodeId: step.episodeId,
    ordinal: step.ordinal,
    seat: step.actorSeat,
    viewer,
    acting: viewer === step.actorSeat,
    observation: observations[viewer],
  }));
}

export function eventFromRow(row: EpisodeEventRow): MatchEvent {
  return {
    seq: row.seq,
    round: row.round,
    turn: row.turn,
    actorSide:
      row.actorSide === "p1" || row.actorSide === "p2" ? row.actorSide : null,
    type: row.eventType as MatchEvent["type"],
    payload: JSON.parse(row.payloadJson) as Record<string, unknown>,
  };
}

const KNOWN_EVENT_TYPES = new Set<string>(MatchEventTypeSchema.options);
const PRIVATE_EVENT_KEYS = [
  "cardId",
  "cardName",
  "instanceId",
  "returnedCardId",
  "drawnCardId",
  "returnedInstanceId",
  "drawnInstanceId",
] as const;

function redactPayloadKeys(
  payload: Record<string, unknown>,
): Record<string, unknown> {
  const out = { ...payload };
  for (const key of PRIVATE_EVENT_KEYS) delete out[key];
  return out;
}

function isHiddenHandEvent(event: MatchEvent): boolean {
  if (event.type === "card_drawn" || event.type === "mulligan_card") return true;
  return event.type === "card_spawned" && event.payload.zone === "hand";
}

/**
 * Dataset-owned event view allowlist. The engine redactor handles today's
 * hidden-draw events; this wrapper fails closed for a seat view with no seat and
 * removes private payload keys from every event type, including future ones.
 */
export function eventForView(
  event: MatchEvent,
  view: EpisodeView,
  redact: (event: MatchEvent, viewer: ViewerSide) => MatchEvent,
): MatchEvent {
  if (view.view === "truth") return event;
  if (!view.seat) {
    throw new Error("seat view requires a seat");
  }
  const visible = redact(event, view.seat);
  let payload: Record<string, unknown>;
  if (!KNOWN_EVENT_TYPES.has(visible.type)) {
    payload = { redacted: true };
  } else if (
    isHiddenHandEvent(event) &&
    event.actorSide !== null &&
    view.seat !== event.actorSide
  ) {
    // Keep the viewer's own draw/mulligan ids; hide only the opponent's.
    payload = redactPayloadKeys(visible.payload);
  } else {
    payload = visible.payload;
  }
  return { ...visible, payload };
}

export function buildEventRecord(
  episodeId: string,
  event: MatchEvent,
  createdAt: string,
  view: EpisodeView,
  redact: (event: MatchEvent, viewer: ViewerSide) => MatchEvent,
  schemaVersion = DATASET_SCHEMA_VERSION,
): Record<string, unknown> {
  const visible = eventForView(event, view, redact);
  return {
    type: "event",
    schemaVersion,
    episodeId,
    seq: visible.seq,
    round: visible.round,
    turn: visible.turn,
    actorSide: visible.actorSide,
    eventType: visible.type,
    payload: visible.payload,
    createdAt,
  };
}

export function buildFinalRecord(
  row: EpisodeRow,
  view: EpisodeView,
): Record<string, unknown> {
  const observations = row.finalObservationsJson
    ? (JSON.parse(row.finalObservationsJson) as Record<string, MatchObservation>)
    : null;
  const outcome = row.outcomeJson
    ? (JSON.parse(row.outcomeJson) as unknown)
    : null;
  if (view.view === "truth") {
    return {
      type: "final",
      schemaVersion: row.schemaVersion,
      episodeId: row.id,
      status: labelStatus(row),
      interruptionReason: row.interruptionReason,
      outcome,
      finalStateSha256: row.finalStateSha256,
      observations,
      recordingStatus: row.recordingStatus,
      recordingError: row.recordingError,
    };
  }
  const seat = view.seat ?? "spectator";
  return {
    type: "final",
    schemaVersion: row.schemaVersion,
    episodeId: row.id,
    status: labelStatus(row),
    interruptionReason: row.interruptionReason,
    outcome,
    recordingStatus: row.recordingStatus,
    ...(seat === "p1" || seat === "p2"
      ? { observation: observations?.[seat] ?? null }
      : {}),
  };
}

export function buildDatasetHeader(
  view: EpisodeView,
  buildId: string,
): Record<string, unknown> {
  return {
    type: "dataset",
    format: DATASET_FORMAT,
    schemaVersion: DATASET_SCHEMA_VERSION,
    generatedAt: new Date().toISOString(),
    view: view.view,
    ...(view.view === "seat" ? { seat: view.seat } : {}),
    serverVersion: SERVER_VERSION,
    engineVersion: ENGINE_VERSION,
    rulesVersion: RULES_VERSION,
    buildId,
  };
}
