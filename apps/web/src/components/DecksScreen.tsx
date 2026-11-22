import { useMemo, useState, type ReactNode } from "react";
import {
  Copy,
  Crown,
  Layers3,
  Pencil,
  Play,
  Plus,
  ShieldCheck,
} from "lucide-react";
import type { CardDefinition, DeckDefinition } from "@opendeck/shared";
import {
  BASE_PROVISION,
  deckSummary,
  leaderCards,
  validateDeckDraft,
  type DeckDraft,
} from "../deck-builder.js";
import { useAppStore } from "../store.js";
import { CardPortrait } from "./CardPortrait.js";
import { DeckBuilder, type DeckEditorSeed } from "./DeckBuilder.js";
import { AppHeader } from "./Shell.js";

function draftFromDeck(deck: DeckDefinition): DeckDraft {
  return {
    name: deck.name,
    description: deck.description,
    leaderCardId: deck.leaderCardId,
    cardIds: [...deck.cardIds],
  };
}

function DeckTile({
  deck,
  cards,
  selected,
  onEdit,
  onClone,
  onPlay,
}: {
  deck: DeckDefinition;
  cards: Record<string, CardDefinition>;
  selected: boolean;
  onEdit: () => void;
  onClone: () => void;
  onPlay: () => void;
}) {
  const leader = cards[deck.leaderCardId];
  const summary = deckSummary(deck, cards);
  const validation = validateDeckDraft(deck, cards);
  const isPreset = deck.isPreset;
  return (
    <article
      className={`deck-tile ${selected ? "is-selected" : ""} ${
        isPreset ? "is-preset" : "is-custom"
      }`}
      data-testid="deck-tile"
      data-deck-id={deck.id}
    >
      <div className="deck-tile-art">
        <CardPortrait card={leader} />
        <span className="deck-tile-shade" aria-hidden="true" />
        <span className={`deck-origin ${isPreset ? "is-preset" : "is-custom"}`}>
          {isPreset ? "Preset" : "Custom"}
        </span>
        <span className="deck-tile-leader">
          <Crown size={11} />
          {leader?.name ?? "No leader"}
        </span>
      </div>
      <div className="deck-tile-body">
        <div className="deck-tile-title">
          <h3>{deck.name}</h3>
          {selected ? <span className="in-hand-tag">In hand</span> : null}
        </div>
        <p className="deck-tile-description">
          {deck.description || "A private hand, waiting for a table."}
        </p>
        <div className="deck-tile-stats">
          <span>{deck.cardIds.length} cards</span>
          <span>
            {summary.totalProvision}/{summary.provisionBudget || BASE_PROVISION} prov
          </span>
          <span className={validation.valid ? "is-ready" : "is-draft"}>
            <ShieldCheck size={12} />
            {validation.valid ? "Ready" : "Needs work"}
          </span>
        </div>
        <div className="deck-tile-actions">
          <button
            type="button"
            className="button button-outline button-small"
            data-testid="play-deck"
            onClick={onPlay}
          >
            <Play size={13} />
            Play
          </button>
          {isPreset ? (
            <button
              type="button"
              className="button button-ink button-small"
              data-testid="clone-deck"
              onClick={onClone}
            >
              <Copy size={13} />
              Clone to edit
            </button>
          ) : (
            <>
              <button
                type="button"
                className="button button-ink button-small"
                data-testid="edit-deck"
                onClick={onEdit}
              >
                <Pencil size={13} />
                Edit
              </button>
              <button
                type="button"
                className="icon-button"
                data-testid="clone-deck"
                aria-label={`Clone ${deck.name}`}
                title="Clone this deck"
                onClick={onClone}
              >
                <Copy size={15} />
              </button>
            </>
          )}
        </div>
      </div>
    </article>
  );
}

