import { z } from "zod";

export const OPENDECK_PROTOCOL_VERSION = "1.0.0" as const;

export const PlayerSideSchema = z.enum(["p1", "p2"]);
export type PlayerSide = z.infer<typeof PlayerSideSchema>;

export const ViewerSideSchema = z.enum(["p1", "p2", "spectator"]);
export type ViewerSide = z.infer<typeof ViewerSideSchema>;

export const BoardRowSchema = z.enum(["melee", "ranged"]);
export type BoardRow = z.infer<typeof BoardRowSchema>;

export const CardRowPlacementSchema = z.enum(["melee", "ranged", "any"]);
export type CardRowPlacement = z.infer<typeof CardRowPlacementSchema>;

export const CardTypeSchema = z.enum(["unit", "special", "artifact", "leader"]);
export type CardType = z.infer<typeof CardTypeSchema>;

export const CardRaritySchema = z.enum(["common", "rare", "epic", "legendary"]);
export type CardRarity = z.infer<typeof CardRaritySchema>;

export const AbilityTriggerSchema = z.enum([
  "deploy",
  "order",
  "passive",
  "engine",
  "none",
]);
export type AbilityTrigger = z.infer<typeof AbilityTriggerSchema>;

export const TargetingTypeSchema = z.enum([
  "none",
  "ally_unit",
  "enemy_unit",
  "any_unit",
  "ally_row",
  "enemy_row",
  "any_row",
  "custom",
]);
export type TargetingType = z.infer<typeof TargetingTypeSchema>;

export const StatusNameSchema = z.enum([
  "locked",
  "shield",
  "bleeding",
  "vitality",
  "doomed",
  "immune",
  "spy",
  "resilience",
]);
export type StatusName = z.infer<typeof StatusNameSchema>;

export const KeywordSchema = StatusNameSchema;
export type Keyword = z.infer<typeof KeywordSchema>;

export const StatusMapSchema = z.object({
  locked: z.boolean().default(false),
  shield: z.boolean().default(false),
  bleeding: z.number().int().min(0).default(0),
  vitality: z.number().int().min(0).default(0),
  doomed: z.boolean().default(false),
  immune: z.boolean().default(false),
  spy: z.boolean().default(false),
  resilience: z.boolean().default(false),
});
export type StatusMap = z.infer<typeof StatusMapSchema>;

export const MatchPhaseSchema = z.enum(["mulligan", "playing", "finished"]);
export type MatchPhase = z.infer<typeof MatchPhaseSchema>;

export const MatchModeSchema = z.enum(["pvp", "bot", "sandbox"]);
export type MatchMode = z.infer<typeof MatchModeSchema>;

/**
 * Built-in bot policies. `strategic` is a deterministic public-information
 * search; `heuristic` and `random` remain available as baselines/fallbacks.
 */
export const BotDifficultySchema = z.enum([
  "random",
  "heuristic",
  "strategic",
]);
export type BotDifficulty = z.infer<typeof BotDifficultySchema>;

export const MatchResultSchema = z.enum(["win", "loss", "draw"]);
export type MatchResult = z.infer<typeof MatchResultSchema>;

export const UserRoleSchema = z.enum(["admin", "user", "bot"]);
export type UserRole = z.infer<typeof UserRoleSchema>;

export const UserStatusSchema = z.enum(["active", "pending", "banned"]);
export type UserStatus = z.infer<typeof UserStatusSchema>;
