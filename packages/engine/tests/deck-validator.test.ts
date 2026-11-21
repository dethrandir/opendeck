import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, beforeAll } from "vitest";
import {
  loadPacksFromDir,
  validateDeck,
  type PackRegistry,
} from "../src/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const packsDir = path.resolve(__dirname, "../../../packs");

let registry: PackRegistry;

beforeAll(async () => {
  registry = await loadPacksFromDir(packsDir, { strict: true });
});

describe("DeckValidator", () => {
  it("validates both starter-chaos preset decks with default 15-card minimum", () => {
    const hist = registry.decks.get("starter-chaos:deck-historical");
    const meme = registry.decks.get("starter-chaos:deck-meme-wizards");
    expect(hist).toBeDefined();
    expect(meme).toBeDefined();

    const r1 = validateDeck(hist!, registry);
    expect(r1.valid).toBe(true);
    expect(r1.totalCards).toBe(15);
    expect(r1.totalProvision).toBe(94);
    expect(r1.provisionBudget).toBe(165);
    expect(r1.errors).toEqual([]);

    const r2 = validateDeck(meme!, registry);
    expect(r2.valid).toBe(true);
    expect(r2.totalCards).toBe(15);
    expect(r2.totalProvision).toBe(99);
    expect(r2.provisionBudget).toBe(165);
    expect(r2.errors).toEqual([]);
  });

  it("enforces configurable minCards (default 15, custom 25) and maxCards", () => {
    const hist = registry.decks.get("starter-chaos:deck-historical")!;
    const shortDeck = {
      leaderCardId: hist.leaderCardId,
      cardIds: hist.cardIds.slice(0, 14),
    };
    const rShort = validateDeck(shortDeck, registry);
    expect(rShort.valid).toBe(false);
    expect(rShort.errors.some((e) => e.code === "MIN_CARDS")).toBe(true);

    const rStandard = validateDeck(hist, registry, { minCards: 25 });
    expect(rStandard.valid).toBe(false);
    expect(rStandard.errors.some((e) => e.code === "MIN_CARDS")).toBe(true);

    const rMax = validateDeck(hist, registry, { minCards: 10, maxCards: 12 });
    expect(rMax.valid).toBe(false);
    expect(rMax.errors.some((e) => e.code === "MAX_CARDS")).toBe(true);
  });

  it("rejects unknown leader, non-leader in leader slot, and leader inside cardIds", () => {
    const hist = registry.decks.get("starter-chaos:deck-historical")!;
    const unknownLeader = validateDeck(
      { leaderCardId: "starter-chaos:nobody", cardIds: hist.cardIds },
      registry,
    );
    expect(unknownLeader.valid).toBe(false);
    expect(unknownLeader.errors.some((e) => e.code === "UNKNOWN_LEADER")).toBe(true);

    const nonLeader = validateDeck(
      { leaderCardId: "starter-chaos:stalin", cardIds: hist.cardIds },
      registry,
    );
    expect(nonLeader.valid).toBe(false);
    expect(nonLeader.errors.some((e) => e.code === "INVALID_LEADER_TYPE")).toBe(true);

    const leaderInDeck = validateDeck(
      {
        leaderCardId: hist.leaderCardId,
        cardIds: [...hist.cardIds.slice(0, 14), "starter-chaos:archmage-troll"],
      },
      registry,
    );
    expect(leaderInDeck.valid).toBe(false);
    expect(leaderInDeck.errors.some((e) => e.code === "LEADER_IN_DECK")).toBe(true);
  });

  it("enforces copy limits (max 1 Gold, max 2 Bronze) and provision budget", () => {
    const rGoldDup = validateDeck(
      {
        leaderCardId: "starter-chaos:iron-marshal",
        cardIds: [
          "starter-chaos:stalin",
          "starter-chaos:stalin",
          ...Array(13).fill("starter-chaos:red-guard"),
        ],
      },
      registry,
    );
    expect(rGoldDup.valid).toBe(false);
    expect(
      rGoldDup.errors.some(
        (e) => e.code === "COPY_LIMIT_EXCEEDED" && e.cardId === "starter-chaos:stalin",
      ),
    ).toBe(true);

    const rBronzeTrip = validateDeck(
      {
        leaderCardId: "starter-chaos:iron-marshal",
        cardIds: Array(15).fill("starter-chaos:red-guard"),
      },
      registry,
    );
    expect(rBronzeTrip.valid).toBe(false);
    expect(
      rBronzeTrip.errors.some(
        (e) =>
          e.code === "COPY_LIMIT_EXCEEDED" && e.cardId === "starter-chaos:red-guard",
      ),
    ).toBe(true);

    const hist = registry.decks.get("starter-chaos:deck-historical")!;
    const overProv = validateDeck(hist, registry, { baseProvision: 50 });
    expect(overProv.valid).toBe(false);
    expect(overProv.errors.some((e) => e.code === "PROVISION_EXCEEDED")).toBe(true);
  });

  it("enforces ownership when unlockAllCards is false", () => {
    const hist = registry.decks.get("starter-chaos:deck-historical")!;
    const owned = new Map<string, number>([
      ["starter-chaos:iron-marshal", 1],
      ["starter-chaos:stalin", 1],
    ]);
    const res = validateDeck(hist, registry, {
      unlockAllCards: false,
      ownedCardIds: owned,
    });
    expect(res.valid).toBe(false);
    expect(res.errors.some((e) => e.code === "CARD_NOT_OWNED")).toBe(true);
  });
});
