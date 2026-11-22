import { useEffect, useState } from "react";
import { Crown } from "lucide-react";
import { useAppStore } from "./store.js";
import { AdminScreen } from "./components/AdminScreen.js";
import { ApiKeysScreen } from "./components/ApiKeysScreen.js";
import { AuthScreen } from "./components/AuthScreen.js";
import { ConfirmDialog } from "./components/ConfirmDialog.js";
import { DecksScreen } from "./components/DecksScreen.js";
import { LobbyScreen } from "./components/LobbyScreen.js";
import { MainNav, type MainView } from "./components/MainNav.js";
import { MatchBoard } from "./components/MatchBoard.js";
import { ProfileScreen } from "./components/ProfileScreen.js";
import { RoomScreen } from "./components/RoomScreen.js";
import { SandboxScreen } from "./sandbox/SandboxScreen.js";
import { AppHeader, BootScreen, ConnectionPill, NoticeToast } from "./components/Shell.js";
import {
  applyPresentationDocumentState,
  usePresentationSettings,
} from "./effects/presentation.js";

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
  const [deckDirty, setDeckDirty] = useState(false);
  const [pendingView, setPendingView] = useState<MainView | null>(null);
  const presentation = usePresentationSettings();

  useEffect(() => {
    void boot();
  }, [boot]);

  useEffect(() => {
    applyPresentationDocumentState(presentation);
  }, [presentation]);

  useEffect(() => {
    window.scrollTo(0, 0);
  }, [view]);

  useEffect(() => {
    if (authStatus !== "anon") return;
    setView("play");
    setDeckDirty(false);
    setPendingView(null);
  }, [authStatus]);

  function changeView(next: MainView) {
    if (next === view) return;
    if (view === "decks" && deckDirty) {
      setPendingView(next);
      return;
    }
    setDeckDirty(false);
    setView(next);
  }

  const nav = <MainNav view={view} onChange={changeView} />;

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
        <DecksScreen
          nav={nav}
          onPlayDeck={() => {
            setDeckDirty(false);
            setView("play");
          }}
          onEditorDirtyChange={setDeckDirty}
        />
      ) : view === "profile" ? (
        <ProfileScreen nav={nav} />
      ) : view === "sandbox" ? (
        <SandboxScreen nav={nav} />
      ) : view === "api-keys" ? (
        <ApiKeysScreen nav={nav} />
      ) : view === "admin" ? (
        <AdminScreen nav={nav} />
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
      <ConfirmDialog
        open={pendingView !== null}
        title="Discard unsaved changes?"
        body="The deck editor has changes that have not reached the server. Leaving this section will discard them."
        confirmLabel="Discard changes"
        cancelLabel="Keep editing"
        testId="dirty-dialog"
        confirmTestId="discard-changes"
        cancelTestId="keep-editing"
        returnFocusSelector={`[data-testid="nav-${view}"]`}
        onCancel={() => setPendingView(null)}
        onConfirm={() => {
          const next = pendingView;
          setPendingView(null);
          setDeckDirty(false);
          if (next) setView(next);
        }}
      />
    </>
  );
}
