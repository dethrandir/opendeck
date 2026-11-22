import {
  applyAction,
  canonicalJson,
  contentSnapshotHash,
  createMatch,
  CONTENT_SNAPSHOT_SCHEMA_VERSION,
  disposeMatch,
  ENGINE_VERSION,
  getObservation,
  registryFromContentSnapshot,
  spawnCard,
  type ContentSnapshot,
  type MatchSession,
} from "@opendeck/engine";
import type {
  MatchActionInput,
  MatchEvent,
  MatchObservation,
  PlayerSide,
  ViewerSide,
} from "@opendeck/shared";
import {
  DATASET_SCHEMA_VERSION,
  RULES_VERSION,
  canonicalSha256,
  captureDecisionObservations,
  sanitizeObservation,
} from "../services/episode-serialization.js";
import { SERVER_VERSION } from "../version.js";

export const REPLAY_FORMAT = "opendeck-episode-jsonl";
export const REPLAY_SCHEMA_VERSION = DATASET_SCHEMA_VERSION;

export type ReplayFailureCode =
  | "SCHEMA_UNSUPPORTED"
  | "VERSION_UNSUPPORTED"
  | "CONTENT_MISMATCH"
  | "ACTION_REJECTED"
  | "EVENT_MISMATCH"
  | "OBSERVATION_MISMATCH"
  | "INITIAL_STATE_MISMATCH"
  | "INITIAL_OBSERVATION_MISMATCH"
  | "FINAL_OBSERVATION_MISMATCH"
  | "FINAL_STATE_MISMATCH"
  | "RECORDING_DEGRADED"
  | "MISSING_CONTENT"
  | "MALFORMED_RECORD";

export class ReplayError extends Error {
  constructor(
    public readonly code: ReplayFailureCode,
    message: string,
  ) {
    super(`${code}: ${message}`);
    this.name = "ReplayError";
  }
}

interface AnyRecord {
  type: string;
  schemaVersion?: number;
  episodeId?: string;
  [key: string]: unknown;
}

interface InitialStateDoc {
  schemaVersion: number;
  episodeId: string;
  matchId: string;
  kind: "pvp" | "bot" | "sandbox";
  mode: "pvp" | "bot" | "sandbox";
  seed: string;
  firstPlayer: PlayerSide | "coin_flip";
  resolvedStarterSide: PlayerSide;
  skipMulligan: boolean;
  p1: {
    deckId?: string | null;
    displayName: string;
    leaderCardId: string;
    cardIds: string[];
  };
  p2: {
    deckId?: string | null;
    displayName: string;
    leaderCardId: string;
    cardIds: string[];
  };
  contentSha256: string;
  rules: Record<string, unknown>;
  startedAt: string;
}

interface ParsedEpisode {
  id: string;
  episode?: AnyRecord;
  initialRecord?: AnyRecord;
  initial?: InitialStateDoc;
  steps: AnyRecord[];
  events: AnyRecord[];
  observations: AnyRecord[];
  initialObservations: Record<string, AnyRecord>;
  final?: AnyRecord;
}

export interface ReplaySummary {
  episodes: number;
  completed: number;
  partial: number;
  interrupted: number;
  steps: number;
  events: number;
  episodeIds: string[];
}

function datasetVersion(record: AnyRecord): number {
  if (record.schemaVersion !== DATASET_SCHEMA_VERSION) {
    throw new ReplayError(
      "SCHEMA_UNSUPPORTED",
      `${record.type} schemaVersion ${String(record.schemaVersion)} is not ${DATASET_SCHEMA_VERSION}`,
    );
  }
  return DATASET_SCHEMA_VERSION;
}

function require(condition: unknown, message: string): asserts condition {
  if (!condition) throw new ReplayError("MALFORMED_RECORD", message);
}

