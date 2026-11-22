import crypto from "node:crypto";
import {
  applyAction,
  createMatch,
  disposeMatch,
  EngineError,
  getLogs,
  getObservation,
  spawnCard,
  type MatchSession,
} from "@opendeck/engine";
import type {
  BoardRow,
  BotDifficulty,
  MatchActionInput,
  PlayerSide,
  SandboxLogEntry,
  SandboxMode,
  SandboxStateResponse,
} from "@opendeck/shared";
import { chooseBotAction } from "./bot-ai.js";
import type { DeckService } from "./deck-service.js";
import type { EpisodeHandle, EpisodeRecorder } from "./episode-recorder.js";
import { OrchestratorError } from "./match-orchestrator.js";
import type { PackService } from "./pack-service.js";

const DEFAULT_MAX_SESSIONS = 32;
const DEFAULT_SESSION_TTL_MS = 30 * 60_000;
const DEFAULT_SWEEP_INTERVAL_MS = 60_000;

export interface SandboxLifecycleOptions {
  /** Maximum number of in-memory sandbox sessions. */
  maxSessions?: number;
  /** Idle time after which an untouched session is disposed. */
  ttlMs?: number;
  /** How often abandoned sessions are swept by the background timer. */
  sweepIntervalMs?: number;
  /** Injectable clock for deterministic lifecycle tests. */
  now?: () => number;
  /** Durable dataset recorder. Tests and older callers may omit it. */
  recorder?: EpisodeRecorder | null;
}

interface SandboxEntry {
  matchId: string;
  ownerUserId: string;
  mode: SandboxMode;
  botStrategy: BotDifficulty;
  p1DeckId: string;
  p2DeckId: string;
  session: MatchSession;
  episode: EpisodeHandle | null;
  lastUsedAt: number;
  inUse: number;
}

export class SandboxService {
  private readonly sessions = new Map<string, SandboxEntry>();
  private readonly maxSessions: number;
  private readonly ttlMs: number;
  private readonly now: () => number;
  private readonly recorder: EpisodeRecorder | null;
  private readonly sweeper: ReturnType<typeof setInterval>;

  constructor(
    private readonly packService: PackService,
    private readonly deckService: DeckService,
    options: SandboxLifecycleOptions = {},
  ) {
    this.maxSessions = Math.max(
      1,
      Math.floor(options.maxSessions ?? DEFAULT_MAX_SESSIONS),
    );
    this.ttlMs = Math.max(1, Math.floor(options.ttlMs ?? DEFAULT_SESSION_TTL_MS));
    this.now = options.now ?? Date.now;
    this.recorder = options.recorder ?? null;
    this.sweeper = setInterval(
      () => this.pruneAbandoned(),
      Math.max(10, options.sweepIntervalMs ?? DEFAULT_SWEEP_INTERVAL_MS),
    );
    this.sweeper.unref?.();
  }

  async create(
    ownerUserId: string,
    input: {
      mode: SandboxMode;
      p1DeckId?: string;
      p2DeckId?: string;
      seed?: string;
      skipMulligan: boolean;
      botStrategy?: BotDifficulty;
    },
  ): Promise<SandboxStateResponse> {
    const matchId = `sandbox_${crypto.randomUUID()}`;
    const p1DeckId = input.p1DeckId ?? this.pickDefaultDeckId(0);
    const p2DeckId = input.p2DeckId ?? this.pickDefaultDeckId(1);

    this.ensureCapacity();
    const built = await this.buildSession(
      matchId,
      ownerUserId,
      p1DeckId,
      p2DeckId,
      input.seed,
      input.skipMulligan,
    );
    const { session } = built;

    const entry: SandboxEntry = {
      matchId,
      ownerUserId,
      mode: input.mode,
      botStrategy: input.botStrategy ?? "heuristic",
      p1DeckId,
      p2DeckId,
      session,
      episode: null,
      lastUsedAt: this.now(),
      inUse: 0,
    };

    try {
      this.ensureCapacity();
    } catch (err) {
      disposeMatch(session);
      throw err;
    }
    this.sessions.set(matchId, entry);
    entry.episode = this.startSandboxEpisode(entry, built, input.skipMulligan);

    if (input.mode === "vs_bot") {
      this.runBotIfNeeded(entry);
    }

    return this.buildStateResponse(entry);
  }

  getState(matchId: string, ownerUserId: string): SandboxStateResponse {
    return this.withOwned(matchId, ownerUserId, (entry) =>
      this.buildStateResponse(entry),
    );
  }

