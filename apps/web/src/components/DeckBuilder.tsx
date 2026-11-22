import { useMemo, useState } from "react";
import {
  ArrowLeft,
  Check,
  Crown,
  Minus,
  Play,
  Plus,
  Save,
  Search,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import type {
  CardDefinition,
  CardRarity,
  DeckDefinition,
} from "@opendeck/shared";
import { ApiError } from "../api.js";
import {
  catalogTags,
  deckSummary,
  filterCatalog,
  leaderCards,
  maxCopiesFor,
  MIN_DECK_CARDS,
  validateDeckDraft,
  type DeckDraft,
} from "../deck-builder.js";
import { useAppStore } from "../store.js";
import { CardPortrait } from "./CardPortrait.js";

const RARITIES: Array<{ id: CardRarity | "all"; label: string }> = [
  { id: "all", label: "All" },
  { id: "common", label: "Common" },
  { id: "rare", label: "Rare" },
  { id: "epic", label: "Epic" },
  { id: "legendary", label: "Legendary" },
];

const RARITY_LABEL: Record<CardRarity, string> = {
  common: "Common",
  rare: "Rare",
  epic: "Epic",
  legendary: "Legendary",
};

const TYPE_LABEL: Record<CardDefinition["type"], string> = {
  unit: "Unit",
  special: "Special",
  artifact: "Artifact",
  leader: "Leader",
};

const TYPE_ORDER: Record<CardDefinition["type"], number> = {
  unit: 0,
  special: 1,
  artifact: 2,
  leader: 3,
};

function readError(err: unknown): string {
  return err instanceof ApiError || err instanceof Error
    ? err.message
    : "The wardrobe did not answer.";
}

function cardPowerLabel(card: CardDefinition): string {
  if (card.type === "unit") return `${card.basePower} power`;
  if (card.type === "leader") return `+${card.provisionBonus} provisions`;
  return `${card.provision} provisions`;
}

function provisionOf(card: CardDefinition): number {
  return card.type === "leader" ? card.provisionBonus : card.provision;
}

export interface DeckEditorSeed {
  deckId: string | null;
  draft: DeckDraft;
  sourceLabel: string;
}

export function DeckBuilder({
  cards,
  initial,
  onClose,
  onSaved,
  onPlay,
}: {
  cards: Record<string, CardDefinition>;
  initial: DeckEditorSeed;
  onClose: () => void;
  onSaved: (deck: DeckDefinition) => void;
  onPlay: (deckId: string) => void;
}) {
  const createDeck = useAppStore((state) => state.createDeck);
  const updateDeck = useAppStore((state) => state.updateDeck);
  const deleteDeck = useAppStore((state) => state.deleteDeck);
  const notify = useAppStore((state) => state.notify);

  const [deckId, setDeckId] = useState(initial.deckId);
  const [name, setName] = useState(initial.draft.name);
  const [description, setDescription] = useState(initial.draft.description ?? "");
  const [leaderCardId, setLeaderCardId] = useState(initial.draft.leaderCardId);
  const [cardIds, setCardIds] = useState<string[]>(() => [...initial.draft.cardIds]);
  const [query, setQuery] = useState("");
  const [rarity, setRarity] = useState<CardRarity | "all">("all");
  const [tag, setTag] = useState<string | "all">("all");
  const [previewCardId, setPreviewCardId] = useState<string | null>(
    initial.draft.leaderCardId || null,
  );
  const [saveError, setSaveError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"save" | "delete" | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [saved, setSaved] = useState(false);

  const leaders = useMemo(() => leaderCards(cards), [cards]);
  const tags = useMemo(() => catalogTags(cards), [cards]);
  const visibleCards = useMemo(
    () => filterCatalog(cards, { query, rarity, tag }),
    [cards, query, rarity, tag],
  );
  const validation = useMemo(
    () => validateDeckDraft({ leaderCardId, cardIds }, cards),
    [leaderCardId, cardIds, cards],
  );
  const summary = validation.summary;
  const previewCard =
    (previewCardId ? cards[previewCardId] : undefined) ??
    summary.leader ??
    visibleCards[0];

  const deckRows = useMemo(() => {
    return [...summary.copies.entries()]
      .map(([cardId, count]) => {
        const card = cards[cardId];
        return card ? { card, count } : null;
      })
      .filter((entry): entry is { card: CardDefinition; count: number } =>
        Boolean(entry),
      )
      .sort((a, b) => {
        const typeDelta = TYPE_ORDER[a.card.type] - TYPE_ORDER[b.card.type];
        if (typeDelta !== 0) return typeDelta;
        return a.card.name.localeCompare(b.card.name);
      });
  }, [summary.copies, cards]);

  const provisionPercent = Math.min(
    100,
    Math.round((summary.totalProvision / Math.max(1, summary.provisionBudget)) * 100),
  );
  const canSave =
    validation.valid && name.trim().length > 0 && busy === null;

  function addCard(card: CardDefinition) {
    if (card.type === "leader") return;
    setPreviewCardId(card.id);
    setCardIds((current) => {
      const count = current.filter((cardId) => cardId === card.id).length;
      if (count >= maxCopiesFor(card.rarity)) return current;
      return [...current, card.id];
    });
    setSaved(false);
  }

  function removeCard(cardId: string) {
    setSaved(false);
    setCardIds((current) => {
      const index = current.lastIndexOf(cardId);
      if (index === -1) return current;
      return [...current.slice(0, index), ...current.slice(index + 1)];
    });
  }

  function chooseLeader(card: CardDefinition) {
    if (card.type !== "leader") return;
    setLeaderCardId(card.id);
    setPreviewCardId(card.id);
    setSaved(false);
  }

  async function save() {
    if (!canSave) return;
    setBusy("save");
    setSaveError(null);
    try {
      const payload = {
        name: name.trim(),
        description: description.trim() || undefined,
        leaderCardId,
        cardIds,
      };
      const deck = deckId
        ? await updateDeck(deckId, payload)
        : await createDeck(payload);
      setDeckId(deck.id);
      setSaved(true);
      notify("info", "Deck saved to your cabinet.");
      onSaved(deck);
    } catch (err) {
      setSaveError(readError(err));
    } finally {
      setBusy(null);
    }
  }

  async function removeDeck() {
    if (!deckId) return;
    setBusy("delete");
    setSaveError(null);
    try {
      await deleteDeck(deckId);
      notify("info", "Deck deleted.");
      onClose();
    } catch (err) {
      setSaveError(readError(err));
      setConfirmDelete(false);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="deck-editor-screen" data-testid="deck-editor">
      <div className="editor-toolbar">
        <button
          type="button"
          className="text-button editor-back"
          data-testid="back-to-decks"
          onClick={onClose}
        >
          <ArrowLeft size={15} />
          All decks
        </button>
        <div className="editor-title">
          <p className="eyebrow">{initial.sourceLabel}</p>
          <input
            id="deck-name"
            name="deckName"
            className="deck-name-input"
            aria-label="Deck name"
            value={name}
            maxLength={80}
            onChange={(event) => {
              setName(event.target.value);
              setSaved(false);
            }}
          />
        </div>
        <div className="editor-actions">
          {saved && deckId ? (
            <button
              type="button"
              className="button button-outline"
              data-testid="play-deck"
              onClick={() => onPlay(deckId)}
            >
              <Play size={14} />
              Play this deck
            </button>
          ) : null}
          {deckId ? (
            confirmDelete ? (
              <span className="delete-confirm" role="group" aria-label="Confirm delete">
                <span>Delete this deck?</span>
                <button
                  type="button"
                  className="button button-danger button-small"
                  data-testid="confirm-delete"
                  disabled={busy !== null}
                  onClick={() => void removeDeck()}
                >
                  Delete
                </button>
                <button
                  type="button"
                  className="icon-button is-small"
                  aria-label="Cancel delete"
                  onClick={() => setConfirmDelete(false)}
                >
                  <X size={14} />
                </button>
              </span>
            ) : (
              <button
                type="button"
                className="icon-button"
                aria-label="Delete deck"
                title="Delete deck"
                data-testid="delete-deck"
                onClick={() => setConfirmDelete(true)}
              >
                <Trash2 size={16} />
              </button>
            )
          ) : null}
          <button
            type="button"
            className="button button-primary"
            data-testid="save-deck"
            disabled={!canSave}
            onClick={() => void save()}
          >
            {busy === "save" ? (
              "Saving…"
            ) : saved ? (
              <>
                <Check size={15} /> Saved
              </>
            ) : (
              <>
                <Save size={15} /> Save deck
              </>
            )}
          </button>
        </div>
      </div>

      {saveError ? (
        <p className="editor-error" role="alert">
          {saveError}
        </p>
      ) : null}

      <div className="builder-layout">
        <section className="builder-catalog" aria-labelledby="catalog-heading">
          <div className="builder-section-head">
            <div>
              <p className="eyebrow">The collection</p>
              <h2 id="catalog-heading">Choose your company</h2>
            </div>
            <span className="catalog-count">{visibleCards.length} cards</span>
          </div>

          <div className="catalog-filters">
            <label className="catalog-search">
              <Search size={15} aria-hidden="true" />
              <span className="sr-only">Search by name or tag</span>
              <input
                type="search"
                data-testid="card-search"
                placeholder="Search name or tag"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </label>
            <div className="filter-row" role="group" aria-label="Rarity">
              {RARITIES.map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  className={`filter-pill filter-rarity-${entry.id} ${
                    rarity === entry.id ? "is-active" : ""
                  }`}
                  data-testid="rarity-filter"
                  data-rarity={entry.id}
                  aria-pressed={rarity === entry.id}
                  onClick={() => setRarity(entry.id)}
                >
                  {entry.label}
                </button>
              ))}
            </div>
            <div className="filter-row filter-tags" role="group" aria-label="Tags">
              <button
                type="button"
                className={`filter-pill ${tag === "all" ? "is-active" : ""}`}
                data-testid="tag-filter"
                data-tag="all"
                aria-pressed={tag === "all"}
                onClick={() => setTag("all")}
              >
                All tags
              </button>
              {tags.map((entry) => (
                <button
                  key={entry}
                  type="button"
                  className={`filter-pill ${tag === entry ? "is-active" : ""}`}
                  data-testid="tag-filter"
                  data-tag={entry}
                  aria-pressed={tag === entry}
                  onClick={() => setTag(entry)}
                >
                  {entry}
                </button>
              ))}
            </div>
          </div>

          {visibleCards.length === 0 ? (
            <div className="catalog-empty">
              <strong>No cards match that search.</strong>
              <p>Clear a filter or try another name or tag.</p>
            </div>
          ) : (
            <div className="catalog-grid">
              {visibleCards.map((card) => {
                const count = summary.copies.get(card.id) ?? 0;
                const max = maxCopiesFor(card.rarity);
                const atLimit = count >= max;
                return (
                  <button
                    key={card.id}
                    type="button"
                    className={`catalog-card rarity-${card.rarity} ${
                      atLimit ? "is-at-limit" : ""
                    } ${previewCard?.id === card.id ? "is-previewed" : ""}`}
                    data-testid="catalog-card"
                    data-card-id={card.id}
                    data-rarity={card.rarity}
                    title={
                      atLimit
                        ? `${card.name} — copy limit reached`
                        : `Add ${card.name} to deck`
                    }
                    aria-label={`${card.name}. ${RARITY_LABEL[card.rarity]} ${
                      TYPE_LABEL[card.type]
                    }. ${cardPowerLabel(card)}. ${
                      atLimit ? "Copy limit reached." : "Add to deck."
                    }`}
                    onFocus={() => setPreviewCardId(card.id)}
                    onMouseEnter={() => setPreviewCardId(card.id)}
                    onClick={() => addCard(card)}
                  >
                    <CardPortrait card={card} className="catalog-portrait" />
                    <span className="catalog-shade" aria-hidden="true" />
                    <span className={`rarity-gem rarity-${card.rarity}`}>
                      {RARITY_LABEL[card.rarity]}
                    </span>
                    <span
                      className={
                        card.type === "unit" ? "catalog-power" : "catalog-provision"
                      }
                    >
                      {card.type === "unit" ? card.basePower : provisionOf(card)}
                    </span>
                    <span className="catalog-copy">
                      <span className="catalog-name">{card.name}</span>
                      <span className="catalog-meta">
                        {TYPE_LABEL[card.type]} · {provisionOf(card)} prov
                      </span>
                    </span>
                    <span className="catalog-tags">
                      {card.tags.slice(0, 2).map((entry) => (
                        <span key={entry}>{entry}</span>
                      ))}
                    </span>
                    <span className="catalog-count-chip">
                      {atLimit ? "Max" : `+1 · ${count}/${max}`}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </section>

        <aside className="builder-deck" aria-labelledby="deck-rail-heading">
          <div className="builder-section-head">
            <div>
              <p className="eyebrow">Your hand</p>
              <h2 id="deck-rail-heading">The deck</h2>
            </div>
            <span className="deck-count" data-testid="deck-card-count">
              {summary.totalCards} cards
            </span>
          </div>

          <label className="field deck-description-field">
            <span>Description</span>
            <input
              id="deck-description"
              name="deckDescription"
              placeholder="What is this hand trying to do?"
              maxLength={500}
              value={description}
              onChange={(event) => {
                setDescription(event.target.value);
                setSaved(false);
              }}
            />
          </label>

          <section className="leader-panel" aria-labelledby="leader-heading">
            <div className="leader-heading-row">
              <span className="leader-kicker">
                <Crown size={13} />
                Leader
              </span>
              <span className="leader-bonus">
                +{summary.leader?.provisionBonus ?? 0} provisions
              </span>
            </div>
            <div className="leader-feature">
              <CardPortrait card={summary.leader ?? undefined} className="leader-portrait" />
              <div className="leader-feature-copy">
                <h3 id="leader-heading" data-testid="deck-leader-name">
                  {summary.leader?.name ?? "Choose a leader"}
                </h3>
                <p>
                  {summary.leader?.ability.name ?? "A leader sits beside the deck."}
                </p>
                <small>
                  {summary.leader?.ability.description ||
                    "Leaders add provisions and one signature ability."}
                </small>
              </div>
            </div>
            <div className="leader-strip" role="group" aria-label="Choose a leader">
              {leaders.map((card) => (
                <button
                  key={card.id}
                  type="button"
                  className={`leader-option ${
                    leaderCardId === card.id ? "is-selected" : ""
                  }`}
                  data-testid="leader-option"
                  data-card-id={card.id}
                  aria-pressed={leaderCardId === card.id}
                  aria-label={`Choose ${card.name} as leader`}
                  title={card.name}
                  onClick={() => chooseLeader(card)}
                >
                  <CardPortrait card={card} />
                </button>
              ))}
            </div>
          </section>

          <section className="provision-panel" aria-label="Provision budget">
            <div className="provision-line">
              <span>Provisions</span>
              <strong data-testid="provision-count">
                {summary.totalProvision} / {summary.provisionBudget}
              </strong>
            </div>
            <div
              className={`provision-track ${
                summary.remainingProvision < 0 ? "is-over" : ""
              }`}
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={summary.provisionBudget}
              aria-valuenow={Math.min(summary.totalProvision, summary.provisionBudget)}
              aria-label="Provisions used"
            >
              <span style={{ width: `${provisionPercent}%` }} />
            </div>
            <div className="provision-foot">
              <span>
                {summary.totalCards}/{MIN_DECK_CARDS} minimum cards
              </span>
              <span
                className={
                  summary.remainingProvision < 0 ? "provision-over" : ""
                }
              >
                {summary.remainingProvision < 0
                  ? `${Math.abs(summary.remainingProvision)} over`
                  : `${summary.remainingProvision} left`}
              </span>
            </div>
          </section>

          <div className={`deck-validity ${validation.valid ? "is-valid" : ""}`}>
            <span className="validity-mark" aria-hidden="true">
              {validation.valid ? <Check size={14} /> : <Sparkles size={14} />}
            </span>
            <div>
              <strong>
                {validation.valid
                  ? "Ready to play"
                  : summary.totalCards < MIN_DECK_CARDS
                    ? `${MIN_DECK_CARDS - summary.totalCards} cards to go`
                    : "Fix the marked rules"}
              </strong>
              <span>
                {validation.valid
                  ? "This hand passes the server's current deck rules."
                  : "The server will check the same rules when you save."}
              </span>
            </div>
          </div>

          {validation.errors.length > 0 ? (
            <ul className="deck-errors" data-testid="deck-errors">
              {validation.errors.slice(0, 5).map((error) => (
                <li key={`${error.code}-${error.cardId ?? ""}`}>
                  <span>{error.code.replaceAll("_", " ").toLowerCase()}</span>
                  {error.message}
                </li>
              ))}
            </ul>
          ) : null}

          <div className="deck-card-list" aria-label="Cards in deck">
            {deckRows.length === 0 ? (
              <div className="deck-empty">
                <strong>The deck is empty.</strong>
                <p>Pick cards from the collection to begin.</p>
              </div>
            ) : (
              deckRows.map(({ card, count }) => {
                const max = maxCopiesFor(card.rarity);
                return (
                  <div
                    key={card.id}
                    className={`deck-card-row rarity-${card.rarity}`}
                    data-testid="deck-card-row"
                    data-card-id={card.id}
                  >
                    <CardPortrait card={card} className="deck-row-portrait" />
                    <div className="deck-row-copy">
                      <strong>{card.name}</strong>
                      <span>
                        {TYPE_LABEL[card.type]} · {provisionOf(card)} prov ·{" "}
                        {RARITY_LABEL[card.rarity]}
                      </span>
                    </div>
                    <div className="deck-row-controls">
                      <button
                        type="button"
                        className="icon-button is-small"
                        data-testid="remove-card"
                        aria-label={`Remove one ${card.name}`}
                        onClick={() => removeCard(card.id)}
                      >
                        <Minus size={12} />
                      </button>
                      <span className="deck-row-count">{count}</span>
                      <button
                        type="button"
                        className="icon-button is-small"
                        aria-label={`Add another ${card.name}`}
                        disabled={count >= max}
                        onClick={() => addCard(card)}
                      >
                        <Plus size={12} />
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </aside>

        <aside className="builder-preview" aria-label="Card preview">
          {previewCard ? (
            <>
              <div className={`preview-art rarity-${previewCard.rarity}`}>
                <CardPortrait card={previewCard} />
                <span className={`rarity-gem rarity-${previewCard.rarity}`}>
                  {RARITY_LABEL[previewCard.rarity]}
                </span>
                <span className="preview-power">
                  {previewCard.type === "unit"
                    ? previewCard.basePower
                    : previewCard.type === "leader"
                      ? previewCard.provisionBonus
                      : previewCard.provision}
                </span>
              </div>
              <div className="preview-copy">
                <p className="eyebrow">{TYPE_LABEL[previewCard.type]}</p>
                <h2 data-testid="card-preview-name">{previewCard.name}</h2>
                {previewCard.title ? <p className="preview-title">{previewCard.title}</p> : null}
                <p className="preview-ability">
                  <strong>{previewCard.ability.name}</strong>
                  {previewCard.ability.description}
                </p>
                {previewCard.quote ? (
                  <blockquote>{previewCard.quote}</blockquote>
                ) : null}
                <dl className="preview-facts">
                  <div>
                    <dt>Provision</dt>
                    <dd>{previewCard.type === "leader" ? "—" : previewCard.provision}</dd>
                  </div>
                  <div>
                    <dt>
                      {previewCard.type === "leader" ? "Bonus" : "Power"}
                    </dt>
                    <dd>
                      {previewCard.type === "unit"
                        ? previewCard.basePower
                        : previewCard.type === "leader"
                          ? `+${previewCard.provisionBonus}`
                          : "—"}
                    </dd>
                  </div>
                  <div>
                    <dt>Trigger</dt>
                    <dd>{previewCard.ability.trigger}</dd>
                  </div>
                </dl>
                <div className="preview-tags">
                  {previewCard.tags.map((entry) => (
                    <span key={entry}>{entry}</span>
                  ))}
                  {previewCard.keywords.map((entry) => (
                    <span key={entry} className="keyword-tag">
                      {entry}
                    </span>
                  ))}
                </div>
                {previewCard.type !== "leader" ? (
                  <button
                    type="button"
                    className="button button-primary preview-add"
                    disabled={
                      (summary.copies.get(previewCard.id) ?? 0) >=
                      maxCopiesFor(previewCard.rarity)
                    }
                    onClick={() => addCard(previewCard)}
                  >
                    <Plus size={14} />
                    Add to deck
                  </button>
                ) : null}
              </div>
            </>
          ) : (
            <p className="preview-empty">Move through the collection to inspect a card.</p>
          )}
        </aside>
      </div>
    </div>
  );
}
