import { z } from "zod";
import {
  MatchModeSchema,
  MatchResultSchema,
  PlayerSideSchema,
} from "./common.js";
import { MatchEventSchema, RoundResultSchema } from "./match.js";

export const CardTelemetrySchema = z.object({
  cardId: z.string().min(1),
  timesPlayed: z.number().int().min(0),
  damageDealt: z.number().int().min(0),
  boostGiven: z.number().int().min(0),
});
export type CardTelemetry = z.infer<typeof CardTelemetrySchema>;

export const PlayerTelemetrySchema = z.object({
  side: PlayerSideSchema,
  deckId: z.string().min(1).optional(),
  leaderCardId: z.string().min(1),
  roundsWon: z.number().int().min(0).max(2),
  roundsLost: z.number().int().min(0).max(2),
  highestRoundPower: z.number().int().min(0),
  damageDealt: z.number().int().min(0),
  boostGiven: z.number().int().min(0),
  cardsPlayed: z.number().int().min(0),
  emotesSent: z.number().int().min(0),
  result: MatchResultSchema,
  cardStats: z.array(CardTelemetrySchema),
});
export type PlayerTelemetry = z.infer<typeof PlayerTelemetrySchema>;

export const MatchTelemetrySummarySchema = z.object({
  matchId: z.string().min(1),
  mode: MatchModeSchema,
  status: z.enum(["active", "finished", "aborted"]),
  winnerSide: z.union([PlayerSideSchema, z.literal("draw")]).nullable(),
  rounds: z.array(RoundResultSchema),
  players: z.object({
    p1: PlayerTelemetrySchema,
    p2: PlayerTelemetrySchema,
  }),
  events: z.array(MatchEventSchema),
  startedAt: z.string().optional(),
  finishedAt: z.string().optional(),
});
export type MatchTelemetrySummary = z.infer<typeof MatchTelemetrySummarySchema>;

export const UserStatsAggregateSchema = z.object({
  userId: z.string().min(1),
  matchesPlayed: z.number().int().min(0),
  wins: z.number().int().min(0),
  losses: z.number().int().min(0),
  draws: z.number().int().min(0),
  winRate: z.number().min(0).max(1),
  roundsWon: z.number().int().min(0),
  roundsLost: z.number().int().min(0),
  currentWinStreak: z.number().int().min(0),
  bestWinStreak: z.number().int().min(0),
  highestRoundPower: z.number().int().min(0),
  totalDamageDealt: z.number().int().min(0),
  totalBoostGiven: z.number().int().min(0),
  totalCardsPlayed: z.number().int().min(0),
  totalEmotesSent: z.number().int().min(0),
  updatedAt: z.string(),
});
export type UserStatsAggregate = z.infer<typeof UserStatsAggregateSchema>;

export const UserCardStatEntrySchema = z.object({
  cardId: z.string().min(1),
  cardName: z.string().min(1),
  timesPlayed: z.number().int().min(0),
  wins: z.number().int().min(0),
  losses: z.number().int().min(0),
  draws: z.number().int().min(0).default(0),
  /** Wins / matches in which the card was played, with draws in the denominator. */
  winRate: z.number().min(0).max(1),
  totalDamage: z.number().int().min(0),
  totalBoost: z.number().int().min(0),
});
export type UserCardStatEntry = z.infer<typeof UserCardStatEntrySchema>;

export const UserLeaderStatEntrySchema = z.object({
  leaderCardId: z.string().min(1),
  leaderName: z.string().min(1),
  matchesPlayed: z.number().int().min(0),
  wins: z.number().int().min(0),
  losses: z.number().int().min(0),
  draws: z.number().int().min(0),
  /** Wins / matches played with this leader, with draws in the denominator. */
  winRate: z.number().min(0).max(1),
});
export type UserLeaderStatEntry = z.infer<typeof UserLeaderStatEntrySchema>;

export const UserRivalryEntrySchema = z.object({
  opponentUserId: z.string().min(1),
  opponentUsername: z.string().min(1),
  opponentDisplayName: z.string().min(1),
  matchesPlayed: z.number().int().min(0),
  wins: z.number().int().min(0),
  losses: z.number().int().min(0),
  draws: z.number().int().min(0),
});
export type UserRivalryEntry = z.infer<typeof UserRivalryEntrySchema>;

export const RecentMatchEntrySchema = z.object({
  matchId: z.string().min(1),
  mode: MatchModeSchema,
  result: MatchResultSchema,
  opponentDisplayName: z.string().min(1),
  leaderCardId: z.string().min(1),
  deckId: z.string().min(1).optional(),
  roundsWon: z.number().int().min(0).max(2),
  roundsLost: z.number().int().min(0).max(2),
  highestRoundPower: z.number().int().min(0),
  startedAt: z.string(),
  finishedAt: z.string().optional(),
});
export type RecentMatchEntry = z.infer<typeof RecentMatchEntrySchema>;

export const UserStatsResponseSchema = z.object({
  stats: UserStatsAggregateSchema,
  topCards: z.array(UserCardStatEntrySchema),
  leaderStats: z.array(UserLeaderStatEntrySchema).default([]),
  rivalries: z.array(UserRivalryEntrySchema),
  recentMatches: z.array(RecentMatchEntrySchema),
});
export type UserStatsResponse = z.infer<typeof UserStatsResponseSchema>;

export const UserCurrencySchema = z.object({
  userId: z.string().min(1),
  currencyCode: z.string().min(1),
  balance: z.number().int().min(0),
});
export type UserCurrency = z.infer<typeof UserCurrencySchema>;

export const UserCardOwnershipSchema = z.object({
  userId: z.string().min(1),
  cardId: z.string().min(1),
  quantity: z.number().int().min(0),
  foilQuantity: z.number().int().min(0),
  acquiredAt: z.string(),
});
export type UserCardOwnership = z.infer<typeof UserCardOwnershipSchema>;

export const UserCosmeticSchema = z.object({
  userId: z.string().min(1),
  cosmeticType: z.string().min(1),
  cosmeticId: z.string().min(1),
  equipped: z.boolean(),
  acquiredAt: z.string(),
});
export type UserCosmetic = z.infer<typeof UserCosmeticSchema>;

export const RewardLedgerEntrySchema = z.object({
  id: z.string().min(1),
  userId: z.string().min(1),
  source: z.enum(["match_win", "crate_open", "admin_grant"]),
  payload: z.record(z.unknown()),
  createdAt: z.string(),
});
export type RewardLedgerEntry = z.infer<typeof RewardLedgerEntrySchema>;