  submitAction(
    matchId: string,
    ownerUserId: string,
    side: PlayerSide,
    action: MatchActionInput,
  ): SandboxStateResponse {
    return this.withOwned(matchId, ownerUserId, (entry) => {
      if (entry.mode === "vs_bot" && side === "p2") {
        throw new OrchestratorError(
          400,
          "BOT_CONTROLLED_SIDE",
          "In vs_bot sandbox mode, p2 is controlled by the bot",
        );
      }

      const decision =
        entry.episode && this.recorder
          ? this.recorder.captureDecision(entry.session, entry.episode)
          : null;
      try {
        applyAction(entry.session, side, action);
      } catch (err) {
        if (err instanceof EngineError) {
          throw new OrchestratorError(400, err.code, err.message);
        }
        throw err;
      }
      if (entry.episode && this.recorder) {
        this.recorder.recordStep(entry.episode, decision, {
          session: entry.session,
          seat: side,
          actorKind: "sandbox_human",
          stepKind: "action",
          action,
        });
      }

      if (entry.mode === "vs_bot" && entry.session.phase !== "finished") {
        this.runBotIfNeeded(entry);
      }
      this.finishIfDone(entry);

      return this.buildStateResponse(entry);
    });
  }

  spawn(
    matchId: string,
    ownerUserId: string,
    input: {
      side: PlayerSide;
      cardId: string;
      zone: "board" | "hand";
      row?: BoardRow;
    },
  ): SandboxStateResponse {
    return this.withOwned(matchId, ownerUserId, (entry) => {
      // Use the registry the match was created/reset with. A process-wide pack
      // reload must not make new cards spawnable into an older session.
      const cardDef = entry.session.registry.cards.get(input.cardId);
      if (!cardDef) {
        throw new OrchestratorError(
          404,
          "UNKNOWN_CARD",
          `Unknown card: ${input.cardId}`,
        );
      }

      let resolvedRow = input.row;
      if (input.zone === "board" && !resolvedRow) {
        if (
          "row" in cardDef &&
          (cardDef.row === "melee" || cardDef.row === "ranged")
        ) {
          resolvedRow = cardDef.row;
        } else {
          resolvedRow = "melee";
        }
      }

      const decision =
        entry.episode && this.recorder
          ? this.recorder.captureDecision(entry.session, entry.episode)
          : null;
      try {
        spawnCard(entry.session, {
          side: input.side,
          cardId: input.cardId,
          zone: input.zone,
          row: resolvedRow,
          triggerOnPlay: true,
        });
      } catch (err) {
        if (err instanceof EngineError) {
          throw new OrchestratorError(400, err.code, err.message);
        }
        throw err;
      }
      if (entry.episode && this.recorder) {
        this.recorder.recordStep(entry.episode, decision, {
          session: entry.session,
          seat: input.side,
          actorKind: "sandbox_human",
          stepKind: "spawn",
          action: {
            side: input.side,
            cardId: input.cardId,
            zone: input.zone,
            row: resolvedRow ?? null,
          },
        });
      }
      this.finishIfDone(entry);

      return this.buildStateResponse(entry);
    });
  }

  async reset(
    matchId: string,
    ownerUserId: string,
    input: {
      p1DeckId?: string;
      p2DeckId?: string;
      seed?: string;
      skipMulligan: boolean;
      botStrategy?: BotDifficulty;
    },
  ): Promise<SandboxStateResponse> {
    const entry = this.requireOwned(matchId, ownerUserId);
    entry.inUse += 1;
    entry.lastUsedAt = this.now();
    try {
      const p1DeckId = input.p1DeckId ?? entry.p1DeckId;
      const p2DeckId = input.p2DeckId ?? entry.p2DeckId;
      // Build the replacement first so a missing deck or Lua failure leaves
      // the working table intact. Disposal happens only after success.
      const built = await this.buildSession(
        matchId,
        ownerUserId,
        p1DeckId,
        p2DeckId,
        input.seed,
        input.skipMulligan,
      );
      const nextSession = built.session;

      if (this.sessions.get(matchId) !== entry) {
        disposeMatch(nextSession);
        throw new OrchestratorError(
          409,
          "SANDBOX_DISPOSED",
          "This sandbox was disposed while it was resetting",
        );
      }

      const previousSession = entry.session;
      const previousEpisode = entry.episode;
      if (previousEpisode && this.recorder) {
        this.recorder.interruptEpisode(
          previousEpisode,
          "sandbox_reset",
          previousSession,
        );
      }
      entry.p1DeckId = p1DeckId;
      entry.p2DeckId = p2DeckId;
      entry.botStrategy = input.botStrategy ?? entry.botStrategy;
      entry.session = nextSession;
      disposeMatch(previousSession);
      entry.episode = this.startSandboxEpisode(
        entry,
        built,
        input.skipMulligan,
        previousEpisode?.episodeId ?? null,
      );

      if (entry.mode === "vs_bot") {
        this.runBotIfNeeded(entry);
      }
      this.finishIfDone(entry);

      return this.buildStateResponse(entry);
    } finally {
      entry.inUse -= 1;
    }
  }

