import { z } from "zod";

export const EmoteToneSchema = z.union([
  z.enum(["taunt", "react", "hype", "friendly"]),
  z.string().min(1),
]);
export type EmoteTone = z.infer<typeof EmoteToneSchema>;

export const EmoteSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  image: z.string().min(1),
  sfx: z.string().min(1).optional(),
  text: z.string().min(1).optional(),
  tone: EmoteToneSchema.optional(),
});
export type Emote = z.infer<typeof EmoteSchema>;

export const PackManifestSchema = z.object({
  id: z
    .string()
    .min(1)
    .regex(/^[a-z0-9-]+$/),
  name: z.string().min(1),
  version: z.string().min(1),
  author: z.string().min(1),
  description: z.string().default(""),
  emotes: z.array(EmoteSchema).default([]),
});
export type PackManifest = z.infer<typeof PackManifestSchema>;
