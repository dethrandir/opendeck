import type {
  CardDefinition,
  CardRarity,
  CardType,
  DeckValidationError,
  LeaderCardDefinition,
} from "@opendeck/shared";

export const MIN_DECK_CARDS = 15;
export const BASE_PROVISION = 150;

export interface DeckDraft {
  name: string;
  description?: string;
  leaderCardId: string;
  cardIds: string[];
}

export interface DeckSummary {
  leader: LeaderCardDefinition | null;
  totalCards: number;
  totalProvision: number;
  provisionBudget: number;
  remainingProvision: number;
  unknownCardIds: string[];
  copies: Map<string, number>;
  typeCounts: Record<Exclude<CardType, "leader">, number>;
}

export interface DeckDraftValidation {
  valid: boolean;
  errors: DeckValidationError[];
  summary: DeckSummary;
}

export interface CatalogFilter {
  query?: string;
  rarity?: CardRarity | "all";
  tag?: string | "all";
}

export function maxCopiesFor(rarity: CardRarity): number {
  return rarity === "legendary" || rarity === "epic" ? 1 : 2;
}

export function catalogCards(cards: Record<string, CardDefinition>): CardDefinition[] {
  return Object.values(cards).filter((card) => card.type !== "leader");
}

export function leaderCards(cards: Record<string, CardDefinition>): LeaderCardDefinition[] {
  return Object.values(cards).filter(
    (card): card is LeaderCardDefinition => card.type === "leader",
  );
}

export function catalogTags(cards: Record<string, CardDefinition>): string[] {
  const tags = new Set<string>();
  for (const card of catalogCards(cards)) {
    for (const tag of card.tags) {
      if (tag !== "leader") tags.add(tag);
    }
  }
  return [...tags].sort((a, b) => a.localeCompare(b));
}

export function filterCatalog(
  cards: Record<string, CardDefinition>,
  filter: CatalogFilter,
): CardDefinition[] {
  const query = filter.query?.trim().toLowerCase() ?? "";
  return catalogCards(cards).filter((card) => {
    if (filter.rarity && filter.rarity !== "all" && card.rarity !== filter.rarity) {
      return false;
    }
    if (filter.tag && filter.tag !== "all" && !card.tags.includes(filter.tag)) {
      return false;
    }
    if (!query) return true;
    return (
      card.name.toLowerCase().includes(query) ||
      card.tags.some((tag) => tag.toLowerCase().includes(query))
    );
  });
}

export function deckSummary(
  draft: Pick<DeckDraft, "leaderCardId" | "cardIds">,
  cards: Record<string, CardDefinition>,
): DeckSummary {
  const maybeLeader = draft.leaderCardId
    ? cards[draft.leaderCardId]
    : undefined;
  const leader = maybeLeader?.type === "leader" ? maybeLeader : null;
  const copies = new Map<string, number>();
  const unknownCardIds: string[] = [];
  const typeCounts: DeckSummary["typeCounts"] = {
    unit: 0,
    special: 0,
    artifact: 0,
  };
  let totalProvision = 0;

  for (const cardId of draft.cardIds) {
    const card = cards[cardId];
    if (!card) {
      if (!unknownCardIds.includes(cardId)) unknownCardIds.push(cardId);
      continue;
    }
    if (card.type === "leader") continue;
    totalProvision += card.provision;
    copies.set(cardId, (copies.get(cardId) ?? 0) + 1);
    typeCounts[card.type] += 1;
  }

  const provisionBudget = BASE_PROVISION + (leader?.provisionBonus ?? 0);

  return {
    leader,
    totalCards: draft.cardIds.length,
    totalProvision,
    provisionBudget,
    remainingProvision: provisionBudget - totalProvision,
    unknownCardIds,
    copies,
    typeCounts,
  };
}

export function validateDeckDraft(
  draft: Pick<DeckDraft, "leaderCardId" | "cardIds">,
  cards: Record<string, CardDefinition>,
): DeckDraftValidation {
  const errors: DeckValidationError[] = [];
  const summary = deckSummary(draft, cards);

  if (!draft.leaderCardId) {
    errors.push({
      code: "UNKNOWN_LEADER",
      message: "Choose a leader before saving this deck.",
    });
  } else if (!cards[draft.leaderCardId]) {
    errors.push({
      code: "UNKNOWN_LEADER",
      message: `Unknown leader card: ${draft.leaderCardId}`,
      cardId: draft.leaderCardId,
    });
  } else if (!summary.leader) {
    errors.push({
      code: "INVALID_LEADER_TYPE",
      message: "The selected card is not a leader.",
      cardId: draft.leaderCardId,
    });
  }

  if (draft.cardIds.length < MIN_DECK_CARDS) {
    errors.push({
      code: "MIN_CARDS",
      message: `Add at least ${MIN_DECK_CARDS} cards (${draft.cardIds.length} so far).`,
    });
  }

  for (const cardId of draft.cardIds) {
    const card = cards[cardId];
    if (!card) {
      errors.push({
        code: "UNKNOWN_CARD",
        message: `Unknown card: ${cardId}`,
        cardId,
      });
    } else if (card.type === "leader") {
      errors.push({
        code: "LEADER_IN_DECK",
        message: "The leader sits beside the deck and cannot be included in it.",
        cardId,
      });
    }
  }

  for (const [cardId, count] of summary.copies) {
    const card = cards[cardId];
    if (!card || card.type === "leader") continue;
    const maxCopies = maxCopiesFor(card.rarity);
    if (count > maxCopies) {
      errors.push({
        code: "COPY_LIMIT_EXCEEDED",
        message: `${card.name} allows ${maxCopies} ${
          maxCopies === 1 ? "copy" : "copies"
        } (${count} in deck).`,
        cardId,
      });
    }
  }

  if (summary.totalProvision > summary.provisionBudget) {
    errors.push({
      code: "PROVISION_EXCEEDED",
      message: `Provisions exceed the budget by ${
        summary.totalProvision - summary.provisionBudget
      }.`,
    });
  }

  return { valid: errors.length === 0, errors, summary };
}
