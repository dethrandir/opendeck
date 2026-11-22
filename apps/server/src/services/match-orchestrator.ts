import crypto from "node:crypto";
import {
  applyAction,
  createMatch,
  disposeMatch,
  EngineError,
  extractMatchTelemetry,
  getObservation,
  redactEventForViewer,
  type MatchSession,
} from "@opendeck/engine";
import type {
  BotDifficulty,
  DeckDefinition,
  MatchActionInput,
  MatchEvent,
  MatchObservation,
  PlayerSide,
  RoomParticipant,
  RoomState,
  ViewerSide,
  WsServerFrame,
} from "@opendeck/shared";
import { generateRoomCode } from "../auth/crypto.js";
import type { MatchesRepo } from "../db/repos/matches-repo.js";
import { BOT_SYSTEM_USER_ID, type UserRow } from "../db/repos/users-repo.js";
import { chooseBotAction } from "./bot-ai.js";
import type { DeckService } from "./deck-service.js";
import { EmoteBurstLimiter } from "./emote-limiter.js";
import type { EpisodeHandle, EpisodeRecorder } from "./episode-recorder.js";
import type { PackService } from "./pack-service.js";

export interface WsSocketLike {
  readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export interface WsConnectionState {
  id: string;
  user: UserRow | null;
  apiKeyId: string | null;
  /** Declared scopes when authenticated by a Bot/LLM key; null for sessions. */
  apiKeyScopes?: string[] | null;
  socket: WsSocketLike;
  currentRoomCode: string | null;
}

interface InternalRoom {
  state: RoomState;
  botDifficulty: BotDifficulty;
  starting: boolean;
  lastEpisodeId: string | null;
}

interface ActiveMatchRecord {
  matchId: string;
  roomCode: string;
  seed: string;
  mode: "pvp" | "bot";
  botDifficulty: BotDifficulty;
  playerUserIds: { p1: string; p2: string };
  session: MatchSession;
  episode: EpisodeHandle | null;
}

interface FinishedMatchSnapshot {
  matchId: string;
  playerUserIds: { p1: string; p2: string };
  observations: {
    p1: MatchObservation;
    p2: MatchObservation;
    spectator: MatchObservation;
  };
}

export class OrchestratorError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "OrchestratorError";
  }
}

const DEFAULT_MAX_FINISHED_SNAPSHOTS = 500;

export class MatchOrchestrator {
  private readonly rooms = new Map<string, InternalRoom>();
  private readonly activeMatches = new Map<string, ActiveMatchRecord>();
  private readonly finishedSnapshots = new Map<string, FinishedMatchSnapshot>();
  private readonly matchLocks = new Map<string, Promise<unknown>>();
  private readonly connections = new Set<WsConnectionState>();
  private readonly emoteLimiter = new EmoteBurstLimiter(5, 3000);
  private readonly maxFinishedSnapshots: number;
  private readonly recorder: EpisodeRecorder | null;

  constructor(
    private readonly packService: PackService,
    private readonly deckService: DeckService,
    private readonly matchesRepo: MatchesRepo,
    options: {
      maxFinishedSnapshots?: number;
      recorder?: EpisodeRecorder | null;
    } = {},
  ) {
    this.recorder = options.recorder ?? null;
    this.maxFinishedSnapshots = Math.max(
      1,
      options.maxFinishedSnapshots ?? DEFAULT_MAX_FINISHED_SNAPSHOTS,
    );
  }

  getActiveMatchCount(): number {
    return this.activeMatches.size;
  }

  getFinishedSnapshotCount(): number {
    return this.finishedSnapshots.size;
  }

  getMatchLockCount(): number {
    return this.matchLocks.size;
  }

  registerConnection(conn: WsConnectionState): void {
    this.connections.add(conn);
  }

  unregisterConnection(conn: WsConnectionState): void {
    this.connections.delete(conn);
    if (conn.currentRoomCode && conn.user) {
      const room = this.rooms.get(conn.currentRoomCode);
      if (room && room.state.status === "waiting") {
        // Remove disconnected spectator cleanly if no other sockets for that spectator
        const stillConnected = Array.from(this.connections).some(
          (c) =>
            c.currentRoomCode === conn.currentRoomCode &&
            c.user?.id === conn.user?.id,
        );
        if (!stillConnected) {
          const prevLen = room.state.spectators.length;
          room.state.spectators = room.state.spectators.filter(
            (s) => s.userId !== conn.user?.id,
          );
          if (room.state.spectators.length !== prevLen) {
            this.broadcastRoomUpdate(room.state);
          }
        }
      }
    }
  }

