import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  CardDefinitionSchema,
  DeckDefinitionSchema,
  PackManifestSchema,
  type CardDefinition,
} from "../src/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const packRoot = path.resolve(__dirname, "../../../packs/starter-chaos");

describe("packs/starter-chaos fixtures", () => {
  it("validates pack.json manifest and 6 emotes", () => {
    const raw = JSON.parse(
      readFileSync(path.join(packRoot, "pack.json"), "utf8"),
    );
    const manifest = PackManifestSchema.parse(raw);
    expect(manifest.id).toBe("starter-chaos");
    expect(manifest.emotes).toHaveLength(6);
  });

  it("validates all 21 card JSON definitions", () => {
    const cardsDir = path.join(packRoot, "cards");
    const files = readdirSync(cardsDir).filter((f) => f.endsWith(".json")).sort();
    expect(files).toHaveLength(21);

    const parsedCards = new Map<string, CardDefinition>();
    for (const file of files) {
      const raw = JSON.parse(
        readFileSync(path.join(cardsDir, file), "utf8"),
      );
      const card = CardDefinitionSchema.parse(raw);
      expect(parsedCards.has(card.id)).toBe(false);
      parsedCards.set(card.id, card);
    }

    const byType = { unit: 0, special: 0, artifact: 0, leader: 0 };
    for (const card of parsedCards.values()) {
      byType[card.type] += 1;
    }
    expect(byType).toEqual({ unit: 15, special: 3, artifact: 1, leader: 2 });

    expect(parsedCards.get("starter-chaos:julius-caesar")?.ability.charges).toBe(0);
    expect(parsedCards.get("starter-chaos:julius-caesar")?.ability.cooldown).toBe(2);
    expect(parsedCards.get("starter-chaos:propaganda-radio")?.ability.charges).toBe(0);
    expect(parsedCards.get("starter-chaos:propaganda-radio")?.ability.cooldown).toBe(2);
    expect(parsedCards.get("starter-chaos:shrek")?.ability.trigger).toBe("engine");
    expect(parsedCards.get("starter-chaos:toxic-streamer")?.ability.trigger).toBe("engine");
    expect(parsedCards.get("starter-chaos:gigachad")?.keywords).toEqual(["resilience"]);
    expect(parsedCards.get("starter-chaos:troll-spy")?.keywords).toEqual(["spy"]);

    for (const cardId of [
      "starter-chaos:red-guard",
      "starter-chaos:shield-knight",
      "starter-chaos:trench-sniper",
      "starter-chaos:keyboard-warrior",
    ]) {
      const card = parsedCards.get(cardId);
      expect(card?.type, cardId).toBe("unit");
      if (card?.type === "unit") {
        expect(card.ability, cardId).toBeUndefined();
        expect(card.script, cardId).toBeUndefined();
        expect(card.keywords, cardId).toEqual([]);
      }
    }
  });

  it("validates both preset decks and cross-references card IDs", () => {
    const cardsDir = path.join(packRoot, "cards");
    const cardMap = new Map<string, CardDefinition>();
    for (const file of readdirSync(cardsDir).filter((f) => f.endsWith(".json"))) {
      const card = CardDefinitionSchema.parse(
        JSON.parse(readFileSync(path.join(cardsDir, file), "utf8")),
      );
      cardMap.set(card.id, card);
    }

    const decksDir = path.join(packRoot, "decks");
    const deckFiles = readdirSync(decksDir).filter((f) => f.endsWith(".json")).sort();
    expect(deckFiles).toEqual(["historical-alliance.json", "meme-wizards.json"]);

    for (const file of deckFiles) {
      const raw = JSON.parse(readFileSync(path.join(decksDir, file), "utf8"));
      const deck = DeckDefinitionSchema.parse(raw);
      expect(deck.cardIds).toHaveLength(15);
      const leader = cardMap.get(deck.leaderCardId);
      expect(leader?.type).toBe("leader");
      for (const id of deck.cardIds) {
        const c = cardMap.get(id);
        expect(c).toBeDefined();
        expect(c?.type).not.toBe("leader");
      }
      const skilledUnits = deck.cardIds.filter((id) => {
        const card = cardMap.get(id);
        return card?.type === "unit" && card.ability !== undefined;
      }).length;
      expect(skilledUnits, deck.id).toBe(6);
      expect(Math.floor((deck.cardIds.length * 2) / 5), deck.id).toBe(6);
    }
  });
});
