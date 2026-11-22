import { useEffect, useMemo, useRef, useState } from "react";
import type {
  BoardRow,
  CardRarity,
  MatchEvent,
  ObservedBoardCard,
  TargetSpec,
} from "@opendeck/shared";
import { audioEngine, type SfxKey } from "../effects/audio.js";
import { CardFlightLayer } from "../components/CardFlightLayer.js";
import { BoardCardView, HandCard } from "../components/Card.js";
import { BoardSide, EmoteRailView, EventLog } from "../components/MatchBoard.js";
import { MatchSettings } from "../components/MatchSettings.js";
import { BrandMark } from "../components/Shell.js";
import { TableEffects } from "../effects/TableEffects.js";
import {
  applyPresentationDocumentState,
  getReducedMotion,
  setReducedMotionPreviewForDev,
  updatePresentationSettings,
  useMotionAllowed,
  usePresentationSettings,
} from "../effects/presentation.js";
import {
  useAudioUnlock,
  useEmoteSounds,
  useMatchEffectCues,
} from "../effects/useMatchEffects.js";
import { useCardFlights } from "../effects/useCardFlights.js";
import {
  COMBAT_CARD,
  FIXTURE_CARDS,
  FIXTURE_EMOTES,
  FIXTURE_EVENTS,
  FIXTURE_OBSERVATION,
  FIRST_FIXTURE_SEQ,
  FLIGHT_FROM,
  FLIGHT_TO,
  INITIAL_EMOTE_BUBBLES,
  RARITY_FIXTURES,
  fixtureEvent,
  selectionFor,
} from "./fixtures.js";

const SOUND_KEYS: Array<{ key: SfxKey; label: string }> = [
  { key: "card:play", label: "Card play" },
  { key: "card:damage", label: "Damage" },
  { key: "vfx:shield_pop", label: "Shield" },
  { key: "card:boost", label: "Boost" },
  { key: "leader:activate", label: "Leader" },
  { key: "emote:hype", label: "Emote hype" },
  { key: "vfx:meteor", label: "Meteor" },
  { key: "match:finish", label: "Match end" },
];

type SelectionMode = "card" | "order" | "leader" | "none";

function Panel({
  id,
  eyebrow,
  title,
  detail,
  children,
  testId,
}: {
  id?: string;
  eyebrow: string;
  title: string;
  detail: string;
  children: React.ReactNode;
  testId?: string;
}) {
  return (
    <section className="ks-panel" id={id} data-testid={testId}>
      <div className="ks-panel-head">
        <div>
          <p className="eyebrow">{eyebrow}</p>
          <h2>{title}</h2>
        </div>
        <p className="ks-panel-detail">{detail}</p>
      </div>
      {children}
    </section>
  );
}

function FlightStage() {
  const [phase, setPhase] = useState<"hand" | "board">("hand");
  const motionAllowed = useMotionAllowed();
  const observation = phase === "hand" ? FLIGHT_FROM : FLIGHT_TO;
  const { flights, completeFlight } = useCardFlights(observation, motionAllowed);

  return (
    <div className="ks-flight-stage" data-testid="flight-stage">
      <div className="ks-flight-slot">
        <span className="ks-slot-label">Hand</span>
        {phase === "hand" ? (
          <HandCard
            card={FLIGHT_FROM.p1.hand![0]!}
            selected={false}
            disabled={false}
            onSelect={() => setPhase("board")}
          />
        ) : (
          <span className="ks-slot-empty">Played</span>
        )}
      </div>
      <span className="ks-flight-arrow" aria-hidden="true">
        →
      </span>
      <div className="ks-flight-slot">
        <span className="ks-slot-label">Board</span>
        {phase === "board" ? (
          <BoardCardView card={FLIGHT_TO.p1.rows.ranged[0]!} />
        ) : (
          <span className="ks-slot-empty">Ranged row</span>
        )}
      </div>
      <div className="ks-inline-actions">
        <button
          type="button"
          className="button button-primary button-small"
          data-testid="fly-card"
          disabled={phase === "board"}
          onClick={() => setPhase("board")}
        >
          Replay card flight
        </button>
        <button
          type="button"
          className="button button-outline button-small"
          data-testid="reset-flight"
          disabled={phase === "hand"}
          onClick={() => setPhase("hand")}
        >
          Reset
        </button>
      </div>
      <CardFlightLayer
        flights={flights}
        completeFlight={completeFlight}
        motionAllowed={motionAllowed}
      />
    </div>
  );
}

