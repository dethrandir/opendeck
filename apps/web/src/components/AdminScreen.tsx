import { useCallback, useEffect, useState, type ReactNode } from "react";
import {
  Check,
  KeyRound,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  UserCheck,
  UserX,
  X,
} from "lucide-react";
import type {
  InviteCode,
  PackReloadResponse,
  PublicUser,
} from "@opendeck/shared";
import { api, ApiError } from "../api.js";
import { useAppStore } from "../store.js";
import { AppHeader } from "./Shell.js";

function errorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  if (err instanceof Error) return err.message;
  return "The request could not be completed.";
}

function formatDate(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function inviteStatus(invite: InviteCode): {
  label: string;
  tone: "active" | "expired" | "exhausted";
} {
  if (invite.expiresAt && invite.expiresAt <= new Date().toISOString()) {
    return { label: "Expired", tone: "expired" };
  }
  if (invite.usedCount >= invite.maxUses) {
    return { label: "Used up", tone: "exhausted" };
  }
  return { label: "Open", tone: "active" };
}

function StatusChip({ status }: { status: PublicUser["status"] }) {
  return (
    <span className={`admin-status admin-status-${status}`} data-testid="user-status">
      {status}
    </span>
  );
}

export function AdminScreen({ nav }: { nav?: ReactNode }) {
  const currentUser = useAppStore((state) => state.user);
  const notify = useAppStore((state) => state.notify);
  const [users, setUsers] = useState<PublicUser[]>([]);
  const [invites, setInvites] = useState<InviteCode[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [maxUses, setMaxUses] = useState("1");
  const [expiresInHours, setExpiresInHours] = useState("");
  const [customCode, setCustomCode] = useState("");
  const [confirmBanId, setConfirmBanId] = useState<string | null>(null);
  const [reloadResult, setReloadResult] = useState<PackReloadResponse | null>(
    null,
  );

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [usersResponse, invitesResponse] = await Promise.all([
        api.adminUsers(),
        api.adminInvites(),
      ]);
      setUsers(usersResponse.users);
      setInvites(invitesResponse.invites);
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function run(action: () => Promise<unknown>, success: string) {
    setBusy(true);
    try {
      await action();
      await load();
      notify("info", success);
    } catch (err) {
      notify("error", errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function createInvite() {
    const uses = Number.parseInt(maxUses, 10);
    if (!Number.isFinite(uses) || uses < 1 || uses > 1000) {
      notify("error", "Invite uses must be between 1 and 1000.");
      return;
    }
    const hours = expiresInHours.trim()
      ? Number.parseInt(expiresInHours, 10)
      : undefined;
    if (
      hours !== undefined &&
      (!Number.isFinite(hours) || hours < 1 || hours > 8760)
    ) {
      notify("error", "Expiry must be between 1 and 8760 hours.");
      return;
    }
    const code = customCode.trim();
    if (code && (code.length < 4 || code.length > 32)) {
      notify("error", "A custom invite code must be 4–32 characters.");
      return;
    }
    setBusy(true);
    try {
      await api.createInvite({
        maxUses: uses,
        ...(hours !== undefined ? { expiresInHours: hours } : {}),
        ...(code ? { code } : {}),
      });
      setCustomCode("");
      setMaxUses("1");
      setExpiresInHours("");
      await load();
      notify("info", "Invite created.");
    } catch (err) {
      notify("error", errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function deleteInvite(id: string) {
    await run(() => api.deleteInvite(id), "Invite deleted.");
  }

  async function approve(id: string) {
    await run(() => api.approveUser(id), "Account approved.");
  }

  async function reject(id: string) {
    await run(() => api.rejectUser(id), "Pending account rejected.");
  }

  async function ban(id: string) {
    await run(() => api.banUser(id), "Account banned and its keys revoked.");
    setConfirmBanId(null);
  }

  async function unban(id: string) {
    await run(() => api.unbanUser(id), "Account restored.");
  }

  async function reloadPacks() {
    setBusy(true);
    try {
      const result = await api.reloadPacks();
      setReloadResult(result);
      notify("info", `Packs reloaded: ${result.cardCount} cards.`);
    } catch (err) {
      notify("error", errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const pending = users.filter((user) => user.status === "pending");
  const knownUsers = users.filter((user) => user.status !== "pending");

  return (
    <div className="app-shell" data-testid="admin-screen">
      <AppHeader nav={nav} />
      <main className="admin-screen">
        <section className="screen-hero">
          <div>
            <p className="eyebrow">The keeper's desk</p>
            <h1>Invites, admissions and the house keys.</h1>
            <p>
              Every action here is checked by the server against your
              administrator role. Bot keys are refused on this page, even when
              their owner is an administrator.
            </p>
          </div>
          <div className="screen-hero-actions">
            <span className="cabinet-count">
              <ShieldCheck size={15} />
              {pending.length} waiting · {users.length} accounts
            </span>
            <button
              type="button"
              className="button button-outline"
              disabled={loading || busy}
              data-testid="refresh-admin"
              onClick={() => void load()}
            >
              <RefreshCw size={15} />
              Refresh
            </button>
          </div>
        </section>

        {error ? (
          <div className="admin-error" role="alert">
            <strong>The desk is unavailable.</strong>
            <p>{error}</p>
            <button
              type="button"
              className="button button-outline"
              onClick={() => void load()}
            >
              Retry
            </button>
          </div>
        ) : null}

        <div className="admin-grid">
          <section className="admin-card paper-panel" aria-labelledby="invite-heading">
            <div className="panel-heading">
              <div>
                <p className="eyebrow">Admission</p>
                <h2 id="invite-heading">Invite codes</h2>
              </div>
              <span className="admin-panel-count">{invites.length}</span>
            </div>
            <div className="invite-form">
              <label className="field">
                <span>Uses</span>
                <input
                  type="number"
                  min={1}
                  max={1000}
                  value={maxUses}
                  data-testid="invite-max-uses"
                  onChange={(event) => setMaxUses(event.target.value)}
                />
              </label>
              <label className="field">
                <span>Expires in hours (optional)</span>
                <input
                  type="number"
                  min={1}
                  max={8760}
                  value={expiresInHours}
                  placeholder="No expiry"
                  data-testid="invite-expires-hours"
                  onChange={(event) => setExpiresInHours(event.target.value)}
                />
              </label>
              <label className="field">
                <span>Custom code (optional)</span>
                <input
                  value={customCode}
                  maxLength={32}
                  placeholder="Generated when empty"
                  data-testid="invite-code"
                  onChange={(event) => setCustomCode(event.target.value)}
                />
              </label>
              <button
                type="button"
                className="button button-primary"
                disabled={busy}
                data-testid="create-invite"
                onClick={() => void createInvite()}
              >
                <Plus size={15} />
                Create invite
              </button>
            </div>

            <div className="invite-list" data-testid="admin-invites">
              {invites.length === 0 ? (
                <p className="admin-empty">No invite codes have been made yet.</p>
              ) : (
                invites.map((invite) => {
                  const status = inviteStatus(invite);
                  return (
                    <article
                      className="invite-row"
                      key={invite.id}
                      data-testid="invite-row"
                      data-invite-id={invite.id}
                    >
                      <div className="invite-row-main">
                        <code data-testid="invite-row-code">{invite.code}</code>
                        <span
                          className={`invite-status is-${status.tone}`}
                          data-testid="invite-status"
                        >
                          {status.label}
                        </span>
                      </div>
                      <span className="invite-meta">
                        {invite.usedCount}/{invite.maxUses} uses ·{" "}
                        {invite.expiresAt
                          ? `expires ${formatDate(invite.expiresAt)}`
                          : "no expiry"}{" "}
                        · created {formatDate(invite.createdAt)}
                      </span>
                      <button
                        type="button"
                        className="icon-button"
                        aria-label={`Delete invite ${invite.code}`}
                        title="Delete invite"
                        disabled={busy}
                        data-testid="delete-invite"
                        onClick={() => void deleteInvite(invite.id)}
                      >
                        <Trash2 size={14} />
                      </button>
                    </article>
                  );
                })
              )}
            </div>
          </section>

          <section className="admin-card paper-panel" aria-labelledby="pending-heading">
            <div className="panel-heading">
              <div>
                <p className="eyebrow">The door</p>
                <h2 id="pending-heading">Waiting for approval</h2>
              </div>
              <span className="admin-panel-count">{pending.length}</span>
            </div>
            {pending.length === 0 ? (
              <p className="admin-empty" data-testid="no-pending-users">
                No access requests are waiting.
              </p>
            ) : (
              <div className="pending-list">
                {pending.map((user) => (
                  <article
                    className="pending-user"
                    key={user.id}
                    data-testid="pending-user-row"
                    data-user-id={user.id}
                  >
                    <span className="pending-avatar" aria-hidden="true">
                      {user.displayName.slice(0, 1).toUpperCase()}
                    </span>
                    <div className="pending-copy">
                      <strong>{user.displayName}</strong>
                      <span>
                        @{user.username} · requested {formatDate(user.createdAt)}
                      </span>
                    </div>
                    <div className="pending-actions">
                      <button
                        type="button"
                        className="button button-primary button-small"
                        disabled={busy}
                        data-testid="approve-user"
                        data-user-id={user.id}
                        onClick={() => void approve(user.id)}
                      >
                        <Check size={13} />
                        Approve
                      </button>
                      <button
                        type="button"
                        className="button button-outline button-small"
                        disabled={busy}
                        data-testid="reject-user"
                        data-user-id={user.id}
                        onClick={() => void reject(user.id)}
                      >
                        <X size={13} />
                        Reject
                      </button>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </section>

          <section className="admin-card paper-panel" aria-labelledby="users-heading">
            <div className="panel-heading">
              <div>
                <p className="eyebrow">The house</p>
                <h2 id="users-heading">Accounts</h2>
              </div>
              <span className="admin-panel-count">{knownUsers.length}</span>
            </div>
            <div className="admin-user-list">
              {knownUsers.map((user) => {
                const isSelf = user.id === currentUser?.id;
                return (
                  <article
                    className="admin-user-row"
                    key={user.id}
                    data-testid="user-row"
                    data-user-id={user.id}
                    data-user-status={user.status}
                  >
                    <div className="admin-user-copy">
                      <strong>
                        {user.displayName}
                        {isSelf ? " (you)" : ""}
                      </strong>
                      <span>
                        @{user.username} · {user.role} · joined{" "}
                        {formatDate(user.createdAt)}
                      </span>
                    </div>
                    <StatusChip status={user.status} />
                    <div className="admin-user-actions">
                      {user.status === "banned" ? (
                        <button
                          type="button"
                          className="button button-outline button-small"
                          disabled={busy || isSelf || user.role === "bot"}
                          data-testid="unban-user"
                          data-user-id={user.id}
                          onClick={() => void unban(user.id)}
                        >
                          <UserCheck size={13} />
                          Unban
                        </button>
                      ) : confirmBanId === user.id ? (
                        <>
                          <button
                            type="button"
                            className="button button-danger button-small"
                            disabled={busy}
                            data-testid="confirm-ban-user"
                            onClick={() => void ban(user.id)}
                          >
                            Confirm ban
                          </button>
                          <button
                            type="button"
                            className="button button-outline button-small"
                            onClick={() => setConfirmBanId(null)}
                          >
                            Cancel
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          className="button button-outline button-small"
                          disabled={busy || isSelf || user.role === "bot"}
                          data-testid="ban-user"
                          data-user-id={user.id}
                          onClick={() => setConfirmBanId(user.id)}
                        >
                          <UserX size={13} />
                          Ban
                        </button>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          </section>

          <section className="admin-card paper-panel" aria-labelledby="packs-heading">
            <div className="panel-heading">
              <div>
                <p className="eyebrow">Content</p>
                <h2 id="packs-heading">Pack reload</h2>
              </div>
            </div>
            <p className="admin-note">
              Reload the process-wide pack registry after changing files on
              disk. Active sandbox sessions keep their captured catalog until
              they reset.
            </p>
            <button
              type="button"
              className="button button-primary"
              disabled={busy}
              data-testid="reload-packs"
              onClick={() => void reloadPacks()}
            >
              <RefreshCw size={15} />
              Reload packs
            </button>
            {reloadResult ? (
              <div className="reload-result" data-testid="pack-reload-result">
                <p>
                  <KeyRound size={14} /> {reloadResult.cardCount} cards ·{" "}
                  {reloadResult.presetDeckCount} preset decks ·{" "}
                  {reloadResult.packs.length} packs
                </p>
                {reloadResult.errors.length > 0 ? (
                  <ul>
                    {reloadResult.errors.map((entry) => (
                      <li key={`${entry.packDir}-${entry.message}`}>
                        <strong>{entry.packDir}</strong>: {entry.message}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <span className="reload-ok">
                    <Check size={13} /> No pack errors
                  </span>
                )}
              </div>
            ) : null}
          </section>
        </div>
      </main>
    </div>
  );
}
