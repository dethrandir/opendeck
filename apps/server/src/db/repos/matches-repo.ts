import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type {
  MatchMode,
  MatchTelemetrySummary,
  PlayerSide,
  PlayerTelemetry,
} from "@opendeck/shared";
import { withTransaction } from "../database.js";
import { BOT_SYSTEM_USER_ID } from "./users-repo.js";

export interface MatchRecord {
  id: string;
  roomCode: string | null;
  mode: MatchMode;
  status: "active" | "finished" | "aborted";
  winnerUserId: string | null;
  roundsJson: string;
  seed: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export class MatchesRepo {
  constructor(private readonly db: DatabaseSync) {}

  findById(id: string): MatchRecord | null {
    const row = this.db
      .prepare("SELECT * FROM matches WHERE id = ?")
      .get(id) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      id: String(row.id),
      roomCode: row.room_code === null ? null : String(row.room_code),
      mode: String(row.mode) as MatchMode,
      status: String(row.status) as MatchRecord["status"],
      winnerUserId: row.winner_user_id === null ? null : String(row.winner_user_id),
      roundsJson: String(row.rounds_json),
      seed: row.seed === null ? null : String(row.seed),
      startedAt: String(row.started_at),
      finishedAt: row.finished_at === null ? null : String(row.finished_at),
    };
  }

  createActiveMatch(input: {
    id: string;
    roomCode: string | null;
    mode: MatchMode;
    seed?: string;
    startedAt?: string;
  }): void {
    const startedAt = input.startedAt ?? new Date().toISOString();
    this.db
      .prepare(
        `INSERT OR IGNORE INTO matches (id, room_code, mode, status, winner_user_id, rounds_json, seed, started_at, finished_at)
         VALUES (?, ?, ?, 'active', NULL, '[]', ?, ?, NULL)`,
      )
      .run(input.id, input.roomCode, input.mode, input.seed ?? null, startedAt);
  }

  /**
   * A previous process can leave `active` match rows behind. They never enter
   * stats, so marking them aborted on boot keeps operations honest without
   * changing any finished history.
   */
  abortActiveMatches(finishedAt = new Date().toISOString()): number {
    const result = this.db
      .prepare(
        "UPDATE matches SET status = 'aborted', finished_at = ? WHERE status = 'active'",
      )
      .run(finishedAt);
    return Number(result.changes);
  }

