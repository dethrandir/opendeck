import { z } from "zod";

export const DeckDefinitionSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1).max(80),
  description: z.string().max(500).optional(),
  leaderCardId: z.string().min(1),
  cardIds: z.array(z.string().min(1)),
  isPreset: z.boolean().default(false),
  userId: z.string().min(1).optional(),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
});
export type DeckDefinition = z.infer<typeof DeckDefinitionSchema>;

export const DeckRulesetSchema = z.object({
  minCards: z.number().int().min(1).default(15),
  maxCards: z.number().int().min(1).optional(),
  baseProvision: z.number().int().min(0).default(150),
  unlockAllCards: z.boolean().default(true),
});
export type DeckRuleset = z.infer<typeof DeckRulesetSchema>;

export const DeckValidationErrorCodeSchema = z.enum([
  "UNKNOWN_LEADER",
  "INVALID_LEADER_TYPE",
  "UNKNOWN_CARD",
  "LEADER_IN_DECK",
  "MIN_CARDS",
  "MAX_CARDS",
  "PROVISION_EXCEEDED",
  "COPY_LIMIT_EXCEEDED",
  "SKILL_LIMIT_EXCEEDED",
  "CARD_NOT_OWNED",
]);
export type DeckValidationErrorCode = z.infer<typeof DeckValidationErrorCodeSchema>;

/**
 * Skilled units may occupy at most 40% of deck slots, rounded down. Each copy
 * counts; the separately selected leader is not a slot, and malformed entries
 * (unknown cards or a leader smuggled into `cardIds`) are not slots either.
 */
export function skilledUnitLimit(totalCards: number): number {
  return Math.floor((totalCards * 2) / 5);
}

export const DeckValidationErrorSchema = z.object({
  code: DeckValidationErrorCodeSchema,
  message: z.string().min(1),
  cardId: z.string().min(1).optional(),
});
export type DeckValidationError = z.infer<typeof DeckValidationErrorSchema>;

export const DeckValidationResultSchema = z.object({
  valid: z.boolean(),
  totalCards: z.number().int().min(0),
  totalProvision: z.number().int().min(0),
  provisionBudget: z.number().int().min(0),
  skilledUnits: z.number().int().min(0).default(0),
  skilledLimit: z.number().int().min(0).default(0),
  errors: z.array(DeckValidationErrorSchema),
});
export type DeckValidationResult = z.infer<typeof DeckValidationResultSchema>;