  disconnectUserSockets(userId: string, reason = "Account banned"): void {
    for (const conn of Array.from(this.connections)) {
      if (conn.user?.id === userId) {
        try {
          this.sendFrame(conn.socket, {
            type: "error",
            code: "ACCOUNT_BANNED",
            message: reason,
          });
          conn.socket.close(4003, reason);
        } catch {
          // ignore close errors
        }
        this.connections.delete(conn);
      }
    }
  }

  disconnectApiKeySockets(apiKeyId: string, reason = "API key revoked"): void {
    for (const conn of Array.from(this.connections)) {
      if (conn.apiKeyId === apiKeyId) {
        try {
          this.sendFrame(conn.socket, {
            type: "error",
            code: "UNAUTHORIZED",
            message: reason,
          });
          conn.socket.close(4001, reason);
        } catch {
          // ignore close errors
        }
        this.connections.delete(conn);
      }
    }
  }

  listRooms(): RoomState[] {
    return Array.from(this.rooms.values()).map((r) => this.cloneRoom(r.state));
  }

  getRoom(code: string): RoomState | null {
    const r = this.rooms.get(code.toUpperCase());
    return r ? this.cloneRoom(r.state) : null;
  }

  createRoom(
    host: UserRow,
    input: {
      mode: "pvp" | "bot";
      deckId?: string;
      difficulty?: BotDifficulty;
    },
  ): RoomState {
    let code = generateRoomCode();
    while (this.rooms.has(code)) {
      code = generateRoomCode();
    }

    if (input.deckId) {
      const deck = this.deckService.findUsableDeck(input.deckId, host.id);
      if (!deck) {
        throw new OrchestratorError(404, "DECK_NOT_FOUND", "Selected deck not found");
      }
    }

    const p1: RoomParticipant = {
      userId: host.id,
      username: host.username,
      displayName: host.displayName,
      isBot: false,
      side: "p1",
      deckId: input.deckId ?? null,
      ready: false,
    };

    let p2: RoomParticipant | null = null;
    if (input.mode === "bot") {
      const botDeckId = this.deckService.getDefaultPresetDeckId();
      if (!botDeckId) {
        throw new OrchestratorError(
          500,
          "NO_PRESET_DECK",
          "No preset deck available for bot",
        );
      }
      p2 = {
        userId: BOT_SYSTEM_USER_ID,
        username: "bot_system",
        displayName: "OpenDeck Bot",
        isBot: true,
        side: "p2",
        deckId: botDeckId,
        ready: true,
      };
    }

    const room: RoomState = {
      code,
      hostUserId: host.id,
      mode: input.mode,
      status: "waiting",
      matchId: null,
      p1,
      p2,
      spectators: [],
      createdAt: new Date().toISOString(),
    };

    this.rooms.set(code, {
      state: room,
      botDifficulty: input.difficulty ?? "heuristic",
      starting: false,
      lastEpisodeId: null,
    });
    return this.cloneRoom(room);
  }

  joinRoom(
    code: string,
    user: UserRow,
    input: { deckId?: string } = {},
  ): RoomState {
    const entry = this.requireRoomEntry(code);
    const room = entry.state;

    if (input.deckId) {
      const deck = this.deckService.findUsableDeck(input.deckId, user.id);
      if (!deck) {
        throw new OrchestratorError(404, "DECK_NOT_FOUND", "Selected deck not found");
      }
    }

    // Rejoin if already seated
    if (room.p1?.userId === user.id) {
      if (input.deckId && room.status === "waiting" && !entry.starting) {
        room.p1.deckId = input.deckId;
        room.p1.ready = false;
      }
      this.broadcastRoomUpdate(room);
      return this.cloneRoom(room);
    }
    if (room.p2?.userId === user.id) {
      if (input.deckId && room.status === "waiting" && !entry.starting) {
        room.p2.deckId = input.deckId;
        room.p2.ready = false;
      }
      this.broadcastRoomUpdate(room);
      return this.cloneRoom(room);
    }

    if (room.status !== "waiting" || entry.starting) {
      throw new OrchestratorError(
        409,
        "ROOM_IN_PROGRESS",
        "Match already in progress; join as spectator instead",
      );
    }

    const participant: RoomParticipant = {
      userId: user.id,
      username: user.username,
      displayName: user.displayName,
      isBot: false,
      side: null,
      deckId: input.deckId ?? null,
      ready: false,
    };

    if (!room.p1) {
      participant.side = "p1";
      room.p1 = participant;
    } else if (!room.p2) {
      participant.side = "p2";
      room.p2 = participant;
    } else {
      throw new OrchestratorError(409, "ROOM_FULL", "Room already has two players");
    }

    // Remove from spectators if transitioning to player
    room.spectators = room.spectators.filter((s) => s.userId !== user.id);
    this.broadcastRoomUpdate(room);
    return this.cloneRoom(room);
  }

