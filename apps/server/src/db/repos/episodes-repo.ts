import type { DatabaseSync } from "node:sqlite";
import { withTransaction } from "../database.js";

export type EpisodeKind = "pvp" | "bot" | "sandbox";
export type EpisodeStatus = "active" | "completed" | "interrupted";
export type EpisodeSeat = "p1" | "p2";
export type EpisodeSeatRole = "human" | "bot";
export type EpisodeActorKind = "human" | "bot" | "sandbox_human";
export type EpisodeStepKind = "action" | "spawn";
export type RecordingStatus = "ok" | "degraded";

export interface EpisodeRow {
  id: string;
  schemaVersion: number;
  kind: EpisodeKind;
  matchId: string;
  parentEpisodeId: string | null;
  status: EpisodeStatus;
  interruptionReason: string | null;
  rankedEligible: boolean;
  seed: string;
  contentSha256: string;
  rulesJson: string;
  initialStateJson: string;
  initialStateSha256: string;
  initialObservationsJson: string;
  outcomeJson: string | null;
  finalObservationsJson: string | null;
  finalStateSha256: string | null;
  sandboxLogsJson: string | null;
  recordingStatus: RecordingStatus;
  recordingError: string | null;
  startedAt: string;
  endedAt: string | null;
  lastActivityAt: string;
}

export interface EpisodeSeatRow {
  episodeId: string;
  seat: EpisodeSeat;
  role: EpisodeSeatRole;
  playerPseudonym: string | null;
  deckId: string | null;
  leaderCardId: string;
  cardIdsJson: string;
  botPolicy: string | null;
  botPolicyVersion: number | null;
  botDifficulty: string | null;
}

export interface EpisodeStepRow {
  episodeId: string;
  ordinal: number;
  actorSeat: EpisodeSeat;
  actorKind: EpisodeActorKind;
  stepKind: EpisodeStepKind;
  actionJson: string;
  observationsJson: string;
  observationsSha256: string;
  eventSeqFirst: number | null;
  eventSeqLast: number | null;
  acceptedAt: string;
}

export interface EpisodeEventRow {
  episodeId: string;
  seq: number;
  round: number;
  turn: number;
  actorSide: string | null;
  eventType: string;
  payloadJson: string;
  createdAt: string;
}

export interface ContentSnapshotRow {
  sha256: string;
  schemaVersion: number;
  snapshotJson: string;
  createdAt: string;
}

function mapEpisode(row: Record<string, unknown>): EpisodeRow {
  return {
    id: String(row.id),
    schemaVersion: Number(row.schema_version),
    kind: String(row.kind) as EpisodeKind,
    matchId: String(row.match_id),
    parentEpisodeId:
      row.parent_episode_id === null ? null : String(row.parent_episode_id),
    status: String(row.status) as EpisodeStatus,
    interruptionReason:
      row.interruption_reason === null ? null : String(row.interruption_reason),
    rankedEligible: Number(row.ranked_eligible) === 1,
    seed: String(row.seed),
    contentSha256: String(row.content_sha256),
    rulesJson: String(row.rules_json),
    initialStateJson: String(row.initial_state_json),
    initialStateSha256: String(row.initial_state_sha256),
    initialObservationsJson: String(row.initial_observations_json),
    outcomeJson: row.outcome_json === null ? null : String(row.outcome_json),
    finalObservationsJson:
      row.final_observations_json === null
        ? null
        : String(row.final_observations_json),
    finalStateSha256:
      row.final_state_sha256 === null ? null : String(row.final_state_sha256),
    sandboxLogsJson:
      row.sandbox_logs_json === null ? null : String(row.sandbox_logs_json),
    recordingStatus: String(row.recording_status) as RecordingStatus,
    recordingError:
      row.recording_error === null ? null : String(row.recording_error),
    startedAt: String(row.started_at),
    endedAt: row.ended_at === null ? null : String(row.ended_at),
    lastActivityAt: String(row.last_activity_at),
  };
}

