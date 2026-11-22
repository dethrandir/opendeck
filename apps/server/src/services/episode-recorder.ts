import crypto from "node:crypto";
import {
  canonicalJson,
  getCachedContentSnapshot,
  getObservation,
  getLogs,
  type MatchSession,
  type PackRegistry,
} from "@opendeck/engine";
import type {
  BotDifficulty,
  MatchActionInput,
  MatchEvent,
  MatchMode,
  MatchObservation,
  PlayerSide,
  SandboxLogEntry,
  ViewerSide,
} from "@opendeck/shared";
import type { EpisodesRepo, EpisodeKind } from "../db/repos/episodes-repo.js";
import { BUILD_ID } from "../version.js";
import {
  DATASET_SCHEMA_VERSION,
  BOT_POLICY_VERSION,
  buildInitialState,
  buildOutcome,
  buildRules,
  captureDecisionObservations,
  finalStateHash,
  newEpisodeId,
  playerPseudonym,
  sanitizeObservation,
  sha256Hex,
  terminalObservations,
  type DecisionObservations,
} from "./episode-serialization.js";

export interface EpisodeSeatInput {
  seat: PlayerSide;
  role: "human" | "bot";
  userId?: string;
  deckId?: string;
  leaderCardId: string;
  cardIds: string[];
  botPolicy?: BotDifficulty;
  botPolicyVersion?: number;
  botDifficulty?: BotDifficulty;
}

export interface EpisodeHandle {
  episodeId: string;
  nextEventIndex: number;
  kind: EpisodeKind;
}

export interface StartEpisodeInput {
  session: MatchSession;
  kind: EpisodeKind;
  seed: string;
  createOptions: {
    firstPlayer: PlayerSide | "coin_flip";
    skipMulligan: boolean;
    mode: MatchMode;
  };
  registry: PackRegistry;
  seats: EpisodeSeatInput[];
  parentEpisodeId?: string | null;
  sandboxMode?: "control_both" | "vs_bot";
  ownerUserId?: string;
}

export interface RecordedEventInput {
  events: MatchEvent[];
}

interface LoggerLike {
  warn: (obj: unknown, msg?: string) => void;
  error?: (obj: unknown, msg?: string) => void;
}

export interface EpisodeRecorderOptions {
  buildId?: string;
  logger?: LoggerLike;
  now?: () => Date;
}

const getObs = getObservation as (
  session: MatchSession,
  viewer: ViewerSide,
) => MatchObservation;

function eventRow(
  episodeId: string,
  event: MatchEvent,
  createdAt: string,
) {
  return {
    episodeId,
    seq: event.seq,
    round: event.round,
    turn: event.turn,
    actorSide: event.actorSide,
    eventType: event.type,
    payloadJson: JSON.stringify(event.payload ?? {}),
    createdAt,
  };
}

export class EpisodeRecorder {
  private readonly buildId: string;
  private readonly logger: LoggerLike | undefined;
  private readonly now: () => Date;
  private pseudonymSalt: string | null = null;
  private readonly degradedLogged = new Set<string>();

  constructor(
    private readonly repo: EpisodesRepo,
    options: EpisodeRecorderOptions = {},
  ) {
    this.buildId = options.buildId ?? BUILD_ID;
    this.logger = options.logger ?? (console as unknown as LoggerLike);
    this.now = options.now ?? (() => new Date());
  }

  private timestamp(): string {
    return this.now().toISOString();
  }

  private salt(): string {
    if (this.pseudonymSalt) return this.pseudonymSalt;
    const existing = this.repo.getMeta("pseudonym_salt");
    if (existing && /^[0-9a-f]{64}$/.test(existing)) {
      this.pseudonymSalt = existing;
      return existing;
    }
    const salt = crypto.randomBytes(32).toString("hex");
    this.repo.setMeta("pseudonym_salt", salt);
    this.pseudonymSalt = salt;
    return salt;
  }

  private pseudonymFor(userId: string | undefined): string | null {
    if (!userId) return null;
    return playerPseudonym(this.salt(), userId);
  }

  private degrade(episodeId: string, error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    try {
      this.repo.markDegraded(episodeId, message);
    } catch {
      // The database may be the failing component. Logging below still runs.
    }
    if (!this.degradedLogged.has(episodeId)) {
      this.degradedLogged.add(episodeId);
      this.logger?.warn(
        {
          episodeId,
          err: message,
          recordingStatus: "degraded",
        },
        "episode recording degraded; gameplay continued",
      );
    }
  }

