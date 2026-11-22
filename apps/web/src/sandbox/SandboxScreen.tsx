import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Boxes,
  Bug,
  CircleAlert,
  FlaskConical,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  Terminal,
} from "lucide-react";
import type {
  BoardRow,
  BotDifficulty,
  CardDefinition,
  LegalAction,
  MatchActionInput,
  MatchObservation,
  PlayerSide,
  SandboxCreateRequest,
  SandboxLogEntry,
  SandboxMode,
  SandboxResetRequest,
  SandboxStateResponse,
  TargetSpec,
} from "@opendeck/shared";
import { ApiError } from "../api.js";
import {
  findSelection,
  handCardFor,
  selectionTargets,
  selectionValidRows,
  targetKey,
  targetToActionTarget,
  type Selection,
} from "../game.js";
import { useAppStore } from "../store.js";
import { AppHeader, BootScreen } from "../components/Shell.js";
import { HandCard } from "../components/Card.js";
import { BoardSide } from "../components/MatchBoard.js";
import { sandboxApi, type SandboxReloadResponse } from "./api.js";
import "./sandbox.css";

const SESSION_STORAGE_KEY_PREFIX = "opendeck.sandbox.session.v2.";
const LEGACY_SESSION_STORAGE_KEY = "opendeck.sandbox.session.v1";
const LOG_POLL_MS = 4_000;

interface StoredSandboxSession {
  matchId: string;
  mode: SandboxMode;
  botStrategy: BotDifficulty;
  p1DeckId: string;
  p2DeckId: string;
}

function storageKey(userId: string): string {
  return `${SESSION_STORAGE_KEY_PREFIX}${userId}`;
}

function readStoredSession(userId: string): StoredSandboxSession | null {
  try {
    const raw = window.localStorage.getItem(storageKey(userId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredSandboxSession>;
    if (
      typeof parsed.matchId !== "string" ||
      (parsed.mode !== "control_both" && parsed.mode !== "vs_bot") ||
      (parsed.botStrategy !== undefined &&
        parsed.botStrategy !== "random" &&
        parsed.botStrategy !== "heuristic" &&
        parsed.botStrategy !== "strategic") ||
      typeof parsed.p1DeckId !== "string" ||
      typeof parsed.p2DeckId !== "string"
    ) {
      return null;
    }
    return {
      matchId: parsed.matchId,
      mode: parsed.mode,
      botStrategy: parsed.botStrategy ?? "heuristic",
      p1DeckId: parsed.p1DeckId,
      p2DeckId: parsed.p2DeckId,
    };
  } catch {
    return null;
  }
}

function writeStoredSession(
  userId: string,
  session: StoredSandboxSession,
): void {
  try {
    window.localStorage.setItem(storageKey(userId), JSON.stringify(session));
  } catch {
    // Storage can fail in private windows; the live session still works.
  }
}

function clearStoredSession(userId: string): void {
  try {
    window.localStorage.removeItem(storageKey(userId));
  } catch {
    // Ignore storage failures.
  }
}

function errorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    return err.code === "REQUEST_FAILED"
      ? err.message
      : `${err.message} (${err.code})`;
  }
  return err instanceof Error ? err.message : "The sandbox server did not answer.";
}

function isMissingSession(err: unknown): boolean {
  return (
    err instanceof ApiError &&
    (err.status === 404 || err.code === "SANDBOX_NOT_FOUND")
  );
}

function isForeignSession(err: unknown): boolean {
  return (
    err instanceof ApiError &&
    (err.status === 403 || err.code === "FORBIDDEN")
  );
}

function logTime(entry: SandboxLogEntry): string {
  const parsed = new Date(entry.timestamp);
  if (Number.isNaN(parsed.getTime())) return entry.timestamp;
  return parsed.toISOString().slice(11, 19);
}

function actionLabel(
  action: LegalAction,
  cards: Record<string, CardDefinition>,
): string {
  const name = (cardId: string): string =>
    cards[cardId]?.name ?? cardId.split(":").pop() ?? "card";
  switch (action.type) {
    case "mulligan":
      return `Mulligan ${action.cardName || name(action.cardInstanceId)}`;
    case "finish_mulligan":
      return "Keep opening hand";
    case "play_card":
      return `Play ${action.cardName}${action.validRows.length > 0 ? ` (${action.validRows.join("/")})` : ""}`;
    case "use_order":
      return `Order: ${action.cardName}`;
    case "use_leader":
      return `Leader: ${action.cardName}`;
    case "pass":
      return "Pass";
    case "end_turn":
      return "End turn";
  }
}

function pickControlSide(
  state: SandboxStateResponse,
  current: PlayerSide,
): PlayerSide {
  if (state.mode === "vs_bot") return "p1";
  const p1 = state.observations.p1;
  const p2 = state.observations.p2;
  if (p1.phase === "mulligan" || p2.phase === "mulligan") {
    if (!p1.p1.mulliganFinished) return "p1";
    if (!p2.p2.mulliganFinished) return "p2";
  }
  if (p1.phase === "playing" && p1.activeSide) {
    return p1.activeSide;
  }
  return current;
}

function observationFor(
  session: SandboxStateResponse,
  side: PlayerSide,
): MatchObservation {
  return session.observations[side];
}

function shortMatchId(matchId: string): string {
  const raw = matchId.replace(/^sandbox_/, "");
  return raw.slice(0, 8);
}