export function parseNdjson(text: string): AnyRecord[] {
  const records: AnyRecord[] = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim();
    if (!line) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch (err) {
      throw new ReplayError(
        "MALFORMED_RECORD",
        `line ${i + 1} is not JSON: ${err instanceof Error ? err.message : err}`,
      );
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new ReplayError("MALFORMED_RECORD", `line ${i + 1} is not an object`);
    }
    const record = parsed as AnyRecord;
    if (typeof record.type !== "string") {
      throw new ReplayError("MALFORMED_RECORD", `line ${i + 1} has no type`);
    }
    records.push(record);
  }
  return records;
}

function eventFromRecord(record: AnyRecord): MatchEvent {
  return {
    seq: Number(record.seq),
    round: Number(record.round),
    turn: Number(record.turn),
    actorSide:
      record.actorSide === "p1" || record.actorSide === "p2"
        ? record.actorSide
        : null,
    type: String(record.eventType) as MatchEvent["type"],
    payload: (record.payload ?? {}) as Record<string, unknown>,
  };
}

function eventEquivalent(recorded: AnyRecord, replayed: MatchEvent): boolean {
  const visible = eventFromRecord(recorded);
  const actual = {
    seq: replayed.seq,
    round: replayed.round,
    turn: replayed.turn,
    actorSide: replayed.actorSide,
    type: replayed.type,
    payload: replayed.payload,
  };
  return canonicalJson(visible) === canonicalJson(actual);
}

function projectState(session: MatchSession): Record<string, unknown> {
  const card = (c: MatchSession["sides"]["p1"]["deck"][number]) => ({
    instanceId: c.instanceId,
    cardId: c.definition.id,
    row: c.row,
    position: c.position,
    basePower: c.basePower,
    boost: c.boost,
    damage: c.damage,
    auraModifier: c.auraModifier,
    armor: c.armor,
    statuses: { ...c.statuses },
    tags: [...c.tags],
    charges: c.charges,
    cooldown: c.cooldown,
  });
  const side = (s: MatchSession["sides"]["p1"]) => ({
    leader: {
      instanceId: s.leader.instanceId,
      cardId: s.leader.definition.id,
      charges: s.leader.charges,
      cooldown: s.leader.cooldown,
      statuses: { ...s.leader.statuses },
    },
    deck: s.deck.map(card),
    hand: s.hand.map(card),
    rows: { melee: s.rows.melee.map(card), ranged: s.rows.ranged.map(card) },
    graveyard: s.graveyard.map(card),
    banished: s.banished.map(card),
    crowns: s.crowns,
    passed: s.passed,
    mulligansRemaining: s.mulligansRemaining,
    mulliganFinished: s.mulliganFinished,
  });
  return {
    phase: session.phase,
    round: session.round,
    turn: session.turn,
    winnerSide: session.winnerSide,
    activeSide: session.activeSide,
    turnActionTaken: session.turnActionTaken,
    cardPlayedThisTurn: session.cardPlayedThisTurn,
    rounds: session.rounds,
    nextInstanceNum: session.nextInstanceNum,
    nextEventSeq: session.nextEventSeq,
    prngState: session.prng.getState(),
    p1: side(session.sides.p1),
    p2: side(session.sides.p2),
  };
}

function finalHash(session: MatchSession): string {
  return canonicalSha256(projectState(session));
}

function terminalObservations(
  session: MatchSession,
): Record<"p1" | "p2" | "spectator", MatchObservation> {
  return {
    p1: sanitizeObservation(getObservation(session, "p1")),
    p2: sanitizeObservation(getObservation(session, "p2")),
    spectator: sanitizeObservation(getObservation(session, "spectator")),
  };
}

/**
 * Verify a truth-view NDJSON export. This intentionally never reads the live
 * pack directory: the stored content snapshot is the rules of record.
 */
