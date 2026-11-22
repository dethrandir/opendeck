import type { DatabaseSync } from "node:sqlite";
import type { PackRegistry } from "@opendeck/engine";
import type {
  MatchMode,
  MatchResult,
  RecentMatchEntry,
  UserCardStatEntry,
  UserLeaderStatEntry,
  UserRivalryEntry,
  UserStatsAggregate,
  UserStatsResponse,
} from "@opendeck/shared";
import { BOT_SYSTEM_USER_ID } from "./users-repo.js";

export class StatsRepo {
  constructor(private readonly db: DatabaseSync) {}

  getUserStatsResponse(
    userId: string,
    registry: PackRegistry,
  ): UserStatsResponse {
    const aggRow = this.db
      .prepare("SELECT * FROM user_stats WHERE user_id = ?")
      .get(userId) as Record<string, unknown> | undefined;

    const matchesPlayed = aggRow ? Number(aggRow.matches_played) : 0;
    const wins = aggRow ? Number(aggRow.wins) : 0;
    const stats: UserStatsAggregate = {
      userId,
      matchesPlayed,
      wins,
      losses: aggRow ? Number(aggRow.losses) : 0,
      draws: aggRow ? Number(aggRow.draws) : 0,
      winRate: matchesPlayed > 0 ? wins / matchesPlayed : 0,
      roundsWon: aggRow ? Number(aggRow.rounds_won) : 0,
      roundsLost: aggRow ? Number(aggRow.rounds_lost) : 0,
      currentWinStreak: aggRow ? Number(aggRow.current_win_streak) : 0,
      bestWinStreak: aggRow ? Number(aggRow.best_win_streak) : 0,
      highestRoundPower: aggRow ? Number(aggRow.highest_round_power) : 0,
      totalDamageDealt: aggRow ? Number(aggRow.total_damage_dealt) : 0,
      totalBoostGiven: aggRow ? Number(aggRow.total_boost_given) : 0,
      totalCardsPlayed: aggRow ? Number(aggRow.total_cards_played) : 0,
      totalEmotesSent: aggRow ? Number(aggRow.total_emotes_sent) : 0,
      updatedAt: aggRow ? String(aggRow.updated_at) : new Date(0).toISOString(),
    };

    const cardRows = this.db
      .prepare(
        `SELECT * FROM user_card_stats
         WHERE user_id = ?
         ORDER BY times_played DESC, wins DESC, total_damage DESC
         LIMIT 20`,
      )
      .all(userId) as Array<Record<string, unknown>>;

    const topCards: UserCardStatEntry[] = cardRows.map((row) => {
      const cardId = String(row.card_id);
      const cardDef = registry.cards.get(cardId);
      const cWins = Number(row.wins);
      const cLosses = Number(row.losses);
      const cDraws = Number(row.draws ?? 0);
      const cardMatches = cWins + cLosses + cDraws;
      return {
        cardId,
        cardName: cardDef?.name ?? cardId,
        timesPlayed: Number(row.times_played),
        wins: cWins,
        losses: cLosses,
        draws: cDraws,
        winRate: cardMatches > 0 ? cWins / cardMatches : 0,
        totalDamage: Number(row.total_damage),
        totalBoost: Number(row.total_boost),
      };
    });
    const leaderRows = this.db
      .prepare(
        `SELECT
           me.leader_card_id AS leader_card_id,
           COUNT(*) AS matches_played,
           SUM(CASE WHEN me.result = 'win' THEN 1 ELSE 0 END) AS wins,
           SUM(CASE WHEN me.result = 'loss' THEN 1 ELSE 0 END) AS losses,
           SUM(CASE WHEN me.result = 'draw' THEN 1 ELSE 0 END) AS draws
         FROM match_players me
         JOIN matches m ON m.id = me.match_id AND m.status = 'finished'
         WHERE me.user_id = ?
         GROUP BY me.leader_card_id
         ORDER BY matches_played DESC, wins DESC
         LIMIT 20`,
      )
      .all(userId) as Array<Record<string, unknown>>;
    const leaderStats: UserLeaderStatEntry[] = leaderRows.map((row) => {
      const leaderCardId = String(row.leader_card_id);
      const leaderDef = registry.cards.get(leaderCardId);
      const leaderMatches = Number(row.matches_played);
      const leaderWins = Number(row.wins);
      return {
        leaderCardId,
        leaderName: leaderDef?.name ?? leaderCardId,
        matchesPlayed: leaderMatches,
        wins: leaderWins,
        losses: Number(row.losses),
        draws: Number(row.draws),
        winRate: leaderMatches > 0 ? leaderWins / leaderMatches : 0,
      };
    });

    const rivalryRows = this.db
      .prepare(
        `SELECT
           opp.user_id AS opponent_user_id,
           u.username AS opponent_username,
           u.display_name AS opponent_display_name,
           COUNT(*) AS matches_played,
           SUM(CASE WHEN me.result = 'win' THEN 1 ELSE 0 END) AS wins,
           SUM(CASE WHEN me.result = 'loss' THEN 1 ELSE 0 END) AS losses,
           SUM(CASE WHEN me.result = 'draw' THEN 1 ELSE 0 END) AS draws
         FROM match_players me
         JOIN matches m ON m.id = me.match_id AND m.status = 'finished'
         JOIN match_players opp ON opp.match_id = me.match_id AND opp.side != me.side
         JOIN users u ON u.id = opp.user_id
         WHERE me.user_id = ? AND opp.user_id != ?
         GROUP BY opp.user_id, u.username, u.display_name
         ORDER BY matches_played DESC, wins DESC
         LIMIT 10`,
      )
      .all(userId, BOT_SYSTEM_USER_ID) as Array<Record<string, unknown>>;

    const rivalries: UserRivalryEntry[] = rivalryRows.map((row) => ({
      opponentUserId: String(row.opponent_user_id),
      opponentUsername: String(row.opponent_username),
      opponentDisplayName: String(row.opponent_display_name),
      matchesPlayed: Number(row.matches_played),
      wins: Number(row.wins),
      losses: Number(row.losses),
      draws: Number(row.draws),
    }));

    const recentRows = this.db
      .prepare(
        `SELECT
           m.id AS match_id,
           m.mode AS mode,
           m.started_at AS started_at,
           m.finished_at AS finished_at,
           me.result AS result,
           me.leader_card_id AS leader_card_id,
           me.deck_id AS deck_id,
           me.rounds_won AS rounds_won,
           opp.rounds_won AS opp_rounds_won,
           me.highest_round_power AS highest_round_power,
           u.display_name AS opponent_display_name
         FROM match_players me
         JOIN matches m ON m.id = me.match_id AND m.status = 'finished'
         JOIN match_players opp ON opp.match_id = me.match_id AND opp.side != me.side
         JOIN users u ON u.id = opp.user_id
         WHERE me.user_id = ?
         ORDER BY m.started_at DESC
         LIMIT 20`,
      )
      .all(userId) as Array<Record<string, unknown>>;

    const recentMatches: RecentMatchEntry[] = recentRows.map((row) => ({
      matchId: String(row.match_id),
      mode: String(row.mode) as MatchMode,
      result: String(row.result ?? "draw") as MatchResult,
      opponentDisplayName: String(row.opponent_display_name),
      leaderCardId: String(row.leader_card_id),
      deckId: row.deck_id === null ? undefined : String(row.deck_id),
      roundsWon: Math.min(2, Number(row.rounds_won)) as 0 | 1 | 2,
      roundsLost: Math.min(2, Number(row.opp_rounds_won)) as 0 | 1 | 2,
      highestRoundPower: Number(row.highest_round_power),
      startedAt: String(row.started_at),
      finishedAt: row.finished_at === null ? undefined : String(row.finished_at),
    }));

    return {
      stats,
      topCards,
      leaderStats,
      rivalries,
      recentMatches,
    };
  }
}