function mapSeat(row: Record<string, unknown>): EpisodeSeatRow {
  return {
    episodeId: String(row.episode_id),
    seat: String(row.seat) as EpisodeSeat,
    role: String(row.role) as EpisodeSeatRole,
    playerPseudonym:
      row.player_pseudonym === null ? null : String(row.player_pseudonym),
    deckId: row.deck_id === null ? null : String(row.deck_id),
    leaderCardId: String(row.leader_card_id),
    cardIdsJson: String(row.card_ids_json),
    botPolicy: row.bot_policy === null ? null : String(row.bot_policy),
    botPolicyVersion:
      row.bot_policy_version === null ? null : Number(row.bot_policy_version),
    botDifficulty:
      row.bot_difficulty === null ? null : String(row.bot_difficulty),
  };
}

function mapStep(row: Record<string, unknown>): EpisodeStepRow {
  return {
    episodeId: String(row.episode_id),
    ordinal: Number(row.ordinal),
    actorSeat: String(row.actor_seat) as EpisodeSeat,
    actorKind: String(row.actor_kind) as EpisodeActorKind,
    stepKind: String(row.step_kind) as EpisodeStepKind,
    actionJson: String(row.action_json),
    observationsJson: String(row.observations_json),
    observationsSha256: String(row.observations_sha256),
    eventSeqFirst:
      row.event_seq_first === null ? null : Number(row.event_seq_first),
    eventSeqLast: row.event_seq_last === null ? null : Number(row.event_seq_last),
    acceptedAt: String(row.accepted_at),
  };
}

function mapEvent(row: Record<string, unknown>): EpisodeEventRow {
  return {
    episodeId: String(row.episode_id),
    seq: Number(row.seq),
    round: Number(row.round),
    turn: Number(row.turn),
    actorSide: row.actor_side === null ? null : String(row.actor_side),
    eventType: String(row.event_type),
    payloadJson: String(row.payload_json),
    createdAt: String(row.created_at),
  };
}

export class EpisodesRepo {
  constructor(private readonly db: DatabaseSync) {}

  runInTransaction<T>(fn: () => T): T {
    return withTransaction(this.db, fn);
  }

  getMeta(key: string): string | null {
    const row = this.db
      .prepare("SELECT value FROM dataset_meta WHERE key = ?")
      .get(key) as Record<string, unknown> | undefined;
    return row ? String(row.value) : null;
  }

  setMeta(key: string, value: string): void {
    this.db
      .prepare(
        "INSERT INTO dataset_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      )
      .run(key, value);
  }

  getContentSnapshot(sha256: string): ContentSnapshotRow | null {
    const row = this.db
      .prepare("SELECT * FROM dataset_content_snapshots WHERE sha256 = ?")
      .get(sha256) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      sha256: String(row.sha256),
      schemaVersion: Number(row.schema_version),
      snapshotJson: String(row.snapshot_json),
      createdAt: String(row.created_at),
    };
  }