export function KitchenSink() {
  const presentation = usePresentationSettings();
  const [events, setEvents] = useState<MatchEvent[]>(FIXTURE_EVENTS);
  const nextSeq = useRef(FIRST_FIXTURE_SEQ);
  const [tokens, setTokens] = useState<Record<CardRarity, number>>({
    common: 0,
    rare: 0,
    epic: 0,
    legendary: 0,
  });
  const [selectionMode, setSelectionMode] = useState<SelectionMode>("card");
  const [targetFeedback, setTargetFeedback] = useState("No target chosen yet.");
  const [combatCard, setCombatCard] = useState<ObservedBoardCard>(COMBAT_CARD);
  const [emoteBubbles, setEmoteBubbles] = useState(INITIAL_EMOTE_BUBBLES);
  const nextEmote = useRef(1);
  const [soundStatus, setSoundStatus] = useState("Choose a sound to play.");
  const [reducedMotionPreview, setReducedMotionPreview] = useState(false);

  const cues = useMatchEffectCues(FIXTURE_OBSERVATION, events, FIXTURE_CARDS);
  useEmoteSounds(emoteBubbles, FIXTURE_EMOTES);
  useAudioUnlock();

  const activeSelection = useMemo(
    () => (selectionMode === "none" ? null : selectionFor(selectionMode)),
    [selectionMode],
  );
  const motionState = getReducedMotion()
    ? "reduced"
    : presentation.effects === "low"
      ? "low"
      : "full";

  useEffect(() => {
    applyPresentationDocumentState(presentation);
  }, [presentation]);

  useEffect(() => {
    audioEngine.syncMuted();
  }, [presentation.soundMuted]);

  useEffect(() => {
    setReducedMotionPreviewForDev(reducedMotionPreview ? true : null);
    return () => setReducedMotionPreviewForDev(null);
  }, [reducedMotionPreview]);

  function appendEvent(
    type: MatchEvent["type"],
    payload: Record<string, unknown> = {},
    actorSide: "p1" | "p2" | null = "p1",
  ): void {
    const event = fixtureEvent(nextSeq.current++, type, payload, actorSide);
    setEvents((current) => [...current, event]);
  }

  function replayRarity(rarity: CardRarity): void {
    const entry = RARITY_FIXTURES.find((item) => item.rarity === rarity)!;
    setTokens((current) => ({ ...current, [rarity]: current[rarity] + 1 }));
    appendEvent("card_played", {
      cardId: entry.card.cardId,
      instanceId: entry.card.instanceId,
      row: entry.card.row,
    });
  }

  function chooseTarget(target: TargetSpec): void {
    setTargetFeedback(
      target.kind === "unit"
        ? `Chosen: ${target.cardName ?? target.instanceId} (${target.side} ${target.row}).`
        : `Chosen: ${target.side} ${target.row} row.`,
    );
    appendEvent("sfx_played", {
      soundKey: "card:play",
      ...(target.kind === "unit" ? { targetId: target.instanceId } : {}),
      ...(target.kind === "row" ? { side: target.side, row: target.row } : {}),
    });
  }

  function chooseRow(row: BoardRow): void {
    setTargetFeedback(`Chosen: p1 ${row} row.`);
    appendEvent("sfx_played", {
      soundKey: "card:play",
      side: "p1",
      row,
    });
  }

  function damageCombatCard(): void {
    setCombatCard((current) => {
      const damage = current.damage + 3;
      return {
        ...current,
        damage,
        effectivePower: Math.max(
          0,
          current.basePower + current.boost - damage + current.auraModifier,
        ),
      };
    });
    appendEvent("card_damaged", {
      instanceId: combatCard.instanceId,
      cardId: combatCard.cardId,
      amount: 3,
    });
  }

  function shieldCombatCard(): void {
    setCombatCard((current) => ({
      ...current,
      statuses: { ...current.statuses, shield: true },
    }));
    appendEvent("status_applied", {
      instanceId: combatCard.instanceId,
      cardId: combatCard.cardId,
      status: "shield",
    });
  }

  function resetCombatCard(): void {
    setCombatCard(COMBAT_CARD);
    setTargetFeedback("No target chosen yet.");
  }

  function sendEmote(emoteId: string): void {
    const emote = FIXTURE_EMOTES.find((entry) => entry.id === emoteId);
    if (!emote) return;
    setEmoteBubbles((current) => [
      ...current.slice(-5),
      {
        id: `fixture-emote-${nextEmote.current++}`,
        side: "p1",
        senderName: "You",
        emoteId,
        createdAt: Date.now(),
      },
    ]);
  }

  function playSound(key: SfxKey): void {
    const played = audioEngine.play(key);
    if (played) {
      setSoundStatus(`Played ${key}.`);
    } else if (presentation.soundMuted) {
      setSoundStatus(`Muted: ${key} was skipped.`);
    } else {
      setSoundStatus(
        "Audio is unavailable or still locked; the table stays silent.",
      );
    }
  }

  const selectionHint =
    selectionMode === "card"
      ? "Gandalf is selected: one ranged row and two targets are exposed."
      : selectionMode === "order"
        ? "The Red Guard order exposes enemy unit targets."
        : selectionMode === "leader"
          ? "The Marshal leader ability exposes the enemy melee row."
          : "No card is selected; the board is in its resting state.";

  return (
    <div className="app-shell ks-shell" data-testid="kitchen-sink">
      <header className="app-header ks-header">
        <a className="ks-brand" href="/" aria-label="OpenDeck home">
          <BrandMark compact />
        </a>
        <span className="ks-dev-badge" data-testid="kitchen-sink-badge">
          Vite development only · fixture data
        </span>
        <div className="app-header-actions">
          <a className="text-button" href="/">
            Back to the table
          </a>
          <MatchSettings />
        </div>
      </header>

      <main className="ks-main">
        <section className="ks-intro">
          <p className="eyebrow">Designer workbench</p>
          <h1>Kitchen sink</h1>
          <p>
            Real cards, board, targeting, log, emotes, settings, audio and the
            Three.js cue layer running on deterministic fixtures. No sign-in,
            match or game backend is required. Every replay below still travels
            through the production event → cue → effect pipeline.
          </p>
          <div className="ks-intro-actions">
            <button
              type="button"
              className={`setting-row ks-motion-switch ${reducedMotionPreview ? "is-on" : ""}`}
              role="switch"
              aria-checked={reducedMotionPreview}
              data-testid="reduced-motion-preview"
              onClick={() => setReducedMotionPreview((value) => !value)}
            >
              <span className="setting-icon" aria-hidden="true">
                ◐
              </span>
              <span className="setting-copy">
                <strong>Reduced-motion preview</strong>
                <small>
                  Preview the OS setting without leaving the page; Framer,
                  particles and CSS motion stop while frames stay readable.
                </small>
              </span>
              <span className="switch-track" aria-hidden="true">
                <span className="switch-knob" />
              </span>
            </button>
            <p className="ks-motion-state" data-testid="motion-state">
              Document motion: <strong>{motionState}</strong> · particles:{" "}
              <strong>{presentation.effects === "low" ? "off" : "on"}</strong>
            </p>
          </div>
        </section>

        <div className="ks-stage board-wrap">
          <div className="ks-fx-layer" aria-hidden="true">
            <TableEffects cues={cues} effects={presentation.effects} />
          </div>

          <Panel
            testId="rarity-gallery"
            eyebrow="Rarity"
            title="Four frames, four silhouettes"
            detail="Replay any entrance. Turn Particles & motion off in the header settings to compare the static frames."
          >
            <div className="ks-rarity-grid">
              {RARITY_FIXTURES.map((entry) => (
                <article
                  className="ks-rarity-card"
                  data-testid="rarity-preview"
                  data-rarity={entry.rarity}
                  key={entry.rarity}
                >
                  <div className="ks-rarity-card-stage" data-testid="rarity-preview-card">
                    <BoardCardView
                      key={`${entry.rarity}-${tokens[entry.rarity]}`}
                      card={entry.card}
                    />
                  </div>
                  <div className="ks-rarity-meta">
                    <span className="ks-rarity-name">{entry.label}</span>
                    <small>
                      frame <strong>{entry.frame}</strong>
                    </small>
                  </div>
                  <button
                    type="button"
                    className="button button-outline button-small"
                    data-testid={`replay-${entry.rarity}`}
                    onClick={() => replayRarity(entry.rarity)}
                  >
                    Replay {entry.rarity} entrance
                  </button>
                </article>
              ))}
            </div>
          </Panel>

          <Panel
            testId="board-demo"
            eyebrow="Board & targeting"
            title="The real match board"
            detail="Both sides use the match components. Selection modes expose the exact row and target controls the server would offer."
          >
            <div className="ks-segmented" role="group" aria-label="Selection mode">
              {[
                ["card", "Play card"],
                ["order", "Order"],
                ["leader", "Leader"],
                ["none", "Resting"],
              ].map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  className={selectionMode === value ? "is-active" : ""}
                  aria-pressed={selectionMode === value}
                  data-testid={`target-mode-${value}`}
                  onClick={() => setSelectionMode(value as SelectionMode)}
                >
                  {label}
                </button>
              ))}
            </div>
            <p className="ks-selection-hint" data-testid="selection-hint">
              {selectionHint}
            </p>
            <div className="ks-board-layout">
              <div className="board-wrap ks-board" data-testid="board-stage">
                <BoardSide
                  observation={FIXTURE_OBSERVATION}
                  side="p2"
                  isTop
                  viewerSide="p1"
                  selection={activeSelection}
                  legalActions={FIXTURE_OBSERVATION.legalActions}
                  legalRowSide={selectionMode === "card" ? "p1" : null}
                  onRow={chooseRow}
                  onTarget={chooseTarget}
                  onOrder={() => undefined}
                  onLeader={() => undefined}
                  disabled={false}
                />
                <div className="board-middle" aria-hidden="true">
                  <span className="middle-rule" />
                  <span className="middle-diamond">◆</span>
                  <span className="middle-rule" />
                </div>
                <BoardSide
                  observation={FIXTURE_OBSERVATION}
                  side="p1"
                  isTop={false}
                  viewerSide="p1"
                  selection={activeSelection}
                  legalActions={FIXTURE_OBSERVATION.legalActions}
                  legalRowSide={selectionMode === "card" ? "p1" : null}
                  onRow={chooseRow}
                  onTarget={chooseTarget}
                  onOrder={() => undefined}
                  onLeader={() => undefined}
                  disabled={false}
                />
              </div>
              <div className="ks-board-side">
                <p className="ks-target-feedback" data-testid="target-feedback">
                  {targetFeedback}
                </p>
                <EventLog
                  observation={FIXTURE_OBSERVATION}
                  events={events}
                  cards={FIXTURE_CARDS}
                  viewerSide="p1"
                />
              </div>
            </div>
          </Panel>

          <div className="ks-pair-grid">
            <Panel
              testId="combat-demo"
              eyebrow="Damage & shield"
              title="Combat state and cues"
              detail="Each press updates a real board card and emits a match event, not a counter."
            >
              <div className="ks-combat-row">
                <div className="ks-combat-card" data-testid="combat-preview">
                  <BoardCardView card={combatCard} />
                </div>
                <div className="ks-stack">
                  <button
                    type="button"
                    className="button button-ink button-small"
                    data-testid="combat-damage"
                    onClick={damageCombatCard}
                  >
                    Take 3 damage
                  </button>
                  <button
                    type="button"
                    className="button button-outline button-small"
                    data-testid="combat-shield"
                    onClick={shieldCombatCard}
                  >
                    Gain shield
                  </button>
                  <button
                    type="button"
                    className="text-button"
                    data-testid="combat-reset"
                    onClick={resetCombatCard}
                  >
                    Reset card
                  </button>
                </div>
              </div>
              <p className="ks-note">
                Power {combatCard.effectivePower} · damage {combatCard.damage} ·
                shield {combatCard.statuses.shield ? "on" : "off"}
              </p>
            </Panel>

            <Panel
              testId="flight-demo"
              eyebrow="Motion"
              title="Hand-to-board flight"
              detail="The same measured flight ghost used by a live match. Low effects skips the measurement."
            >
              <FlightStage />
            </Panel>
          </div>

          <div className="ks-pair-grid">
            <Panel
              testId="emote-demo"
              eyebrow="Table talk"
              title="Emote drawer and bubbles"
              detail="Real emotes and sounds. Emote art mute is independent from table sound."
            >
              <div className="ks-emote-stage" data-testid="emote-stage">
                <EmoteRailView
                  emotes={FIXTURE_EMOTES}
                  emoteBubbles={emoteBubbles}
                  viewerSide="p1"
                  emotesMuted={presentation.emotesMuted}
                  onSendEmote={sendEmote}
                  onToggleEmotesMuted={() =>
                    updatePresentationSettings({
                      emotesMuted: !presentation.emotesMuted,
                    })
                  }
                />
              </div>
              <p className="ks-note">
                One opponent bubble is already on the table. Open the drawer and
                send more to compare motion and tone.
              </p>
            </Panel>

            <Panel
              testId="sound-demo"
              eyebrow="Audio"
              title="Sound board"
              detail="Synthesized by the real audio engine. Mute in the header settings, then replay to compare."
            >
              <div className="ks-sound-grid" data-testid="sound-board">
                {SOUND_KEYS.map((sound) => (
                  <button
                    key={sound.key}
                    type="button"
                    className="button button-outline button-small"
                    data-key={sound.key}
                    data-testid={`sound-${sound.key.replace(":", "-")}`}
                    onClick={() => playSound(sound.key)}
                  >
                    {sound.label}
                  </button>
                ))}
              </div>
              <p className="ks-sound-status" data-testid="sound-status" aria-live="polite">
                {soundStatus}
              </p>
            </Panel>
          </div>
        </div>
      </main>
    </div>
  );
}