  finalizeMatchAndStats(input: {
    summary: MatchTelemetrySummary;
    roomCode: string | null;
    seed?: string;
    playerUserIds: { p1: string; p2: string };
  }): void {
    const { summary, roomCode, seed, playerUserIds } = input;
    const finishedAt = summary.finishedAt ?? new Date().toISOString();
    const startedAt = summary.startedAt ?? finishedAt;

    let winnerUserId: string | null = null;
    if (summary.winnerSide === "p1") winnerUserId = playerUserIds.p1;
    else if (summary.winnerSide === "p2") winnerUserId = playerUserIds.p2;

    withTransaction(this.db, () => {
      const existing = this.findById(summary.matchId);
      if (existing?.status === "finished") {
        return; // Idempotent guard
      }

      if (!existing) {
        this.db
          .prepare(
            `INSERT INTO matches (id, room_code, mode, status, winner_user_id, rounds_json, seed, started_at, finished_at)
             VALUES (?, ?, ?, 'finished', ?, ?, ?, ?, ?)`,
          )
          .run(
            summary.matchId,
            roomCode,
            summary.mode,
            winnerUserId,
            JSON.stringify(summary.rounds),
            seed ?? null,
            startedAt,
            finishedAt,
          );
      } else {
        this.db
          .prepare(
            `UPDATE matches
             SET status = 'finished', winner_user_id = ?, rounds_json = ?, finished_at = ?
             WHERE id = ?`,
          )
          .run(
            winnerUserId,
            JSON.stringify(summary.rounds),
            finishedAt,
            summary.matchId,
          );
      }

      const sides: PlayerSide[] = ["p1", "p2"];
      for (const side of sides) {
        const userId = playerUserIds[side];
        const pt: PlayerTelemetry = summary.players[side];

        this.db
          .prepare(
            `INSERT OR REPLACE INTO match_players
             (id, match_id, user_id, side, deck_id, leader_card_id, rounds_won, highest_round_power, damage_dealt, boost_given, cards_played, emotes_sent, result)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            `${summary.matchId}:${side}`,
            summary.matchId,
            userId,
            side,
            pt.deckId ?? null,
            pt.leaderCardId,
            pt.roundsWon,
            pt.highestRoundPower,
            pt.damageDealt,
            pt.boostGiven,
            pt.cardsPlayed,
            pt.emotesSent,
            pt.result,
          );

        if (userId !== BOT_SYSTEM_USER_ID) {
          this.upsertUserStats(userId, pt, finishedAt);
          this.upsertUserCardStats(userId, pt);
        }
      }

      const insertEvent = this.db.prepare(
        `INSERT OR IGNORE INTO match_events (id, match_id, seq, turn, round, actor_side, event_type, payload_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const evt of summary.events) {
        insertEvent.run(
          crypto.randomUUID(),
          summary.matchId,
          evt.seq,
          evt.turn,
          evt.round,
          evt.actorSide,
          evt.type,
          JSON.stringify(evt.payload),
          evt.timestamp ?? finishedAt,
        );
      }
    });
  }

  private upsertUserStats(
    userId: string,
    pt: PlayerTelemetry,
    updatedAt: string,
  ): void {
    const existing = this.db
      .prepare("SELECT * FROM user_stats WHERE user_id = ?")
      .get(userId) as Record<string, unknown> | undefined;

    const prevMatches = existing ? Number(existing.matches_played) : 0;
    const prevWins = existing ? Number(existing.wins) : 0;
    const prevLosses = existing ? Number(existing.losses) : 0;
    const prevDraws = existing ? Number(existing.draws) : 0;
    const prevRoundsWon = existing ? Number(existing.rounds_won) : 0;
    const prevRoundsLost = existing ? Number(existing.rounds_lost) : 0;
    const prevStreak = existing ? Number(existing.current_win_streak) : 0;
    const prevBestStreak = existing ? Number(existing.best_win_streak) : 0;
    const prevHighestPower = existing ? Number(existing.highest_round_power) : 0;
    const prevDamage = existing ? Number(existing.total_damage_dealt) : 0;
    const prevBoost = existing ? Number(existing.total_boost_given) : 0;
    const prevCards = existing ? Number(existing.total_cards_played) : 0;
    const prevEmotes = existing ? Number(existing.total_emotes_sent) : 0;

    const isWin = pt.result === "win";
    const isLoss = pt.result === "loss";
    const isDraw = pt.result === "draw";
    const nextStreak = isWin ? prevStreak + 1 : isLoss ? 0 : prevStreak;
    const nextBestStreak = Math.max(prevBestStreak, nextStreak);

    this.db
      .prepare(
        `INSERT INTO user_stats
         (user_id, matches_played, wins, losses, draws, rounds_won, rounds_lost, current_win_streak, best_win_streak, highest_round_power, total_damage_dealt, total_boost_given, total_cards_played, total_emotes_sent, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           matches_played = excluded.matches_played,
           wins = excluded.wins,
           losses = excluded.losses,
           draws = excluded.draws,
           rounds_won = excluded.rounds_won,
           rounds_lost = excluded.rounds_lost,
           current_win_streak = excluded.current_win_streak,
           best_win_streak = excluded.best_win_streak,
           highest_round_power = excluded.highest_round_power,
           total_damage_dealt = excluded.total_damage_dealt,
           total_boost_given = excluded.total_boost_given,
           total_cards_played = excluded.total_cards_played,
           total_emotes_sent = excluded.total_emotes_sent,
           updated_at = excluded.updated_at`,
      )
      .run(
        userId,
        prevMatches + 1,
        prevWins + (isWin ? 1 : 0),
        prevLosses + (isLoss ? 1 : 0),
        prevDraws + (isDraw ? 1 : 0),
        prevRoundsWon + pt.roundsWon,
        prevRoundsLost + pt.roundsLost,
        nextStreak,
        nextBestStreak,
        Math.max(prevHighestPower, pt.highestRoundPower),
        prevDamage + pt.damageDealt,
        prevBoost + pt.boostGiven,
        prevCards + pt.cardsPlayed,
        prevEmotes + pt.emotesSent,
        updatedAt,
      );
  }

  private upsertUserCardStats(userId: string, pt: PlayerTelemetry): void {
    const winInc = pt.result === "win" ? 1 : 0;
    const lossInc = pt.result === "loss" ? 1 : 0;
    const drawInc = pt.result === "draw" ? 1 : 0;

    const stmt = this.db.prepare(
      `INSERT INTO user_card_stats (user_id, card_id, times_played, wins, losses, draws, total_damage, total_boost)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id, card_id) DO UPDATE SET
         times_played = user_card_stats.times_played + excluded.times_played,
         wins = user_card_stats.wins + excluded.wins,
         losses = user_card_stats.losses + excluded.losses,
         draws = user_card_stats.draws + excluded.draws,
         total_damage = user_card_stats.total_damage + excluded.total_damage,
         total_boost = user_card_stats.total_boost + excluded.total_boost`,
    );

    for (const cs of pt.cardStats) {
      stmt.run(
        userId,
        cs.cardId,
        cs.timesPlayed,
        winInc,
        lossInc,
        drawInc,
        cs.damageDealt,
        cs.boostGiven,
      );
    }
  }
}
