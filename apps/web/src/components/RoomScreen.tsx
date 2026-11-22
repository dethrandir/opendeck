import { useState } from "react";
import { Check, Copy, Crown, Eye, Swords } from "lucide-react";
import type { CardDefinition, RoomParticipant } from "@opendeck/shared";
import { cardPortraitUrl } from "../game.js";
import { useAppStore } from "../store.js";
import { AppHeader, DeckChoice, EmptySeat } from "./Shell.js";

function SeatCard({
  participant,
  side,
  isYou,
  leader,
}: {
  participant: RoomParticipant | null;
  side: "p1" | "p2";
  isYou: boolean;
  leader?: CardDefinition;
}) {
  const portrait =
    leader && leader.type === "leader" && leader.assets
      ? cardPortraitUrl(leader.id, leader.assets)
      : null;
  return (
    <article
      className={[
        "seat-card",
        `seat-${side}`,
        participant ? "is-filled" : "is-empty",
        participant?.ready ? "is-ready" : "",
      ].join(" ")}
      data-testid={`room-seat-${side}`}
    >
      <span className="seat-side">{side.toUpperCase()}</span>
      {participant ? (
        <>
          <div className="seat-identity">
            <span className="seat-avatar" aria-hidden="true">
              {portrait ? <img src={portrait} alt="" draggable={false} /> : "♞"}
            </span>
            <div>
              <h2>{participant.displayName}</h2>
              <p>
                {isYou ? "You" : participant.isBot ? "Built-in bot" : "Challenger"}
                {leader ? ` · ${leader.name}` : ""}
              </p>
            </div>
          </div>
          <span className={`ready-stamp ${participant.ready ? "is-on" : ""}`}>
            {participant.ready ? (
              <>
                <Check size={13} /> Ready
              </>
            ) : (
              "Not ready"
            )}
          </span>
        </>
      ) : (
        <EmptySeat label="Open seat" />
      )}
    </article>
  );
}