  spectateRoom(code: string, user: UserRow): RoomState {
    const entry = this.requireRoomEntry(code);
    const room = entry.state;

    if (room.p1?.userId === user.id || room.p2?.userId === user.id) {
      return this.cloneRoom(room);
    }

    if (!room.spectators.some((s) => s.userId === user.id)) {
      room.spectators.push({
        userId: user.id,
        username: user.username,
        displayName: user.displayName,
        isBot: false,
        side: null,
        deckId: null,
        ready: false,
      });
    }

    this.broadcastRoomUpdate(room);
    return this.cloneRoom(room);
  }

  addBotToRoom(
    code: string,
    user: UserRow,
    input: { deckId?: string; difficulty?: BotDifficulty } = {},
  ): RoomState {
    const entry = this.requireRoomEntry(code);
    const room = entry.state;

    if (room.hostUserId !== user.id && room.p1?.userId !== user.id) {
      throw new OrchestratorError(
        403,
        "FORBIDDEN",
        "Only the room host can add a bot",
      );
    }
    if (room.status !== "waiting" || entry.starting) {
      throw new OrchestratorError(
        409,
        "ROOM_IN_PROGRESS",
        "Cannot add bot while match is active",
      );
    }
    if (room.p2 && !room.p2.isBot) {
      throw new OrchestratorError(
        409,
        "ROOM_FULL",
        "Player 2 slot is already occupied",
      );
    }

    const chosenDeckId =
      input.deckId ?? this.deckService.getDefaultPresetDeckId();
    if (!chosenDeckId || !this.deckService.findUsableDeck(chosenDeckId)) {
      throw new OrchestratorError(404, "DECK_NOT_FOUND", "Bot deck not found");
    }

    room.mode = "bot";
    entry.botDifficulty = input.difficulty ?? "heuristic";
    room.p2 = {
      userId: BOT_SYSTEM_USER_ID,
      username: "bot_system",
      displayName: "OpenDeck Bot",
      isBot: true,
      side: "p2",
      deckId: chosenDeckId,
      ready: true,
    };

    this.broadcastRoomUpdate(room);
    return this.cloneRoom(room);
  }

  rematchRoom(code: string, user: UserRow): RoomState {
    const entry = this.requireRoomEntry(code);
    const room = entry.state;
    const isPlayer =
      room.p1?.userId === user.id || room.p2?.userId === user.id;
    if (!isPlayer) {
      throw new OrchestratorError(
        403,
        "FORBIDDEN",
        "Only match players can request a rematch",
      );
    }
    if (room.status === "in_match" || entry.starting) {
      throw new OrchestratorError(
        409,
        "MATCH_IN_PROGRESS",
        "Cannot rematch while match is still active",
      );
    }

    if (room.matchId) {
      const active = this.activeMatches.get(room.matchId);
      if (active) {
        disposeMatch(active.session);
        this.activeMatches.delete(room.matchId);
      }
    }

    room.status = "waiting";
    room.matchId = null;
    if (room.p1) room.p1.ready = false;
    if (room.p2) room.p2.ready = room.p2.isBot;

    this.broadcastRoomUpdate(room);
    return this.cloneRoom(room);
  }

  async wsJoinRoom(
    conn: WsConnectionState,
    roomCode: string,
    role: "player" | "spectator",
  ): Promise<void> {
    if (!conn.user) {
      throw new OrchestratorError(401, "UNAUTHORIZED", "Authenticate first");
    }
    const normalized = roomCode.toUpperCase();
    const room =
      role === "spectator"
        ? this.spectateRoom(normalized, conn.user)
        : this.joinRoom(normalized, conn.user);
    conn.currentRoomCode = room.code;

    // Send current room and match state to joining socket if match already started
    this.sendFrame(conn.socket, { type: "room:update", room });
    if (room.matchId) {
      const obs = this.getMatchObservationForUser(room.matchId, conn.user.id);
      if (obs) {
        this.sendFrame(conn.socket, { type: "match:state", observation: obs });
      }
    }
  }