  startEpisode(input: StartEpisodeInput): EpisodeHandle | null {
    const episodeId = newEpisodeId();
    try {
      const { snapshot, hash: contentSha256 } = getCachedContentSnapshot(
        input.registry,
      );
      const decision = captureDecisionObservations(input.session, getObs);
      const rules = buildRules(contentSha256, this.buildId);
      const startedAt = input.session.startedAt || this.timestamp();
      const initialState = buildInitialState({
        episodeId,
        matchId: input.session.matchId,
        kind: input.kind,
        mode: input.createOptions.mode,
        seed: input.seed,
        firstPlayer: input.createOptions.firstPlayer,
        resolvedStarterSide: input.session.roundStarterSide,
        skipMulligan: input.createOptions.skipMulligan,
        p1: {
          deckId: input.seats.find((s) => s.seat === "p1")?.deckId,
          leaderCardId:
            input.seats.find((s) => s.seat === "p1")?.leaderCardId ?? "",
          cardIds: input.seats.find((s) => s.seat === "p1")?.cardIds ?? [],
        },
        p2: {
          deckId: input.seats.find((s) => s.seat === "p2")?.deckId,
          leaderCardId:
            input.seats.find((s) => s.seat === "p2")?.leaderCardId ?? "",
          cardIds: input.seats.find((s) => s.seat === "p2")?.cardIds ?? [],
        },
        contentSha256,
        rules,
        startedAt,
      });
      const initialStateJson = JSON.stringify(initialState);
      const initialObservations = {
        p1: decision.p1,
        p2: decision.p2,
        spectator: sanitizeObservation(getObs(input.session, "spectator")),
      };
      const initialObservationsJson = JSON.stringify(initialObservations);
      const seatRows = input.seats.map((seat) => ({
        episodeId,
        seat: seat.seat,
        role: seat.role,
        playerPseudonym: this.pseudonymFor(
          seat.role === "human"
            ? (seat.userId ?? input.ownerUserId)
            : undefined,
        ),
        deckId: seat.deckId ?? null,
        leaderCardId: seat.leaderCardId,
        cardIdsJson: JSON.stringify(seat.cardIds),
        botPolicy: seat.botPolicy ?? null,
        botPolicyVersion:
          seat.role === "bot"
            ? (seat.botPolicyVersion ?? BOT_POLICY_VERSION)
            : null,
        botDifficulty: seat.botDifficulty ?? seat.botPolicy ?? null,
      }));
      const initialEvents = input.session.events.map((event) =>
        eventRow(episodeId, event, this.timestamp()),
      );

      this.repo.runInTransaction(() => {
        this.repo.insertContentSnapshot({
          sha256: contentSha256,
          schemaVersion: snapshot.schemaVersion,
          snapshotJson: canonicalJson(snapshot),
          createdAt: this.timestamp(),
        });
        this.repo.createEpisode({
          id: episodeId,
          schemaVersion: DATASET_SCHEMA_VERSION,
          kind: input.kind,
          matchId: input.session.matchId,
          parentEpisodeId: input.parentEpisodeId ?? null,
          rankedEligible: input.kind !== "sandbox",
          seed: input.seed,
          contentSha256,
          rulesJson: JSON.stringify(rules),
          initialStateJson,
          initialStateSha256: `sha256:${sha256Hex(initialStateJson)}`,
          initialObservationsJson,
          startedAt,
          lastActivityAt: startedAt,
        });
        for (const seat of seatRows) this.repo.insertSeat(seat);
        this.repo.insertEvents(initialEvents);
      });

      return {
        episodeId,
        nextEventIndex: input.session.events.length,
        kind: input.kind,
      };
    } catch (err) {
      // A row may not exist yet; log without failing the match.
      this.logger?.warn(
        { err: err instanceof Error ? err.message : String(err) },
        "episode recording could not start; gameplay continued",
      );
      return null;
    }
  }

  captureDecision(session: MatchSession, handle: EpisodeHandle): DecisionObservations | null {
    try {
      return captureDecisionObservations(session, getObs);
    } catch (err) {
      this.degrade(handle.episodeId, err);
      return null;
    }
  }

