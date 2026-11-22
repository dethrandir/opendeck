import { useEffect, useMemo, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import type {
  BoardRow,
  LegalAction,
  MatchActionInput,
  MatchEvent,
  MatchObservation,
  ObservedBoardCard,
  ObservedSide,
  TargetSpec,
  ViewerSide,
} from "@opendeck/shared";
import {
  Crown,
  Eye,
  Flame,
  MessageCircle,
  Shield,
  Skull,
  Swords,
  Target,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import {
  assetUrl,
  cardPortraitUrl,
  describeEvent,
  eventTone,
  findSelection,
  handCardFor,
  matchResultLabel,
  selectionTargets,
  selectionValidRows,
  targetKey,
  targetToActionTarget,
  type Selection,
} from "../game.js";
import { useAppStore } from "../store.js";
import { AppHeader } from "./Shell.js";
import { BoardCardView, HandCard } from "./Card.js";
import { MatchSettings } from "./MatchSettings.js";
import { TableEffects } from "../effects/TableEffects.js";
import { useCardDrag } from "../effects/useCardDrag.js";
import { useCardFlights } from "../effects/useCardFlights.js";
import {
  useAudioUnlock,
  useEmoteSounds,
  useMatchEffectCues,
} from "../effects/useMatchEffects.js";
import {
  applyPresentationDocumentState,
  updatePresentationSettings,
  useMotionAllowed,
  usePresentationSettings,
} from "../effects/presentation.js";
import { audioEngine } from "../effects/audio.js";

type SideKey = "p1" | "p2";
type OwnSide = "p1" | "p2" | null;

const ROW_LABEL: Record<BoardRow, string> = {
  melee: "Melee",
  ranged: "Ranged",
};

const ROW_SUBLABEL: Record<BoardRow, string> = {
  melee: "Front line",
  ranged: "Back line",
};

function displayName(observation: MatchObservation, side: SideKey): string {
  return observation[side].displayName || side.toUpperCase();
}

function relativeName(
  observation: MatchObservation,
  side: SideKey,
  viewerSide: ViewerSide,
): string {
  return side === viewerSide ? "You" : displayName(observation, side);
}

function CrownRow({ count }: { count: number }) {
  return (
    <span className="crown-row" aria-label={`${count} crowns`}>
      {[0, 1].map((index) => (
        <Crown
          key={index}
          size={14}
          strokeWidth={1.6}
          className={index < count ? "crown-filled" : "crown-empty"}
        />
      ))}
    </span>
  );
}

function LeaderChip({
  observation,
  side,
  viewerSide,
  leaderAction,
  onActivate,
  disabled,
}: {
  observation: MatchObservation;
  side: SideKey;
  viewerSide: ViewerSide;
  leaderAction?: Extract<LegalAction, { type: "use_leader" }>;
  onActivate?: () => void;
  disabled: boolean;
}) {
  const leader = observation[side].leader;
  const portrait = cardPortraitUrl(leader.cardId, leader.assets);
  const content = (
    <>
      <span className="leader-portrait">
        {portrait ? <img src={portrait} alt="" draggable={false} /> : "♜"}
      </span>
      <span className="leader-copy">
        <span className="leader-label">Leader</span>
        <strong>{leader.name}</strong>
        <small>{leader.ability.name}</small>
      </span>
      {leaderAction ? <span className="leader-ready">Ready</span> : null}
    </>
  );
  if (leaderAction && onActivate) {
    return (
      <button
        type="button"
        className="leader-chip is-actionable"
        data-testid="leader-action"
        title={`${leader.ability.name}: ${leader.ability.description}`}
        aria-label={`Use leader ability ${leader.ability.name}`}
        disabled={disabled}
        onClick={onActivate}
      >
        {content}
      </button>
    );
  }
  return (
    <div
      className={`leader-chip ${leader.available ? "" : "is-spent"}`}
      title={`${leader.ability.name}: ${leader.ability.description}`}
      aria-label={`${relativeName(observation, side, viewerSide)} leader ${leader.name}`}
    >
      {content}
    </div>
  );
}

function BoardRowView({
  observation,
  side,
  row,
  cards,
  power,
  legalRows,
  rowTarget,
  unitTargets,
  orderActions,
  onRow,
  onTarget,
  onOrder,
  disabled,
}: {
  observation: MatchObservation;
  side: SideKey;
  row: BoardRow;
  cards: ObservedBoardCard[];
  power: number;
  legalRows: BoardRow[];
  rowTarget?: TargetSpec;
  unitTargets: TargetSpec[];
  orderActions: Array<Extract<LegalAction, { type: "use_order" }>>;
  onRow: (row: BoardRow) => void;
  onTarget: (target: TargetSpec) => void;
  onOrder: (sourceInstanceId: string) => void;
  disabled: boolean;
}) {
  const isLegal = legalRows.includes(row);
  const viewerSide = observation.viewerSide;
  const own = side === viewerSide;
  const targetForRow = rowTarget?.kind === "row" ? rowTarget : undefined;

  return (
    <section
      className={[
        "board-row",
        `row-${row}`,
        isLegal ? "is-legal" : "",
        cards.length === 0 ? "is-empty" : "",
      ].join(" ")}
      data-testid="row"
      data-side={side}
      data-row={row}
      data-legal-row={isLegal ? "true" : "false"}
      aria-label={`${relativeName(observation, side, viewerSide)} ${ROW_LABEL[row]} row, ${power} power`}
      onClick={() => {
        if (isLegal) onRow(row);
      }}
    >
      <header className="row-header">
        <span className="row-title">
          <strong>{ROW_LABEL[row]}</strong>
          <small>{ROW_SUBLABEL[row]}</small>
        </span>
        <span className="row-power">{power}</span>
        {isLegal ? (
          <button
            type="button"
            className="row-place-button"
            data-testid="row-place"
            data-row={row}
            aria-label={`Place the selected card on this ${ROW_LABEL[row]} row`}
            onClick={(event) => {
              event.stopPropagation();
              onRow(row);
            }}
          >
            Place here
          </button>
        ) : null}
        {targetForRow ? (
          <button
            type="button"
            className="row-target-button"
            data-testid="target"
            data-target-key={targetKey(targetForRow)}
            data-target-side={targetForRow.side}
            data-target-row={targetForRow.row}
            onClick={(event) => {
              event.stopPropagation();
              onTarget(targetForRow);
            }}
          >
            <Target size={12} />
            Target row
          </button>
        ) : null}
        <span className="row-capacity">{cards.length}/9</span>
      </header>
      <div className="row-cards">
        {cards.map((card) => {
          const target = unitTargets.find(
            (candidate) =>
              candidate.kind === "unit" && candidate.instanceId === card.instanceId,
          );
          const orderAction = own
            ? orderActions.find(
                (candidate) => candidate.sourceInstanceId === card.instanceId,
              )
            : undefined;
          return (
            <BoardCardView
              key={card.instanceId}
              card={card}
              target={target}
              orderAction={Boolean(orderAction)}
              onTarget={() => target && onTarget(target)}
              onOrder={() => onOrder(card.instanceId)}
              dimmed={disabled && Boolean(orderAction)}
            />
          );
        })}
        {cards.length === 0 ? (
          <span className="empty-row-label">
            {isLegal ? "Place a card here" : "Empty row"}
          </span>
        ) : null}
      </div>
    </section>
  );
}

function SideIdentity({
  observation,
  side,
  viewerSide,
  isTop,
  leaderAction,
  onLeader,
  disabled,
}: {
  observation: MatchObservation;
  side: SideKey;
  viewerSide: ViewerSide;
  isTop: boolean;
  leaderAction?: Extract<LegalAction, { type: "use_leader" }>;
  onLeader: () => void;
  disabled: boolean;
}) {
  const state = observation[side];
  const own = side === viewerSide;
  return (
    <div className={`side-identity ${isTop ? "is-top" : "is-bottom"}`}>
      <LeaderChip
        observation={observation}
        side={side}
        viewerSide={viewerSide}
        leaderAction={own ? leaderAction : undefined}
        onActivate={onLeader}
        disabled={disabled}
      />
      <div className="side-score">
        <span className="side-name">
          {displayName(observation, side)}
          {own ? <em>You</em> : null}
        </span>
        <span className="score-number">{state.totalPower}</span>
        <CrownRow count={state.crowns} />
      </div>
      <div className="side-piles">
        <span className="pile-stat" title="Cards in hand">
          <span className="mini-cards" aria-hidden="true">
            {Array.from({ length: Math.min(4, state.handCount) }).map((_, index) => (
              <span key={index} className="mini-card-back" />
            ))}
          </span>
          <span>{state.handCount} in hand</span>
        </span>
        <span className="pile-stat" title="Cards left in deck">
          <span className="pile-icon" aria-hidden="true">
            ▤
          </span>
          {state.deckCount} deck
        </span>
        <span
          className="pile-stat"
          title={
            state.graveyard.length > 0
              ? state.graveyard.map((card) => card.name).join(", ")
              : "Graveyard is empty"
          }
        >
          <Skull size={12} aria-hidden="true" />
          {state.graveyard.length}
        </span>
        {state.passed ? (
          <span className="passed-flag">
            <Shield size={11} /> Passed
          </span>
        ) : null}
      </div>
    </div>
  );
}

function BoardSide({
  observation,
  side,
  isTop,
  viewerSide,
  selection,
  legalActions,
  legalRowSide,
  onRow,
  onTarget,
  onOrder,
  onLeader,
  disabled,
}: {
  observation: MatchObservation;
  side: SideKey;
  isTop: boolean;
  viewerSide: ViewerSide;
  selection: Selection | null;
  legalActions: LegalAction[];
  legalRowSide: SideKey | null;
  onRow: (row: BoardRow) => void;
  onTarget: (target: TargetSpec) => void;
  onOrder: (sourceInstanceId: string) => void;
  onLeader: () => void;
  disabled: boolean;
}) {
  const state: ObservedSide = observation[side];
  const own = side === viewerSide;
  const targets = selectionTargets(selection);
  const legalRows = side === legalRowSide ? selectionValidRows(selection) : [];
  const unitTargets = targets.filter((target) => target.kind === "unit");
  const orderActions = own
    ? legalActions.filter(
        (action): action is Extract<LegalAction, { type: "use_order" }> =>
          action.type === "use_order",
      )
    : [];
  const leaderAction = own
    ? legalActions.find(
        (action): action is Extract<LegalAction, { type: "use_leader" }> =>
          action.type === "use_leader",
      )
    : undefined;
  const rows: BoardRow[] = isTop ? ["ranged", "melee"] : ["melee", "ranged"];

  return (
    <section
      className={`board-side ${isTop ? "side-top" : "side-bottom"} ${
        own ? "is-own" : "is-opponent"
      }`}
      aria-label={`${displayName(observation, side)} board`}
    >
      <SideIdentity
        observation={observation}
        side={side}
        viewerSide={viewerSide}
        isTop={isTop}
        leaderAction={leaderAction}
        onLeader={onLeader}
        disabled={disabled}
      />
      <div className="board-rows">
        {rows.map((row) => (
          <BoardRowView
            key={row}
            observation={observation}
            side={side}
            row={row}
            cards={state.rows[row]}
            power={state.rowPowers[row]}
            legalRows={legalRows}
            rowTarget={targets.find(
              (target) =>
                target.kind === "row" && target.side === side && target.row === row,
            )}
            unitTargets={unitTargets}
            orderActions={orderActions}
            onRow={onRow}
            onTarget={onTarget}
            onOrder={onOrder}
            disabled={disabled}
          />
        ))}
      </div>
    </section>
  );
}

function RoundHistory({ observation }: { observation: MatchObservation }) {
  return (
    <div className="round-history" data-testid="round-history">
      {[1, 2, 3].map((round) => {
        const result = observation.rounds.find((entry) => entry.round === round);
        return (
          <span
            className={[
              "round-pip",
              result ? "is-played" : "",
              result?.winnerSide === "p1"
                ? "won-p1"
                : result?.winnerSide === "p2"
                  ? "won-p2"
                  : result?.winnerSide === "tie"
                    ? "won-tie"
                    : "",
              observation.round === round ? "is-current" : "",
            ].join(" ")}
            key={round}
            title={
              result
                ? `Round ${round}: ${result.p1Power} to ${result.p2Power}`
                : `Round ${round}`
            }
          >
            <span>R{round}</span>
            {result ? (
              <strong>
                {result.p1Power}–{result.p2Power}
              </strong>
            ) : (
              <strong>—</strong>
            )}
          </span>
        );
      })}
    </div>
  );
}

function TurnBanner({
  observation,
  ownSide,
  myTurn,
  actionPending,
}: {
  observation: MatchObservation;
  ownSide: OwnSide;
  myTurn: boolean;
  actionPending: boolean;
}) {
  const opponent: OwnSide = ownSide === "p1" ? "p2" : ownSide === "p2" ? "p1" : null;
  let title = "";
  let detail = "";
  if (observation.phase === "finished") {
    title = "Match complete";
    detail = "The table is settled.";
  } else if (observation.phase === "mulligan") {
    if (!ownSide) {
      title = "Mulligan";
      detail = "Both players are shaping their opening hands.";
    } else if (observation[ownSide].mulliganFinished) {
      title = "Hand locked";
      detail = `Waiting for ${opponent ? displayName(observation, opponent) : "the other side"} to finish the mulligan.`;
    } else {
      title = "Mulligan";
      detail = `${observation[ownSide].mulligansRemaining} swaps left. Replace cards, then keep your hand.`;
    }
  } else if (!ownSide) {
    title = "Spectating";
    detail = "Hands are hidden; the board is open.";
  } else if (myTurn) {
    title = "Your move";
    detail = observation.turnActionTaken
      ? "Play is closed for this turn. End the turn when you are done."
      : "Play a card, use an order or leader, or pass.";
  } else if (observation[ownSide].passed) {
    title = "You passed";
    detail = "The round resolves when both sides pass.";
  } else {
    title = `${opponent ? displayName(observation, opponent) : "Opponent"} is choosing`;
    detail = "Watch the rows. Your hand stays ready.";
  }
  return (
    <div
      className={[
        "turn-banner",
        myTurn ? "is-my-turn" : "",
        observation.phase === "mulligan" ? "is-mulligan" : "",
        actionPending ? "is-busy" : "",
      ].join(" ")}
      data-testid="turn-banner"
      data-my-turn={myTurn ? "true" : "false"}
      aria-live="polite"
    >
      <span className="turn-gem" aria-hidden="true">
        ◆
      </span>
      <span className="turn-copy">
        <strong>{title}</strong>
        <small>{detail}</small>
      </span>
      <span className="turn-round">
        Round {observation.round} · Turn {observation.turn + 1}
      </span>
    </div>
  );
}

function MulliganOverlay({
  observation,
  ownSide,
  actionPending,
}: {
  observation: MatchObservation;
  ownSide: OwnSide;
  actionPending: boolean;
}) {
  const sendAction = useAppStore((state) => state.sendAction);
  if (observation.phase !== "mulligan") return null;
  if (!ownSide) {
    return (
      <div className="mulligan-overlay is-watching">
        <div className="mulligan-panel">
          <p className="eyebrow">Opening hands</p>
          <h2>Both players are choosing</h2>
          <p>The first hand is private. The board opens after the mulligan.</p>
        </div>
      </div>
    );
  }
  const state = observation[ownSide];
  if (state.mulliganFinished) return null;
  const hand = state.hand ?? [];
  return (
    <div className="mulligan-overlay" role="dialog" aria-modal="true" aria-label="Mulligan">
      <div className="mulligan-panel">
        <div className="mulligan-head">
          <div>
            <p className="eyebrow">Mulligan · Round {observation.round}</p>
            <h2>Shape your opening hand</h2>
            <p>
              Click a card to swap it back into the deck. You have{" "}
              <strong>{state.mulligansRemaining}</strong> swaps left.
            </p>
          </div>
          <span className="mulligan-count">
            <strong>{state.mulligansRemaining}</strong>
            swaps
          </span>
        </div>
        <div className="mulligan-hand">
          {hand.map((card) => {
            const action = observation.legalActions.find(
              (candidate) =>
                candidate.type === "mulligan" &&
                candidate.cardInstanceId === card.instanceId,
            );
            return (
              <HandCard
                key={card.instanceId}
                card={card}
                selected={false}
                disabled={actionPending || !action}
                onSelect={() => {
                  if (!action) return;
                  void sendAction({
                    type: "mulligan",
                    cardInstanceId: card.instanceId,
                  });
                }}
              />
            );
          })}
        </div>
        <div className="mulligan-actions">
          <p>Swap only the cards that do not fit your plan.</p>
          <button
            type="button"
            className="button button-primary"
            data-testid="finish-mulligan"
            autoFocus
            disabled={actionPending}
            onClick={() => void sendAction({ type: "finish_mulligan" })}
          >
            Keep this hand
          </button>
        </div>
      </div>
    </div>
  );
}

function ActionBar({
  observation,
  ownSide,
  myTurn,
  selection,
  actionPending,
  onClearSelection,
  onPass,
  onEndTurn,
}: {
  observation: MatchObservation;
  ownSide: OwnSide;
  myTurn: boolean;
  selection: Selection | null;
  actionPending: boolean;
  onClearSelection: () => void;
  onPass: () => void;
  onEndTurn: () => void;
}) {
  const passAction = observation.legalActions.find((action) => action.type === "pass");
  const endTurnAction = observation.legalActions.find(
    (action) => action.type === "end_turn",
  );
  const hint =
    selection?.kind === "play"
      ? selection.row
        ? selection.action.requiresTarget && !selection.target
          ? `Choose a target for ${selection.action.cardName}.`
          : `Place ${selection.action.cardName}.`
        : selection.action.validRows.length === 0
          ? `Choose a target for ${selection.action.cardName}.`
          : `Choose a row for ${selection.action.cardName}.`
      : selection?.kind === "order"
        ? `Choose a target for ${selection.action.cardName}'s order.`
        : selection?.kind === "leader"
          ? "Choose a target for your leader ability."
          : myTurn
            ? observation.turnActionTaken
              ? "Play is closed. Orders and the end turn remain."
              : "Choose a card in hand, an order on the board, or pass."
            : ownSide
              ? "Waiting for the other side."
              : "Spectators do not act.";

  return (
    <div className="action-bar">
      <div className="action-hint" data-testid="action-hint" aria-live="polite">
        <Target size={15} aria-hidden="true" />
        <span>{hint}</span>
        {selection ? (
          <button
            type="button"
            className="text-button clear-selection"
            onClick={onClearSelection}
          >
            <X size={13} /> Cancel
          </button>
        ) : null}
      </div>
      <div className="action-buttons">
        <button
          type="button"
          className="button button-outline"
          data-testid="pass"
          disabled={!choosePassEnabled(passAction, myTurn, actionPending)}
          title={
            myTurn && !passAction
              ? "Play a card or use an ability before passing."
              : undefined
          }
          onClick={onPass}
        >
          Pass
        </button>
        <button
          type="button"
          className="button button-ink"
          data-testid="end-turn"
          disabled={!endTurnAction || !myTurn || actionPending}
          onClick={onEndTurn}
        >
          End turn
        </button>
      </div>
    </div>
  );
}

function choosePassEnabled(
  passAction: LegalAction | undefined,
  myTurn: boolean,
  actionPending: boolean,
): boolean {
  return Boolean(passAction) && myTurn && !actionPending;
}

function EventLog({
  observation,
  events,
  cards,
  viewerSide,
}: {
  observation: MatchObservation;
  events: MatchEvent[];
  cards: ReturnType<typeof useAppStore.getState>["cards"];
  viewerSide: ViewerSide;
}) {
  const motionAllowed = useMotionAllowed();
  const items = useMemo(
    () =>
      events
        .map((event) => ({
          event,
          text: describeEvent(event, observation, viewerSide, cards),
        }))
        .filter((item) => item.text !== null)
        .slice(-16)
        .reverse(),
    [events, observation, viewerSide, cards],
  );
  return (
    <aside className="battle-log paper-panel" data-testid="match-log" aria-label="Battle log">
      <div className="panel-heading">
        <div>
          <p className="eyebrow">Battle log</p>
          <h2>The table remembers</h2>
        </div>
      </div>
      {items.length === 0 ? (
        <p className="empty-log">The first move is still on the table.</p>
      ) : (
        <ol className="log-list">
          <AnimatePresence initial={false}>
            {items.map(({ event, text }) => (
              <motion.li
                key={event.seq}
                layout={motionAllowed}
                initial={motionAllowed ? { opacity: 0, x: -12 } : undefined}
                animate={{ opacity: 1, x: 0 }}
                exit={motionAllowed ? { opacity: 0, x: 8 } : undefined}
                transition={
                  motionAllowed
                    ? { duration: 0.24, ease: [0.2, 0.8, 0.2, 1] }
                    : { duration: 0 }
                }
                className={`log-${eventTone(event)}`}
                data-seq={event.seq}
              >
                <span className="log-seq">{String(event.seq + 1).padStart(2, "0")}</span>
                <span>{text}</span>
              </motion.li>
            ))}
          </AnimatePresence>
        </ol>
      )}
    </aside>
  );
}

function EmoteRail({
  observation,
  emoteBubbles,
}: {
  observation: MatchObservation;
  emoteBubbles: ReturnType<typeof useAppStore.getState>["emoteBubbles"];
}) {
  const emotes = useAppStore((state) => state.emotes);
  const emotesMuted = usePresentationSettings().emotesMuted;
  const sendEmote = useAppStore((state) => state.sendEmote);
  const emotesById = Object.fromEntries(emotes.map((emote) => [emote.id, emote]));
  const [open, setOpen] = useState(false);
  const viewerSide = observation.viewerSide;
  const motionAllowed = useMotionAllowed();
  const opponentBubble = [...emoteBubbles]
    .reverse()
    .find((bubble) => bubble.side !== viewerSide);

  return (
    <>
      {opponentBubble && motionAllowed ? (
        <motion.span
          key={`flash-${opponentBubble.id}`}
          className="emote-flash"
          aria-hidden="true"
          initial={{ opacity: 0.55 }}
          animate={{ opacity: 0 }}
          transition={{ duration: 0.9 }}
        />
      ) : null}
      <div className="emote-bubbles" aria-live="polite">
        <AnimatePresence initial={false}>
          {emoteBubbles.map((bubble) => {
            const emote = emotesById[bubble.emoteId];
            if (!emote) return null;
            const fromOpponent = bubble.side !== viewerSide;
            return (
              <motion.span
                layout={motionAllowed}
                initial={
                  motionAllowed
                    ? { opacity: 0, scale: 0.55, rotate: fromOpponent ? -5 : 4, y: 14 }
                    : { opacity: 1 }
                }
                animate={{ opacity: 1, scale: 1, rotate: 0, y: 0 }}
                exit={
                  motionAllowed
                    ? { opacity: 0, scale: 0.85, y: -8 }
                    : { opacity: 0 }
                }
                transition={
                  motionAllowed
                    ? { type: "spring", stiffness: 380, damping: 24 }
                    : { duration: 0 }
                }
                className={`emote-bubble ${fromOpponent ? "from-opponent" : "from-you"}`}
                data-testid="emote-bubble"
                key={bubble.id}
              >
                <img
                  src={assetUrl(emote.packId, emote.image)}
                  alt={emote.name}
                  draggable={false}
                />
                <small>{bubble.senderName}</small>
              </motion.span>
            );
          })}
        </AnimatePresence>
      </div>
      <div className="emote-rail">
        {open ? (
          <div className="emote-drawer" data-testid="emote-drawer" role="dialog" aria-label="Emotes">
            <div className="emote-drawer-head">
              <strong>Table talk</strong>
              <span>
                <button
                  type="button"
                  className="icon-button is-small"
                  aria-label={emotesMuted ? "Show emotes" : "Mute emotes"}
                  title={emotesMuted ? "Show emotes" : "Mute emotes"}
                  aria-pressed={emotesMuted}
                  onClick={() =>
                    updatePresentationSettings({ emotesMuted: !emotesMuted })
                  }
                >
                  {emotesMuted ? <VolumeX size={14} /> : <Volume2 size={14} />}
                </button>
                <button
                  type="button"
                  className="icon-button is-small"
                  aria-label="Close emotes"
                  onClick={() => setOpen(false)}
                >
                  <X size={14} />
                </button>
              </span>
            </div>
            <div className="emote-grid">
              {emotes.map((emote) => (
                <button
                  type="button"
                  key={emote.id}
                  className="emote-button"
                  data-testid="emote-button"
                  data-emote-id={emote.id}
                  onClick={() => sendEmote(emote.id)}
                  title={emote.text ?? emote.name}
                >
                  <img
                    src={assetUrl(emote.packId, emote.image)}
                    alt=""
                    draggable={false}
                  />
                  <span>{emote.name}</span>
                </button>
              ))}
            </div>
          </div>
        ) : null}
        <button
          type="button"
          className="emote-toggle"
          aria-label="Open emotes"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
        >
          <MessageCircle size={19} />
        </button>
      </div>
    </>
  );
}

function ResultOverlay({ observation }: { observation: MatchObservation }) {
  const rematch = useAppStore((state) => state.rematch);
  const leaveRoom = useAppStore((state) => state.leaveRoom);
  const viewerSide = observation.viewerSide;
  const result = matchResultLabel(observation, viewerSide);
  const won = viewerSide !== "spectator" && observation.winnerSide === viewerSide;

  return (
    <div className="result-backdrop" data-testid="match-result">
      <section className={`result-panel ${won ? "is-victory" : ""}`} role="dialog" aria-modal="true">
        <span className="result-crest" aria-hidden="true">
          {won ? <Crown size={40} strokeWidth={1.2} /> : <Swords size={38} strokeWidth={1.2} />}
        </span>
        <p className="eyebrow">Final result</p>
        <h2>{result.title}</h2>
        <p className="result-detail">{result.detail}</p>
        <div className="result-scoreline">
          <span>
            <small>{observation.p1.displayName}</small>
            <strong>{observation.p1.crowns}</strong>
            crowns
          </span>
          <span className="result-scoremark">—</span>
          <span>
            <small>{observation.p2.displayName}</small>
            <strong>{observation.p2.crowns}</strong>
            crowns
          </span>
        </div>
        <div className="result-rounds">
          {observation.rounds.map((round) => (
            <span key={round.round} className={`result-round won-${round.winnerSide}`}>
              <small>R{round.round}</small>
              <strong>
                {round.p1Power}–{round.p2Power}
              </strong>
            </span>
          ))}
        </div>
        <div className="result-actions">
          {viewerSide !== "spectator" ? (
            <button
              type="button"
              className="button button-primary"
              data-testid="rematch"
              autoFocus
              onClick={() => void rematch()}
            >
              Rematch
            </button>
          ) : null}
          <button
            type="button"
            className={viewerSide === "spectator" ? "button button-primary" : "button button-outline"}
            data-testid={viewerSide === "spectator" ? "spectator-exit" : "result-leave"}
            autoFocus={viewerSide === "spectator"}
            onClick={leaveRoom}
          >
            {viewerSide === "spectator" ? "Back to the lobby" : "Return to lobby"}
          </button>
        </div>
        <p className="result-foot">
          {viewerSide === "spectator"
            ? "Hands stayed hidden. You can find another live table in the lobby."
            : "Stats are recorded. The table is yours for a rematch."}
        </p>
      </section>
    </div>
  );
}

export function MatchBoard({ observation }: { observation: MatchObservation }) {
  const room = useAppStore((state) => state.room);
  const cards = useAppStore((state) => state.cards);
  const events = useAppStore((state) => state.events);
  const selection = findSelection(observation, useAppStore((state) => state.selection));
  const selectSelection = useAppStore((state) => state.selectSelection);
  const sendAction = useAppStore((state) => state.sendAction);
  const actionPending = useAppStore((state) => state.actionPending);
  const emoteBubbles = useAppStore((state) => state.emoteBubbles);
  const leaveRoom = useAppStore((state) => state.leaveRoom);
  const viewerSide = observation.viewerSide;
  const ownSide: OwnSide = viewerSide === "spectator" ? null : viewerSide;
  const topSide: SideKey = ownSide === "p2" ? "p1" : "p2";
  const bottomSide: SideKey = ownSide === "p2" ? "p2" : "p1";
  const myTurn =
    Boolean(ownSide) &&
    observation.phase === "playing" &&
    observation.activeSide === ownSide &&
    !observation[ownSide!].passed;

  const presentation = usePresentationSettings();
  const motionAllowed = useMotionAllowed();
  const cues = useMatchEffectCues(observation, events, cards);
  const emotes = useAppStore((state) => state.emotes);
  useEmoteSounds(emoteBubbles, emotes);
  useAudioUnlock();
  const { flights, completeFlight } = useCardFlights(observation, motionAllowed);

  const { drag, beginDrag, wasDraggedRecently } = useCardDrag({
    enabled: Boolean(ownSide) && myTurn && !actionPending,
    onDragStart: (instanceId) => beginCardSelection(instanceId),
    onDropRow: (row) => chooseRow(row),
    onDropTarget: (target) => chooseTarget(target),
    onDragCancel: () => selectSelection(null),
  });

  useEffect(() => {
    applyPresentationDocumentState(presentation);
  }, [presentation]);

  useEffect(() => {
    audioEngine.syncMuted();
  }, [presentation.soundMuted]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") selectSelection(null);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectSelection]);

  const activeTargets = selectionTargets(selection);
  const selectedHandCard =
    selection?.kind === "play" && ownSide
      ? handCardFor(
          observation,
          viewerSide,
          selection.action.cardInstanceId,
        )
      : undefined;
  const legalRowSide: SideKey | null =
    selection?.kind === "play" && ownSide
      ? selectedHandCard?.keywords.includes("spy")
        ? ownSide === "p1"
          ? "p2"
          : "p1"
        : ownSide
      : null;

  function submitPlay(
    action: Extract<LegalAction, { type: "play_card" }>,
    row?: BoardRow,
    target?: TargetSpec,
  ): void {
    const needsRow = action.cardType !== "special";
    const resolvedRow =
      row ?? (action.validRows.length === 1 ? action.validRows[0] : undefined);
    if (needsRow && !resolvedRow) return;
    if (action.requiresTarget && action.validTargets?.length && !target) return;
    const input: MatchActionInput = {
      type: "play_card",
      cardInstanceId: action.cardInstanceId,
      ...(resolvedRow ? { row: resolvedRow } : {}),
      ...(target ? { target: targetToActionTarget(target) } : {}),
    };
    void sendAction(input);
  }

  function beginCardSelection(cardInstanceId: string): void {
    const action = observation.legalActions.find(
      (candidate): candidate is Extract<LegalAction, { type: "play_card" }> =>
        candidate.type === "play_card" &&
        candidate.cardInstanceId === cardInstanceId,
    );
    if (!action) return;
    if (
      selection?.kind === "play" &&
      selection.action.cardInstanceId === cardInstanceId
    ) {
      return;
    }
    const row = action.validRows.length === 1 ? action.validRows[0] : undefined;
    selectSelection({ kind: "play", action, row });
  }

  function selectHandCard(cardInstanceId: string): void {
    if (wasDraggedRecently()) return;
    const action = observation.legalActions.find(
      (candidate): candidate is Extract<LegalAction, { type: "play_card" }> =>
        candidate.type === "play_card" &&
        candidate.cardInstanceId === cardInstanceId,
    );
    if (!action) return;
    if (
      selection?.kind === "play" &&
      selection.action.cardInstanceId === cardInstanceId
    ) {
      selectSelection(null);
      return;
    }
    const row = action.validRows.length === 1 ? action.validRows[0] : undefined;
    if (!action.requiresTarget) {
      if (action.cardType === "special" || row) {
        submitPlay(action, row);
        return;
      }
      selectSelection({ kind: "play", action });
      return;
    }
    selectSelection({ kind: "play", action, row });
  }

  function chooseRow(row: BoardRow): void {
    if (selection?.kind !== "play") return;
    if (!selection.action.validRows.includes(row)) return;
    if (!selection.action.requiresTarget) {
      submitPlay(selection.action, row);
      return;
    }
    if (selection.target) {
      submitPlay(selection.action, row, selection.target);
      return;
    }
    selectSelection({ ...selection, row });
  }

  function chooseTarget(target: TargetSpec): void {
    if (!selection) return;
    if (selection.kind === "play") {
      const action = selection.action;
      const needsRow = action.cardType !== "special" && action.validRows.length > 0;
      const row =
        selection.row ??
        (action.validRows.length === 1 ? action.validRows[0] : undefined);
      if (!needsRow || row) {
        submitPlay(action, row, target);
        return;
      }
      selectSelection({ ...selection, target });
      return;
    }
    if (selection.kind === "order") {
      void sendAction({
        type: "use_order",
        sourceInstanceId: selection.action.sourceInstanceId,
        target: targetToActionTarget(target),
      });
      return;
    }
    void sendAction({
      type: "use_leader",
      target: targetToActionTarget(target),
    });
  }

  function chooseOrder(sourceInstanceId: string): void {
    const action = observation.legalActions.find(
      (candidate): candidate is Extract<LegalAction, { type: "use_order" }> =>
        candidate.type === "use_order" &&
        candidate.sourceInstanceId === sourceInstanceId,
    );
    if (!action) return;
    if (action.requiresTarget) {
      selectSelection({ kind: "order", action });
      return;
    }
    void sendAction({ type: "use_order", sourceInstanceId });
  }

  function chooseLeader(): void {
    const action = observation.legalActions.find(
      (candidate): candidate is Extract<LegalAction, { type: "use_leader" }> =>
        candidate.type === "use_leader",
    );
    if (!action) return;
    if (action.requiresTarget) {
      selectSelection({ kind: "leader", action });
      return;
    }
    void sendAction({ type: "use_leader" });
  }

  function actionDisabled(): boolean {
    return !myTurn || actionPending;
  }

  const ownState = ownSide ? observation[ownSide] : null;
  const hand = ownState?.hand ?? [];
  const targetRowCount = activeTargets.filter((target) => target.kind === "row").length;
  const passAction = observation.legalActions.find((action) => action.type === "pass");
  const endTurnAction = observation.legalActions.find(
    (action) => action.type === "end_turn",
  );

  return (
    <div className="app-shell match-shell" data-testid="match-board">
      <AppHeader>
        <span className="match-room-chip">
          Room <strong data-testid="room-code">{room?.code ?? "—"}</strong>
        </span>
        <button
          type="button"
          className="text-button"
          data-testid="match-leave"
          onClick={() => void leaveRoom()}
        >
          {ownSide ? "Leave table" : "Exit spectating"}
        </button>
        <MatchSettings />
      </AppHeader>

      <main className="match-layout">
        <div className="match-stage">
          <div className="match-topline">
            <div className="match-title">
              <p className="eyebrow">Private duel · Best of three</p>
              <h1>
                {ownSide
                  ? myTurn
                    ? "Hold the line."
                    : "Read the table."
                  : "Spectating the duel."}
              </h1>
            </div>
            <div className="match-meta">
              <RoundHistory observation={observation} />
              <span className={`phase-chip phase-${observation.phase}`}>
                {observation.phase === "mulligan"
                  ? "Mulligan"
                  : observation.phase === "finished"
                    ? "Final"
                    : `Round ${observation.round}`}
              </span>
            </div>
          </div>

          <TurnBanner
            observation={observation}
            ownSide={ownSide}
            myTurn={myTurn}
            actionPending={actionPending}
          />

          <div
            className={`board-wrap ${drag ? "is-dragging-card" : ""} ${
              drag?.drop ? "is-drop-armed" : ""
            }`}
          >
            <TableEffects cues={cues} effects={presentation.effects} />
            <BoardSide
              observation={observation}
              side={topSide}
              isTop
              viewerSide={viewerSide}
              selection={selection}
              legalActions={observation.legalActions}
              legalRowSide={legalRowSide}
              onRow={chooseRow}
              onTarget={chooseTarget}
              onOrder={chooseOrder}
              onLeader={chooseLeader}
              disabled={actionDisabled()}
            />
            <div className="board-middle" aria-hidden="true">
              <span className="middle-rule" />
              <span className="middle-diamond">◆</span>
              <span className="middle-rule" />
            </div>
            <BoardSide
              observation={observation}
              side={bottomSide}
              isTop={false}
              viewerSide={viewerSide}
              selection={selection}
              legalActions={observation.legalActions}
              legalRowSide={legalRowSide}
              onRow={chooseRow}
              onTarget={chooseTarget}
              onOrder={chooseOrder}
              onLeader={chooseLeader}
              disabled={actionDisabled()}
            />
            <EmoteRail observation={observation} emoteBubbles={emoteBubbles} />
            <MulliganOverlay
              observation={observation}
              ownSide={ownSide}
              actionPending={actionPending}
            />
          </div>

          {ownSide ? (
            observation.phase === "mulligan" &&
            !observation[ownSide].mulliganFinished ? null : (
            <section className="hand-dock" aria-label="Your hand">
              <div className="hand-dock-head">
                <span>
                  <strong>Your hand</strong>
                  <small>
                    {hand.length} cards · {ownState?.deckCount ?? 0} in deck
                  </small>
                </span>
                {drag && selection && (activeTargets.length > 0 || selectionValidRows(selection).length > 0) ? (
                  <span className="selection-note drag-note" data-testid="drag-hint">
                    <Target size={13} />
                    Release on a highlighted row or target
                  </span>
                ) : targetRowCount > 0 && selection ? (
                  <span className="selection-note">
                    <Target size={13} />
                    {targetRowCount} row{targetRowCount === 1 ? "" : "s"} highlighted
                  </span>
                ) : null}
              </div>
              <div className="hand-cards">
                {hand.length === 0 ? (
                  <p className="empty-hand">Your hand is empty. Hold what you have.</p>
                ) : (
                  hand.map((card) => {
                    const playable = observation.legalActions.some(
                      (action) =>
                        action.type === "play_card" &&
                        action.cardInstanceId === card.instanceId,
                    );
                    return (
                      <HandCard
                        key={card.instanceId}
                        card={card}
                        selected={
                          selection?.kind === "play" &&
                          selection.action.cardInstanceId === card.instanceId
                        }
                        disabled={!myTurn || actionPending || !playable}
                        dragging={drag?.card.instanceId === card.instanceId}
                        onPointerDown={(event) => {
                          if (!playable || !myTurn || actionPending) return;
                          beginDrag(event, {
                            instanceId: card.instanceId,
                            name: card.name,
                            rarity: card.rarity,
                            power: String(card.basePower ?? card.provision),
                            artUrl: cardPortraitUrl(card.cardId, card.assets),
                          });
                        }}
                        onSelect={() => selectHandCard(card.instanceId)}
                      />
                    );
                  })
                )}
              </div>
            </section>
            )
          ) : (
            <section className="spectator-strip" data-testid="spectating">
              <Eye size={16} />
              <span>Spectating — hands stay hidden, the board is yours to read.</span>
            </section>
          )}

          {observation.phase === "playing" && ownSide ? (
            <ActionBar
              observation={observation}
              ownSide={ownSide}
              myTurn={myTurn}
              selection={selection}
              actionPending={actionPending}
              onClearSelection={() => selectSelection(null)}
              onPass={() => {
                if (passAction) void sendAction({ type: "pass" });
              }}
              onEndTurn={() => {
                if (endTurnAction) void sendAction({ type: "end_turn" });
              }}
            />
          ) : null}

          {observation.phase === "finished" ? (
            <ResultOverlay observation={observation} />
          ) : null}
        </div>

        <EventLog
          observation={observation}
          events={events}
          cards={cards}
          viewerSide={viewerSide}
        />
      </main>

      <AnimatePresence>
        {flights.map((flight) => (
          <motion.div
            key={flight.id}
            className={`card-flight rarity-${flight.rarity}`}
            data-testid="card-flight"
            aria-hidden="true"
            style={{
              position: "fixed",
              left: flight.from.left,
              top: flight.from.top,
              width: flight.from.width,
              height: flight.from.height,
              transformOrigin: "top left",
            }}
            initial={{ x: 0, y: 0, scale: 1, opacity: 0.96, rotate: 0 }}
            animate={{
              x:
                flight.to.left -
                flight.from.left +
                (flight.to.width - flight.from.width) / 2,
              y:
                flight.to.top -
                flight.from.top +
                (flight.to.height - flight.from.height) / 2,
              scale: flight.from.width > 0 ? flight.to.width / flight.from.width : 1,
              opacity: 0.12,
              rotate: 2.5,
            }}
            exit={{ opacity: 0 }}
            transition={{ duration: motionAllowed ? 0.46 : 0, ease: [0.2, 0.8, 0.2, 1] }}
            onAnimationComplete={() => completeFlight(flight.id)}
          >
            {flight.artUrl ? <img src={flight.artUrl} alt="" draggable={false} /> : null}
            <span className="card-flight-power">{flight.power}</span>
            <span className="card-flight-name">{flight.name}</span>
          </motion.div>
        ))}
      </AnimatePresence>

      {drag ? (
        <div
          className={`drag-ghost rarity-${drag.card.rarity} ${
            drag.drop ? "is-over-drop" : ""
          }`}
          data-testid="drag-ghost"
          aria-hidden="true"
          style={{ left: drag.x, top: drag.y }}
        >
          {drag.card.artUrl ? (
            <img src={drag.card.artUrl} alt="" draggable={false} />
          ) : null}
          <span className="drag-ghost-power">{drag.card.power}</span>
          <span className="drag-ghost-name">{drag.card.name}</span>
        </div>
      ) : null}

      <footer className="match-foot">
        <span>
          {!ownSide
            ? "Watching in real time. Both hands stay private."
            : passAction
              ? "Pass is available."
              : endTurnAction
                ? "End turn is available."
                : "Your options update with the server."}
        </span>
        <span>
          <Flame size={12} /> {observation.turnActionTaken ? "Action taken" : "Open turn"}
        </span>
      </footer>
    </div>
  );
}