  async wsSelectDeck(
    conn: WsConnectionState,
    roomCode: string | undefined,
    deckId: string,
  ): Promise<void> {
    if (!conn.user) {
      throw new OrchestratorError(401, "UNAUTHORIZED", "Authenticate first");
    }
    const targetCode = (roomCode ?? conn.currentRoomCode ?? "").toUpperCase();
    if (!targetCode) {
      throw new OrchestratorError(400, "NO_ROOM", "Join a room first");
    }
    const entry = this.requireRoomEntry(targetCode);
    const room = entry.state;
    if (room.status !== "waiting" || entry.starting) {
      throw new OrchestratorError(
        409,
        "ROOM_IN_PROGRESS",
        "Cannot change deck after match started",
      );
    }

    const deck = this.deckService.findUsableDeck(deckId, conn.user.id);
    if (!deck) {
      throw new OrchestratorError(404, "DECK_NOT_FOUND", "Deck not found");
    }
    this.requirePlayableDeck(deck, conn.user.id);

    if (room.p1?.userId === conn.user.id) {
      room.p1.deckId = deck.id;
      room.p1.ready = false;
    } else if (room.p2?.userId === conn.user.id) {
      room.p2.deckId = deck.id;
      room.p2.ready = false;
    } else {
      throw new OrchestratorError(403, "NOT_A_PLAYER", "You are not a player in this room");
    }

    this.broadcastRoomUpdate(room);
  }

  async wsSetReady(
    conn: WsConnectionState,
    roomCode: string | undefined,
    ready: boolean,
  ): Promise<void> {
    if (!conn.user) {
      throw new OrchestratorError(401, "UNAUTHORIZED", "Authenticate first");
    }
    const targetCode = (roomCode ?? conn.currentRoomCode ?? "").toUpperCase();
    if (!targetCode) {
      throw new OrchestratorError(400, "NO_ROOM", "Join a room first");
    }
    const entry = this.requireRoomEntry(targetCode);
    const room = entry.state;
    if (room.status !== "waiting") {
      throw new OrchestratorError(
        409,
        "ROOM_IN_PROGRESS",
        "Match has already started",
      );
    }
    if (entry.starting) {
      throw new OrchestratorError(
        409,
        "MATCH_STARTING",
        "Match is currently starting",
      );
    }

    let participant: RoomParticipant | null = null;
    if (room.p1?.userId === conn.user.id) participant = room.p1;
    else if (room.p2?.userId === conn.user.id) participant = room.p2;

    if (!participant) {
      throw new OrchestratorError(403, "NOT_A_PLAYER", "You are not a player in this room");
    }

    if (ready && !participant.deckId) {
      throw new OrchestratorError(
        400,
        "DECK_REQUIRED",
        "Select a valid deck before readying up",
      );
    }
    if (ready && participant.deckId) {
      const deck = this.deckService.findUsableDeck(
        participant.deckId,
        conn.user.id,
      );
      if (!deck) {
        throw new OrchestratorError(404, "DECK_NOT_FOUND", "Deck not found");
      }
      this.requirePlayableDeck(deck, conn.user.id);
    }

    participant.ready = ready;
    this.broadcastRoomUpdate(room);

    if (
      room.status === "waiting" &&
      !entry.starting &&
      room.p1?.ready &&
      room.p2?.ready &&
      room.p1.deckId &&
      room.p2.deckId
    ) {
      await this.startMatchForRoom(entry);
    }
  }