export function DecksScreen({
  nav,
  onPlayDeck,
  onEditorDirtyChange,
}: {
  nav?: ReactNode;
  onPlayDeck: (deckId: string) => void;
  onEditorDirtyChange?: (dirty: boolean) => void;
}) {
  const decks = useAppStore((state) => state.decks);
  const cards = useAppStore((state) => state.cards);
  const selectedDeckId = useAppStore((state) => state.selectedDeckId);
  const selectDeck = useAppStore((state) => state.selectDeck);
  const notify = useAppStore((state) => state.notify);
  const [editor, setEditor] = useState<
    (DeckEditorSeed & { key: number }) | null
  >(null);
  const [editorKey, setEditorKey] = useState(1);

  const customDecks = useMemo(
    () => decks.filter((deck) => !deck.isPreset),
    [decks],
  );
  const presetDecks = useMemo(
    () => decks.filter((deck) => deck.isPreset),
    [decks],
  );

  function openNewDeck() {
    const firstLeader = leaderCards(cards)[0];
    if (!firstLeader) {
      notify("error", "No leader cards are loaded from the packs.");
      return;
    }
    setEditorKey((key) => key + 1);
    setEditor({
      key: editorKey + 1,
      deckId: null,
      sourceLabel: "New custom deck",
      draft: {
        name: "Untitled deck",
        description: "",
        leaderCardId: firstLeader.id,
        cardIds: [],
      },
    });
  }

  function openDeck(deck: DeckDefinition) {
    setEditorKey((key) => key + 1);
    setEditor({
      key: editorKey + 1,
      deckId: deck.id,
      sourceLabel: "Custom deck",
      draft: draftFromDeck(deck),
    });
  }

  function cloneDeck(deck: DeckDefinition) {
    setEditorKey((key) => key + 1);
    setEditor({
      key: editorKey + 1,
      deckId: null,
      sourceLabel: `Cloned from ${deck.name}`,
      draft: {
        ...draftFromDeck(deck),
        name: `${deck.name} copy`,
      },
    });
  }

  function playDeck(deckId: string) {
    selectDeck(deckId);
    onPlayDeck(deckId);
  }

  if (editor) {
    return (
      <div className="app-shell" data-testid="decks-screen">
        <AppHeader nav={nav} />
        <DeckBuilder
          key={editor.key}
          cards={cards}
          initial={editor}
          onClose={() => setEditor(null)}
          onSaved={(deck) => {
            setEditor((current) =>
              current ? { ...current, deckId: deck.id, sourceLabel: "Custom deck" } : current,
            );
          }}
          onPlay={(deckId) => {
            setEditor(null);
            playDeck(deckId);
          }}
          onDirtyChange={onEditorDirtyChange}
        />
      </div>
    );
  }

  return (
    <div className="app-shell" data-testid="decks-screen">
      <AppHeader nav={nav} />
      <main className="decks-screen">
        <section className="screen-hero">
          <div>
            <p className="eyebrow">The cabinet</p>
            <h1>Build a hand worth playing.</h1>
            <p>
              Pick a leader, spend your provisions, and keep the curve honest.
              Presets are ready to play; clones become yours to edit.
            </p>
          </div>
          <div className="screen-hero-actions">
            <span className="cabinet-count">
              <Layers3 size={15} />
              {customDecks.length} custom · {presetDecks.length} preset
            </span>
            <button
              type="button"
              className="button button-primary"
              data-testid="new-deck"
              onClick={openNewDeck}
            >
              <Plus size={16} />
              New deck
            </button>
          </div>
        </section>

        <section className="deck-library" aria-labelledby="custom-decks-heading">
          <div className="library-heading">
            <div>
              <p className="eyebrow">Your making</p>
              <h2 id="custom-decks-heading">Custom decks</h2>
            </div>
            <span>{customDecks.length} in the cabinet</span>
          </div>
          {customDecks.length === 0 ? (
            <div className="library-empty">
              <div className="library-empty-mark" aria-hidden="true">
                <Layers3 size={28} strokeWidth={1.2} />
              </div>
              <div>
                <strong>No custom decks yet.</strong>
                <p>
                  Clone a preset below to learn the shape, or start from an
                  empty hand of your own.
                </p>
              </div>
              <button
                type="button"
                className="button button-outline"
                onClick={openNewDeck}
              >
                <Plus size={15} />
                Start a deck
              </button>
            </div>
          ) : (
            <div className="deck-tile-grid">
              {customDecks.map((deck) => (
                <DeckTile
                  key={deck.id}
                  deck={deck}
                  cards={cards}
                  selected={deck.id === selectedDeckId}
                  onEdit={() => openDeck(deck)}
                  onClone={() => cloneDeck(deck)}
                  onPlay={() => playDeck(deck.id)}
                />
              ))}
            </div>
          )}
        </section>

        <section className="deck-library" aria-labelledby="preset-decks-heading">
          <div className="library-heading">
            <div>
              <p className="eyebrow">From the packs</p>
              <h2 id="preset-decks-heading">Preset decks</h2>
            </div>
            <span>Available to every player</span>
          </div>
          <div className="deck-tile-grid">
            {presetDecks.map((deck) => (
              <DeckTile
                key={deck.id}
                deck={deck}
                cards={cards}
                selected={deck.id === selectedDeckId}
                onEdit={() => openDeck(deck)}
                onClone={() => cloneDeck(deck)}
                onPlay={() => playDeck(deck.id)}
              />
            ))}
          </div>
        </section>
      </main>
    </div>
  );
}
