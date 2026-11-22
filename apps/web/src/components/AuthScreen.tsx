import { useState } from "react";
import { Crown, KeyRound, MailCheck, ShieldQuestion } from "lucide-react";
import { ApiError } from "../api.js";
import { useAppStore } from "../store.js";

type Mode = "login" | "register";

function CardFan() {
  return (
    <div className="card-fan" aria-hidden="true">
      <span className="fan-card fan-card-left">
        <span className="fan-corner">III</span>
        <span className="fan-glyph">♞</span>
        <span className="fan-rule" />
        <span className="fan-label">HISTORY</span>
      </span>
      <span className="fan-card fan-card-center">
        <span className="fan-corner">A</span>
        <span className="fan-crest">
          <Crown size={38} strokeWidth={1.25} />
        </span>
        <span className="fan-rule" />
        <span className="fan-label">OPEN DECK</span>
      </span>
      <span className="fan-card fan-card-right">
        <span className="fan-corner">VII</span>
        <span className="fan-glyph">☾</span>
        <span className="fan-rule" />
        <span className="fan-label">CHAOS</span>
      </span>
    </div>
  );
}

function PendingPanel() {
  const pendingUser = useAppStore((state) => state.pendingUser);
  const pendingMessage = useAppStore((state) => state.pendingMessage);
  const clearPending = useAppStore((state) => state.clearPending);

  return (
    <div className="auth-panel pending-panel" data-testid="pending-panel">
      <span className="seal" aria-hidden="true">
        <MailCheck size={30} strokeWidth={1.4} />
      </span>
      <p className="eyebrow">Request received</p>
      <h2>Awaiting approval</h2>
      <p className="auth-lede">
        {pendingMessage ??
          "The table keeper has your request. Once approved, you can sign in with the same name and password."}
      </p>
      {pendingUser ? (
        <p className="pending-name">
          Seat held for <strong>{pendingUser.displayName}</strong>
        </p>
      ) : null}
      <button type="button" className="button button-ink" onClick={clearPending}>
        Back to sign in
      </button>
    </div>
  );
}

export function AuthScreen() {
  const login = useAppStore((state) => state.login);
  const register = useAppStore((state) => state.register);
  const pendingUser = useAppStore((state) => state.pendingUser);
  const pendingMessage = useAppStore((state) => state.pendingMessage);
  const [mode, setMode] = useState<Mode>("login");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loginUsername, setLoginUsername] = useState("");
  const [loginPassword, setLoginPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [registerUsername, setRegisterUsername] = useState("");
  const [registerPassword, setRegisterPassword] = useState("");
  const [inviteCode, setInviteCode] = useState("");

  if (pendingUser || pendingMessage) return <PendingPanel />;

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (mode === "login") {
        await login(loginUsername.trim(), loginPassword);
      } else {
        await register({
          displayName: displayName.trim(),
          username: registerUsername.trim(),
          password: registerPassword,
          ...(inviteCode.trim() ? { inviteCode: inviteCode.trim() } : {}),
        });
      }
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : err instanceof Error
            ? err.message
            : "The table did not answer. Try again.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth-screen">
      <section className="auth-hero">
        <div className="brand-lockup">
          <span className="brand-mark" aria-hidden="true">
            <Crown size={22} strokeWidth={1.5} />
          </span>
          <span>
            <strong>OpenDeck</strong>
            <small>Private card table</small>
          </span>
        </div>
        <div className="auth-hero-copy">
          <p className="eyebrow">Three rounds. Two crowns. One table.</p>
          <h1>
            Play the hand
            <br />
            you were dealt.
          </h1>
          <p>
            A Gwent-inspired duel for friends, built from moddable content packs.
            Bring a leader, choose your rows, and hold the line.
          </p>
        </div>
        <CardFan />
        <p className="auth-footnote">
          Private by default · Invite or approval only · Your table, your rules
        </p>
      </section>

      <section className="auth-form-column">
        <div className="auth-panel">
          <div className="auth-tabs" role="tablist" aria-label="Account access">
            <button
              type="button"
              role="tab"
              aria-selected={mode === "login"}
              className={mode === "login" ? "is-active" : ""}
              onClick={() => {
                setMode("login");
                setError(null);
              }}
            >
              Sign in
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === "register"}
              className={mode === "register" ? "is-active" : ""}
              onClick={() => {
                setMode("register");
                setError(null);
              }}
            >
              Request access
            </button>
          </div>

          <div className="auth-form-head">
            <p className="eyebrow">
              {mode === "login" ? "Return to the table" : "Ask for a seat"}
            </p>
            <h2>{mode === "login" ? "Take your seat" : "Join the table"}</h2>
            <p>
              {mode === "login"
                ? "Use the name and password you registered with."
                : "An invite code seats you immediately. Without one, the table keeper approves your request."}
            </p>
          </div>

          <form onSubmit={submit} className="auth-form">
            {mode === "login" ? (
              <>
                <label className="field">
                  <span>Username</span>
                  <input
                    id="auth-username"
                    name="username"
                    autoComplete="username"
                    value={loginUsername}
                    onChange={(event) => setLoginUsername(event.target.value)}
                    required
                  />
                </label>
                <label className="field">
                  <span>Password</span>
                  <input
                    id="auth-password"
                    name="password"
                    type="password"
                    autoComplete="current-password"
                    value={loginPassword}
                    onChange={(event) => setLoginPassword(event.target.value)}
                    required
                  />
                </label>
              </>
            ) : (
              <>
                <label className="field">
                  <span>Display name</span>
                  <input
                    id="register-display-name"
                    name="displayName"
                    autoComplete="nickname"
                    value={displayName}
                    onChange={(event) => setDisplayName(event.target.value)}
                    required
                  />
                </label>
                <label className="field">
                  <span>Username</span>
                  <input
                    id="register-username"
                    name="username"
                    autoComplete="username"
                    value={registerUsername}
                    onChange={(event) => setRegisterUsername(event.target.value)}
                    minLength={3}
                    maxLength={32}
                    pattern="[a-zA-Z0-9_-]+"
                    required
                  />
                </label>
                <label className="field">
                  <span>Password</span>
                  <input
                    id="register-password"
                    name="password"
                    type="password"
                    autoComplete="new-password"
                    minLength={8}
                    value={registerPassword}
                    onChange={(event) => setRegisterPassword(event.target.value)}
                    required
                  />
                </label>
                <label className="field">
                  <span>
                    Invite code <em>optional</em>
                  </span>
                  <span className="field-with-icon">
                    <KeyRound size={15} aria-hidden="true" />
                    <input
                      id="register-invite"
                      name="inviteCode"
                      autoComplete="off"
                      value={inviteCode}
                      onChange={(event) => setInviteCode(event.target.value)}
                      placeholder="odk-invite"
                    />
                  </span>
                </label>
              </>
            )}

            {error ? (
              <p className="form-error" role="alert">
                {error}
              </p>
            ) : null}

            <button
              type="submit"
              className="button button-primary auth-submit"
              data-testid="auth-submit"
              disabled={busy}
            >
              {busy
                ? "Opening the table…"
                : mode === "login"
                  ? "Sign in"
                  : inviteCode.trim()
                    ? "Register and play"
                    : "Request a seat"}
            </button>
          </form>

          <p className="auth-note">
            <ShieldQuestion size={14} aria-hidden="true" />
            Sessions stay in a private, HTTP-only cookie. Nothing is public.
          </p>
        </div>
      </section>
    </div>
  );
}