  /**
   * Explicitly leave a room. Unlike an unexpected socket close, this clears a
   * waiting seat and readiness so another player's next action cannot pull the
   * leaver back into the table or start a match they abandoned.
   */
  leaveRoomForUser(code: string, user: UserRow): RoomState | null {
    const normalized = code.toUpperCase();
    const entry = this.rooms.get(normalized);
    if (!entry) {
      this.detachUserFromRoom(normalized, user.id);
      return null;
    }
    const room = entry.state;
    const isPlayer =
      room.p1?.userId === user.id || room.p2?.userId === user.id;
    if (entry.starting && isPlayer) {
      throw new OrchestratorError(
        409,
        "MATCH_STARTING",
        "The match is starting; it cannot be left yet",
      );
    }
    if (room.status === "in_match" && isPlayer) {
      throw new OrchestratorError(
        409,
        "MATCH_IN_PROGRESS",
        "Cannot leave an active match",
      );
    }
    const wasSpectator = room.spectators.some((s) => s.userId === user.id);
    if (!isPlayer && !wasSpectator) {
      this.detachUserFromRoom(normalized, user.id);
      return this.cloneRoom(room);
    }

    const beforeSpectators = room.spectators.length;
    room.spectators = room.spectators.filter((s) => s.userId !== user.id);

    if (room.status !== "in_match") {
      if (room.p1?.userId === user.id) room.p1 = null;
      if (room.p2?.userId === user.id) room.p2 = null;
    }

    const hasHumanPlayer = Boolean(
      (room.p1 && !room.p1.isBot) || (room.p2 && !room.p2.isBot),
    );
    if (!hasHumanPlayer) {
      this.rooms.delete(normalized);
      this.detachAllConnectionsFromRoom(normalized, "Room closed");
      return null;
    }

    if (room.hostUserId === user.id) {
      room.hostUserId = room.p1?.userId ?? room.p2?.userId ?? "";
    }
    // Readiness belongs to the players. A spectator leaving must not unready
    // either seat or delay a match that was already locked in.
    if (isPlayer) {
      if (room.p1) room.p1.ready = false;
      if (room.p2) room.p2.ready = false;
    }

    this.detachUserFromRoom(normalized, user.id);
    if (room.spectators.length !== beforeSpectators || isPlayer) {
      this.broadcastRoomUpdate(room);
    }
    return this.cloneRoom(room);
  }
  async wsLeaveRoom(
    conn: WsConnectionState,
    roomCode: string | undefined,
  ): Promise<void> {
    if (!conn.user) {
      throw new OrchestratorError(401, "UNAUTHORIZED", "Authenticate first");
    }
    const targetCode = (roomCode ?? conn.currentRoomCode ?? "").toUpperCase();
    if (!targetCode) {
      conn.currentRoomCode = null;
      return;
    }
    this.leaveRoomForUser(targetCode, conn.user);
    conn.currentRoomCode = null;
  }
  private detachUserFromRoom(roomCode: string, userId: string): void {
    for (const conn of this.connections) {
      if (conn.currentRoomCode === roomCode && conn.user?.id === userId) {
        conn.currentRoomCode = null;
      }
    }
  }
  private detachAllConnectionsFromRoom(
    roomCode: string,
    reason: string,
  ): void {
    for (const conn of Array.from(this.connections)) {
      if (conn.currentRoomCode !== roomCode) continue;
      conn.currentRoomCode = null;
      try {
        this.sendFrame(conn.socket, {
          type: "error",
          code: "ROOM_CLOSED",
          message: reason,
        });
      } catch {
        // ignore send errors
      }
    }
  }
  private requirePlayableDeck(
    deck: DeckDefinition,
    ownerUserId?: string,
  ): DeckDefinition {
    const validation = this.deckService.validateForPlay(deck, ownerUserId);
    if (!validation.valid) {
      throw new OrchestratorError(
        400,
        "INVALID_DECK",
        this.deckService.describePlayabilityFailure(deck, validation),
      );
    }
    return deck;
  }

  private async startMatchForRoom(entry: InternalRoom): Promise<void> {
    const room = entry.state;
    if (entry.starting || room.status !== "waiting") return;
    if (!room.p1?.deckId || !room.p2?.deckId) return;

    entry.starting = true;
    let session: MatchSession | null = null;
    let episode: EpisodeHandle | null = null;
    try {
      const p1Deck = this.deckService.findUsableDeck(room.p1.deckId, room.p1.userId);
      const p2Deck = this.deckService.findUsableDeck(
        room.p2.deckId,
        room.p2.isBot ? undefined : room.p2.userId,
      );
      if (!p1Deck || !p2Deck) {
        throw new OrchestratorError(400, "INVALID_DECK", "Player deck missing");
      }
      this.requirePlayableDeck(p1Deck, room.p1.userId);
      this.requirePlayableDeck(
        p2Deck,
        room.p2.isBot ? undefined : room.p2.userId,
      );

      const matchId = crypto.randomUUID();
      const seed = crypto.randomBytes(16).toString("hex");

      session = await createMatch({
        matchId,
        mode: room.mode,
        seed,
        firstPlayer: "coin_flip",
        skipMulligan: false,
        registry: this.packService.getRegistry(),
        p1: {
          deckId: p1Deck.id,
          displayName: room.p1.displayName,
          leaderCardId: p1Deck.leaderCardId,
          cardIds: p1Deck.cardIds,
        },
        p2: {
          deckId: p2Deck.id,
          displayName: room.p2.displayName,
          leaderCardId: p2Deck.leaderCardId,
          cardIds: p2Deck.cardIds,
        },
      });

      episode =
        this.recorder?.startEpisode({
          session,
          kind: room.mode === "bot" ? "bot" : "pvp",
          seed,
          createOptions: {
            firstPlayer: "coin_flip",
            skipMulligan: false,
            mode: room.mode,
          },
          registry: session.registry,
          seats: [
            {
              seat: "p1",
              role: "human",
              userId: room.p1.userId,
              deckId: p1Deck.id,
              leaderCardId: p1Deck.leaderCardId,
              cardIds: p1Deck.cardIds,
            },
            {
              seat: "p2",
              role: room.p2.isBot ? "bot" : "human",
              userId: room.p2.isBot ? undefined : room.p2.userId,
              deckId: p2Deck.id,
              leaderCardId: p2Deck.leaderCardId,
              cardIds: p2Deck.cardIds,
              botPolicy: room.p2.isBot ? entry.botDifficulty : undefined,
              botDifficulty: room.p2.isBot ? entry.botDifficulty : undefined,
            },
          ],
          parentEpisodeId: entry.lastEpisodeId,
        }) ?? null;
      if (episode) entry.lastEpisodeId = episode.episodeId;

      const record: ActiveMatchRecord = {
        matchId,
        roomCode: room.code,
        seed,
        mode: room.mode,
        botDifficulty: entry.botDifficulty,
        playerUserIds: { p1: room.p1.userId, p2: room.p2.userId },
        session,
        episode,
      };

      this.matchesRepo.createActiveMatch({
        id: matchId,
        roomCode: room.code,
        mode: room.mode,
        seed,
        startedAt: session.startedAt,
      });
      this.activeMatches.set(matchId, record);

      room.status = "in_match";
      room.matchId = matchId;
      this.broadcastRoomUpdate(room);

      await this.withMatchLock(matchId, async () => {
        // Let bot act immediately if bot can act (e.g. mulligan)
        if (record.mode === "bot") {
          this.runBotLoopSync(record);
        }
        this.broadcastMatchState(record);
        if (record.session.phase === "finished") {
          this.finalizeMatch(record);
        }
      });
    } catch (err) {
      if (session) {
        if (episode) {
          this.recorder?.interruptEpisode(episode, "match_start_failed", session);
        }
        this.activeMatches.delete(session.matchId);
        if (!session.disposed) {
          disposeMatch(session);
        }
      }
      throw err;
    } finally {
      entry.starting = false;
    }
  }