export async function verifyDataset(text: string): Promise<ReplaySummary> {
  const records = parseNdjson(text);
  if (records.length === 0) {
    throw new ReplayError("MALFORMED_RECORD", "empty dataset");
  }
  const header = records[0]!;
  if (header.type !== "dataset" || header.format !== REPLAY_FORMAT) {
    throw new ReplayError(
      "SCHEMA_UNSUPPORTED",
      "missing opendeck-episode-jsonl header",
    );
  }
  datasetVersion(header);
  if (header.view !== "truth") {
    throw new ReplayError(
      "SCHEMA_UNSUPPORTED",
      "replay verification requires view=truth",
    );
  }
  if (
    header.engineVersion !== ENGINE_VERSION ||
    header.serverVersion !== SERVER_VERSION ||
    header.rulesVersion !== RULES_VERSION
  ) {
    throw new ReplayError(
      "VERSION_UNSUPPORTED",
      `header versions engine=${String(header.engineVersion)} server=${String(
        header.serverVersion,
      )} rules=${String(header.rulesVersion)} do not match this verifier`,
    );
  }
  require(typeof header.buildId === "string", "dataset header has no buildId");

  const contentBySha = new Map<string, ContentSnapshot>();
  for (const record of records) {
    if (record.type !== "content") continue;
    if (record.schemaVersion !== CONTENT_SNAPSHOT_SCHEMA_VERSION) {
      throw new ReplayError(
        "SCHEMA_UNSUPPORTED",
        `content snapshot schemaVersion ${String(
          record.schemaVersion,
        )} is not ${CONTENT_SNAPSHOT_SCHEMA_VERSION}`,
      );
    }
    const {
      type: _type,
      schemaVersion,
      sha256,
      ...snapshot
    } = record;
    contentBySha.set(String(sha256), {
      schemaVersion: Number(schemaVersion),
      ...snapshot,
    } as unknown as ContentSnapshot);
  }

  const episodes = new Map<string, ParsedEpisode>();
  for (const record of records) {
    if (record.type === "dataset" || record.type === "content") continue;
    if (record.type === "page") continue;
    datasetVersion(record);
    const episodeId = String(record.episodeId ?? "");
    require(episodeId.length > 0, `${record.type} record has no episodeId`);
    let parsed = episodes.get(episodeId);
    if (!parsed) {
      parsed = {
        id: episodeId,
        steps: [],
        events: [],
        observations: [],
        initialObservations: {},
      };
      episodes.set(episodeId, parsed);
    }
    switch (record.type) {
      case "episode":
        parsed.episode = record;
        break;
      case "initial_state":
        parsed.initialRecord = record;
        parsed.initial = record.state as InitialStateDoc;
        break;
      case "initial_observation":
        parsed.initialObservations[String(record.viewer)] = record;
        break;
      case "step":
        parsed.steps.push(record);
        break;
      case "event":
        parsed.events.push(record);
        break;
      case "observation":
        parsed.observations.push(record);
        break;
      case "final":
        parsed.final = record;
        break;
      default:
        throw new ReplayError(
          "MALFORMED_RECORD",
          `unknown record type ${record.type}`,
        );
    }
  }

  const summary: ReplaySummary = {
    episodes: 0,
    completed: 0,
    partial: 0,
    interrupted: 0,
    steps: 0,
    events: 0,
    episodeIds: [],
  };

  for (const parsed of episodes.values()) {
    const episode = parsed.episode;
    require(Boolean(episode), `episode ${parsed.id} has no episode record`);
    require(Boolean(parsed.final), `episode ${parsed.id} has no final record`);

    const status = String(episode!.status);
    if (status !== "completed" && status !== "partial" && status !== "interrupted") {
      throw new ReplayError(
        "MALFORMED_RECORD",
        `episode ${parsed.id} has unknown status ${status}`,
      );
    }
    if (episode!.recordingStatus !== "ok") {
      throw new ReplayError(
        "RECORDING_DEGRADED",
        `episode ${parsed.id} recordingStatus is ${String(
          episode!.recordingStatus,
        )}: ${String(episode!.recordingError ?? "no error recorded")}`,
      );
    }
    if (parsed.final!.recordingStatus !== "ok") {
      throw new ReplayError(
        "RECORDING_DEGRADED",
        `episode ${parsed.id} final recordingStatus is ${String(
          parsed.final!.recordingStatus,
        )}`,
      );
    }
    if (parsed.final!.status !== status) {
      throw new ReplayError(
        "MALFORMED_RECORD",
        `episode ${parsed.id} status ${status} disagrees with final.status ${String(
          parsed.final!.status,
        )}`,
      );
    }
    if (parsed.final!.interruptionReason !== episode!.interruptionReason) {
      throw new ReplayError(
        "MALFORMED_RECORD",
        `episode ${parsed.id} interruption reasons disagree`,
      );
    }

    const rules = episode!.rules as Record<string, unknown> | undefined;
    require(Boolean(rules && typeof rules === "object"), `episode ${parsed.id} has no rules`);
    if (
      rules!.engineVersion !== ENGINE_VERSION ||
      rules!.serverVersion !== SERVER_VERSION ||
      rules!.rulesVersion !== RULES_VERSION ||
      rules!.datasetSchemaVersion !== DATASET_SCHEMA_VERSION
    ) {
      throw new ReplayError(
        "VERSION_UNSUPPORTED",
        `episode ${parsed.id} rules do not match this verifier`,
      );
    }
    if (rules!.buildId !== header.buildId) {
      throw new ReplayError(
        "MALFORMED_RECORD",
        `episode ${parsed.id} buildId disagrees with the dataset header`,
      );
    }

    const initialRecord = parsed.initialRecord;
    const initial = parsed.initial;
    if (!initialRecord || !initial) {
      throw new ReplayError(
        "MALFORMED_RECORD",
        `episode ${parsed.id} has no initial_state record`,
      );
    }
    require(
      initial.episodeId === parsed.id,
      `episode ${parsed.id} initial_state belongs to ${initial.episodeId}`,
    );
    require(
      initial.schemaVersion === DATASET_SCHEMA_VERSION,
      `episode ${parsed.id} initial state schema is unsupported`,
    );
    const expectedInitialHash = canonicalSha256(initial);
    if (initialRecord!.initialStateSha256 !== expectedInitialHash) {
      throw new ReplayError(
        "INITIAL_STATE_MISMATCH",
        `episode ${parsed.id} initial state hash differs`,
      );
    }
    const initialP1 = parsed.initialObservations.p1?.observation as
      | MatchObservation
      | undefined;
    const initialP2 = parsed.initialObservations.p2?.observation as
      | MatchObservation
      | undefined;
    if (!initialP1 || !initialP2) {
      throw new ReplayError(
        "INITIAL_OBSERVATION_MISMATCH",
        `episode ${parsed.id} is missing initial p1/p2 observations`,
      );
    }
    const initialPairHash = canonicalSha256({ p1: initialP1, p2: initialP2 });
    if (initialRecord!.initialObservationsSha256 !== initialPairHash) {
      throw new ReplayError(
        "INITIAL_OBSERVATION_MISMATCH",
        `episode ${parsed.id} initial observation hash differs`,
      );
    }
    for (const viewer of ["p1", "p2"] as const) {
      const record = parsed.initialObservations[viewer]!;
      if (record.observationsSha256 !== initialPairHash) {
        throw new ReplayError(
          "INITIAL_OBSERVATION_MISMATCH",
          `episode ${parsed.id} initial observation ${viewer} hash differs`,
        );
      }
    }

    const contentSha = String(rules!.contentSha256 ?? initial.contentSha256);
    const snapshot = contentBySha.get(contentSha);
    if (!snapshot) {
      throw new ReplayError(
        "MISSING_CONTENT",
        `episode ${parsed.id} needs content ${contentSha}`,
      );
    }
    const actualContentHash = contentSnapshotHash(snapshot);
    if (actualContentHash !== contentSha) {
      throw new ReplayError(
        "CONTENT_MISMATCH",
        `episode ${parsed.id} snapshot hashes to ${actualContentHash}, expected ${contentSha}`,
      );
    }

    const result = await replayEpisode({
      parsed,
      initial,
      snapshot,
      initialObservations: { p1: initialP1, p2: initialP2 },
      status,
    });
    summary.episodes += 1;
    summary.steps += result.steps;
    summary.events += result.events;
    summary.episodeIds.push(`${String(episode!.startedAt ?? "")}:${parsed.id}`);
    if (status === "completed") summary.completed += 1;
    else if (status === "interrupted") summary.interrupted += 1;
    else summary.partial += 1;
  }

  summary.episodeIds.sort();
  return summary;
}

