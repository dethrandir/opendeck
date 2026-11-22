import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  FIXTURE_CARDS,
  FIXTURE_EMOTES,
  FIXTURE_OBSERVATION,
  RARITY_FIXTURES,
} from "../src/dev/fixtures.js";
import { galleryAssetUrl } from "../src/dev/gallery-assets.js";

const PACK_ROOT = fileURLToPath(
  new URL("../../../packs/starter-chaos/", import.meta.url),
);

interface RawCard {
  id: string;
  name: string;
  type: string;
  rarity: string;
  tags: string[];
  keywords?: string[];
  basePower?: number;
  armor?: number;
  provision?: number;
  row?: string;
  provisionBonus?: number;
  ability?: {
    trigger: string;
    name: string;
    description: string;
    targeting: string;
    charges?: number;
    zeal?: boolean;
  };
  assets: { portrait: string };
}

function rawCard(cardId: string): RawCard {
  const slug = cardId.split(":")[1];
  return JSON.parse(
    readFileSync(path.join(PACK_ROOT, "cards", `${slug}.json`), "utf8"),
  ) as RawCard;
}

function rawPack(): {
  emotes: Array<{
    id: string;
    name: string;
    image: string;
    text?: string;
    tone?: string;
  }>;
} {
  return JSON.parse(readFileSync(path.join(PACK_ROOT, "pack.json"), "utf8")) as {
    emotes: Array<{
      id: string;
      name: string;
      image: string;
      text?: string;
      tone?: string;
    }>;
  };
}

describe("gallery fixture parity with the starter pack", () => {
  it("matches card identity, stats, art and ability text", () => {
    for (const [cardId, definition] of Object.entries(FIXTURE_CARDS)) {
      const raw = rawCard(cardId);
      expect(definition.id, cardId).toBe(raw.id);
      expect(definition.name, cardId).toBe(raw.name);
      expect(definition.type, cardId).toBe(raw.type);
      expect(definition.rarity, cardId).toBe(raw.rarity);
      expect(definition.tags, cardId).toEqual(raw.tags);
      expect(definition.keywords ?? [], cardId).toEqual(raw.keywords ?? []);
      expect(definition.assets.portrait, cardId).toBe(raw.assets.portrait);
      expect(definition.ability?.name, cardId).toBe(raw.ability?.name);
      expect(definition.ability?.description, cardId).toBe(
        raw.ability?.description,
      );
      expect(definition.ability?.trigger, cardId).toBe(raw.ability?.trigger);
      expect(definition.ability?.targeting, cardId).toBe(
        raw.ability?.targeting,
      );
      if (definition.type === "unit") {
        expect(definition.basePower, cardId).toBe(raw.basePower);
        expect(definition.armor, cardId).toBe(raw.armor ?? 0);
        expect(definition.provision, cardId).toBe(raw.provision);
        expect(definition.row, cardId).toBe(raw.row);
      }
      expect(
        galleryAssetUrl("starter-chaos", definition.assets.portrait),
        `${cardId} portrait is allowlisted`,
      ).toBeTruthy();
    }
  });

  it("renders the pack armor and leader charge values", () => {
    const redGuard = FIXTURE_OBSERVATION.p1.rows.melee[0]!;
    expect(redGuard.cardId).toBe("starter-chaos:red-guard");
    expect(redGuard.armor).toBe(1);
    expect(redGuard.effectivePower).toBe(6);
    expect(redGuard.ability).toBeUndefined();

    for (const card of FIXTURE_OBSERVATION.p1.hand ?? []) {
      const raw = rawCard(card.cardId);
      expect(card.tags, card.cardId).toEqual(raw.tags);
      expect(card.keywords, card.cardId).toEqual(raw.keywords ?? []);
      expect(card.ability?.name, card.cardId).toBe(raw.ability?.name);
      expect(card.ability?.description, card.cardId).toBe(
        raw.ability?.description,
      );
    }

    const raws = [
      ["p1" as const, "starter-chaos:iron-marshal"],
      ["p2" as const, "starter-chaos:archmage-troll"],
    ] as const;
    for (const [side, cardId] of raws) {
      const leader = FIXTURE_OBSERVATION[side].leader;
      const raw = rawCard(cardId);
      const rawAbility = raw.ability!;
      expect(leader.cardId).toBe(raw.id);
      expect(leader.name).toBe(raw.name);
      expect(leader.tags).toEqual(raw.tags);
      expect(leader.provisionBonus).toBe(raw.provisionBonus);
      expect(leader.charges).toBe(rawAbility.charges);
      expect(leader.ability.name).toBe(rawAbility.name);
      expect(leader.ability.description).toBe(rawAbility.description);
      expect(leader.ability.targeting).toBe(rawAbility.targeting);
      expect(leader.ability.charges).toBe(rawAbility.charges);
      expect(leader.ability.zeal).toBe(rawAbility.zeal);
      expect(leader.assets?.portrait).toBe(raw.assets.portrait);
      expect(
        galleryAssetUrl("starter-chaos", raw.assets.portrait),
        `${cardId} leader portrait is allowlisted`,
      ).toBeTruthy();
    }
  });

  it("matches every rarity preview to its pack card", () => {
    for (const entry of RARITY_FIXTURES) {
      const raw = rawCard(entry.card.cardId);
      expect(entry.card.name).toBe(raw.name);
      expect(entry.card.rarity).toBe(raw.rarity);
      expect(entry.card.basePower).toBe(raw.basePower);
      expect(entry.card.armor).toBe(raw.armor ?? 0);
      expect(entry.card.assets?.portrait).toBe(raw.assets.portrait);
      expect(entry.card.ability?.name).toBe(raw.ability?.name);
    }
  });

  it("matches the pack emote ids, art, text and tones", () => {
    const pack = rawPack();
    for (const emote of FIXTURE_EMOTES) {
      const raw = pack.emotes.find((entry) => entry.id === emote.id);
      expect(raw, emote.id).toBeTruthy();
      expect(emote.packId).toBe("starter-chaos");
      expect(emote.name).toBe(raw!.name);
      expect(emote.image).toBe(raw!.image);
      expect(emote.text).toBe(raw!.text);
      expect(emote.tone).toBe(raw!.tone);
      expect(
        galleryAssetUrl(emote.packId, emote.image),
        `${emote.id} emote is allowlisted`,
      ).toBeTruthy();
    }
  });
});