  getMatchObservationForUser(
    matchId: string,
    userId: string,
  ): MatchObservation | null {
    const active = this.activeMatches.get(matchId);
    if (active) {
      const viewerSide = this.resolveViewerSide(active.playerUserIds, userId);
      return getObservation(active.session, viewerSide);
    }

    const snapshot = this.finishedSnapshots.get(matchId);
    if (snapshot) {
      // Touch for LRU ordering
      this.finishedSnapshots.delete(matchId);
      this.finishedSnapshots.set(matchId, snapshot);
      const viewerSide = this.resolveViewerSide(snapshot.playerUserIds, userId);
      return snapshot.observations[viewerSide];
    }

    return null;
  }

  async submitMatchAction(
    matchId: string,
    user: UserRow,
    action: MatchActionInput,
  ): Promise<{ observation: MatchObservation; events: MatchEvent[] }> {
    return this.withMatchLock(matchId, async () => {
      const record = this.activeMatches.get(matchId);
      if (!record) {
        if (this.finishedSnapshots.has(matchId)) {
          throw new OrchestratorError(
            409,
            "MATCH_FINISHED",
            "Match has already finished",
          );
        }
        throw new OrchestratorError(404, "MATCH_NOT_FOUND", "Match not found");
      }

      const callerSide = this.resolvePlayerSide(record.playerUserIds, user.id);
      if (!callerSide) {
        throw new OrchestratorError(
          403,
          "NOT_A_PLAYER",
          "Only active match players can submit actions",
        );
      }

      const prevEventCount = record.session.events.length;
      const decision =
        record.episode && this.recorder
          ? this.recorder.captureDecision(record.session, record.episode)
          : null;
      let result: { observation: MatchObservation; events: MatchEvent[] };
      try {
        result = applyAction(record.session, callerSide, action);
      } catch (err) {
        if (err instanceof EngineError) {
          throw new OrchestratorError(400, err.code, err.message);
        }
        throw err;
      }

      const humanRawEvents = record.session.events.slice(prevEventCount);
      if (record.episode && this.recorder) {
        this.recorder.recordStep(record.episode, decision, {
          session: record.session,
          seat: callerSide,
          actorKind: "human",
          stepKind: "action",
          action,
        });
      }
      this.broadcastMatchEvents(record, humanRawEvents);

      if (record.mode === "bot" && record.session.phase !== "finished") {
        const botEvents = this.runBotLoopSync(record);
        if (botEvents.length > 0) {
          this.broadcastMatchEvents(record, botEvents);
        }
      }

      this.broadcastMatchState(record);

      if (record.session.phase === "finished") {
        this.finalizeMatch(record);
      }

      // Return caller-scoped latest observation (including any bot progression)
      const latestObs =
        this.getMatchObservationForUser(matchId, user.id) ?? result.observation;
      return {
        observation: latestObs,
        events: result.events,
      };
    });
  }

