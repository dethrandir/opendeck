import { useCallback, useEffect, useState, type ReactNode } from "react";
import {
  Check,
  Copy,
  KeyRound,
  Plus,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import {
  API_KEY_SCOPES,
  API_KEY_SCOPE_DESCRIPTIONS,
  type ApiKeyMetadata,
  type ApiKeyScope,
} from "@opendeck/shared";
import { api, ApiError } from "../api.js";
import { useAppStore } from "../store.js";
import { AppHeader } from "./Shell.js";

function errorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  if (err instanceof Error) return err.message;
  return "The request could not be completed.";
}

function formatDate(value: string | null): string {
  if (!value) return "Never";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function ScopePill({ scope }: { scope: string }) {
  const known = API_KEY_SCOPE_DESCRIPTIONS.find((entry) => entry.id === scope);
  return (
    <span className="key-scope-pill" title={known?.description}>
      {known?.label ?? scope}
    </span>
  );
}

export function ApiKeysScreen({ nav }: { nav?: ReactNode }) {
  const notify = useAppStore((state) => state.notify);
  const [keys, setKeys] = useState<ApiKeyMetadata[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState<ApiKeyScope[]>([...API_KEY_SCOPES]);
  const [created, setCreated] = useState<{
    apiKey: ApiKeyMetadata;
    plaintextKey: string;
  } | null>(null);
  const [copied, setCopied] = useState(false);
  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const response = await api.apiKeys();
      setKeys(response.apiKeys);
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

  function toggleScope(scope: ApiKeyScope) {
    setScopes((current) =>
      current.includes(scope)
        ? current.filter((entry) => entry !== scope)
        : [...current, scope],
    );
  }

  async function createKey() {
    const trimmed = name.trim();
    if (!trimmed) {
      notify("error", "Give the key a name so you can recognise it later.");
      return;
    }
    if (scopes.length === 0) {
      notify("error", "Declare at least one scope for this key.");
      return;
    }
    setBusy(true);
    try {
      const response = await api.createApiKey({
        name: trimmed,
        scopes: API_KEY_SCOPES.filter((scope) => scopes.includes(scope)),
      });
      setCreated(response);
      setCopied(false);
      setName("");
      await load();
      notify("info", "API key created. Copy its secret now.");
    } catch (err) {
      notify("error", errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function copySecret() {
    if (!created) return;
    try {
      await navigator.clipboard.writeText(created.plaintextKey);
      setCopied(true);
      notify("info", "Secret copied to the clipboard.");
    } catch {
      notify("error", "Clipboard access was refused. Select the secret text.");
    }
  }

  async function revokeKey(id: string) {
    setBusy(true);
    try {
      await api.revokeApiKey(id);
      setConfirmRevokeId(null);
      await load();
      notify("info", "API key revoked.");
    } catch (err) {
      notify("error", errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const activeCount = keys.filter((key) => key.revokedAt === null).length;

  return (
    <div className="app-shell" data-testid="api-keys-screen">
      <AppHeader nav={nav} />
      <main className="keys-screen">
        <section className="screen-hero">
          <div>
            <p className="eyebrow">Bot &amp; LLM access</p>
            <h1>Keys that open only the doors you name.</h1>
            <p>
              A key is shown once. It carries the scopes you tick here, and it
              can never manage keys or administer the server. Revoke it at any
              time to disconnect its live sockets.
            </p>
          </div>
          <div className="screen-hero-actions">
            <span className="cabinet-count">
              <KeyRound size={15} />
              {activeCount} active · {keys.length} total
            </span>
          </div>
        </section>

        {created ? (
          <section
            className="one-time-key"
            aria-labelledby="one-time-key-heading"
            data-testid="one-time-key"
          >
            <div className="one-time-key-head">
              <span className="one-time-key-icon" aria-hidden="true">
                <ShieldCheck size={20} />
              </span>
              <div>
                <p className="eyebrow">Copy it now</p>
                <h2 id="one-time-key-heading">
                  The secret for {created.apiKey.name}
                </h2>
                <p>
                  This is the only time the full key is shown. It is not stored
                  in the browser, a log or the database; only its prefix and
                  hash remain.
                </p>
              </div>
            </div>
            <div className="one-time-key-actions">
              <code data-testid="one-time-key-secret">
                {created.plaintextKey}
              </code>
              <button
                type="button"
                className="button button-outline"
                onClick={() => void copySecret()}
                data-testid="copy-key-secret"
              >
                {copied ? <Check size={15} /> : <Copy size={15} />}
                {copied ? "Copied" : "Copy secret"}
              </button>
              <button
                type="button"
                className="button button-ink"
                data-testid="dismiss-key-secret"
                onClick={() => setCreated(null)}
              >
                I have saved it
              </button>
            </div>
          </section>
        ) : null}

        <div className="keys-layout">
          <section className="keys-create paper-panel" aria-labelledby="new-key-heading">
            <div className="panel-heading">
              <div>
                <p className="eyebrow">New credential</p>
                <h2 id="new-key-heading">Create a scoped key</h2>
              </div>
            </div>
            <div className="keys-form">
              <label className="field">
                <span>Key name</span>
                <input
                  value={name}
                  maxLength={64}
                  placeholder="llm-agent, training-bot…"
                  data-testid="api-key-name"
                  onChange={(event) => setName(event.target.value)}
                />
              </label>
              <fieldset className="key-scope-fieldset">
                <legend>Declared scopes</legend>
                <div className="key-scope-options">
                  {API_KEY_SCOPE_DESCRIPTIONS.map((scope) => (
                    <label className="key-scope-option" key={scope.id}>
                      <input
                        type="checkbox"
                        checked={scopes.includes(scope.id)}
                        data-testid={`api-key-scope-${scope.id}`}
                        onChange={() => toggleScope(scope.id)}
                      />
                      <span>
                        <strong>{scope.label}</strong>
                        <small>{scope.description}</small>
                      </span>
                    </label>
                  ))}
                </div>
              </fieldset>
              <button
                type="button"
                className="button button-primary"
                disabled={busy || loading}
                data-testid="create-api-key"
                onClick={() => void createKey()}
              >
                <Plus size={15} />
                {busy ? "Creating…" : "Create key"}
              </button>
            </div>
          </section>

          <section className="keys-list" aria-labelledby="key-list-heading">
            <div className="library-heading">
              <div>
                <p className="eyebrow">Your credentials</p>
                <h2 id="key-list-heading">API keys</h2>
              </div>
              <span>{activeCount} usable</span>
            </div>

            {error ? (
              <div className="keys-error" role="alert">
                <strong>The key ring is unavailable.</strong>
                <p>{error}</p>
                <button
                  type="button"
                  className="button button-outline"
                  onClick={() => void load()}
                >
                  Retry
                </button>
              </div>
            ) : loading ? (
              <div className="keys-empty">
                <KeyRound size={24} strokeWidth={1.3} />
                <strong>Reading your key ring…</strong>
              </div>
            ) : keys.length === 0 ? (
              <div className="keys-empty" data-testid="api-keys-empty">
                <KeyRound size={24} strokeWidth={1.3} />
                <strong>No API keys yet.</strong>
                <p>Create one on the left when a bot needs a seat.</p>
              </div>
            ) : (
              <div className="key-list">
                {keys.map((key) => {
                  const revoked = key.revokedAt !== null;
                  return (
                    <article
                      className={`key-row ${revoked ? "is-revoked" : ""}`}
                      key={key.id}
                      data-testid="api-key-row"
                      data-key-id={key.id}
                    >
                      <div className="key-row-main">
                        <span className="key-row-icon" aria-hidden="true">
                          <KeyRound size={15} />
                        </span>
                        <div className="key-row-copy">
                          <div className="key-row-title">
                            <strong>{key.name}</strong>
                            <span
                              className={`key-status ${revoked ? "is-revoked" : "is-active"}`}
                              data-testid="api-key-status"
                            >
                              {revoked ? "Revoked" : "Active"}
                            </span>
                          </div>
                          <code className="key-prefix">{key.keyPrefix}…</code>
                          <div className="key-scopes">
                            {key.scopes.length === 0 ? (
                              <span className="key-scope-pill is-none">
                                No scopes
                              </span>
                            ) : (
                              key.scopes.map((scope) => (
                                <ScopePill key={scope} scope={scope} />
                              ))
                            )}
                          </div>
                          <span className="key-meta">
                            Created {formatDate(key.createdAt)} · Last used{" "}
                            {formatDate(key.lastUsedAt)}
                          </span>
                        </div>
                      </div>
                      <div className="key-row-actions">
                        {revoked ? null : confirmRevokeId === key.id ? (
                          <>
                            <button
                              type="button"
                              className="button button-danger button-small"
                              disabled={busy}
                              data-testid="confirm-revoke-key"
                              onClick={() => void revokeKey(key.id)}
                            >
                              Confirm revoke
                            </button>
                            <button
                              type="button"
                              className="button button-outline button-small"
                              onClick={() => setConfirmRevokeId(null)}
                            >
                              Cancel
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            className="button button-outline button-small"
                            data-testid="revoke-api-key"
                            onClick={() => setConfirmRevokeId(key.id)}
                          >
                            <Trash2 size={13} />
                            Revoke
                          </button>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      </main>
    </div>
  );
}