  insertContentSnapshot(input: {
    sha256: string;
    schemaVersion: number;
    snapshotJson: string;
    createdAt: string;
  }): void {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO dataset_content_snapshots (sha256, schema_version, snapshot_json, created_at)
         VALUES (?, ?, ?, ?)`,
      )
      .run(input.sha256, input.schemaVersion, input.snapshotJson, input.createdAt);
  }

  createEpisode(input: {
    id: string;
    schemaVersion: number;
    kind: EpisodeKind;
    matchId: string;
    parentEpisodeId: string | null;
    rankedEligible: boolean;
    seed: string;
    contentSha256: string;
    rulesJson: string;
    initialStateJson: string;
    initialStateSha256: string;
    initialObservationsJson: string;
    startedAt: string;
    lastActivityAt: string;
  }): void {
    this.db
      .prepare(
        `INSERT INTO episodes
         (id, schema_version, kind, match_id, parent_episode_id, status, interruption_reason,
          ranked_eligible, seed, content_sha256, rules_json, initial_state_json,
          initial_state_sha256, initial_observations_json, outcome_json, final_observations_json,
          final_state_sha256, sandbox_logs_json, recording_status, recording_error, started_at,
          ended_at, last_activity_at)
         VALUES (?, ?, ?, ?, ?, 'active', NULL, ?, ?, ?, ?, ?, ?, ?, NULL, NULL,
                 NULL, NULL, 'ok', NULL, ?, NULL, ?)`,
      )
      .run(
        input.id,
        input.schemaVersion,
        input.kind,
        input.matchId,
        input.parentEpisodeId,
        input.rankedEligible ? 1 : 0,
        input.seed,
        input.contentSha256,
        input.rulesJson,
        input.initialStateJson,
        input.initialStateSha256,
        input.initialObservationsJson,
        input.startedAt,
        input.lastActivityAt,
      );
  }

  insertSeat(input: EpisodeSeatRow): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO episode_seats
         (episode_id, seat, role, player_pseudonym, deck_id, leader_card_id,
          card_ids_json, bot_policy, bot_policy_version, bot_difficulty)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.episodeId,
        input.seat,
        input.role,
        input.playerPseudonym,
        input.deckId,
        input.leaderCardId,
        input.cardIdsJson,
        input.botPolicy,
        input.botPolicyVersion,
        input.botDifficulty,
      );
  }

  insertStep(input: EpisodeStepRow): void {
    this.db
      .prepare(
        `INSERT INTO episode_steps
         (episode_id, ordinal, actor_seat, actor_kind, step_kind, action_json,
          observations_json, observations_sha256, event_seq_first, event_seq_last, accepted_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.episodeId,
        input.ordinal,
        input.actorSeat,
        input.actorKind,
        input.stepKind,
        input.actionJson,
        input.observationsJson,
        input.observationsSha256,
        input.eventSeqFirst,
        input.eventSeqLast,
        input.acceptedAt,
      );
  }

