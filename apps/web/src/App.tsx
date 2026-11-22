import { useEffect, useState } from "react";
import { Crown } from "lucide-react";
import { useAppStore } from "./store.js";
import { AuthScreen } from "./components/AuthScreen.js";
import { DecksScreen } from "./components/DecksScreen.js";
import { LobbyScreen } from "./components/LobbyScreen.js";
import { MainNav, type MainView } from "./components/MainNav.js";
import { MatchBoard } from "./components/MatchBoard.js";
import { ProfileScreen } from "./components/ProfileScreen.js";
import { RoomScreen } from "./components/RoomScreen.js";
import { AppHeader, BootScreen, ConnectionPill, NoticeToast } from "./components/Shell.js";

function MatchLoading() {
  const room = useAppStore((state) => state.room);
  const leaveRoom = useAppStore((state) => state.leaveRoom);
  const [stalled, setStalled] = useState(false);

  useEffect(() => {
    const timer = window.setTimeout(() => setStalled(true), 7000);
    return () => window.clearTimeout(timer);
  }, []);

  return (
    <div className="app-shell" data-testid="match-loading">
      <AppHeader>
        <span className="match-room-chip">
          Room <strong data-testid="room-code">{room?.code ?? "—"}</strong>
        </span>
      </AppHeader>
      <main className="match-loading">
        <span className="loading-crest" aria-hidden="true">
          <Crown size={34} strokeWidth={1.2} />
        </span>
        <p className="eyebrow">Recovering the table</p>
        <h1>The cards are being laid out.</h1>
        <p>
          {stalled
            ? "The table is taking longer than expected. Check your connection, or return to the lobby."
            : "Rejoining the room and restoring the current match state."}
        </p>
        <ConnectionPill />
        {stalled ? (
          <button type="button" className="button button-outline" onClick={leaveRoom}>
            Return to lobby
          </button>
        ) : null}
      </main>
    </div>
  );
}

export function App() {
  const authStatus = useAppStore((state) => state.authStatus);
  const restoringRoom = useAppStore((state) => state.restoringRoom);
  const room = useAppStore((state) => state.room);
  const observation = useAppStore((state) => state.observation);
  const boot = useAppStore((state) => state.boot);
  const [view, setView] = useState<MainView>("play");

  useEffect(() => {
    void boot();
  }, [boot]);

  const nav = <MainNav view={view} onChange={setView} />;

  let content: React.ReactNode;
  if (authStatus === "booting") {
    content = <BootScreen />;
  } else if (authStatus === "anon") {
    content = <AuthScreen />;
  } else if (restoringRoom && !room) {
    content = <BootScreen label="Rejoining your table…" connection />;
  } else if (!room) {
    content =
      view === "decks" ? (
        <DecksScreen nav={nav} onPlayDeck={() => setView("play")} />
      ) : view === "profile" ? (
        <ProfileScreen nav={nav} />
      ) : (
        <LobbyScreen nav={nav} />
      );
  } else if (room.status === "waiting") {
    content = <RoomScreen />;
  } else if (!observation) {
    content = <MatchLoading />;
  } else {
    content = <MatchBoard observation={observation} />;
  }

  return (
    <>
      {content}
      <NoticeToast />
    </>
  );
}