  getLogs(matchId: string, ownerUserId: string): SandboxLogEntry[] {
    return this.withOwned(matchId, ownerUserId, (entry) =>
      getLogs(entry.session),
    );
  }

  /**
   * Explicit owner-only cleanup used by the "New sandbox" action. Refuses to
   * pull a session out from under an in-flight reset.
   */
  dispose(matchId: string, ownerUserId: string): void {
    const entry = this.requireOwned(matchId, ownerUserId);
    if (entry.inUse > 0) {
      throw new OrchestratorError(
        409,
        "SANDBOX_BUSY",
        "This sandbox is busy; try again in a moment",
      );
    }
    this.removeEntry(entry, "sandbox_disposed");
  }

  /**
   * Dispose sessions untouched for longer than the TTL. Returns the number
   * removed so tests and operators can observe cleanup. Sessions with an
   * in-flight operation (reset/action) are never pruned.
   */
  pruneAbandoned(now = this.now()): number {
    let removed = 0;
    for (const entry of this.sessions.values()) {
      if (entry.inUse > 0) continue;
      if (now - entry.lastUsedAt < this.ttlMs) continue;
      this.removeEntry(entry, "sandbox_ttl");
      removed += 1;
    }
    return removed;
  }

  disposeAll(): void {
    clearInterval(this.sweeper);
    for (const entry of this.sessions.values()) {
      if (entry.episode && this.recorder) {
        this.recorder.interruptEpisode(
          entry.episode,
          "server_shutdown",
          entry.session,
        );
      }
      disposeMatch(entry.session);
    }
    this.sessions.clear();
  }

  private async buildSession(
    matchId: string,
    ownerUserId: string,
    p1DeckId: string,
    p2DeckId: string,
    seed: string | undefined,
    skipMulligan: boolean,
  ): Promise<{
    session: MatchSession;
    seed: string;
    skipMulligan: boolean;
    p1Deck: NonNullable<ReturnType<DeckService["findUsableDeck"]>>;
    p2Deck: NonNullable<ReturnType<DeckService["findUsableDeck"]>>;
  }> {
    const p1Deck = this.deckService.findUsableDeck(p1DeckId, ownerUserId);
    const p2Deck = this.deckService.findUsableDeck(p2DeckId, ownerUserId);
    if (!p1Deck || !p2Deck) {
      throw new OrchestratorError(404, "DECK_NOT_FOUND", "Sandbox deck not found");
    }
    for (const deck of [p1Deck, p2Deck]) {
      const validation = this.deckService.validateForPlay(deck, ownerUserId);
      if (!validation.valid) {
        throw new OrchestratorError(
          400,
          "INVALID_DECK",
          this.deckService.describePlayabilityFailure(deck, validation),
        );
      }
    }

    const resolvedSeed = seed ?? crypto.randomBytes(8).toString("hex");
    const session = await createMatch({
      matchId,
      mode: "sandbox",
      seed: resolvedSeed,
      firstPlayer: "p1",
      skipMulligan,
      registry: this.packService.getRegistry(),
      p1: {
        deckId: p1Deck.id,
        displayName: "Sandbox P1",
        leaderCardId: p1Deck.leaderCardId,
        cardIds: p1Deck.cardIds,
      },
      p2: {
        deckId: p2Deck.id,
        displayName: "Sandbox P2",
        leaderCardId: p2Deck.leaderCardId,
        cardIds: p2Deck.cardIds,
      },
    });
    return { session, seed: resolvedSeed, skipMulligan, p1Deck, p2Deck };
  }

  private runBotIfNeeded(entry: SandboxEntry): void {
    for (let i = 0; i < 100; i++) {
      if (entry.session.phase === "finished") break;
      const canMulligan =
        entry.session.phase === "mulligan" &&
        !entry.session.sides.p2.mulliganFinished;
      const canPlay =
        entry.session.phase === "playing" &&
        entry.session.activeSide === "p2" &&
        !entry.session.sides.p2.passed;
      if (!canMulligan && !canPlay) break;

      const decision =
        entry.episode && this.recorder
          ? this.recorder.captureDecision(entry.session, entry.episode)
          : null;
      const act = chooseBotAction(
        getObservation(entry.session, "p2"),
        "p2",
        entry.botStrategy,
      );
      if (!act) break;
      applyAction(entry.session, "p2", act);
      if (entry.episode && this.recorder) {
        this.recorder.recordStep(entry.episode, decision, {
          session: entry.session,
          seat: "p2",
          actorKind: "bot",
          stepKind: "action",
          action: act,
        });
      }
    }
    this.finishIfDone(entry);
  }