  insertEvents(rows: EpisodeEventRow[]): void {
    if (rows.length === 0) return;
    const stmt = this.db.prepare(
      `INSERT OR REPLACE INTO episode_events
       (episode_id, seq, round, turn, actor_side, event_type, payload_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const row of rows) {
      stmt.run(
        row.episodeId,
        row.seq,
        row.round,
        row.turn,
        row.actorSide,
        row.eventType,
        row.payloadJson,
        row.createdAt,
      );
    }
  }

  touchEpisode(episodeId: string, at: string): void {
    this.db
      .prepare("UPDATE episodes SET last_activity_at = ? WHERE id = ?")
      .run(at, episodeId);
  }

  completeEpisode(input: {
    id: string;
    outcomeJson: string;
    finalObservationsJson: string;
    finalStateSha256: string;
    sandboxLogsJson: string | null;
    endedAt: string;
  }): boolean {
    const result = this.db
      .prepare(
        `UPDATE episodes
         SET status = 'completed', interruption_reason = NULL, outcome_json = ?,
             final_observations_json = ?, final_state_sha256 = ?, sandbox_logs_json = ?,
             ended_at = ?, last_activity_at = ?
         WHERE id = ? AND status = 'active'`,
      )
      .run(
        input.outcomeJson,
        input.finalObservationsJson,
        input.finalStateSha256,
        input.sandboxLogsJson,
        input.endedAt,
        input.endedAt,
        input.id,
      );
    return Number(result.changes) > 0;
  }

  interruptEpisode(input: {
    id: string;
    reason: string;
    finalObservationsJson: string | null;
    finalStateSha256: string | null;
    sandboxLogsJson: string | null;
    endedAt: string;
  }): boolean {
    const result = this.db
      .prepare(
        `UPDATE episodes
         SET status = 'interrupted', interruption_reason = ?,
             final_observations_json = COALESCE(?, final_observations_json),
             final_state_sha256 = COALESCE(?, final_state_sha256),
             sandbox_logs_json = COALESCE(?, sandbox_logs_json),
             ended_at = ?, last_activity_at = ?
         WHERE id = ? AND status = 'active'`,
      )
      .run(
        input.reason,
        input.finalObservationsJson,
        input.finalStateSha256,
        input.sandboxLogsJson,
        input.endedAt,
        input.endedAt,
        input.id,
      );
    return Number(result.changes) > 0;
  }

  markDegraded(episodeId: string, error: string): void {
    this.db
      .prepare(
        `UPDATE episodes SET recording_status = 'degraded', recording_error = ?
         WHERE id = ? AND recording_status = 'ok'`,
      )
      .run(error.slice(0, 500), episodeId);
  }

  findById(episodeId: string): EpisodeRow | null {
    const row = this.db
      .prepare("SELECT * FROM episodes WHERE id = ?")
      .get(episodeId) as Record<string, unknown> | undefined;
    return row ? mapEpisode(row) : null;
  }

  listSeats(episodeId: string): EpisodeSeatRow[] {
    const rows = this.db
      .prepare("SELECT * FROM episode_seats WHERE episode_id = ? ORDER BY seat ASC")
      .all(episodeId) as Array<Record<string, unknown>>;
    return rows.map(mapSeat);
  }

  listSteps(episodeId: string): EpisodeStepRow[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM episode_steps WHERE episode_id = ? ORDER BY ordinal ASC",
      )
      .all(episodeId) as Array<Record<string, unknown>>;
    return rows.map(mapStep);
  }

  listEvents(episodeId: string): EpisodeEventRow[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM episode_events WHERE episode_id = ? ORDER BY seq ASC",
      )
      .all(episodeId) as Array<Record<string, unknown>>;
    return rows.map(mapEvent);
  }

  listEpisodes(input: {
    after?: { startedAt: string; id: string } | null;
    limit: number;
    episodeId?: string | null;
  }): EpisodeRow[] {
    if (input.episodeId) {
      const row = this.findById(input.episodeId);
      return row ? [row] : [];
    }
    // The routes request limit + 1 to detect whether another page exists. Allow
    // that probe above the public maximum of 500 without exposing 501 rows.
    const limit = Math.max(1, Math.min(501, Math.floor(input.limit)));
    const rows = input.after
      ? (this.db
          .prepare(
            `SELECT * FROM episodes
             WHERE (started_at > ?) OR (started_at = ? AND id > ?)
             ORDER BY started_at ASC, id ASC LIMIT ?`,
          )
          .all(
            input.after.startedAt,
            input.after.startedAt,
            input.after.id,
            limit,
          ) as Array<Record<string, unknown>>)
      : (this.db
          .prepare(
            "SELECT * FROM episodes ORDER BY started_at ASC, id ASC LIMIT ?",
          )
          .all(limit) as Array<Record<string, unknown>>);
    return rows.map(mapEpisode);
  }

  countEpisodes(): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS n FROM episodes")
      .get() as Record<string, unknown>;
    return Number(row.n);
  }

  countSteps(episodeId: string): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS n FROM episode_steps WHERE episode_id = ?")
      .get(episodeId) as Record<string, unknown>;
    return Number(row.n);
  }

  countEvents(episodeId: string): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS n FROM episode_events WHERE episode_id = ?")
      .get(episodeId) as Record<string, unknown>;
    return Number(row.n);
  }

  /**
   * Called on boot: every still-active row belongs to a process that is gone.
   * Also abort left-over active match rows so operational history is honest.
   */
  reconcileActive(reason = "server_restart"): number {
    const endedAt = new Date().toISOString();
    return withTransaction(this.db, () => {
      const result = this.db
        .prepare(
          `UPDATE episodes SET status = 'interrupted', interruption_reason = ?,
             ended_at = ?, last_activity_at = ?
           WHERE status = 'active'`,
        )
        .run(reason, endedAt, endedAt);
      return Number(result.changes);
    });
  }
}
