import { z } from "zod";
import { CardAssetsSchema } from "./card.js";
import {
  AbilityTriggerSchema,
  BoardRowSchema,
  CardRaritySchema,
  CardRowPlacementSchema,
  KeywordSchema,
  MatchPhaseSchema,
  PlayerSideSchema,
  StatusMapSchema,
  TargetingTypeSchema,
  ViewerSideSchema,
} from "./common.js";

export const UnitTargetSpecSchema = z.object({
  kind: z.literal("unit"),
  instanceId: z.string().min(1),
  side: PlayerSideSchema,
  row: BoardRowSchema,
  cardName: z.string().min(1).optional(),
});
export type UnitTargetSpec = z.infer<typeof UnitTargetSpecSchema>;

export const RowTargetSpecSchema = z.object({
  kind: z.literal("row"),
  side: PlayerSideSchema,
  row: BoardRowSchema,
});
export type RowTargetSpec = z.infer<typeof RowTargetSpecSchema>;

export const TargetSpecSchema = z.discriminatedUnion("kind", [
  UnitTargetSpecSchema,
  RowTargetSpecSchema,
]);
export type TargetSpec = z.infer<typeof TargetSpecSchema>;

export const ActionTargetSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("unit"),
    instanceId: z.string().min(1),
    side: PlayerSideSchema.optional(),
    row: BoardRowSchema.optional(),
    cardName: z.string().min(1).optional(),
  }),
  RowTargetSpecSchema,
]);
export type ActionTarget = z.infer<typeof ActionTargetSchema>;

export const ObservedAbilitySchema = z.object({
  trigger: AbilityTriggerSchema,
  name: z.string(),
  description: z.string(),
  targeting: TargetingTypeSchema,
  charges: z.number().int().min(0).optional(),
  cooldown: z.number().int().min(0).optional(),
  zeal: z.boolean().optional(),
});
export type ObservedAbility = z.infer<typeof ObservedAbilitySchema>;

export const ObservedBoardCardSchema = z.object({
  instanceId: z.string().min(1),
  cardId: z.string().min(1),
  name: z.string().min(1),
  title: z.string().optional(),
  quote: z.string().optional(),
  type: z.enum(["unit", "artifact"]),
  rarity: CardRaritySchema,
  frame: z.string().optional(),
  tags: z.array(z.string()),
  owner: PlayerSideSchema,
  row: BoardRowSchema,
  position: z.number().int().min(0),
  basePower: z.number().int().min(0),
  boost: z.number().int().min(0),
  damage: z.number().int().min(0),
  auraModifier: z.number().int(),
  effectivePower: z.number().int().min(0),
  armor: z.number().int().min(0),
  statuses: StatusMapSchema,
  charges: z.number().int().min(0),
  cooldown: z.number().int().min(0),
  locked: z.boolean(),
  zeal: z.boolean(),
  canActivateOrder: z.boolean(),
  ability: ObservedAbilitySchema.optional(),
  assets: CardAssetsSchema.optional(),
});
export type ObservedBoardCard = z.infer<typeof ObservedBoardCardSchema>;

export const ObservedHandCardSchema = z.object({
  instanceId: z.string().min(1),
  cardId: z.string().min(1),
  name: z.string().min(1),
  title: z.string().optional(),
  quote: z.string().optional(),
  type: z.enum(["unit", "special", "artifact"]),
  rarity: CardRaritySchema,
  frame: z.string().optional(),
  tags: z.array(z.string()),
  keywords: z.array(KeywordSchema).default([]),
  basePower: z.number().int().min(0).optional(),
  armor: z.number().int().min(0).optional(),
  provision: z.number().int().min(0),
  row: CardRowPlacementSchema.optional(),
  ability: ObservedAbilitySchema.optional(),
  assets: CardAssetsSchema.optional(),
});
export type ObservedHandCard = z.infer<typeof ObservedHandCardSchema>;

export const ObservedGraveyardCardSchema = ObservedHandCardSchema;
export type ObservedGraveyardCard = z.infer<typeof ObservedGraveyardCardSchema>;

export const ObservedLeaderSchema = z.object({
  instanceId: z.string().min(1),
  cardId: z.string().min(1),
  name: z.string().min(1),
  title: z.string().optional(),
  quote: z.string().optional(),
  rarity: CardRaritySchema,
  frame: z.string().optional(),
  tags: z.array(z.string()),
  provisionBonus: z.number().int().min(0),
  ability: ObservedAbilitySchema,
  charges: z.number().int().min(0),
  cooldown: z.number().int().min(0),
  available: z.boolean(),
  assets: CardAssetsSchema.optional(),
});
export type ObservedLeader = z.infer<typeof ObservedLeaderSchema>;

export const ObservedSideSchema = z.object({
  side: PlayerSideSchema,
  displayName: z.string().min(1).default("Player"),
  crowns: z.number().int().min(0).max(2),
  passed: z.boolean(),
  totalPower: z.number().int().min(0),
  rowPowers: z.object({
    melee: z.number().int().min(0),
    ranged: z.number().int().min(0),
  }),
  rows: z.object({
    melee: z.array(ObservedBoardCardSchema),
    ranged: z.array(ObservedBoardCardSchema),
  }),
  leader: ObservedLeaderSchema,
  handCount: z.number().int().min(0),
  hand: z.array(ObservedHandCardSchema).optional(),
  deckCount: z.number().int().min(0),
  graveyard: z.array(ObservedGraveyardCardSchema),
  mulligansRemaining: z.number().int().min(0),
  mulliganFinished: z.boolean(),
});
export type ObservedSide = z.infer<typeof ObservedSideSchema>;