export function SandboxScreen({ nav }: { nav?: ReactNode }) {
  const cards = useAppStore((state) => state.cards);
  const decks = useAppStore((state) => state.decks);
  const user = useAppStore((state) => state.user);
  const loadCatalog = useAppStore((state) => state.loadCatalog);
  const userId = user?.id ?? null;

  const [mode, setMode] = useState<SandboxMode>("control_both");
  const [botStrategy, setBotStrategy] = useState<BotDifficulty>("heuristic");
  const [p1DeckId, setP1DeckId] = useState("");
  const [p2DeckId, setP2DeckId] = useState("");
  const [seed, setSeed] = useState("");
  const [skipMulligan, setSkipMulligan] = useState(true);

  const [session, setSession] = useState<SandboxStateResponse | null>(null);
  const [controlSide, setControlSide] = useState<PlayerSide>("p1");
  const [selection, setSelection] = useState<Selection | null>(null);
  const [recovering, setRecovering] = useState(() =>
    userId ? Boolean(readStoredSession(userId)) : false,
  );
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [expired, setExpired] = useState(false);

  const [spawnCardId, setSpawnCardId] = useState("");
  const [spawnCatalogIds, setSpawnCatalogIds] = useState<string[]>([]);
  const [spawnSide, setSpawnSide] = useState<PlayerSide>("p1");
  const [spawnZone, setSpawnZone] = useState<"board" | "hand">("board");
  const [spawnRow, setSpawnRow] = useState<"auto" | BoardRow>("auto");

  const [logFilter, setLogFilter] = useState<"all" | "log" | "error">("all");
  const [logsRefreshing, setLogsRefreshing] = useState(false);

  const [reloadBusy, setReloadBusy] = useState(false);
  const [reloadResult, setReloadResult] = useState<SandboxReloadResponse | null>(
    null,
  );
  const [reloadError, setReloadError] = useState<string | null>(null);

  const busyRef = useRef(false);
  const stateVersionRef = useRef(0);
  const controlRef = useRef<PlayerSide>("p1");
  const logBoxRef = useRef<HTMLDivElement | null>(null);
  const isAdmin = user?.role === "admin";

  busyRef.current = busy !== null;
  controlRef.current = controlSide;

  const loadedSpawnCatalogIds = useMemo(
    () =>
      Object.values(cards)
        .filter((card) => card.type !== "leader")
        .map((card) => card.id),
    [cards],
  );
  const spawnableCards = useMemo(() => {
    const allowed = new Set(spawnCatalogIds);
    return Object.values(cards)
      .filter((card) => card.type !== "leader" && allowed.has(card.id))
      .sort((a, b) =>
        a.name.localeCompare(b.name, undefined, { sensitivity: "base" }),
      );
  }, [cards, spawnCatalogIds]);
  const loadedCatalogSet = useMemo(
    () => new Set(loadedSpawnCatalogIds),
    [loadedSpawnCatalogIds],
  );
  const spawnCatalogSet = useMemo(
    () => new Set(spawnCatalogIds),
    [spawnCatalogIds],
  );
  const spawnCatalogChanged = Boolean(
    session &&
      spawnCatalogIds.length > 0 &&
      (loadedSpawnCatalogIds.some((cardId) => !spawnCatalogSet.has(cardId)) ||
        spawnCatalogIds.some((cardId) => !loadedCatalogSet.has(cardId))),
  );
  const selectedSpawnCard = spawnCardId ? cards[spawnCardId] : undefined;
  const spawnBlocked =
    spawnZone === "board" && selectedSpawnCard?.type === "special";

  useEffect(() => {
    if (decks.length === 0) return;
    setP1DeckId((current) =>
      current && decks.some((deck) => deck.id === current)
        ? current
        : (decks[0]?.id ?? ""),
    );
    setP2DeckId((current) =>
      current && decks.some((deck) => deck.id === current)
        ? current
        : (decks[1]?.id ?? decks[0]?.id ?? ""),
    );
  }, [decks]);

  useEffect(() => {
    if (spawnableCards.length === 0) {
      setSpawnCardId("");
      return;
    }
    setSpawnCardId((current) =>
      current && spawnableCards.some((card) => card.id === current)
        ? current
        : (spawnableCards[0]?.id ?? ""),
    );
  }, [spawnableCards]);

  useEffect(() => {
    if (
      session &&
      spawnCatalogIds.length === 0 &&
      loadedSpawnCatalogIds.length > 0
    ) {
      setSpawnCatalogIds(loadedSpawnCatalogIds);
    }
  }, [session, spawnCatalogIds.length, loadedSpawnCatalogIds]);

  useEffect(() => {
    if (!userId) {
      setRecovering(false);
      return;
    }
    window.localStorage.removeItem(LEGACY_SESSION_STORAGE_KEY);
    const stored = readStoredSession(userId);
    if (!stored) {
      setRecovering(false);
      return;
    }
    setRecovering(true);
    let cancelled = false;
    void sandboxApi
      .state(stored.matchId)
      .then((next) => {
        if (cancelled) return;
        stateVersionRef.current += 1;
        setSession(next);
        setMode(next.mode);
        setBotStrategy(next.botStrategy);
        setP1DeckId(stored.p1DeckId);
        setP2DeckId(stored.p2DeckId);
        if (stored.mode === "vs_bot") setControlSide("p1");
        else setControlSide(pickControlSide(next, "p1"));
        setExpired(false);
      })
      .catch((err) => {
        if (cancelled) return;
        if (isMissingSession(err) || isForeignSession(err)) {
          clearStoredSession(userId);
          setExpired(true);
          setError(
            isForeignSession(err)
              ? "That sandbox belongs to another account. Start a new one below."
              : "The server no longer has that sandbox session. Start a new one below.",
          );
        } else {
          setError(errorMessage(err));
        }
      })
      .finally(() => {
        if (!cancelled) setRecovering(false);
      });
    return () => {
      cancelled = true;
    };
  }, [userId]);

  const matchId = session?.matchId ?? null;
  const phase = session?.observations.p1.phase ?? null;

  useEffect(() => {
    if (!matchId || phase === "finished") return;
    const timer = window.setInterval(() => {
      if (busyRef.current || document.visibilityState === "hidden") return;
      const version = stateVersionRef.current;
      void sandboxApi
        .state(matchId)
        .then((next) => {
          if (stateVersionRef.current !== version) return;
          setSession(next);
          const side = controlRef.current;
          setSelection((current) =>
            findSelection(next.observations[side], current),
          );
        })
        .catch((err) => {
          if (stateVersionRef.current !== version) return;
          if (isMissingSession(err) || isForeignSession(err)) {
            stateVersionRef.current += 1;
            setSession(null);
            setExpired(true);
            if (userId) clearStoredSession(userId);
            setError(
              isForeignSession(err)
                ? "That sandbox belongs to another account. Start a new one below."
                : "The server disposed this sandbox session. Start a new one below.",
            );
          }
        });
    }, LOG_POLL_MS);
    return () => window.clearInterval(timer);
  }, [matchId, phase]);

  const observation = session ? observationFor(session, controlSide) : null;
  const validatedSelection = observation
    ? findSelection(observation, selection)
    : null;
  const myTurn = Boolean(
    observation &&
      observation.phase === "playing" &&
      observation.activeSide === controlSide &&
      !observation[controlSide].passed,
  );
  const actionDisabled = !myTurn || busy !== null;

  const logs = session?.logs ?? [];
  const visibleLogs = logs.filter(
    (entry) => logFilter === "all" || entry.level === logFilter,
  );
  const errorCount = logs.filter((entry) => entry.level === "error").length;

  useEffect(() => {
    const box = logBoxRef.current;
    if (box) box.scrollTop = box.scrollHeight;
  }, [visibleLogs.length, logFilter]);

  function applyState(
    next: SandboxStateResponse,
    options: {
      followSide?: PlayerSide;
      keepSelection?: boolean;
      refreshSpawnCatalog?: boolean;
    } = {},
  ): PlayerSide {
    const nextSide =
      options.followSide ??
      (next.mode === "vs_bot" ? "p1" : pickControlSide(next, controlSide));
    stateVersionRef.current += 1;
    setSession(next);
    setControlSide(nextSide);
    setMode(next.mode);
    setBotStrategy(next.botStrategy);
    setExpired(false);
    setSelection((current) =>
      options.keepSelection
        ? findSelection(next.observations[nextSide], current)
        : null,
    );
    if (options.refreshSpawnCatalog) {
      setSpawnCatalogIds(loadedSpawnCatalogIds);
    }
    if (userId) {
      writeStoredSession(userId, {
        matchId: next.matchId,
        mode: next.mode,
        botStrategy: next.botStrategy,
        p1DeckId,
        p2DeckId,
      });
    }
    return nextSide;
  }

  function fail(err: unknown): void {
    if (isMissingSession(err) || isForeignSession(err)) {
      stateVersionRef.current += 1;
      setSession(null);
      setExpired(true);
      if (userId) clearStoredSession(userId);
      setError(
        isForeignSession(err)
          ? "That sandbox belongs to another account. Start a new one below."
          : "The server disposed this sandbox session. Start a new one below.",
      );
      return;
    }
    setError(errorMessage(err));
  }

  async function run(
    label: string,
    operation: () => Promise<SandboxStateResponse>,
    options: {
      followSide?: PlayerSide;
      keepSelection?: boolean;
      refreshSpawnCatalog?: boolean;
    } = {},
  ): Promise<SandboxStateResponse | null> {
    setBusy(label);
    setError(null);
    try {
      const next = await operation();
      applyState(next, options);
      return next;
    } catch (err) {
      fail(err);
      return null;
    } finally {
      setBusy(null);
    }
  }

  async function startSandbox(): Promise<void> {
    if (!p1DeckId || !p2DeckId) {
      setError("Choose a deck for each side before opening the sandbox.");
      return;
    }
    const input: SandboxCreateRequest = {
      mode,
      p1DeckId,
      p2DeckId,
      skipMulligan,
      botStrategy,
      ...(seed.trim() ? { seed: seed.trim() } : {}),
    };
    const next = await run("create", () => sandboxApi.create(input), {
      followSide: "p1",
      refreshSpawnCatalog: true,
    });
    if (next && userId) {
      writeStoredSession(userId, {
        matchId: next.matchId,
        mode: next.mode,
        botStrategy: next.botStrategy,
        p1DeckId,
        p2DeckId,
      });
    }
  }

  async function resetSandbox(): Promise<void> {
    if (!session) return;
    const input: SandboxResetRequest = {
      p1DeckId,
      p2DeckId,
      skipMulligan,
      botStrategy,
      ...(seed.trim() ? { seed: seed.trim() } : {}),
    };
    await run("reset", () => sandboxApi.reset(session.matchId, input), {
      refreshSpawnCatalog: true,
    });
  }

  async function leaveSandbox(): Promise<void> {
    const closingId = session?.matchId;
    let disposeError: string | null = null;
    if (closingId) {
      setBusy("dispose");
      try {
        await sandboxApi.dispose(closingId);
      } catch (err) {
        if (!isMissingSession(err) && !isForeignSession(err)) {
          disposeError = errorMessage(err);
        }
      } finally {
        setBusy(null);
      }
    }
    if (userId) clearStoredSession(userId);
    stateVersionRef.current += 1;
    setSession(null);
    setSelection(null);
    setExpired(false);
    setError(
      disposeError
        ? `The old sandbox could not be closed and will expire automatically: ${disposeError}`
        : null,
    );
  }

  async function submitAction(action: MatchActionInput): Promise<void> {
    if (!session) return;
    await run("action", () =>
      sandboxApi.action(session.matchId, { side: controlSide, action }),
    );
  }

  function legalCardAction(
    cardInstanceId: string,
  ): Extract<LegalAction, { type: "play_card" }> | undefined {
    return observation?.legalActions.find(
      (action): action is Extract<LegalAction, { type: "play_card" }> =>
        action.type === "play_card" &&
        action.cardInstanceId === cardInstanceId,
    );
  }

  function selectHandCard(cardInstanceId: string): void {
    const action = legalCardAction(cardInstanceId);
    if (!action) return;
    if (
      validatedSelection?.kind === "play" &&
      validatedSelection.action.cardInstanceId === cardInstanceId
    ) {
      setSelection(null);
      return;
    }
    const row = action.validRows.length === 1 ? action.validRows[0] : undefined;
    if (!action.requiresTarget) {
      if (action.cardType === "special" || row) {
        void submitPlay(action, row);
        return;
      }
      setSelection({ kind: "play", action });
      return;
    }
    setSelection({ kind: "play", action, row });
  }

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
    void submitAction(input);
  }

  function chooseRow(row: BoardRow): void {
    if (validatedSelection?.kind !== "play") return;
    if (!validatedSelection.action.validRows.includes(row)) return;
    if (!validatedSelection.action.requiresTarget) {
      submitPlay(validatedSelection.action, row);
      return;
    }
    if (validatedSelection.target) {
      submitPlay(validatedSelection.action, row, validatedSelection.target);
      return;
    }
    setSelection({ ...validatedSelection, row });
  }

  function chooseTarget(target: TargetSpec): void {
    if (!validatedSelection) return;
    if (validatedSelection.kind === "play") {
      const action = validatedSelection.action;
      const needsRow =
        action.cardType !== "special" && action.validRows.length > 0;
      const row =
        validatedSelection.row ??
        (action.validRows.length === 1 ? action.validRows[0] : undefined);
      if (!needsRow || row) {
        submitPlay(action, row, target);
        return;
      }
      setSelection({ ...validatedSelection, target });
      return;
    }
    if (validatedSelection.kind === "order") {
      void submitAction({
        type: "use_order",
        sourceInstanceId: validatedSelection.action.sourceInstanceId,
        target: targetToActionTarget(target),
      });
      return;
    }
    void submitAction({
      type: "use_leader",
      target: targetToActionTarget(target),
    });
  }

  function chooseOrder(sourceInstanceId: string): void {
    const action = observation?.legalActions.find(
      (candidate): candidate is Extract<LegalAction, { type: "use_order" }> =>
        candidate.type === "use_order" &&
        candidate.sourceInstanceId === sourceInstanceId,
    );
    if (!action) return;
    if (action.requiresTarget) {
      setSelection({ kind: "order", action });
      return;
    }
    void submitAction({ type: "use_order", sourceInstanceId });
  }

  function chooseLeader(): void {
    const action = observation?.legalActions.find(
      (candidate): candidate is Extract<LegalAction, { type: "use_leader" }> =>
        candidate.type === "use_leader",
    );
    if (!action) return;
    if (action.requiresTarget) {
      setSelection({ kind: "leader", action });
      return;
    }
    void submitAction({ type: "use_leader" });
  }

  function runLegalAction(action: LegalAction): void {
    switch (action.type) {
      case "mulligan":
        void submitAction({
          type: "mulligan",
          cardInstanceId: action.cardInstanceId,
        });
        return;
      case "finish_mulligan":
        void submitAction({ type: "finish_mulligan" });
        return;
      case "play_card":
        selectHandCard(action.cardInstanceId);
        return;
      case "use_order":
        chooseOrder(action.sourceInstanceId);
        return;
      case "use_leader":
        chooseLeader();
        return;
      case "pass":
        void submitAction({ type: "pass" });
        return;
      case "end_turn":
        void submitAction({ type: "end_turn" });
        return;
    }
  }

  async function spawnCard(): Promise<void> {
    if (!session || !spawnCardId) return;
    const input = {
      side: spawnSide,
      cardId: spawnCardId,
      zone: spawnZone,
      ...(spawnZone === "board" && spawnRow !== "auto" ? { row: spawnRow } : {}),
    };
    await run("spawn", () => sandboxApi.spawn(session.matchId, input), {
      followSide: session.mode === "vs_bot" ? "p1" : spawnSide,
    });
  }

  async function refreshLogs(): Promise<void> {
    if (!session) return;
    setLogsRefreshing(true);
    setError(null);
    try {
      const response = await sandboxApi.logs(session.matchId);
      setSession((current) =>
        current ? { ...current, logs: response.logs } : current,
      );
    } catch (err) {
      fail(err);
    } finally {
      setLogsRefreshing(false);
    }
  }

  async function reloadPacks(): Promise<void> {
    setReloadBusy(true);
    setReloadResult(null);
    setReloadError(null);
    try {
      const result = await sandboxApi.reloadPacks();
      setReloadResult(result);
      try {
        await loadCatalog();
      } catch {
        setReloadError(
          "Packs reloaded, but the card catalog could not be refreshed in this tab.",
        );
      }
    } catch (err) {
      setReloadError(errorMessage(err));
    } finally {
      setReloadBusy(false);
    }
  }

  if (recovering) {
    return (
      <div className="app-shell" data-testid="sandbox-recovering">
        <AppHeader nav={nav} />
        <BootScreen label="Reopening your sandbox…" />
      </div>
    );
  }

  return (
    <div
      className="app-shell sandbox-shell"
      data-testid="sandbox"
      data-busy={busy ?? "false"}
    >
      <AppHeader nav={nav}>
        <span className="match-room-chip">
          Sandbox{" "}
          <strong data-testid="sandbox-match-code">
            {session ? shortMatchId(session.matchId) : "new"}
          </strong>
        </span>
      </AppHeader>

      <main className="sandbox-main">
        {!session ? (
          <SandboxSetup
            mode={mode}
            setMode={setMode}
            botStrategy={botStrategy}
            setBotStrategy={setBotStrategy}
            decks={decks}
            cards={cards}
            p1DeckId={p1DeckId}
            setP1DeckId={setP1DeckId}
            p2DeckId={p2DeckId}
            setP2DeckId={setP2DeckId}
            seed={seed}
            setSeed={setSeed}
            skipMulligan={skipMulligan}
            setSkipMulligan={setSkipMulligan}
            busy={busy}
            error={error}
            expired={expired}
            onStart={() => void startSandbox()}
            reload={{ isAdmin, busy: reloadBusy, result: reloadResult, error: reloadError, onReload: () => void reloadPacks() }}
          />
        ) : observation ? (
          <>
            <header className="sandbox-toolbar">
              <div>
                <p className="eyebrow">Solo sandbox · no stakes</p>
                <h1>Break the table.</h1>
                <p className="sandbox-toolbar-copy">
                  {mode === "vs_bot"
                    ? `You hold P1. The ${session?.botStrategy ?? botStrategy} bot answers for P2.`
                    : "You hold both hands. Switch seats whenever you want."}
                </p>
              </div>
              <div className="sandbox-toolbar-meta">
                <span
                  className={`phase-chip phase-${observation.phase}`}
                  data-testid="sandbox-phase"
                >
                  {observation.phase === "mulligan"
                    ? "Mulligan"
                    : observation.phase === "finished"
                      ? "Final"
                      : `Round ${observation.round}`}
                </span>
                <span className="sandbox-turn-chip" data-testid="sandbox-turn">
                  {observation.phase === "finished"
                    ? "Match complete"
                    : observation.phase === "mulligan"
                      ? "Opening hands"
                      : `${observation.activeSide === "p1" ? "P1" : "P2"} to act`}
                </span>
                <button
                  type="button"
                  className="button button-outline button-small"
                  data-testid="sandbox-reset"
                  disabled={busy !== null}
                  onClick={() => void resetSandbox()}
                >
                  <RotateCcw size={14} />
                  {busy === "reset" ? "Resetting…" : "Reset match"}
                </button>
                <button
                  type="button"
                  className="button button-outline button-small"
                  data-testid="sandbox-new"
                  disabled={busy !== null}
                  onClick={() => void leaveSandbox()}
                >
                  {busy === "dispose" ? "Closing…" : "New sandbox"}
                </button>
              </div>
            </header>

            {error ? (
              <div className="sandbox-error-banner" role="alert" data-testid="sandbox-error">
                <CircleAlert size={16} />
                <span>{error}</span>
                <button
                  type="button"
                  className="text-button"
                  data-testid="sandbox-error-retry"
                  disabled={busy !== null}
                  onClick={() => {
                    setError(null);
                    if (session) {
                      void run("refresh", () => sandboxApi.state(session.matchId));
                    }
                  }}
                >
                  Retry
                </button>
              </div>
            ) : null}

            <div className="sandbox-grid">
              <aside className="sandbox-panel" aria-label="Sandbox controls">
                <div className="sandbox-panel-head">
                  <div>
                    <p className="eyebrow">Seat control</p>
                    <h2>Whose hand?</h2>
                  </div>
                  <span className="sandbox-mode-chip">
                    {mode === "vs_bot"
                      ? `vs ${session?.botStrategy ?? botStrategy} bot`
                      : "both sides"}
                  </span>
                </div>

                <div className="sandbox-seat-switch" role="group" aria-label="Control side">
                  <button
                    type="button"
                    className={`sandbox-seat ${controlSide === "p1" ? "is-active" : ""}`}
                    data-testid="sandbox-control-p1"
                    aria-pressed={controlSide === "p1"}
                    onClick={() => {
                      setControlSide("p1");
                      setSelection(null);
                    }}
                  >
                    <span>P1</span>
                    <strong>{observation.p1.displayName}</strong>
                  </button>
                  <button
                    type="button"
                    className={`sandbox-seat ${controlSide === "p2" ? "is-active" : ""}`}
                    data-testid="sandbox-control-p2"
                    aria-pressed={controlSide === "p2"}
                    disabled={mode === "vs_bot"}
                    title={
                      mode === "vs_bot"
                        ? "The built-in bot controls P2 in this mode."
                        : undefined
                    }
                    onClick={() => {
                      setControlSide("p2");
                      setSelection(null);
                    }}
                  >
                    <span>P2</span>
                    <strong>
                      {mode === "vs_bot" ? "Built-in bot" : observation.p2.displayName}
                    </strong>
                  </button>
                </div>

                <div className="sandbox-control-hint">
                  {myTurn
                    ? "This seat may act now."
                    : observation.phase === "mulligan"
                      ? "Swap opening cards, then keep the hand."
                      : observation.phase === "finished"
                        ? "The match is over. Reset to run it again."
                        : "Waiting for the active seat."}
                </div>

                <section className="sandbox-section" aria-labelledby="sandbox-actions-heading">
                  <div className="sandbox-section-head">
                    <h3 id="sandbox-actions-heading">
                      <Sparkles size={14} /> Legal actions
                    </h3>
                    <span>{observation.legalActions.length}</span>
                  </div>
                  {observation.legalActions.length === 0 ? (
                    <p className="sandbox-muted">
                      No legal action is exposed for this seat right now.
                    </p>
                  ) : (
                    <div className="sandbox-legal-actions" data-testid="sandbox-legal-actions">
                      {observation.legalActions.map((action, index) => (
                        <button
                          key={`${action.type}-${index}`}
                          type="button"
                          className="sandbox-action-chip"
                          data-testid={`sandbox-action-${action.type}`}
                          data-action-type={action.type}
                          disabled={busy !== null}
                          onClick={() => runLegalAction(action)}
                        >
                          {actionLabel(action, cards)}
                        </button>
                      ))}
                    </div>
                  )}
                </section>

                <section className="sandbox-section" aria-labelledby="sandbox-spawn-heading">
                  <div className="sandbox-section-head">
                    <h3 id="sandbox-spawn-heading">
                      <Boxes size={14} /> Spawn a card
                    </h3>
                    <span>{spawnableCards.length} spawnable</span>
                  </div>
                  {spawnCatalogChanged ? (
                    <p className="sandbox-muted" data-testid="sandbox-spawn-stale">
                      Pack content changed. Reset the match to spawn the newly
                      loaded cards.
                    </p>
                  ) : null}
                  <div className="sandbox-spawn-grid">
                    <label className="field">
                      <span>Card</span>
                      <select
                        data-testid="sandbox-spawn-card"
                        value={spawnCardId}
                        onChange={(event) => setSpawnCardId(event.target.value)}
                      >
                        {spawnableCards.map((card) => (
                          <option key={card.id} value={card.id}>
                            {card.name} · {card.type} · {card.rarity}
                          </option>
                        ))}
                      </select>
                    </label>
                    <div className="sandbox-inline-fields">
                      <label className="field">
                        <span>Side</span>
                        <select
                          data-testid="sandbox-spawn-side"
                          value={spawnSide}
                          onChange={(event) =>
                            setSpawnSide(event.target.value as PlayerSide)
                          }
                        >
                          <option value="p1">P1</option>
                          <option value="p2">P2</option>
                        </select>
                      </label>
                      <label className="field">
                        <span>Zone</span>
                        <select
                          data-testid="sandbox-spawn-zone"
                          value={spawnZone}
                          onChange={(event) =>
                            setSpawnZone(event.target.value as "board" | "hand")
                          }
                        >
                          <option value="board">Board</option>
                          <option value="hand">Hand</option>
                        </select>
                      </label>
                    </div>
                    <label className="field">
                      <span>Row</span>
                      <select
                        data-testid="sandbox-spawn-row"
                        value={spawnRow}
                        disabled={spawnZone === "hand"}
                        onChange={(event) =>
                          setSpawnRow(event.target.value as "auto" | BoardRow)
                        }
                      >
                        <option value="auto">Auto from card</option>
                        <option value="melee">Melee</option>
                        <option value="ranged">Ranged</option>
                      </select>
                    </label>
                    {spawnBlocked ? (
                      <p className="sandbox-muted" data-testid="sandbox-spawn-blocked">
                        Special cards can only be spawned into a hand.
                      </p>
                    ) : null}
                    <button
                      type="button"
                      className="button button-primary sandbox-spawn-submit"
                      data-testid="sandbox-spawn-submit"
                      disabled={busy !== null || !spawnCardId || spawnBlocked}
                      onClick={() => void spawnCard()}
                    >
                      <Play size={14} />
                      {busy === "spawn" ? "Spawning…" : "Spawn card"}
                    </button>
                  </div>
                </section>

                <section className="sandbox-section" aria-labelledby="sandbox-reload-heading">
                  <div className="sandbox-section-head">
                    <h3 id="sandbox-reload-heading">
                      <RefreshCw size={14} /> Pack hot reload
                    </h3>
                    <span>{isAdmin ? "admin" : "admin only"}</span>
                  </div>
                  {isAdmin ? (
                    <>
                      <p className="sandbox-muted">
                        Re-read <code>/packs</code> and the Lua scripts. Existing
                        sessions keep their compiled sandbox until you reset.
                      </p>
                      <button
                        type="button"
                        className="button button-outline button-small"
                        data-testid="sandbox-reload-packs"
                        disabled={reloadBusy || busy !== null}
                        onClick={() => void reloadPacks()}
                      >
                        <RefreshCw
                          size={14}
                          className={reloadBusy ? "spin" : undefined}
                        />
                        {reloadBusy ? "Reloading packs…" : "Reload packs"}
                      </button>
                      {reloadError ? (
                        <p className="sandbox-inline-error" role="alert" data-testid="sandbox-reload-error">
                          <CircleAlert size={13} /> {reloadError}
                        </p>
                      ) : null}
                      {reloadResult ? (
                        <div className="sandbox-reload-result" data-testid="sandbox-reload-result">
                          <strong>
                            {reloadResult.cardCount} cards ·{" "}
                            {reloadResult.presetDeckCount} presets
                          </strong>
                          {reloadResult.errors.length > 0 ? (
                            <ul>
                              {reloadResult.errors.map((entry) => (
                                <li key={`${entry.packDir}-${entry.message}`}>
                                  <Bug size={12} /> {entry.packDir}: {entry.message}
                                </li>
                              ))}
                            </ul>
                          ) : (
                            <span>All packs loaded without errors.</span>
                          )}
                        </div>
                      ) : null}
                    </>
                  ) : (
                    <p className="sandbox-locked" data-testid="sandbox-reload-locked">
                      <ShieldAlert size={14} />
                      Hot reload swaps content for every live table, so it stays
                      administrator-only. Ask an administrator to reload packs.
                    </p>
                  )}
                </section>
              </aside>

              <section className="sandbox-arena" aria-label="Sandbox table">
                <div className="sandbox-arena-head">
                  <div className="sandbox-seat-summary">
                    <span className="seat-dot p1" aria-hidden="true" />
                    <strong>P1</strong> {observation.p1.totalPower} power ·{" "}
                    {observation.p1.crowns} crowns
                    <span className="seat-dot p2" aria-hidden="true" />
                    <strong>P2</strong> {observation.p2.totalPower} power ·{" "}
                    {observation.p2.crowns} crowns
                  </div>
                  <span className="sandbox-rounds">
                    {observation.rounds.length === 0
                      ? "No rounds settled"
                      : observation.rounds
                          .map(
                            (round) =>
                              `R${round.round} ${round.p1Power}-${round.p2Power}`,
                          )
                          .join(" · ")}
                  </span>
                </div>

                {observation.phase === "mulligan" ? (
                  <section className="sandbox-mulligan" data-testid="sandbox-mulligan">
                    <div className="sandbox-mulligan-head">
                      <div>
                        <p className="eyebrow">Opening hand · {controlSide.toUpperCase()}</p>
                        <h2>Shape the draw</h2>
                        <p>
                          {observation[controlSide].mulliganFinished
                            ? "This seat has kept its hand."
                            : `${observation[controlSide].mulligansRemaining} swaps remain.`}
                        </p>
                      </div>
                      <button
                        type="button"
                        className="button button-primary"
                        data-testid="sandbox-finish-mulligan"
                        disabled={
                          busy !== null ||
                          observation[controlSide].mulliganFinished
                        }
                        onClick={() => void submitAction({ type: "finish_mulligan" })}
                      >
                        Keep hand
                      </button>
                    </div>
                    <div className="sandbox-mulligan-hand">
                      {(observation[controlSide].hand ?? []).map((card) => {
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
                            disabled={busy !== null || !action}
                            onSelect={() => {
                              if (!action) return;
                              void submitAction({
                                type: "mulligan",
                                cardInstanceId: card.instanceId,
                              });
                            }}
                          />
                        );
                      })}
                    </div>
                  </section>
                ) : null}

                <div
                  className="board-wrap sandbox-board-wrap"
                  data-testid="sandbox-board"
                >
                  <BoardSide
                    observation={observation}
                    side={controlSide === "p2" ? "p1" : "p2"}
                    isTop
                    viewerSide={controlSide}
                    selection={validatedSelection}
                    legalActions={observation.legalActions}
                    legalRowSide={legalRowSide(validatedSelection, observation, controlSide)}
                    onRow={chooseRow}
                    onTarget={chooseTarget}
                    onOrder={chooseOrder}
                    onLeader={chooseLeader}
                    disabled={actionDisabled}
                  />
                  <div className="board-middle" aria-hidden="true">
                    <span className="middle-rule" />
                    <span className="middle-diamond">◆</span>
                    <span className="middle-rule" />
                  </div>
                  <BoardSide
                    observation={observation}
                    side={controlSide}
                    isTop={false}
                    viewerSide={controlSide}
                    selection={validatedSelection}
                    legalActions={observation.legalActions}
                    legalRowSide={legalRowSide(validatedSelection, observation, controlSide)}
                    onRow={chooseRow}
                    onTarget={chooseTarget}
                    onOrder={chooseOrder}
                    onLeader={chooseLeader}
                    disabled={actionDisabled}
                  />
                </div>

                {observation.phase === "finished" ? (
                  <div className="sandbox-result" data-testid="sandbox-result">
                    <strong>
                      {observation.winnerSide === "draw" ||
                      !observation.winnerSide
                        ? "The match is a draw."
                        : `${observation[observation.winnerSide].displayName} wins.`}
                    </strong>
                    <span>Reset the sandbox to deal a fresh table.</span>
                  </div>
                ) : observation.phase === "mulligan" ? null : (
                  <section className="hand-dock sandbox-hand-dock" aria-label="Sandbox hand">
                    <div className="hand-dock-head">
                      <span>
                        <strong>{controlSide.toUpperCase()} hand</strong>
                        <small>
                          {observation[controlSide].hand?.length ?? 0} cards ·{" "}
                          {observation[controlSide].deckCount} in deck
                        </small>
                      </span>
                      {validatedSelection ? (
                        <button
                          type="button"
                          className="text-button"
                          onClick={() => setSelection(null)}
                        >
                          Cancel selection
                        </button>
                      ) : null}
                    </div>
                    <div className="hand-cards">
                      {(observation[controlSide].hand ?? []).length === 0 ? (
                        <p className="empty-hand">This hand is empty.</p>
                      ) : (
                        (observation[controlSide].hand ?? []).map((card) => {
                          const playable = Boolean(legalCardAction(card.instanceId));
                          return (
                            <HandCard
                              key={card.instanceId}
                              card={card}
                              selected={
                                validatedSelection?.kind === "play" &&
                                validatedSelection.action.cardInstanceId ===
                                  card.instanceId
                              }
                              disabled={!myTurn || busy !== null || !playable}
                              onSelect={() => selectHandCard(card.instanceId)}
                            />
                          );
                        })
                      )}
                    </div>
                  </section>
                )}

                {observation.phase === "playing" ? (
                  <div className="action-bar sandbox-action-bar">
                    <div className="action-hint" aria-live="polite">
                      <Terminal size={14} />
                      <span>
                        {validatedSelection
                          ? selectionPrompt(validatedSelection)
                          : myTurn
                            ? "Choose a legal card, order, target or pass."
                            : "Waiting for the other seat."}
                      </span>
                    </div>
                    <div className="action-buttons">
                      <button
                        type="button"
                        className="button button-outline"
                        data-testid="sandbox-pass"
                        disabled={
                          busy !== null ||
                          !myTurn ||
                          !observation.legalActions.some(
                            (action) => action.type === "pass",
                          )
                        }
                        onClick={() => void submitAction({ type: "pass" })}
                      >
                        Pass
                      </button>
                      <button
                        type="button"
                        className="button button-ink"
                        data-testid="sandbox-end-turn"
                        disabled={
                          busy !== null ||
                          !myTurn ||
                          !observation.legalActions.some(
                            (action) => action.type === "end_turn",
                          )
                        }
                        onClick={() => void submitAction({ type: "end_turn" })}
                      >
                        End turn
                      </button>
                    </div>
                  </div>
                ) : null}
              </section>

              <aside className="sandbox-panel sandbox-log-panel" aria-label="Lua log console">
                <div className="sandbox-panel-head">
                  <div>
                    <p className="eyebrow">Lua console</p>
                    <h2>Script log</h2>
                  </div>
                  <span
                    className={`sandbox-log-count ${errorCount > 0 ? "has-errors" : ""}`}
                    data-testid="sandbox-log-count"
                  >
                    {logs.length} · {errorCount} err
                  </span>
                </div>

                <div className="sandbox-log-tools">
                  <div className="sandbox-log-filter" role="group" aria-label="Log level filter">
                    {(["all", "log", "error"] as const).map((level) => (
                      <button
                        key={level}
                        type="button"
                        className={logFilter === level ? "is-active" : ""}
                        data-testid={`sandbox-log-filter-${level}`}
                        aria-pressed={logFilter === level}
                        onClick={() => setLogFilter(level)}
                      >
                        {level}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    className="icon-button is-small"
                    aria-label="Refresh Lua logs"
                    title="Refresh Lua logs"
                    data-testid="sandbox-logs-refresh"
                    disabled={logsRefreshing}
                    onClick={() => void refreshLogs()}
                  >
                    <RefreshCw
                      size={13}
                      className={logsRefreshing ? "spin" : undefined}
                    />
                  </button>
                </div>

                <div
                  className="sandbox-log-console"
                  data-testid="sandbox-log-console"
                  aria-live="polite"
                  ref={logBoxRef}
                >
                  {visibleLogs.length === 0 ? (
                    <p className="sandbox-empty-log">
                      {logs.length === 0
                        ? "No Lua output yet. Spawn a scripted card or play an order to wake the sandbox."
                        : `No ${logFilter} entries in this session.`}
                    </p>
                  ) : (
                    visibleLogs.map((entry) => (
                      <div
                        key={`${entry.seq}-${entry.timestamp}`}
                        className={`sandbox-log-entry level-${entry.level}`}
                        data-testid="sandbox-log-entry"
                        data-level={entry.level}
                        data-card-id={entry.cardId ?? ""}
                        data-hook={entry.hook ?? ""}
                      >
                        <span className="log-time">{logTime(entry)}</span>
                        <span className="log-level">{entry.level}</span>
                        <span className="log-message">{entry.message}</span>
                        {entry.cardId ? (
                          <span className="log-meta">
                            {cards[entry.cardId]?.name ?? entry.cardId}
                            {entry.hook ? ` · ${entry.hook}` : ""}
                          </span>
                        ) : entry.hook ? (
                          <span className="log-meta">{entry.hook}</span>
                        ) : null}
                      </div>
                    ))
                  )}
                </div>
                <p className="sandbox-log-foot">
                  Polling every {LOG_POLL_MS / 1000}s while the match is open.
                  Errors are isolated by the engine and never stop the server.
                </p>
              </aside>
            </div>
          </>
        ) : (
          <SandboxSetup
            mode={mode}
            setMode={setMode}
            botStrategy={botStrategy}
            setBotStrategy={setBotStrategy}
            decks={decks}
            cards={cards}
            p1DeckId={p1DeckId}
            setP1DeckId={setP1DeckId}
            p2DeckId={p2DeckId}
            setP2DeckId={setP2DeckId}
            seed={seed}
            setSeed={setSeed}
            skipMulligan={skipMulligan}
            setSkipMulligan={setSkipMulligan}
            busy={busy}
            error={error}
            expired={expired}
            onStart={() => void startSandbox()}
            reload={{ isAdmin, busy: reloadBusy, result: reloadResult, error: reloadError, onReload: () => void reloadPacks() }}
          />
        )}
      </main>
    </div>
  );
}

function legalRowSide(
  selection: Selection | null,
  observation: MatchObservation,
  controlSide: PlayerSide,
): PlayerSide | null {
  if (selection?.kind !== "play") return null;
  const card = handCardFor(
    observation,
    controlSide,
    selection.action.cardInstanceId,
  );
  if (card?.keywords.includes("spy")) {
    return controlSide === "p1" ? "p2" : "p1";
  }
  return controlSide;
}

function selectionPrompt(selection: Selection): string {
  if (selection.kind === "play") {
    if (selection.action.validRows.length === 0) {
      return `Choose a target for ${selection.action.cardName}.`;
    }
    const row = selection.row
      ? ` on ${selection.row}`
      : " — choose a row";
    return selection.action.requiresTarget && !selection.target
      ? `${selection.action.cardName}${row}, then a target.`
      : `Place ${selection.action.cardName}${row}.`;
  }
  if (selection.kind === "order") {
    return `Choose a target for ${selection.action.cardName}'s order.`;
  }
  return "Choose a target for the leader ability.";
}

function SandboxSetup({
  mode,
  setMode,
  botStrategy,
  setBotStrategy,
  decks,
  cards,
  p1DeckId,
  setP1DeckId,
  p2DeckId,
  setP2DeckId,
  seed,
  setSeed,
  skipMulligan,
  setSkipMulligan,
  busy,
  error,
  expired,
  onStart,
  reload,
}: {
  mode: SandboxMode;
  setMode: (mode: SandboxMode) => void;
  botStrategy: BotDifficulty;
  setBotStrategy: (strategy: BotDifficulty) => void;
  decks: Array<{ id: string; name: string; cardIds: string[]; leaderCardId: string }>;
  cards: Record<string, CardDefinition>;
  p1DeckId: string;
  setP1DeckId: (id: string) => void;
  p2DeckId: string;
  setP2DeckId: (id: string) => void;
  seed: string;
  setSeed: (seed: string) => void;
  skipMulligan: boolean;
  setSkipMulligan: (skip: boolean) => void;
  busy: string | null;
  error: string | null;
  expired: boolean;
  onStart: () => void;
  reload: {
    isAdmin: boolean;
    busy: boolean;
    result: SandboxReloadResponse | null;
    error: string | null;
    onReload: () => void;
  };
}) {
  return (
    <section className="sandbox-setup" aria-labelledby="sandbox-setup-heading">
      <div className="sandbox-setup-copy">
        <p className="eyebrow">Solo sandbox</p>
        <h1 id="sandbox-setup-heading">A table with no consequences.</h1>
        <p>
          Deal both hands yourself or give P2 to the built-in bot. Spawn any
          loaded card, drive every legal action and read the Lua sandbox output
          live. Nothing here touches your rooms, stats or opponents.
        </p>
        <ul className="sandbox-feature-list">
          <li>
            <Boxes size={15} /> Spawn cards to either hand or row
          </li>
          <li>
            <FlaskConical size={15} /> Drive both seats, or test the bot
          </li>
          <li>
            <Terminal size={15} /> Watch <code>ctx:log</code> and Lua errors
          </li>
          <li>
            <ShieldAlert size={15} /> Isolated per owner; the server validates
            every action
          </li>
        </ul>
        {expired ? (
          <p className="sandbox-expired" data-testid="sandbox-expired">
            The previous sandbox was disposed. The setup below starts a fresh
            one.
          </p>
        ) : null}
      </div>

      <div className="paper-panel sandbox-setup-card">
        <div className="panel-heading">
          <div>
            <p className="eyebrow">New session</p>
            <h2>Set the table</h2>
          </div>
          <span className="sandbox-mode-chip">
            {decks.length} deck{decks.length === 1 ? "" : "s"}
          </span>
        </div>

        <div className="sandbox-mode-picker" role="group" aria-label="Sandbox mode">
          <button
            type="button"
            className={`sandbox-mode-option ${mode === "control_both" ? "is-selected" : ""}`}
            data-testid="sandbox-mode-control-both"
            aria-pressed={mode === "control_both"}
            onClick={() => setMode("control_both")}
          >
            <FlaskConical size={17} />
            <span>
              <strong>Control both sides</strong>
              <small>Play every hand and test any interaction.</small>
            </span>
          </button>
          <button
            type="button"
            className={`sandbox-mode-option ${mode === "vs_bot" ? "is-selected" : ""}`}
            data-testid="sandbox-mode-vs-bot"
            aria-pressed={mode === "vs_bot"}
            onClick={() => setMode("vs_bot")}
          >
            <Play size={17} />
            <span>
              <strong>Play vs built-in bot</strong>
              <small>You hold P1; choose the bot policy below.</small>
            </span>
          </button>
        </div>

        {mode === "vs_bot" ? (
          <label className="field">
            <span>Bot strategy</span>
            <select
              data-testid="sandbox-bot-strategy"
              value={botStrategy}
              onChange={(event) =>
                setBotStrategy(event.target.value as BotDifficulty)
              }
            >
              <option value="strategic">
                Strategic — bounded public-information lookahead
              </option>
              <option value="heuristic">Heuristic — baseline fallback</option>
              <option value="random">Random — experimental baseline</option>
            </select>
          </label>
        ) : null}

        <label className="field">
          <span>P1 deck</span>
          <select
            data-testid="sandbox-p1-deck"
            value={p1DeckId}
            onChange={(event) => setP1DeckId(event.target.value)}
          >
            {decks.map((deck) => (
              <option key={deck.id} value={deck.id}>
                {deck.name} · {deck.cardIds.length} cards
              </option>
            ))}
          </select>
        </label>

        <label className="field">
          <span>P2 deck</span>
          <select
            data-testid="sandbox-p2-deck"
            value={p2DeckId}
            onChange={(event) => setP2DeckId(event.target.value)}
          >
            {decks.map((deck) => (
              <option key={deck.id} value={deck.id}>
                {deck.name} · {deck.cardIds.length} cards
              </option>
            ))}
          </select>
        </label>

        <label className="field">
          <span>
            Seed <em>optional</em>
          </span>
          <input
            data-testid="sandbox-seed"
            value={seed}
            autoComplete="off"
            placeholder="Any string for a reproducible shuffle"
            onChange={(event) => setSeed(event.target.value)}
          />
        </label>

        <label className="sandbox-check">
          <input
            type="checkbox"
            data-testid="sandbox-skip-mulligan"
            checked={skipMulligan}
            onChange={(event) => setSkipMulligan(event.target.checked)}
          />
          <span>
            <strong>Skip the mulligan</strong>
            <small>Start directly in round 1 with the dealt hands.</small>
          </span>
        </label>

        {error ? (
          <p className="sandbox-inline-error" role="alert" data-testid="sandbox-setup-error">
            <CircleAlert size={14} /> {error}
          </p>
        ) : null}

        <button
          type="button"
          className="button button-primary sandbox-start"
          data-testid="sandbox-start"
          disabled={busy !== null || decks.length === 0}
          onClick={onStart}
        >
          <Play size={15} />
          {busy === "create" ? "Dealing…" : "Open sandbox"}
        </button>

        <div className="sandbox-setup-foot">
          <span>
            {cards
              ? `${Object.keys(cards).length} cards in the current catalog`
              : "Loading card catalog…"}
          </span>
          <span>Private to your account</span>
        </div>

        <div className="sandbox-setup-reload">
          <div className="sandbox-section-head">
            <h3>
              <RefreshCw size={14} /> Pack hot reload
            </h3>
            <span>{reload.isAdmin ? "admin" : "admin only"}</span>
          </div>
          {reload.isAdmin ? (
            <>
              <button
                type="button"
                className="button button-outline button-small"
                data-testid="sandbox-reload-packs"
                disabled={reload.busy}
                onClick={reload.onReload}
              >
                <RefreshCw size={14} className={reload.busy ? "spin" : undefined} />
                {reload.busy ? "Reloading packs…" : "Reload packs"}
              </button>
              {reload.error ? (
                <p className="sandbox-inline-error" role="alert" data-testid="sandbox-reload-error">
                  <CircleAlert size={13} /> {reload.error}
                </p>
              ) : null}
              {reload.result ? (
                <div className="sandbox-reload-result" data-testid="sandbox-reload-result">
                  <strong>
                    {reload.result.cardCount} cards ·{" "}
                    {reload.result.presetDeckCount} presets
                  </strong>
                  {reload.result.errors.length > 0 ? (
                    <ul>
                      {reload.result.errors.map((entry) => (
                        <li key={`${entry.packDir}-${entry.message}`}>
                          <Bug size={12} /> {entry.packDir}: {entry.message}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <span>All packs loaded without errors.</span>
                  )}
                </div>
              ) : null}
            </>
          ) : (
            <p className="sandbox-locked" data-testid="sandbox-reload-locked">
              <ShieldAlert size={14} />
              Hot reload swaps content for every live table, so it stays
              administrator-only. Ask an administrator to reload packs.
            </p>
          )}
        </div>
      </div>
    </section>
  );
}