  private startSandboxEpisode(
    entry: SandboxEntry,
    built: {
      session: MatchSession;
      seed: string;
      skipMulligan: boolean;
      p1Deck: NonNullable<ReturnType<DeckService["findUsableDeck"]>>;
      p2Deck: NonNullable<ReturnType<DeckService["findUsableDeck"]>>;
    },
    skipMulligan: boolean,
    parentEpisodeId: string | null = null,
  ): EpisodeHandle | null {
    if (!this.recorder) return null;
    return this.recorder.startEpisode({
      session: built.session,
      kind: "sandbox",
      seed: built.seed,
      createOptions: {
        firstPlayer: "p1",
        skipMulligan,
        mode: "sandbox",
      },
      registry: built.session.registry,
      seats: [
        {
          seat: "p1",
          role: "human",
          userId: entry.ownerUserId,
          deckId: built.p1Deck.id,
          leaderCardId: built.p1Deck.leaderCardId,
          cardIds: built.p1Deck.cardIds,
        },
        {
          seat: "p2",
          role: entry.mode === "vs_bot" ? "bot" : "human",
          userId: entry.mode === "vs_bot" ? undefined : entry.ownerUserId,
          deckId: built.p2Deck.id,
          leaderCardId: built.p2Deck.leaderCardId,
          cardIds: built.p2Deck.cardIds,
          botPolicy: entry.mode === "vs_bot" ? entry.botStrategy : undefined,
          botDifficulty: entry.mode === "vs_bot" ? entry.botStrategy : undefined,
        },
      ],
      parentEpisodeId,
      sandboxMode: entry.mode,
      ownerUserId: entry.ownerUserId,
    });
  }

  private finishIfDone(entry: SandboxEntry): void {
    if (!entry.episode || !this.recorder) return;
    if (entry.session.phase !== "finished") return;
    this.recorder.finishEpisode(entry.episode, entry.session, {
      sandboxLogs: getLogs(entry.session),
    });
  }

  private buildStateResponse(entry: SandboxEntry): SandboxStateResponse {
    return {
      matchId: entry.matchId,
      mode: entry.mode,
      botStrategy: entry.botStrategy,
      spawnableCardIds: Array.from(entry.session.registry.cards.values())
        .filter((card) => card.type !== "leader")
        .map((card) => card.id),
      observations: {
        p1: getObservation(entry.session, "p1"),
        p2: getObservation(entry.session, "p2"),
        spectator: getObservation(entry.session, "spectator"),
      },
      logs: getLogs(entry.session),
    };
  }

  private withOwned<T>(
    matchId: string,
    ownerUserId: string,
    fn: (entry: SandboxEntry) => T,
  ): T {
    const entry = this.requireOwned(matchId, ownerUserId);
    entry.inUse += 1;
    entry.lastUsedAt = this.now();
    try {
      return fn(entry);
    } finally {
      entry.inUse -= 1;
    }
  }

  private ensureCapacity(): void {
    this.pruneAbandoned();
    while (this.sessions.size >= this.maxSessions) {
      const victim = this.oldestIdleEntry();
      if (!victim) {
        throw new OrchestratorError(
          429,
          "SANDBOX_CAPACITY",
          "All sandbox slots are busy; close a sandbox or try again shortly",
        );
      }
      this.removeEntry(victim, "sandbox_evicted");
    }
  }

  private oldestIdleEntry(): SandboxEntry | null {
    let oldest: SandboxEntry | null = null;
    for (const entry of this.sessions.values()) {
      if (entry.inUse > 0) continue;
      if (!oldest || entry.lastUsedAt < oldest.lastUsedAt) {
        oldest = entry;
      }
    }
    return oldest;
  }

  private removeEntry(entry: SandboxEntry, reason: string): void {
    if (entry.episode && this.recorder) {
      this.recorder.interruptEpisode(entry.episode, reason, entry.session);
    }
    this.sessions.delete(entry.matchId);
    disposeMatch(entry.session);
  }

  private requireOwned(matchId: string, ownerUserId: string): SandboxEntry {
    const entry = this.sessions.get(matchId);
    if (!entry) {
      throw new OrchestratorError(
        404,
        "SANDBOX_NOT_FOUND",
        `Sandbox match not found: ${matchId}`,
      );
    }
    if (entry.ownerUserId !== ownerUserId) {
      throw new OrchestratorError(
        403,
        "FORBIDDEN",
        "You do not own this sandbox session",
      );
    }
    return entry;
  }

  private pickDefaultDeckId(index: number): string {
    const decks = Array.from(this.packService.getRegistry().decks.keys());
    const chosen = decks[index] ?? decks[0];
    if (!chosen) {
      throw new OrchestratorError(
        500,
        "NO_PRESET_DECK",
        "No preset decks loaded",
      );
    }
    return chosen;
  }
}
