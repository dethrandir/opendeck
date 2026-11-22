import { z } from "zod";
import {
  AbilityTriggerSchema,
  CardRaritySchema,
  CardRowPlacementSchema,
  KeywordSchema,
  TargetingTypeSchema,
} from "./common.js";

export const CardAbilitySchema = z.object({
  trigger: AbilityTriggerSchema,
  name: z.string().min(1),
  description: z.string(),
  targeting: TargetingTypeSchema.default("none"),
  charges: z.number().int().min(0).optional(),
  cooldown: z.number().int().min(0).optional(),
  zeal: z.boolean().optional(),
});
export type CardAbility = z.infer<typeof CardAbilitySchema>;

export const CardAssetsSchema = z.object({
  portrait: z.string().min(1),
  sfxPlay: z.string().min(1).optional(),
  sfxActive: z.string().min(1).optional(),
  sfxDestroy: z.string().min(1).optional(),
});
export type CardAssets = z.infer<typeof CardAssetsSchema>;

const CardIdSchema = z
  .string()
  .min(1)
  .regex(/^[a-z0-9_-]+:[a-z0-9_-]+$/);

const CardCommonShape = {
  id: CardIdSchema,
  name: z.string().min(1),
  title: z.string().min(1).optional(),
  quote: z.string().optional(),
  rarity: CardRaritySchema,
  frame: z.string().min(1).optional(),
  tags: z.array(z.string().min(1)).default([]),
  keywords: z.array(KeywordSchema).default([]),
  assets: CardAssetsSchema,
  script: z.string().min(1).optional(),
};

export const UnitCardDefinitionSchema = z.object({
  ...CardCommonShape,
  type: z.literal("unit"),
  basePower: z.number().int().min(0),
  armor: z.number().int().min(0).default(0),
  provision: z.number().int().min(0),
  row: CardRowPlacementSchema,
  /**
   * Omit for a strength-only unit. A plain unit must not carry a script or
   * starting keywords; those are intrinsic gameplay effects and must be
   * declared through `ability` so the deck validator can count them.
   */
  ability: CardAbilitySchema.optional(),
});
export type UnitCardDefinition = z.infer<typeof UnitCardDefinitionSchema>;

export const SpecialCardDefinitionSchema = z.object({
  ...CardCommonShape,
  type: z.literal("special"),
  provision: z.number().int().min(0),
  ability: CardAbilitySchema,
});
export type SpecialCardDefinition = z.infer<typeof SpecialCardDefinitionSchema>;

export const ArtifactCardDefinitionSchema = z.object({
  ...CardCommonShape,
  type: z.literal("artifact"),
  provision: z.number().int().min(0),
  row: CardRowPlacementSchema,
  ability: CardAbilitySchema,
});
export type ArtifactCardDefinition = z.infer<typeof ArtifactCardDefinitionSchema>;

export const LeaderCardDefinitionSchema = z.object({
  ...CardCommonShape,
  type: z.literal("leader"),
  provisionBonus: z.number().int().min(0),
  ability: CardAbilitySchema,
});
export type LeaderCardDefinition = z.infer<typeof LeaderCardDefinitionSchema>;

export const CardDefinitionSchema = z
  .discriminatedUnion("type", [
    UnitCardDefinitionSchema,
    SpecialCardDefinitionSchema,
    ArtifactCardDefinitionSchema,
    LeaderCardDefinitionSchema,
  ])
  .superRefine((card, ctx) => {
    if (card.type !== "unit" || card.ability) return;

    if (card.script !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["script"],
        message: "A plain unit without an ability must omit its script",
      });
    }
    if (card.keywords.length > 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["keywords"],
        message:
          "A keyword-only unit must declare an ability so it counts as skilled",
      });
    }
  });
export type CardDefinition = z.infer<typeof CardDefinitionSchema>;
