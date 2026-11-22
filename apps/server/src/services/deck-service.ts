import crypto from "node:crypto";
import { validateDeck } from "@opendeck/engine";
import type {
  DeckDefinition,
  DeckValidationResult,
} from "@opendeck/shared";
import type { ServerConfig } from "../config.js";
import type { DecksRepo } from "../db/repos/decks-repo.js";
import type { MetaRepo } from "../db/repos/meta-repo.js";
import type { PackService } from "./pack-service.js";

export class DeckService {
  constructor(
    private readonly config: ServerConfig,
    private readonly packService: PackService,
    private readonly decksRepo: DecksRepo,
    private readonly metaRepo: MetaRepo,
  ) {}

  listForUser(userId: string): DeckDefinition[] {
    const presets = Array.from(this.packService.getRegistry().decks.values());
    const userDecks = this.decksRepo.listByUser(userId);
    return [...presets, ...userDecks];
  }

  findUsableDeck(deckId: string, userId?: string): DeckDefinition | null {
    const preset = this.packService.getRegistry().decks.get(deckId);
    if (preset) return preset;
    const custom = this.decksRepo.findById(deckId);
    if (!custom) return null;
    if (userId && custom.userId !== userId) return null;
    return custom;
  }

  isPresetDeck(deckId: string): boolean {
    return this.packService.getRegistry().decks.has(deckId);
  }

  /**
   * Match/sandbox start uses the same deck rules as create/update and the
   * builder. Presets are validated without ownership checks; a custom deck is
   * checked against its owner's collection when ownership is enforced.
   */
  validateForPlay(
    deck: DeckDefinition,
    ownerUserId?: string,
  ): DeckValidationResult {
    if (this.isPresetDeck(deck.id) || !ownerUserId) {
      return validateDeck(deck, this.packService.getRegistry());
    }
    return this.validateForUser(deck, ownerUserId);
  }

  describePlayabilityFailure(
    deck: DeckDefinition,
    validation: DeckValidationResult,
  ): string {
    const counters = `${validation.skilledUnits}/${validation.skilledLimit} skilled units`;
    const details = validation.errors.map((error) => error.message).join("; ");
    if (this.isPresetDeck(deck.id)) {
      return `Preset deck "${deck.name}" is no longer legal (${counters}). Fix or repair the pack preset, then ready again: ${details}`;
    }
    return `Deck "${deck.name}" is not playable (${counters}). Edit it in the Deck Builder to repair these rules, then ready again: ${details}`;
  }

  getDefaultPresetDeckId(): string | null {
    const first = this.packService.getRegistry().decks.keys().next();
    return first.done ? null : first.value;
  }

  validateForUser(
    deck: { leaderCardId: string; cardIds: string[] },
    userId: string,
  ): DeckValidationResult {
    const ownedCardIds = this.config.unlockAllCards
      ? undefined
      : this.metaRepo.getOwnedCardQuantities(userId);

    return validateDeck(deck, this.packService.getRegistry(), {
      unlockAllCards: this.config.unlockAllCards,
      ownedCardIds,
    });
  }

  createDeck(
    userId: string,
    input: {
      name: string;
      description?: string;
      leaderCardId: string;
      cardIds: string[];
    },
  ):
    | { ok: true; deck: DeckDefinition; validation: DeckValidationResult }
    | { ok: false; validation: DeckValidationResult } {
    const validation = this.validateForUser(
      { leaderCardId: input.leaderCardId, cardIds: input.cardIds },
      userId,
    );
    if (!validation.valid) {
      return { ok: false, validation };
    }

    const deck = this.decksRepo.create({
      id: crypto.randomUUID(),
      userId,
      name: input.name,
      description: input.description,
      leaderCardId: input.leaderCardId,
      cardIds: input.cardIds,
      isPreset: false,
    });

    return { ok: true, deck, validation };
  }

  updateDeck(
    userId: string,
    deckId: string,
    patch: {
      name?: string;
      description?: string;
      leaderCardId?: string;
      cardIds?: string[];
    },
  ):
    | { ok: true; deck: DeckDefinition; validation: DeckValidationResult }
    | { ok: false; status: 403 | 404 | 400; code: string; message: string; validation?: DeckValidationResult } {
    if (this.packService.getRegistry().decks.has(deckId)) {
      return {
        ok: false,
        status: 403,
        code: "FORBIDDEN",
        message: "Preset decks cannot be modified",
      };
    }

    const existing = this.decksRepo.findById(deckId);
    if (!existing) {
      return {
        ok: false,
        status: 404,
        code: "DECK_NOT_FOUND",
        message: "Deck not found",
      };
    }
    if (existing.userId !== userId || existing.isPreset) {
      return {
        ok: false,
        status: 403,
        code: "FORBIDDEN",
        message: "You do not own this deck",
      };
    }

    const nextLeader = patch.leaderCardId ?? existing.leaderCardId;
    const nextCards = patch.cardIds ?? existing.cardIds;
    const validation = this.validateForUser(
      { leaderCardId: nextLeader, cardIds: nextCards },
      userId,
    );
    if (!validation.valid) {
      return {
        ok: false,
        status: 400,
        code: "INVALID_DECK",
        message: "Deck failed validation",
        validation,
      };
    }

    const updated = this.decksRepo.update(deckId, patch);
    if (!updated) {
      return {
        ok: false,
        status: 404,
        code: "DECK_NOT_FOUND",
        message: "Deck not found",
      };
    }
    return { ok: true, deck: updated, validation };
  }

  deleteDeck(
    userId: string,
    deckId: string,
  ): { ok: true } | { ok: false; status: 403 | 404; code: string; message: string } {
    if (this.packService.getRegistry().decks.has(deckId)) {
      return {
        ok: false,
        status: 403,
        code: "FORBIDDEN",
        message: "Preset decks cannot be deleted",
      };
    }
    const existing = this.decksRepo.findById(deckId);
    if (!existing) {
      return {
        ok: false,
        status: 404,
        code: "DECK_NOT_FOUND",
        message: "Deck not found",
      };
    }
    if (existing.userId !== userId || existing.isPreset) {
      return {
        ok: false,
        status: 403,
        code: "FORBIDDEN",
        message: "You do not own this deck",
      };
    }
    this.decksRepo.deleteById(deckId);
    return { ok: true };
  }
}
