import crypto from "node:crypto";
import {
  applyAction,
  canonicalJson,
  contentSnapshotHash,
  createMatch,
  disposeMatch,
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
} from "@opendeck/shared";

export const REPLAY_FORMAT = "opendeck-episode-jsonl";
export const REPLAY_SCHEMA_VERSION = 1;

export type ReplayFailureCode =
  | "SCHEMA_UNSUPPORTED"
  | "CONTENT_MISMATCH"
  | "ACTION_REJECTED"
  | "EVENT_MISMATCH"
  | "OBSERVATION_MISMATCH"
  | "FINAL_STATE_MISMATCH"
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
  episode: AnyRecord;
  initial?: InitialStateDoc;
  steps: AnyRecord[];
  events: AnyRecord[];
  observations: AnyRecord[];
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

function sha256Hex(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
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

function requireSchema(record: AnyRecord): void {
  if (record.schemaVersion !== REPLAY_SCHEMA_VERSION) {
    throw new ReplayError(
      "SCHEMA_UNSUPPORTED",
      `${record.type} schemaVersion ${String(record.schemaVersion)} is not ${REPLAY_SCHEMA_VERSION}`,
    );
  }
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

function observationHash(observations: {
  p1: MatchObservation;
  p2: MatchObservation;
}): string {
  return `sha256:${sha256Hex(canonicalJson(observations))}`;
}

function expectedObservationHash(step: AnyRecord): string | null {
  return typeof step.observationsSha256 === "string"
    ? step.observationsSha256
    : null;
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
  requireSchema(header);
  if (header.view !== "truth") {
    throw new ReplayError(
      "SCHEMA_UNSUPPORTED",
      "replay verification requires view=truth",
    );
  }

  const contentBySha = new Map<string, ContentSnapshot>();
  for (const record of records) {
    if (record.type !== "content") continue;
    requireSchema(record);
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
    const episodeId = String(record.episodeId ?? "");
    if (!episodeId) {
      throw new ReplayError(
        "MALFORMED_RECORD",
        `${record.type} record has no episodeId`,
      );
    }
    requireSchema(record);
    let parsed = episodes.get(episodeId);
    if (!parsed) {
      parsed = {
        id: episodeId,
        episode: record,
        steps: [],
        events: [],
        observations: [],
      };
      episodes.set(episodeId, parsed);
    }
    switch (record.type) {
      case "episode":
        parsed.episode = record;
        break;
      case "initial_state":
        parsed.initial = record.state as InitialStateDoc;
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
    const sortKey = String(parsed.episode.startedAt ?? "");
    parsed.steps.sort((a, b) => Number(a.ordinal) - Number(b.ordinal));
    parsed.events.sort((a, b) => Number(a.seq) - Number(b.seq));
    const result = await replayEpisodeAsync(parsed, contentBySha);
    summary.episodes += 1;
    summary.steps += result.steps;
    summary.events += result.events;
    summary.episodeIds.push(`${sortKey}:${parsed.id}`);
    const status = String(parsed.episode.status);
    if (status === "completed") summary.completed += 1;
    else if (status === "interrupted") summary.interrupted += 1;
    else summary.partial += 1;
  }

  summary.episodeIds.sort();
  return summary;
}

async function replayEpisodeAsync(
  parsed: ParsedEpisode,
  contentBySha: Map<string, ContentSnapshot>,
): Promise<{ steps: number; events: number }> {
  // Mirror replayEpisode, but createMatch needs to be awaited. The inner logic
  // is duplicated only at the construction boundary to keep one code path for
  // step/event checks.
  return replayEpisodeWithAsyncCreate(parsed, contentBySha);
}

async function replayEpisodeWithAsyncCreate(
  parsed: ParsedEpisode,
  contentBySha: Map<string, ContentSnapshot>,
): Promise<{ steps: number; events: number }> {
  const episode = parsed.episode;
  const initial = parsed.initial;
  if (!initial) {
    throw new ReplayError(
      "MALFORMED_RECORD",
      `episode ${parsed.id} has no initial_state record`,
    );
  }
  const contentSha = String(
    (episode.rules as { contentSha256?: unknown } | undefined)?.contentSha256 ??
      initial.contentSha256,
  );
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
    const eventBySeq = new Map<number, AnyRecord>();
    for (const event of parsed.events) eventBySeq.set(Number(event.seq), event);

    let replayedEventCount = 0;
    for (const step of parsed.steps) {
      const p1 = getObservation(session, "p1");
      const p2 = getObservation(session, "p2");
      const limited = {
        p1: {
          ...p1,
          p1: { ...p1.p1, displayName: "P1" },
          p2: { ...p1.p2, displayName: "P2" },
          recentEvents: [],
        },
        p2: {
          ...p2,
          p1: { ...p2.p1, displayName: "P1" },
          p2: { ...p2.p2, displayName: "P2" },
          recentEvents: [],
        },
      };
      const expected = expectedObservationHash(step);
      if (expected && observationHash(limited) !== expected) {
        throw new ReplayError(
          "OBSERVATION_MISMATCH",
          `episode ${parsed.id} step ${String(step.ordinal)} pre-action observations differ`,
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
      for (const replayed of replayedEvents) {
        const recorded = eventBySeq.get(replayed.seq);
        if (!recorded) {
          throw new ReplayError(
            "EVENT_MISMATCH",
            `episode ${parsed.id} replayed event ${replayed.seq} is missing`,
          );
        }
        if (!eventEquivalent(recorded, replayed)) {
          throw new ReplayError(
            "EVENT_MISMATCH",
            `episode ${parsed.id} event ${replayed.seq} differs`,
          );
        }
      }
      replayedEventCount += replayedEvents.length;
    }

    const finalStatus = String(episode.status ?? "");
    if (finalStatus === "completed") {
      const recordedHash =
        typeof parsed.final?.finalStateSha256 === "string"
          ? parsed.final.finalStateSha256
          : null;
      const actualHash = `sha256:${sha256Hex(canonicalJson(projectState(session)))}`;
      if (!recordedHash || recordedHash !== actualHash) {
        throw new ReplayError(
          "FINAL_STATE_MISMATCH",
          `episode ${parsed.id} final state hash differs`,
        );
      }
      const recordedOutcome = parsed.final?.outcome as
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
    } else if (finalStatus === "interrupted") {
      if (!episode.interruptionReason) {
        throw new ReplayError(
          "MALFORMED_RECORD",
          `episode ${parsed.id} is interrupted without a reason`,
        );
      }
    }
    return { steps: parsed.steps.length, events: replayedEventCount };
  } finally {
    disposeMatch(session);
  }
}
