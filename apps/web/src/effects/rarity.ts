import type { CardRarity } from "@opendeck/shared";

export type RarityGlint = "none" | "short" | "drift" | "flourish";

export interface RarityPresentation {
  rarity: CardRarity;
  label: string;
  /** Frame silhouette remains distinct with every animation disabled. */
  frame: "matte" | "etched" | "layered" | "ornate";
  /** A static, non-animated rarity marker for reduced-motion/low-effects. */
  mark: string;
  glint: RarityGlint;
  /** Ambient particle budget for the Three.js table layer at full effects. */
  particleCount: number;
  /** Primary and secondary burst colours used by the VFX layer. */
  colors: [string, string];
  description: string;
}

export const RARITY_PRESENTATION: Record<CardRarity, RarityPresentation> = {
  common: {
    rarity: "common",
    label: "Common",
    frame: "matte",
    mark: "I",
    glint: "none",
    particleCount: 0,
    colors: ["#9fc2ad", "#4f7563"],
    description: "Simple matte frame",
  },
  rare: {
    rarity: "rare",
    label: "Rare",
    frame: "etched",
    mark: "II",
    glint: "short",
    particleCount: 8,
    colors: ["#8bbde3", "#3c6f96"],
    description: "Etched corners with a short glint",
  },
  epic: {
    rarity: "epic",
    label: "Epic",
    frame: "layered",
    mark: "III",
    glint: "drift",
    particleCount: 18,
    colors: ["#c9a6ec", "#6f4a95"],
    description: "Layered frame with drifting motes",
  },
  legendary: {
    rarity: "legendary",
    label: "Legendary",
    frame: "ornate",
    mark: "IV",
    glint: "flourish",
    particleCount: 30,
    colors: ["#f0d999", "#a8792c"],
    description: "Ornate foil with an entry flourish",
  },
};

export const RARITY_ORDER: CardRarity[] = [
  "common",
  "rare",
  "epic",
  "legendary",
];

export function rarityPresentation(rarity: string | null | undefined): RarityPresentation {
  if (rarity === "rare" || rarity === "epic" || rarity === "legendary") {
    return RARITY_PRESENTATION[rarity];
  }
  return RARITY_PRESENTATION.common;
}

/**
 * Effects budget per rarity. Low effects is an explicit player choice and
 * always disables particles, even on legendary cards; the CSS frame, label
 * and mark stay in place. `undefined` is the persisted reduced-motion default.
 */
export function rarityParticleBudget(
  rarity: string | null | undefined,
  effects: "full" | "low",
  density = 1,
): number {
  if (effects === "low") return 0;
  const count = rarityPresentation(rarity).particleCount;
  return Math.max(0, Math.round(count * Math.max(0, Math.min(1, density))));
}

export function rarityStyleVars(rarity: string | null | undefined): {
  "--rarity-primary": string;
  "--rarity-secondary": string;
} {
  const [primary, secondary] = rarityPresentation(rarity).colors;
  return {
    "--rarity-primary": primary,
    "--rarity-secondary": secondary,
  };
}