  handleMatchEmote(
    conn: WsConnectionState,
    matchId: string,
    emoteId: string,
  ): void {
    if (!conn.user) {
      throw new OrchestratorError(401, "UNAUTHORIZED", "Authenticate first");
    }

    const emote = this.packService.getRegistry().emotes.get(emoteId);
    if (!emote) {
      throw new OrchestratorError(404, "UNKNOWN_EMOTE", `Unknown emote: ${emoteId}`);
    }

    const active = this.activeMatches.get(matchId);
    let roomCode: string | null = active?.roomCode ?? null;
    let viewerSide: ViewerSide = "spectator";

    if (active) {
      viewerSide = this.resolveViewerSide(active.playerUserIds, conn.user.id);
    } else {
      // Also allow emotes in room right after finish if room exists
      for (const r of this.rooms.values()) {
        if (r.state.matchId === matchId) {
          roomCode = r.state.code;
          if (r.state.p1?.userId === conn.user.id) viewerSide = "p1";
          else if (r.state.p2?.userId === conn.user.id) viewerSide = "p2";
          break;
        }
      }
    }

    if (!roomCode) {
      throw new OrchestratorError(404, "MATCH_NOT_FOUND", "Match not found");
    }

    // Verify membership in room
    const room = this.rooms.get(roomCode)?.state;
    const isMember =
      room &&
      (room.p1?.userId === conn.user.id ||
        room.p2?.userId === conn.user.id ||
        room.spectators.some((s) => s.userId === conn.user?.id));
    if (!isMember) {
      throw new OrchestratorError(403, "FORBIDDEN", "Join the room to send emotes");
    }

    if (!this.emoteLimiter.consume(conn.user.id)) {
      throw new OrchestratorError(
        429,
        "RATE_LIMITED",
        "Emote burst limit reached; please wait a moment",
      );
    }

    if (active && !active.session.disposed && (viewerSide === "p1" || viewerSide === "p2")) {
      active.session.telemetry[viewerSide].emotesSent += 1;
    }

    const frame: WsServerFrame = {
      type: "match:emote",
      matchId,
      side: viewerSide,
      senderName: conn.user.displayName,
      emoteId,
      timestamp: new Date().toISOString(),
    };
    this.broadcastToRoom(roomCode, () => frame);
  }

  private runBotLoopSync(record: ActiveMatchRecord): MatchEvent[] {
    const collected: MatchEvent[] = [];
    const botSide: PlayerSide = "p2";

    for (let step = 0; step < 200; step++) {
      if (record.session.phase === "finished") break;

      const canActInMulligan =
        record.session.phase === "mulligan" &&
        !record.session.sides[botSide].mulliganFinished;
      const canActInPlaying =
        record.session.phase === "playing" &&
        record.session.activeSide === botSide &&
        !record.session.sides[botSide].passed;

      if (!canActInMulligan && !canActInPlaying) {
        break;
      }

      const botObs = getObservation(record.session, botSide);
      const decision =
        record.episode && this.recorder
          ? this.recorder.captureDecision(record.session, record.episode)
          : null;
      const botAction = chooseBotAction(botObs, botSide, record.botDifficulty);
      if (!botAction) break;

      const prevCount = record.session.events.length;
      applyAction(record.session, botSide, botAction);
      const newEvts = record.session.events.slice(prevCount);
      if (record.episode && this.recorder) {
        this.recorder.recordStep(record.episode, decision, {
          session: record.session,
          seat: botSide,
          actorKind: "bot",
          stepKind: "action",
          action: botAction,
        });
      }
      collected.push(...newEvts);
    }

    return collected;
  }

  private finalizeMatch(record: ActiveMatchRecord): void {
    const summary = extractMatchTelemetry(record.session);
    const snapshot: FinishedMatchSnapshot = {
      matchId: record.matchId,
      playerUserIds: record.playerUserIds,
      observations: {
        p1: getObservation(record.session, "p1"),
        p2: getObservation(record.session, "p2"),
        spectator: getObservation(record.session, "spectator"),
      },
    };
    if (this.finishedSnapshots.has(record.matchId)) {
      this.finishedSnapshots.delete(record.matchId);
    }
    this.finishedSnapshots.set(record.matchId, snapshot);
    while (this.finishedSnapshots.size > this.maxFinishedSnapshots) {
      const oldestKey = this.finishedSnapshots.keys().next().value;
      if (oldestKey === undefined) break;
      this.finishedSnapshots.delete(oldestKey);
    }

    // Commit the dataset outcome before any stats work. A stats failure must
    // not leave a finished game labelled active/interrupted later.
    if (record.episode && this.recorder) {
      this.recorder.finishEpisode(record.episode, record.session);
    }

    this.matchesRepo.finalizeMatchAndStats({
      summary,
      roomCode: record.roomCode,
      seed: record.seed,
      playerUserIds: record.playerUserIds,
    });

    const roomEntry = this.rooms.get(record.roomCode);
    if (roomEntry) {
      roomEntry.state.status = "finished";
      if (record.episode) roomEntry.lastEpisodeId = record.episode.episodeId;
      this.broadcastRoomUpdate(roomEntry.state);
    }

    disposeMatch(record.session);
    this.activeMatches.delete(record.matchId);
    this.matchLocks.delete(record.matchId);
  }