export function RoomScreen() {
  const room = useAppStore((state) => state.room);
  const roomRole = useAppStore((state) => state.roomRole);
  const user = useAppStore((state) => state.user);
  const cards = useAppStore((state) => state.cards);
  const decks = useAppStore((state) => state.decks);
  const selectedDeckId = useAppStore((state) => state.selectedDeckId);
  const selectDeck = useAppStore((state) => state.selectDeck);
  const toggleReady = useAppStore((state) => state.toggleReady);
  const leaveRoom = useAppStore((state) => state.leaveRoom);
  const roomBusy = useAppStore((state) => state.roomBusy);
  const [copied, setCopied] = useState(false);

  if (!room) return null;

  const ownSeat =
    room.p1?.userId === user?.id
      ? room.p1
      : room.p2?.userId === user?.id
        ? room.p2
        : null;
  const isSpectator = ownSeat === null || roomRole === "spectator";

  async function copyCode() {
    try {
      await navigator.clipboard.writeText(room!.code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="app-shell" data-testid="room-screen">
      <AppHeader>
        <button
          type="button"
          className="text-button"
          data-testid="room-leave"
          onClick={leaveRoom}
        >
          Leave table
        </button>
      </AppHeader>
      <main className="room-screen">
        <section className="room-banner">
          <div>
            <p className="eyebrow">
              {isSpectator ? "Spectator lobby" : "Private table"}
            </p>
            <h1>
              {isSpectator
                ? "Watch the table. Keep every hand private."
                : "Ready the hand. Hold the line."}
            </h1>
            <p>
              {isSpectator
                ? "You are watching this private table. Both hands stay hidden; the board opens when the match begins."
                : "Both players pick a deck and ready up. The server shuffles, deals, and opens the mulligan."}
            </p>
          </div>
          <div className="room-code-block">
            <span>Room code</span>
            <button
              type="button"
              className="room-code-button"
              onClick={() => void copyCode()}
              aria-label={`Copy room code ${room.code}`}
            >
              <strong data-testid="room-code">{room.code}</strong>
              {copied ? <Check size={17} /> : <Copy size={17} />}
            </button>
            <small>{copied ? "Copied to clipboard" : "Send this to your friend"}</small>
          </div>
        </section>

        <section className="seats-grid" aria-label="Table seats">
          <SeatCard
            participant={room.p1}
            side="p1"
            isYou={room.p1?.userId === user?.id}
            leader={room.p1 ? cards[decks.find((d) => d.id === room.p1?.deckId)?.leaderCardId ?? ""] : undefined}
          />
          <div className="seat-divider" aria-hidden="true">
            <span className="vs-mark">
              <Swords size={20} />
            </span>
            <span>VS</span>
          </div>
          <SeatCard
            participant={room.p2}
            side="p2"
            isYou={room.p2?.userId === user?.id}
            leader={room.p2 ? cards[decks.find((d) => d.id === room.p2?.deckId)?.leaderCardId ?? ""] : undefined}
          />
        </section>

        {isSpectator ? (
          <div className="room-lower is-spectator">
            <section
              className="paper-panel room-ready-panel spectator-room-panel"
              data-testid="room-spectator"
              aria-labelledby="spectator-heading"
            >
              <p className="eyebrow">Spectator view</p>
              <h2 id="spectator-heading">The table is not yours to move.</h2>
              <p>
                You can watch the seats, the room status and the live board once
                the match starts. Neither player&apos;s hand is shown, and no
                ready, deck or card control is offered to a spectator.
              </p>
              <p className="spectator-table-line">
                <Eye size={15} aria-hidden="true" />
                {room.spectators.length === 1
                  ? "You are the only spectator."
                  : `${room.spectators.length} spectators are watching.`}
              </p>
              <button
                type="button"
                className="button button-outline ready-button"
                data-testid="spectator-exit"
                onClick={leaveRoom}
              >
                Leave table
              </button>
              <div className="room-ready-foot">
                <span>
                  Mode: <strong>{room.mode === "pvp" ? "PvP" : "Bot"}</strong>
                </span>
                <span>
                  Status: <strong>{room.status === "waiting" ? "Waiting" : "Live"}</strong>
                </span>
              </div>
            </section>
          </div>
        ) : (
          <div className="room-lower">
            <section className="paper-panel room-decks" aria-labelledby="room-decks-heading">
              <div className="panel-heading">
                <div>
                  <p className="eyebrow">Your loadout</p>
                  <h2 id="room-decks-heading">Choose before the deal</h2>
                </div>
                {ownSeat ? (
                  <span className="ready-stamp is-on">
                    <Crown size={12} />
                    {ownSeat.ready ? "Locked in" : "Choosing"}
                  </span>
                ) : null}
              </div>
              <div className="room-deck-list">
                {decks.map((deck) => (
                  <DeckChoice
                    key={deck.id}
                    deck={deck}
                    leader={cards[deck.leaderCardId]}
                    selected={deck.id === (ownSeat?.deckId ?? selectedDeckId)}
                    variant="room"
                    onSelect={() => selectDeck(deck.id)}
                  />
                ))}
              </div>
            </section>

            <aside className="paper-panel room-ready-panel">
              <p className="eyebrow">Table status</p>
              <h2>
                {room.p1?.ready && room.p2?.ready
                  ? "Opening the match…"
                  : !room.p2
                    ? "Waiting for a challenger"
                    : "Waiting for both to ready"}
              </h2>
              <p>
                {!room.p2
                  ? `Share room code ${room.code}. The second seat stays open until someone joins.`
                  : !room.p1?.ready || !room.p2?.ready
                    ? "Both seats must lock in with a deck. Ready up when your hand is set."
                    : "The server is shuffling and dealing. Watch this space."}
              </p>
              <button
                type="button"
                className={`button ${ownSeat?.ready ? "button-outline" : "button-primary"} ready-button`}
                data-testid="ready"
                disabled={!ownSeat || !room.p2 || roomBusy}
                onClick={toggleReady}
              >
                {ownSeat?.ready ? "Unready" : roomBusy ? "Locking in…" : "Ready up"}
              </button>
              <div className="room-ready-foot">
                <span>
                  Mode: <strong>{room.mode === "pvp" ? "PvP" : "Bot"}</strong>
                </span>
                <span>
                  Seat: <strong>{ownSeat?.side?.toUpperCase() ?? "—"}</strong>
                </span>
              </div>
            </aside>
          </div>
        )}
      </main>
    </div>
  );
}