export const RoundResultSchema = z.object({
  round: z.number().int().min(1).max(3),
  p1Power: z.number().int().min(0),
  p2Power: z.number().int().min(0),
  winnerSide: z.union([PlayerSideSchema, z.literal("tie")]),
});
export type RoundResult = z.infer<typeof RoundResultSchema>;

export const LegalActionSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("mulligan"),
    cardInstanceId: z.string().min(1),
    cardName: z.string().min(1),
  }),
  z.object({
    type: z.literal("finish_mulligan"),
  }),
  z.object({
    type: z.literal("play_card"),
    cardInstanceId: z.string().min(1),
    cardName: z.string().min(1),
    cardType: z.enum(["unit", "special", "artifact"]),
    validRows: z.array(BoardRowSchema),
    requiresTarget: z.boolean(),
    validTargets: z.array(TargetSpecSchema).optional(),
  }),
  z.object({
    type: z.literal("use_order"),
    sourceInstanceId: z.string().min(1),
    cardName: z.string().min(1),
    requiresTarget: z.boolean(),
    validTargets: z.array(TargetSpecSchema).optional(),
  }),
  z.object({
    type: z.literal("use_leader"),
    cardName: z.string().min(1),
    requiresTarget: z.boolean(),
    validTargets: z.array(TargetSpecSchema).optional(),
  }),
  z.object({
    type: z.literal("pass"),
  }),
  z.object({
    type: z.literal("end_turn"),
  }),
]);
export type LegalAction = z.infer<typeof LegalActionSchema>;

export const MatchActionInputSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("mulligan"),
    cardInstanceId: z.string().min(1),
  }),
  z.object({
    type: z.literal("finish_mulligan"),
  }),
  z.object({
    type: z.literal("play_card"),
    cardInstanceId: z.string().min(1),
    row: BoardRowSchema.optional(),
    position: z.number().int().min(0).max(8).optional(),
    target: ActionTargetSchema.optional(),
  }),
  z.object({
    type: z.literal("use_order"),
    sourceInstanceId: z.string().min(1),
    target: ActionTargetSchema.optional(),
  }),
  z.object({
    type: z.literal("use_leader"),
    target: ActionTargetSchema.optional(),
  }),
  z.object({
    type: z.literal("pass"),
  }),
  z.object({
    type: z.literal("end_turn"),
  }),
]);
export type MatchActionInput = z.infer<typeof MatchActionInputSchema>;

export const KnownVfxTypeSchema = z.enum([
  "lightning",
  "meteor",
  "rally_wave",
  "shield_pop",
  "boost_spark",
  "heal_pulse",
  "lock_chain",
  "hit_slash",
  "bleed_drop",
]);
export type KnownVfxType = z.infer<typeof KnownVfxTypeSchema>;

export const VfxTypeSchema = z.union([KnownVfxTypeSchema, z.string().min(1)]);
export type VfxType = z.infer<typeof VfxTypeSchema>;

export const MatchEventTypeSchema = z.enum([
  "match_started",
  "round_started",
  "round_ended",
  "match_finished",
  "mulligan_card",
  "mulligan_finished",
  "turn_started",
  "turn_ended",
  "player_passed",
  "card_played",
  "order_activated",
  "leader_activated",
  "card_drawn",
  "card_spawned",
  "card_moved",
  "card_destroyed",
  "card_banished",
  "card_damaged",
  "card_boosted",
  "card_healed",
  "card_strengthened",
  "card_weakened",
  "armor_gained",
  "status_applied",
  "status_removed",
  "aura_updated",
  "vfx_emitted",
  "sfx_played",
  "lua_log",
  "lua_error",
]);
export type MatchEventType = z.infer<typeof MatchEventTypeSchema>;

export const MatchEventSchema = z.object({
  seq: z.number().int().min(0),
  round: z.number().int().min(1).max(3),
  turn: z.number().int().min(0),
  actorSide: PlayerSideSchema.nullable(),
  type: MatchEventTypeSchema,
  payload: z.record(z.unknown()),
  timestamp: z.string().optional(),
});
export type MatchEvent = z.infer<typeof MatchEventSchema>;

export const MatchObservationSchema = z.object({
  matchId: z.string().min(1),
  round: z.number().int().min(1).max(3),
  turn: z.number().int().min(0),
  phase: MatchPhaseSchema,
  activeSide: PlayerSideSchema.nullable(),
  viewerSide: ViewerSideSchema,
  winnerSide: z
    .union([PlayerSideSchema, z.literal("draw")])
    .nullable()
    .optional(),
  turnActionTaken: z.boolean(),
  cardPlayedThisTurn: z.boolean(),
  rounds: z.array(RoundResultSchema),
  p1: ObservedSideSchema,
  p2: ObservedSideSchema,
  legalActions: z.array(LegalActionSchema),
  recentEvents: z.array(MatchEventSchema).default([]),
});
export type MatchObservation = z.infer<typeof MatchObservationSchema>;