  private broadcastRoomUpdate(room: RoomState): void {
    const cloned = this.cloneRoom(room);
    this.broadcastToRoom(room.code, () => ({
      type: "room:update",
      room: cloned,
    }));
  }

  private broadcastMatchState(record: ActiveMatchRecord): void {
    const obsByViewer: Record<ViewerSide, MatchObservation> = {
      p1: getObservation(record.session, "p1"),
      p2: getObservation(record.session, "p2"),
      spectator: getObservation(record.session, "spectator"),
    };
    this.broadcastToRoom(record.roomCode, (conn) => {
      const viewer = conn.user
        ? this.resolveViewerSide(record.playerUserIds, conn.user.id)
        : "spectator";
      return {
        type: "match:state",
        observation: obsByViewer[viewer],
      };
    });
  }

  private broadcastMatchEvents(
    record: ActiveMatchRecord,
    rawEvents: MatchEvent[],
  ): void {
    if (rawEvents.length === 0) return;
    const byViewer: Record<ViewerSide, MatchEvent[]> = {
      p1: rawEvents.map((e) => redactEventForViewer(e, "p1")),
      p2: rawEvents.map((e) => redactEventForViewer(e, "p2")),
      spectator: rawEvents.map((e) => redactEventForViewer(e, "spectator")),
    };
    this.broadcastToRoom(record.roomCode, (conn) => {
      const viewer = conn.user
        ? this.resolveViewerSide(record.playerUserIds, conn.user.id)
        : "spectator";
      return {
        type: "match:events",
        matchId: record.matchId,
        events: byViewer[viewer],
      };
    });
  }

  private broadcastToRoom(
    roomCode: string,
    buildFrame: (conn: WsConnectionState) => WsServerFrame,
  ): void {
    for (const conn of this.connections) {
      if (conn.currentRoomCode === roomCode && conn.socket.readyState === 1) {
        this.sendFrame(conn.socket, buildFrame(conn));
      }
    }
  }

  private sendFrame(socket: WsSocketLike, frame: WsServerFrame): void {
    if (socket.readyState !== 1) return;
    socket.send(JSON.stringify(frame));
  }

  private resolvePlayerSide(
    playerUserIds: { p1: string; p2: string },
    userId: string,
  ): PlayerSide | null {
    if (playerUserIds.p1 === userId) return "p1";
    if (playerUserIds.p2 === userId) return "p2";
    return null;
  }

  private resolveViewerSide(
    playerUserIds: { p1: string; p2: string },
    userId: string,
  ): ViewerSide {
    if (playerUserIds.p1 === userId) return "p1";
    if (playerUserIds.p2 === userId) return "p2";
    return "spectator";
  }

  private requireRoomEntry(code: string): InternalRoom {
    const entry = this.rooms.get(code.toUpperCase());
    if (!entry) {
      throw new OrchestratorError(404, "ROOM_NOT_FOUND", `Room not found: ${code}`);
    }
    return entry;
  }

  private cloneRoom(room: RoomState): RoomState {
    return {
      ...room,
      p1: room.p1 ? { ...room.p1 } : null,
      p2: room.p2 ? { ...room.p2 } : null,
      spectators: room.spectators.map((s) => ({ ...s })),
    };
  }

  private withMatchLock<T>(matchId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.matchLocks.get(matchId) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    const tail = next.catch(() => undefined);
    this.matchLocks.set(matchId, tail);
    void tail.finally(() => {
      if (this.matchLocks.get(matchId) === tail) {
        this.matchLocks.delete(matchId);
      }
    });
    return next;
  }

  disposeAll(): void {
    for (const record of this.activeMatches.values()) {
      if (record.episode && this.recorder) {
        this.recorder.interruptEpisode(
          record.episode,
          "server_shutdown",
          record.session,
        );
      }
      disposeMatch(record.session);
    }
    this.activeMatches.clear();
    this.matchLocks.clear();
    for (const conn of Array.from(this.connections)) {
      try {
        conn.socket.close(1001, "Server shutting down");
      } catch {
        // ignore
      }
    }
    this.connections.clear();
  }
}
