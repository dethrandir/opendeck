import type { ReactNode } from "react";
import { Crown, LogOut, X } from "lucide-react";
import type { CardDefinition, DeckDefinition } from "@opendeck/shared";
import { cardPortraitUrl } from "../game.js";
import { useAppStore } from "../store.js";

export function BrandMark({ compact = false }: { compact?: boolean }) {
  return (
    <span className={`brand-lockup ${compact ? "is-compact" : ""}`}>
      <span className="brand-mark" aria-hidden="true">
        <Crown size={compact ? 16 : 20} strokeWidth={1.5} />
      </span>
      <span>
        <strong>OpenDeck</strong>
        {compact ? null : <small>Private card table</small>}
      </span>
    </span>
  );
}

export function ConnectionPill() {
  const status = useAppStore((state) => state.wsStatus);
  const label =
    status === "online"
      ? "Live"
      : status === "connecting"
        ? "Syncing"
        : status === "offline"
          ? "Reconnecting"
          : "Offline";
  return (
    <span
      className={`connection-pill status-${status}`}
      data-testid="connection-pill"
      title={label}
    >
      <span className="connection-dot" aria-hidden="true" />
      {label}
    </span>
  );
}

export function AppHeader({
  children,
  nav,
}: {
  children?: ReactNode;
  nav?: ReactNode;
}) {
  const user = useAppStore((state) => state.user);
  const logout = useAppStore((state) => state.logout);
  return (
    <header className="app-header">
      <BrandMark compact />
      {nav}
      <div className="app-header-actions">
        {children}
        <ConnectionPill />
        <span className="user-chip" title={user?.displayName ?? "Player"}>
          <span className="user-avatar" aria-hidden="true">
            {(user?.displayName ?? "P").slice(0, 1).toUpperCase()}
          </span>
          <span className="user-name">{user?.displayName ?? "Player"}</span>
        </span>
        <button
          type="button"
          className="icon-button"
          aria-label="Sign out"
          title="Sign out"
          onClick={() => void logout()}
        >
          <LogOut size={17} />
        </button>
      </div>
    </header>
  );
}

export function NoticeToast() {
  const notice = useAppStore((state) => state.notice);
  const dismiss = useAppStore((state) => state.dismissNotice);
  if (!notice) return null;
  return (
    <div
      className={`notice-toast notice-${notice.kind}`}
      role={notice.kind === "error" ? "alert" : "status"}
    >
      <span>{notice.message}</span>
      <button
        type="button"
        className="icon-button is-small"
        aria-label="Dismiss message"
        onClick={dismiss}
      >
        <X size={14} />
      </button>
    </div>
  );
}

export function BootScreen({
  label = "Setting the table…",
  connection = false,
}: {
  label?: string;
  connection?: boolean;
}) {
  return (
    <div className="boot-screen">
      <div className="boot-crest" aria-hidden="true">
        <Crown size={30} strokeWidth={1.2} />
      </div>
      <BrandMark />
      <p>{label}</p>
      {connection ? <ConnectionPill /> : null}
      <span className="boot-line" aria-hidden="true" />
    </div>
  );
}

export function EmptySeat({ label }: { label: string }) {
  return (
    <div className="empty-seat">
      <span className="empty-seat-mark" aria-hidden="true">
        ?
      </span>
      <div>
        <strong>{label}</strong>
        <p>Waiting for a challenger</p>
      </div>
    </div>
  );
}

export function DeckChoice({
  deck,
  leader,
  selected,
  onSelect,
  variant = "lobby",
}: {
  deck: DeckDefinition;
  leader?: CardDefinition;
  selected: boolean;
  onSelect: () => void;
  variant?: "lobby" | "room";
}) {
  const portrait =
    leader && leader.type === "leader"
      ? cardPortraitUrl(leader.id, leader.assets)
      : null;
  return (
    <button
      type="button"
      className={[
        "deck-choice",
        variant === "room" ? "is-room-choice" : "",
        selected ? "is-selected" : "",
      ].join(" ")}
      data-testid="deck-choice"
      data-deck-id={deck.id}
      aria-pressed={selected}
      onClick={onSelect}
    >
      <span className="deck-leader-art">
        {portrait ? (
          <img src={portrait} alt="" draggable={false} />
        ) : (
          <span aria-hidden="true">♜</span>
        )}
      </span>
      <span className="deck-choice-copy">
        <span className="deck-choice-name">{deck.name}</span>
        <span className="deck-choice-meta">
          {leader?.name ?? "Leader"} · {deck.cardIds.length} cards
          {deck.isPreset ? "" : " · Custom"}
        </span>
        {variant === "lobby" && deck.description ? (
          <span className="deck-choice-description">{deck.description}</span>
        ) : null}
      </span>
      <span className="deck-choice-check" aria-hidden="true">
        {selected ? "●" : "○"}
      </span>
    </button>
  );
}