  recordStep(
    handle: EpisodeHandle,
    decision: DecisionObservations | null,
    input: {
      session: MatchSession;
      seat: PlayerSide;
      actorKind: "human" | "bot" | "sandbox_human";
      stepKind: "action" | "spawn";
      action: MatchActionInput | Record<string, unknown>;
      events?: MatchEvent[];
    },
  ): void {
    try {
      const observations = decision ?? {
        p1: { unavailable: true } as unknown as MatchObservation,
        p2: { unavailable: true } as unknown as MatchObservation,
        sha256: `sha256:${sha256Hex("observations_unavailable")}`,
      };
      const events =
        input.events ?? input.session.events.slice(handle.nextEventIndex);
      const first = events.length > 0 ? events[0]!.seq : null;
      const last = events.length > 0 ? events[events.length - 1]!.seq : null;
      const acceptedAt = this.timestamp();
      const ordinal = this.repo.countSteps(handle.episodeId) + 1;

      this.repo.runInTransaction(() => {
        this.repo.insertStep({
          episodeId: handle.episodeId,
          ordinal,
          actorSeat: input.seat,
          actorKind: input.actorKind,
          stepKind: input.stepKind,
          actionJson: JSON.stringify(input.action),
          observationsJson: JSON.stringify({
            p1: observations.p1,
            p2: observations.p2,
          }),
          observationsSha256: observations.sha256,
          eventSeqFirst: first,
          eventSeqLast: last,
          acceptedAt,
        });
        this.repo.insertEvents(
          events.map((event) => eventRow(handle.episodeId, event, acceptedAt)),
        );
        this.repo.touchEpisode(handle.episodeId, acceptedAt);
      });
      handle.nextEventIndex = input.session.events.length;
    } catch (err) {
      this.degrade(handle.episodeId, err);
    }
  }

  finishEpisode(
    handle: EpisodeHandle,
    session: MatchSession,
    extras: { sandboxLogs?: SandboxLogEntry[] } = {},
  ): void {
    try {
      const outcome = buildOutcome(session);
      const observations = terminalObservations(session, getObs);
      const endedAt = this.timestamp();
      const remaining = session.events.slice(handle.nextEventIndex);
      const logs =
        extras.sandboxLogs ??
        (handle.kind === "sandbox" ? getLogs(session) : undefined);

      this.repo.runInTransaction(() => {
        if (remaining.length > 0) {
          this.repo.insertEvents(
            remaining.map((event) => eventRow(handle.episodeId, event, endedAt)),
          );
        }
        this.repo.completeEpisode({
          id: handle.episodeId,
          outcomeJson: JSON.stringify(outcome),
          finalObservationsJson: JSON.stringify(observations),
          finalStateSha256: finalStateHash(session),
          sandboxLogsJson: logs ? JSON.stringify(logs) : null,
          endedAt,
        });
      });
      handle.nextEventIndex = session.events.length;
    } catch (err) {
      this.degrade(handle.episodeId, err);
    }
  }

  interruptEpisode(
    handle: EpisodeHandle,
    reason: string,
    session?: MatchSession,
  ): void {
    try {
      if (session && session.phase === "finished") {
        this.finishEpisode(handle, session);
        return;
      }
      const endedAt = this.timestamp();
      const observations = session ? terminalObservations(session, getObs) : null;
      const logs =
        session && handle.kind === "sandbox" ? getLogs(session) : undefined;
      const remaining = session
        ? session.events.slice(handle.nextEventIndex)
        : [];

      this.repo.runInTransaction(() => {
        if (remaining.length > 0) {
          this.repo.insertEvents(
            remaining.map((event) => eventRow(handle.episodeId, event, endedAt)),
          );
        }
        this.repo.interruptEpisode({
          id: handle.episodeId,
          reason,
          finalObservationsJson: observations
            ? JSON.stringify(observations)
            : null,
          finalStateSha256: session ? finalStateHash(session) : null,
          sandboxLogsJson: logs ? JSON.stringify(logs) : null,
          endedAt,
        });
      });
      if (session) handle.nextEventIndex = session.events.length;
    } catch (err) {
      this.degrade(handle.episodeId, err);
    }
  }

  reconcileActive(reason = "server_restart"): number {
    return this.repo.reconcileActive(reason);
  }
}
