import type {
  CardDefinition,
  CardRarity,
  CardType,
  DeckValidationError,
  LeaderCardDefinition,
} from "@opendeck/shared";
import { skilledUnitLimit } from "@opendeck/shared";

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
  /** Resolvable non-leader cards only; unknown ids and misplaced leaders are excluded. */
  totalCards: number;
  totalProvision: number;
  provisionBudget: number;
  remainingProvision: number;
  unknownCardIds: string[];
  copies: Map<string, number>;
  typeCounts: Record<Exclude<CardType, "leader">, number>;
  skilledUnits: number;
  skilledLimit: number;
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

export interface UnresolvableCard {
  cardId: string;
  count: number;
  reason: "unknown" | "leader";
}

export interface DeckSavePayload {
  name: string;
  description: string;
  leaderCardId: string;
  cardIds: string[];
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
  let totalCards = 0;
  let skilledUnits = 0;

  for (const cardId of draft.cardIds) {
    const card = cards[cardId];
    if (!card) {
      if (!unknownCardIds.includes(cardId)) unknownCardIds.push(cardId);
      continue;
    }
    if (card.type === "leader") continue;
    totalProvision += card.provision;
    totalCards += 1;
    if (card.type === "unit" && card.ability !== undefined) {
      skilledUnits += 1;
    }
    copies.set(cardId, (copies.get(cardId) ?? 0) + 1);
    typeCounts[card.type] += 1;
  }

  const provisionBudget = BASE_PROVISION + (leader?.provisionBonus ?? 0);

  return {
    leader,
    totalCards,
    totalProvision,
    provisionBudget,
    remainingProvision: provisionBudget - totalProvision,
    unknownCardIds,
    copies,
    typeCounts,
    skilledUnits,
    skilledLimit: skilledUnitLimit(totalCards),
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

  if (summary.totalCards < MIN_DECK_CARDS) {
    errors.push({
      code: "MIN_CARDS",
      message: `Add at least ${MIN_DECK_CARDS} cards (${summary.totalCards} so far).`,
    });
  }

  const seenUnresolvable = new Set<string>();
  for (const cardId of draft.cardIds) {
    if (seenUnresolvable.has(cardId)) continue;
    const card = cards[cardId];
    if (!card) {
      seenUnresolvable.add(cardId);
      errors.push({
        code: "UNKNOWN_CARD",
        message: `Unknown card: ${cardId}`,
        cardId,
      });
    } else if (card.type === "leader") {
      seenUnresolvable.add(cardId);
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

  if (summary.skilledUnits > summary.skilledLimit) {
    errors.push({
      code: "SKILL_LIMIT_EXCEEDED",
      message: `Skilled units exceed the limit: ${summary.skilledUnits} used, ${summary.skilledLimit} allowed for ${summary.totalCards} cards.`,
    });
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

export function unresolvableCards(
  cardIds: string[],
  cards: Record<string, CardDefinition>,
): UnresolvableCard[] {
  const grouped = new Map<string, UnresolvableCard>();
  for (const cardId of cardIds) {
    const card = cards[cardId];
    if (card && card.type !== "leader") continue;
    const current = grouped.get(cardId);
    if (current) {
      current.count += 1;
      continue;
    }
    grouped.set(cardId, {
      cardId,
      count: 1,
      reason: card ? "leader" : "unknown",
    });
  }
  return [...grouped.values()];
}

export function toDeckPayload(draft: DeckDraft): DeckSavePayload {
  return {
    name: draft.name.trim(),
    description: draft.description?.trim() ?? "",
    leaderCardId: draft.leaderCardId,
    cardIds: [...draft.cardIds],
  };
}