async function replayEpisode(input: {
  parsed: ParsedEpisode;
  initial: InitialStateDoc;
  snapshot: ContentSnapshot;
  initialObservations: { p1: MatchObservation; p2: MatchObservation };
  status: string;
}): Promise<{ steps: number; events: number }> {
  const { parsed, initial, snapshot, initialObservations, status } = input;
  const registry = registryFromContentSnapshot(snapshot);
  let session: MatchSession;
  try {
    session = await createMatch({
      matchId: initial.matchId,
      seed: initial.seed,
      firstPlayer: initial.firstPlayer,
      skipMulligan: initial.skipMulligan,
      mode: initial.mode,
      registry,
      p1: {
        deckId: initial.p1.deckId ?? undefined,
        displayName: "P1",
        leaderCardId: initial.p1.leaderCardId,
        cardIds: initial.p1.cardIds,
      },
      p2: {
        deckId: initial.p2.deckId ?? undefined,
        displayName: "P2",
        leaderCardId: initial.p2.leaderCardId,
        cardIds: initial.p2.cardIds,
      },
    });
  } catch (err) {
    throw new ReplayError(
      "ACTION_REJECTED",
      `episode ${parsed.id} could not recreate the match: ${
        err instanceof Error ? err.message : err
      }`,
    );
  }

  try {
    if (session.roundStarterSide !== initial.resolvedStarterSide) {
      throw new ReplayError(
        "MALFORMED_RECORD",
        `episode ${parsed.id} starter ${session.roundStarterSide} does not match recorded ${initial.resolvedStarterSide}`,
      );
    }
    const actualInitial = captureDecisionObservations(session, getObservation);
    if (
      canonicalJson({ p1: actualInitial.p1, p2: actualInitial.p2 }) !==
      canonicalJson(initialObservations)
    ) {
      throw new ReplayError(
        "INITIAL_OBSERVATION_MISMATCH",
        `episode ${parsed.id} replayed initial observations differ`,
      );
    }
    const spectatorRecord = parsed.initialObservations.spectator?.observation as
      | MatchObservation
      | undefined;
    if (
      spectatorRecord &&
      canonicalJson(spectatorRecord) !==
        canonicalJson(sanitizeObservation(getObservation(session, "spectator")))
    ) {
      throw new ReplayError(
        "INITIAL_OBSERVATION_MISMATCH",
        `episode ${parsed.id} replayed spectator initial observation differs`,
      );
    }

    const eventBySeq = new Map<number, AnyRecord>();
    for (const event of parsed.events) eventBySeq.set(Number(event.seq), event);
    let replayedEventCount = 0;

    const compareEvents = (events: MatchEvent[], context: string): void => {
      for (const replayed of events) {
        const recorded = eventBySeq.get(replayed.seq);
        if (!recorded) {
          throw new ReplayError(
            "EVENT_MISMATCH",
            `episode ${parsed.id} ${context} event ${replayed.seq} is missing`,
          );
        }
        if (!eventEquivalent(recorded, replayed)) {
          throw new ReplayError(
            "EVENT_MISMATCH",
            `episode ${parsed.id} ${context} event ${replayed.seq} differs`,
          );
        }
      }
      replayedEventCount += events.length;
    };

    compareEvents(session.events, "initial");

    const observationsByOrdinal = new Map<number, Map<string, AnyRecord>>();
    for (const observation of parsed.observations) {
      const ordinal = Number(observation.ordinal);
      const viewers = observationsByOrdinal.get(ordinal) ?? new Map();
      viewers.set(String(observation.viewer), observation);
      observationsByOrdinal.set(ordinal, viewers);
    }

    for (let index = 0; index < parsed.steps.length; index++) {
      const step = parsed.steps[index]!;
      if (Number(step.ordinal) !== index + 1) {
        throw new ReplayError(
          "MALFORMED_RECORD",
          `episode ${parsed.id} step ordinals are not contiguous at ${String(
            step.ordinal,
          )}`,
        );
      }
      const expectedHash =
        typeof step.observationsSha256 === "string"
          ? step.observationsSha256
          : null;
      if (!expectedHash) {
        throw new ReplayError(
          "MALFORMED_RECORD",
          `episode ${parsed.id} step ${String(step.ordinal)} has no observationsSha256`,
        );
      }
      const viewers = observationsByOrdinal.get(Number(step.ordinal));
      const recordedP1 = viewers?.get("p1")?.observation as
        | MatchObservation
        | undefined;
      const recordedP2 = viewers?.get("p2")?.observation as
        | MatchObservation
        | undefined;
      if (!recordedP1 || !recordedP2) {
        throw new ReplayError(
          "OBSERVATION_MISMATCH",
          `episode ${parsed.id} step ${String(
            step.ordinal,
          )} is missing exported p1/p2 observations`,
        );
      }
      if (canonicalSha256({ p1: recordedP1, p2: recordedP2 }) !== expectedHash) {
        throw new ReplayError(
          "OBSERVATION_MISMATCH",
          `episode ${parsed.id} step ${String(
            step.ordinal,
          )} exported observations do not match observationsSha256`,
        );
      }
      const decision = captureDecisionObservations(session, getObservation);
      if (decision.sha256 !== expectedHash) {
        throw new ReplayError(
          "OBSERVATION_MISMATCH",
          `episode ${parsed.id} step ${String(
            step.ordinal,
          )} pre-action observations differ`,
        );
      }

      const prevCount = session.events.length;
      const action = step.action as Record<string, unknown>;
      const seat = String(step.seat) as PlayerSide;
      try {
        if (step.kind === "spawn") {
          spawnCard(session, {
            side: seat,
            cardId: String(action.cardId),
            zone: action.zone === "hand" ? "hand" : "board",
            row:
              action.row === "melee" || action.row === "ranged"
                ? action.row
                : undefined,
            triggerOnPlay: true,
          });
        } else {
          applyAction(session, seat, action as unknown as MatchActionInput);
        }
      } catch (err) {
        throw new ReplayError(
          "ACTION_REJECTED",
          `episode ${parsed.id} step ${String(step.ordinal)}: ${
            err instanceof Error ? err.message : err
          }`,
        );
      }

      const replayedEvents = session.events.slice(prevCount);
      const bounds = step.eventSeq as
        | { first?: number | null; last?: number | null }
        | undefined;
      if (bounds?.first !== null && bounds?.first !== undefined) {
        if (replayedEvents[0]?.seq !== bounds.first) {
          throw new ReplayError(
            "EVENT_MISMATCH",
            `episode ${parsed.id} step ${String(step.ordinal)} first seq mismatch`,
          );
        }
      }
      if (bounds?.last !== null && bounds?.last !== undefined) {
        if (replayedEvents.at(-1)?.seq !== bounds.last) {
          throw new ReplayError(
            "EVENT_MISMATCH",
            `episode ${parsed.id} step ${String(step.ordinal)} last seq mismatch`,
          );
        }
      }
      compareEvents(replayedEvents, `step ${String(step.ordinal)}`);
    }

    if (status === "completed") {
      if (parsed.events.length !== session.events.length) {
        throw new ReplayError(
          "EVENT_MISMATCH",
          `episode ${parsed.id} recorded ${parsed.events.length} events but replay produced ${session.events.length}`,
        );
      }
      for (const replayed of session.events) {
        if (!eventBySeq.has(replayed.seq)) {
          throw new ReplayError(
            "EVENT_MISMATCH",
            `episode ${parsed.id} event ${replayed.seq} is missing from the export`,
          );
        }
      }
    }

    const final = parsed.final!;
    if (status === "completed") {
      const recordedHash =
        typeof final.finalStateSha256 === "string"
          ? final.finalStateSha256
          : null;
      const actualHash = finalHash(session);
      if (!recordedHash || recordedHash !== actualHash) {
        throw new ReplayError(
          "FINAL_STATE_MISMATCH",
          `episode ${parsed.id} final state hash differs`,
        );
      }
      const recordedOutcome = final.outcome as
        | {
            winnerSide?: unknown;
            result?: unknown;
            crowns?: unknown;
            rounds?: unknown;
          }
        | undefined;
      if (!recordedOutcome) {
        throw new ReplayError(
          "FINAL_STATE_MISMATCH",
          `episode ${parsed.id} is completed without an outcome`,
        );
      }
      const resultFor = (side: PlayerSide) =>
        session.winnerSide === "draw" || session.winnerSide === null
          ? "draw"
          : session.winnerSide === side
            ? "win"
            : "loss";
      const actualOutcome = {
        winnerSide: session.winnerSide,
        result: { p1: resultFor("p1"), p2: resultFor("p2") },
        crowns: {
          p1: session.sides.p1.crowns,
          p2: session.sides.p2.crowns,
        },
        rounds: session.rounds,
      };
      const comparable = {
        winnerSide: recordedOutcome.winnerSide,
        result: recordedOutcome.result,
        crowns: recordedOutcome.crowns,
        rounds: recordedOutcome.rounds,
      };
      if (canonicalJson(comparable) !== canonicalJson(actualOutcome)) {
        throw new ReplayError(
          "FINAL_STATE_MISMATCH",
          `episode ${parsed.id} outcome differs`,
        );
      }
      const recordedObservations = final.observations as
        | Record<string, MatchObservation>
        | undefined;
      if (!recordedObservations) {
        throw new ReplayError(
          "FINAL_OBSERVATION_MISMATCH",
          `episode ${parsed.id} is completed without final observations`,
        );
      }
      const actualObservations = terminalObservations(session);
      if (canonicalJson(recordedObservations) !== canonicalJson(actualObservations)) {
        throw new ReplayError(
          "FINAL_OBSERVATION_MISMATCH",
          `episode ${parsed.id} final observations differ`,
        );
      }
    } else {
      if (status === "interrupted" && !final.interruptionReason) {
        throw new ReplayError(
          "MALFORMED_RECORD",
          `episode ${parsed.id} is interrupted without a reason`,
        );
      }
      if (typeof final.finalStateSha256 === "string") {
        if (final.finalStateSha256 !== finalHash(session)) {
          throw new ReplayError(
            "FINAL_STATE_MISMATCH",
            `episode ${parsed.id} recorded final state hash differs`,
          );
        }
      }
      if (final.observations) {
        const actualObservations = terminalObservations(session);
        if (
          canonicalJson(final.observations) !==
          canonicalJson(actualObservations)
        ) {
          throw new ReplayError(
            "FINAL_OBSERVATION_MISMATCH",
            `episode ${parsed.id} final observations differ`,
          );
        }
      }
    }
    return { steps: parsed.steps.length, events: replayedEventCount };
  } finally {
    disposeMatch(session);
  }
}

export type VerifierObservationViewer = ViewerSide;
