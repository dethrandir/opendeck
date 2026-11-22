import type {
  DeckValidationError,
  DeckValidationResult,
} from "@opendeck/shared";
import { skilledUnitLimit } from "@opendeck/shared";
import type { PackRegistry } from "./pack-loader.js";

export interface DeckValidationOptions {
  minCards?: number;
  maxCards?: number;
  baseProvision?: number;
  unlockAllCards?: boolean;
  ownedCardIds?: ReadonlyMap<string, number> | ReadonlySet<string>;
}

function getOwnedCount(
  owned: ReadonlyMap<string, number> | ReadonlySet<string> | undefined,
  cardId: string,
): number {
  if (!owned) return 0;
  if (owned instanceof Map || typeof (owned as ReadonlyMap<string, number>).get === "function") {
    return (owned as ReadonlyMap<string, number>).get(cardId) ?? 0;
  }
  return (owned as ReadonlySet<string>).has(cardId) ? 1 : 0;
}

export function validateDeck(
  deck: { leaderCardId: string; cardIds: string[] },
  registry: Pick<PackRegistry, "cards">,
  options?: DeckValidationOptions,
): DeckValidationResult {
  const minCards = options?.minCards ?? 15;
  const maxCards = options?.maxCards;
  const baseProvision = options?.baseProvision ?? 150;
  const unlockAllCards = options?.unlockAllCards ?? true;

  const errors: DeckValidationError[] = [];

  const leader = registry.cards.get(deck.leaderCardId);
  let provisionBonus = 0;

  if (!leader) {
    errors.push({
      code: "UNKNOWN_LEADER",
      message: `Unknown leader card: ${deck.leaderCardId}`,
      cardId: deck.leaderCardId,
    });
  } else if (leader.type !== "leader") {
    errors.push({
      code: "INVALID_LEADER_TYPE",
      message: `Card ${deck.leaderCardId} is not a leader`,
      cardId: deck.leaderCardId,
    });
  } else {
    provisionBonus = leader.provisionBonus;
    if (!unlockAllCards && getOwnedCount(options?.ownedCardIds, leader.id) < 1) {
      errors.push({
        code: "CARD_NOT_OWNED",
        message: `Leader not owned: ${leader.id}`,
        cardId: leader.id,
      });
    }
  }

  const provisionBudget = baseProvision + provisionBonus;

  if (deck.cardIds.length < minCards) {
    errors.push({
      code: "MIN_CARDS",
      message: `Deck requires at least ${minCards} cards (got ${deck.cardIds.length})`,
    });
  }

  if (maxCards !== undefined && deck.cardIds.length > maxCards) {
    errors.push({
      code: "MAX_CARDS",
      message: `Deck cannot exceed ${maxCards} cards (got ${deck.cardIds.length})`,
    });
  }

  let totalProvision = 0;
  let skilledUnits = 0;
  const counts = new Map<string, number>();

  for (const cardId of deck.cardIds) {
    const card = registry.cards.get(cardId);
    if (!card) {
      errors.push({
        code: "UNKNOWN_CARD",
        message: `Unknown card: ${cardId}`,
        cardId,
      });
      continue;
    }

    if (card.type === "leader") {
      errors.push({
        code: "LEADER_IN_DECK",
        message: `Leader card cannot be included in deck cardIds: ${cardId}`,
        cardId,
      });
      continue;
    }

    totalProvision += card.provision;
    if (card.type === "unit" && card.ability !== undefined) {
      skilledUnits += 1;
    }
    counts.set(cardId, (counts.get(cardId) ?? 0) + 1);
  }

  const skilledLimit = skilledUnitLimit(deck.cardIds.length);
  if (skilledUnits > skilledLimit) {
    errors.push({
      code: "SKILL_LIMIT_EXCEEDED",
      message: `Skilled units exceed the deck limit (${skilledUnits} > ${skilledLimit})`,
    });
  }

  for (const [cardId, count] of counts) {
    const card = registry.cards.get(cardId);
    if (!card) continue;

    const maxCopies =
      card.rarity === "legendary" || card.rarity === "epic" ? 1 : 2;
    if (count > maxCopies) {
      errors.push({
        code: "COPY_LIMIT_EXCEEDED",
        message: `Card ${cardId} exceeds max copies (${count} > ${maxCopies})`,
        cardId,
      });
    }

    if (!unlockAllCards) {
      const ownedQty = getOwnedCount(options?.ownedCardIds, cardId);
      if (count > ownedQty) {
        errors.push({
          code: "CARD_NOT_OWNED",
          message: `Card ${cardId} requires ${count} owned copies (owned ${ownedQty})`,
          cardId,
        });
      }
    }
  }

  if (totalProvision > provisionBudget) {
    errors.push({
      code: "PROVISION_EXCEEDED",
      message: `Total provision ${totalProvision} exceeds budget ${provisionBudget}`,
    });
  }

  return {
    valid: errors.length === 0,
    totalCards: deck.cardIds.length,
    totalProvision,
    provisionBudget,
    skilledUnits,
    skilledLimit,
    errors,
  };
}
