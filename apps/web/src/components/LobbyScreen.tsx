import { useEffect, useState, type ReactNode } from "react";
import { ArrowRight, DoorOpen, Eye, Plus, RefreshCw, Users } from "lucide-react";
import { ApiError } from "../api.js";
import { useAppStore } from "../store.js";
import { AppHeader, DeckChoice } from "./Shell.js";

function readError(err: unknown): string {
  return err instanceof ApiError || err instanceof Error
    ? err.message
    : "The table did not answer.";
}

export function LobbyScreen({ nav }: { nav?: ReactNode }) {
  const decks = useAppStore((state) => state.decks);
  const cards = useAppStore((state) => state.cards);
  const selectedDeckId = useAppStore((state) => state.selectedDeckId);
  const selectDeck = useAppStore((state) => state.selectDeck);
  const createRoom = useAppStore((state) => state.createRoom);
  const joinRoom = useAppStore((state) => state.joinRoom);
  const spectateRoom = useAppStore((state) => state.spectateRoom);
  const rooms = useAppStore((state) => state.rooms);
  const refreshRooms = useAppStore((state) => state.refreshRooms);
  const notify = useAppStore((state) => state.notify);
  const [joinCode, setJoinCode] = useState("");
  const [busy, setBusy] = useState<"create" | "join" | "watch" | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    void refreshRooms().catch(() => undefined);
  }, [refreshRooms]);

  async function onCreate() {
    setBusy("create");
    try {
      await createRoom();
    } catch (err) {
      notify("error", readError(err));
    } finally {
      setBusy(null);
    }
  }

  async function onJoin(code: string) {
    setBusy("join");
    try {
      await joinRoom(code);
    } catch (err) {
      notify("error", readError(err));
    } finally {
      setBusy(null);
    }
  }

  async function onWatch(code: string) {
    setBusy("watch");
    try {
      await spectateRoom(code);
    } catch (err) {
      notify("error", readError(err));
    } finally {
      setBusy(null);
    }
  }

  const openRooms = rooms.filter((room) => room.status === "waiting");
  const liveRooms = rooms.filter((room) => room.status !== "waiting");
  const selectedDeck = decks.find((deck) => deck.id === selectedDeckId);

  return (
    <div className="app-shell" data-testid="lobby">
      <AppHeader nav={nav} />
      <main className="lobby">
        <section className="lobby-hero">
          <div>
            <p className="eyebrow">The lobby</p>
            <h1>Pick your seat. Pick your hand.</h1>
            <p>
              Open a private table for two, or slip into an open seat with a
              friend&apos;s room code.
            </p>
          </div>
          <div className="lobby-hero-mark" aria-hidden="true">
            <span className="hero-diamond">◆</span>
            <span>R1 · R2 · R3</span>
          </div>
        </section>

        <div className="lobby-grid">
          <section className="paper-panel open-tables" aria-labelledby="tables-heading">
            <div className="panel-heading">
              <div>
                <p className="eyebrow">Open tables</p>
                <h2 id="tables-heading">Tables waiting for a second</h2>
              </div>
              <button
                type="button"
                className="icon-button"
                aria-label="Refresh tables"
                title="Refresh tables"
                data-testid="refresh-rooms"
                disabled={refreshing}
                onClick={() => {
                  setRefreshing(true);
                  void refreshRooms()
                    .catch((err) => notify("error", readError(err)))
                    .finally(() => setRefreshing(false));
                }}
              >
                <RefreshCw size={16} className={refreshing ? "spin" : ""} />
              </button>
            </div>

            {openRooms.length === 0 ? (
              <div className="empty-panel">
                <DoorOpen size={28} strokeWidth={1.3} aria-hidden="true" />
                <strong>No open tables yet.</strong>
                <p>Open one on the right, then send the code to a friend.</p>
              </div>
            ) : (
              <ul className="room-list">
                {openRooms.map((room) => (
                  <li className="room-row" key={room.code} data-testid="open-room">
                    <span className="room-code-chip">{room.code}</span>
                    <span className="room-host">
                      <strong>{room.p1?.displayName ?? "Open seat"}</strong>
                      <small>
                        {room.mode === "pvp" ? "Player vs player" : "Player vs bot"}
                      </small>
                    </span>
                    <span className="room-seats">
                      <Users size={13} aria-hidden="true" />
                      {room.p2 ? "Full" : "1 / 2"}
                    </span>
                    <button
                      type="button"
                      className="button button-outline button-small"
                      disabled={Boolean(room.p2) || busy !== null}
                      onClick={() => void onJoin(room.code)}
                    >
                      Join
                      <ArrowRight size={14} />
                    </button>
                  </li>
                ))}
              </ul>
            )}

            {liveRooms.length > 0 ? (
              <div className="live-tables" data-testid="live-tables">
                <p className="eyebrow">Live tables</p>
                <ul className="room-list">
                  {liveRooms.map((room) => (
                    <li
                      className="room-row"
                      key={room.code}
                      data-testid="watch-room-row"
                    >
                      <span className="room-code-chip">{room.code}</span>
                      <span className="room-host">
                        <strong>
                          {room.p1?.displayName ?? "Table"} vs{" "}
                          {room.p2?.displayName ?? "Challenger"}
                        </strong>
                        <small>
                          {room.status === "in_match" ? "Match in progress" : "Final result"}
                          {room.spectators.length > 0
                            ? ` · ${room.spectators.length} watching`
                            : ""}
                        </small>
                      </span>
                      <span className="room-seats">
                        <Eye size={13} aria-hidden="true" />
                        Watch
                      </span>
                      <button
                        type="button"
                        className="button button-outline button-small"
                        data-testid="watch-room"
                        data-room-code={room.code}
                        disabled={busy !== null}
                        onClick={() => void onWatch(room.code)}
                      >
                        Watch
                        <ArrowRight size={14} />
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            <div className="join-strip">
              <label className="field field-inline">
                <span>Have a room code?</span>
                <input
                  id="join-code"
                  name="roomCode"
                  autoComplete="off"
                  placeholder="A1B2C3"
                  value={joinCode}
                  onChange={(event) => setJoinCode(event.target.value.toUpperCase())}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && joinCode.trim()) {
                      void onJoin(joinCode);
                    }
                  }}
                />
              </label>
              <button
                type="button"
                className="button button-ink"
                data-testid="join-room"
                disabled={busy !== null || joinCode.trim().length === 0}
                onClick={() => void onJoin(joinCode)}
              >
                {busy === "join" ? "Joining…" : "Join table"}
              </button>
              <button
                type="button"
                className="button button-outline"
                data-testid="watch-room-code"
                disabled={busy !== null || joinCode.trim().length === 0}
                onClick={() => void onWatch(joinCode)}
              >
                <Eye size={14} />
                {busy === "watch" ? "Watching…" : "Watch"}
              </button>
            </div>
          </section>

          <aside className="paper-panel new-table" aria-labelledby="new-table-heading">
            <div className="panel-heading">
              <div>
                <p className="eyebrow">Your hand</p>
                <h2 id="new-table-heading">Choose a deck</h2>
              </div>
              <span className="deck-count">{decks.length} decks</span>
            </div>

            <div className="deck-list">
              {decks.map((deck) => (
                <DeckChoice
                  key={deck.id}
                  deck={deck}
                  leader={cards[deck.leaderCardId]}
                  selected={deck.id === selectedDeckId}
                  onSelect={() => selectDeck(deck.id)}
                />
              ))}
            </div>

            <button
              type="button"
              className="button button-primary open-table-button"
              data-testid="create-room"
              disabled={busy !== null || !selectedDeck}
              onClick={() => void onCreate()}
            >
              <Plus size={16} />
              {busy === "create" ? "Opening table…" : "Open a table"}
            </button>
            <p className="panel-footnote">
              You will get a room code. Share it with one friend; the match
              begins when both of you ready up.
            </p>
          </aside>
        </div>
      </main>
    </div>
  );
}
