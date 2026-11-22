import { create } from "zustand";
import type {
  CardDefinition,
  CreateDeckRequest,
  DeckDefinition,
  Emote,
  MatchActionInput,
  MatchEvent,
  MatchObservation,
  PackManifest,
  PublicUser,
  RoomState,
  UpdateDeckRequest,
  UserStatsResponse,
  WsServerFrame,
} from "@opendeck/shared";
import { api, ApiError } from "./api.js";
import { getPresentationSettings } from "./effects/presentation.js";
import {
  findSelection,
  pendingActionHasOwnEvent,
  pendingActionResolved,
  type CardDefinitionIndex,
  type PendingActionState,
  type Selection,
} from "./game.js";
import {
  MatchSocket,
  type ConnectionStatus,
} from "./ws.js";

const ROOM_STORAGE_KEY = "opendeck.roomCode";
const ROOM_ROLE_STORAGE_KEY = "opendeck.roomRole";
const SELECTED_DECK_STORAGE_PREFIX = "opendeck.selectedDeck";

type RoomRole = "player" | "spectator";

function readRoomRole(): RoomRole {
  try {
    return window.localStorage.getItem(ROOM_ROLE_STORAGE_KEY) === "spectator"
      ? "spectator"
      : "player";
  } catch {
    return "player";
  }
}

function writeRoomRole(role: RoomRole | null): void {
  try {
    if (role) {
      window.localStorage.setItem(ROOM_ROLE_STORAGE_KEY, role);
    } else {
      window.localStorage.removeItem(ROOM_ROLE_STORAGE_KEY);
    }
  } catch {
    // A blocked storage API must not break room recovery.
  }
}

function selectedDeckKey(userId: string | null | undefined): string {
  return `${SELECTED_DECK_STORAGE_PREFIX}.${userId ?? "anon"}`;
}

function readSelectedDeckId(userId: string | null | undefined): string | null {
  try {
    return window.localStorage.getItem(selectedDeckKey(userId));
  } catch {
    return null;
  }
}

function writeSelectedDeckId(
  userId: string | null | undefined,
  deckId: string | null,
): void {
  try {
    if (deckId) {
      window.localStorage.setItem(selectedDeckKey(userId), deckId);
    } else {
      window.localStorage.removeItem(selectedDeckKey(userId));
    }
  } catch {
    // A blocked storage API must not break deck selection.
  }
}

export interface Notice {
  kind: "info" | "error";
  message: string;
}

export interface EmoteBubble {
  id: string;
  side: "p1" | "p2" | "spectator";
  senderName: string;
  emoteId: string;
  createdAt: number;
}

export interface EmoteWithPack extends Emote {
  packId: string;
}

interface AppState {
  authStatus: "booting" | "anon" | "authed";
  user: PublicUser | null;
  pendingUser: PublicUser | null;
  pendingMessage: string | null;
  restoringRoom: boolean;
  notice: Notice | null;

  wsStatus: ConnectionStatus;
  packs: PackManifest[];
  cards: CardDefinitionIndex;
  decks: DeckDefinition[];
  stats: UserStatsResponse | null;
  statsStatus: "idle" | "loading" | "ready" | "error";
  statsError: string | null;
  emotes: EmoteWithPack[];
  selectedDeckId: string | null;
  rooms: RoomState[];
  room: RoomState | null;
  roomRole: RoomRole | null;
  observation: MatchObservation | null;
  events: MatchEvent[];
  selection: Selection | null;
  actionPending: boolean;
  roomBusy: boolean;
  emoteBubbles: EmoteBubble[];

  boot(): Promise<void>;
  login(username: string, password: string): Promise<void>;
  register(input: {
    username: string;
    displayName: string;
    password: string;
    inviteCode?: string;
  }): Promise<void>;
  logout(): Promise<void>;
  clearPending(): void;
  loadCatalog(): Promise<void>;
  refreshRooms(): Promise<void>;
  selectDeck(deckId: string): void;
  createDeck(input: CreateDeckRequest): Promise<DeckDefinition>;
  updateDeck(deckId: string, input: UpdateDeckRequest): Promise<DeckDefinition>;
  deleteDeck(deckId: string): Promise<void>;
  loadStats(): Promise<void>;
  createRoom(): Promise<void>;
  joinRoom(code: string): Promise<void>;
  spectateRoom(code: string): Promise<void>;
  enterRoom(room: RoomState, role?: RoomRole): void;
  refreshMatch(matchId: string): Promise<void>;
  toggleReady(): void;
  rematch(): Promise<void>;
  leaveRoom(): Promise<void>;
  sendAction(action: MatchActionInput): Promise<void>;
  submitActionViaRest(action: MatchActionInput, matchId: string): Promise<void>;
  selectSelection(selection: Selection | null): void;
  sendEmote(emoteId: string): void;
  dismissEmote(id: string): void;
  dismissNotice(): void;
  notify(kind: Notice["kind"], message: string): void;
}

let socket: MatchSocket | null = null;
let bootPromise: Promise<void> | null = null;
let joinedRoomCode: string | null = null;
let joinedRoomRole: RoomRole = "player";
let pendingLeave: { code: string; promise: Promise<void> } | null = null;
let actionTimer: number | null = null;
let roomBusyTimer: number | null = null;
let noticeTimer: number | null = null;
let restoreTimer: number | null = null;
let ignoredRoomCode: string | null = null;

let pendingAction: PendingActionState | null = null;

function clearActionTimer(): void {
  if (actionTimer !== null) {
    window.clearTimeout(actionTimer);
    actionTimer = null;
  }
}
function clearRestoreTimer(): void {
  if (restoreTimer !== null) {
    window.clearTimeout(restoreTimer);
    restoreTimer = null;
  }
}
function clearPendingAction(): void {
  pendingAction = null;
  clearActionTimer();
}

function clearRoomBusyTimer(): void {
  if (roomBusyTimer !== null) {
    window.clearTimeout(roomBusyTimer);
    roomBusyTimer = null;
  }
}

function mergeEvents(existing: MatchEvent[], incoming: MatchEvent[]): MatchEvent[] {
  if (incoming.length === 0) return existing;
  const bySeq = new Map<number, MatchEvent>();
  for (const event of existing) bySeq.set(event.seq, event);
  for (const event of incoming) bySeq.set(event.seq, event);
  return [...bySeq.values()]
    .sort((a, b) => a.seq - b.seq)
    .slice(-140);
}

function errorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 0) return err.message;
    return err.message;
  }
  if (err instanceof Error) return err.message;
  return "Something went wrong at the table.";
}

async function waitForPendingLeave(code: string): Promise<void> {
  if (pendingLeave?.code === code) {
    await pendingLeave.promise;
  }
}


export const useAppStore = create<AppState>()((set, get) => {
  function applyObservation(observation: MatchObservation): void {
    const resolved =
      !pendingAction || pendingActionResolved(pendingAction, observation);
    if (resolved) clearPendingAction();
    const current = get().observation;
    const sameMatch = current?.matchId === observation.matchId;
    const nextEvents = mergeEvents(
      sameMatch ? get().events : [],
      observation.recentEvents ?? [],
    );
    const nextSelection =
      sameMatch && observation.phase !== "mulligan"
        ? findSelection(observation, get().selection)
        : null;
    set({
      observation,
      events: nextEvents,
      selection: nextSelection,
      ...(resolved ? { actionPending: false } : {}),
    });
  }

  function notify(kind: Notice["kind"], message: string): void {
    if (noticeTimer !== null) window.clearTimeout(noticeTimer);
    set({ notice: { kind, message } });
    noticeTimer = window.setTimeout(() => {
      noticeTimer = null;
      if (get().notice?.message === message) set({ notice: null });
    }, 6400);
  }

  function handleRoomUpdate(room: RoomState): void {
    if (joinedRoomCode && room.code !== joinedRoomCode) {
      // A late frame from a room this browser already left must not pull the
      // player or spectator into the old table after a rejoin elsewhere.
      return;
    }
    if (
      ignoredRoomCode === room.code &&
      get().room === null &&
      joinedRoomCode === null
    ) {
      return;
    }
    clearRestoreTimer();
    clearRoomBusyTimer();
    const observation = get().observation;
    const newMatch = Boolean(
      room.matchId && observation?.matchId !== room.matchId,
    );
    joinedRoomCode = room.code;
    ignoredRoomCode = null;
    window.localStorage.setItem(ROOM_STORAGE_KEY, room.code);
    if (newMatch || !room.matchId) {
      clearPendingAction();
    }
    set({
      room,
      restoringRoom: false,
      roomBusy: false,
      ...(newMatch
        ? {
            observation: null,
            events: [],
            selection: null,
            actionPending: false,
          }
        : {}),
      ...(room.matchId
        ? {}
        : {
            observation: null,
            events: [],
            selection: null,
            actionPending: false,
            emoteBubbles: [],
          }),
    });
    if (newMatch && room.matchId) {
      void get().refreshMatch(room.matchId);
    }
  }

  function handleFrame(frame: WsServerFrame): void {
    switch (frame.type) {
      case "auth:ok":
        return;
      case "room:update":
        handleRoomUpdate(frame.room);
        return;
      case "match:state":
        {
          const room = get().room;
          if (
            !room?.matchId ||
            frame.observation.matchId !== room.matchId
          ) {
            return;
          }
          applyObservation(frame.observation);
        }
        return;
      case "match:events": {
        const current = get().observation;
        const room = get().room;
        if (!room?.matchId || !current) return;
        if (frame.matchId && frame.matchId !== current.matchId) return;
        set({ events: mergeEvents(get().events, frame.events) });
        return;
      }
      case "match:emote": {
        const room = get().room;
        const observation = get().observation;
        if (!room || !observation) return;
        if (frame.matchId && frame.matchId !== observation.matchId) return;
        if (
          getPresentationSettings().emotesMuted &&
          frame.side !== observation.viewerSide
        ) {
          return;
        }
        const bubble: EmoteBubble = {
          id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
          side: frame.side,
          senderName: frame.senderName,
          emoteId: frame.emoteId,
          createdAt: Date.now(),
        };
        set({ emoteBubbles: [...get().emoteBubbles, bubble].slice(-4) });
        window.setTimeout(() => {
          get().dismissEmote(bubble.id);
        }, 5200);
        return;
      }
      case "error": {
        clearPendingAction();
        clearRestoreTimer();
        clearRoomBusyTimer();
        set({ actionPending: false, roomBusy: false });
        if (frame.code === "UNAUTHORIZED" || frame.code === "ACCOUNT_BANNED") {
          pendingAction = null;
          ignoredRoomCode = null;
          socket?.stop();
          socket = null;
          joinedRoomCode = null;
          joinedRoomRole = "player";
          writeRoomRole(null);
          window.localStorage.removeItem(ROOM_STORAGE_KEY);
          set({
            authStatus: "anon",
            user: null,
            room: null,
            roomRole: null,
            observation: null,
            events: [],
            selection: null,
            decks: [],
            selectedDeckId: null,
            stats: null,
            statsStatus: "idle",
            statsError: null,
            restoringRoom: false,
            wsStatus: "stopped",
            notice: {
              kind: "error",
              message:
                frame.code === "ACCOUNT_BANNED"
                  ? "This account is banned."
                  : "Your session expired. Sign in again.",
            },
          });
          return;
        }
        if (
          frame.code === "ROOM_NOT_FOUND" ||
          frame.code === "ROOM_IN_PROGRESS" ||
          frame.code === "ROOM_FULL" ||
          frame.code === "ROOM_CLOSED"
        ) {
          joinedRoomCode = null;
          joinedRoomRole = "player";
          writeRoomRole(null);
          window.localStorage.removeItem(ROOM_STORAGE_KEY);
          set({
            room: null,
            roomRole: null,
            observation: null,
            events: [],
            selection: null,
            restoringRoom: false,
          });
          socket?.stop();
          socket = null;
          connectSocket();
          notify(
            frame.code === "ROOM_CLOSED" ? "info" : "error",
            frame.message,
          );
          void get().refreshRooms().catch(() => undefined);
          return;
        }
        if (get().restoringRoom) {
          joinedRoomCode = null;
          joinedRoomRole = "player";
          writeRoomRole(null);
          window.localStorage.removeItem(ROOM_STORAGE_KEY);
          set({
            restoringRoom: false,
            room: null,
            roomRole: null,
            observation: null,
            events: [],
            selection: null,
          });
          socket?.stop();
          socket = null;
          connectSocket();
          void get().refreshRooms().catch(() => undefined);
        }
        notify("error", frame.message);
        return;
      }
    }
  }

  function connectSocket(): void {
    socket?.stop();
    socket = new MatchSocket({
      onFrame: handleFrame,
      onStatus: (status) => set({ wsStatus: status }),
      onOpen: () => {
        const roomCode = joinedRoomCode ?? get().room?.code ?? null;
        if (roomCode) {
          socket?.send({
            type: "room:join",
            roomCode,
            role: joinedRoomRole,
          });
        }
      },
      onFatal: (code, reason) => {
        socket = null;
        joinedRoomCode = null;
        joinedRoomRole = "player";
        ignoredRoomCode = null;
        clearRestoreTimer();
        clearPendingAction();
        writeRoomRole(null);
        window.localStorage.removeItem(ROOM_STORAGE_KEY);
        set({
          authStatus: "anon",
          user: null,
          room: null,
          roomRole: null,
          observation: null,
          events: [],
          selection: null,
          decks: [],
          selectedDeckId: null,
          stats: null,
          statsStatus: "idle",
          statsError: null,
          actionPending: false,
          restoringRoom: false,
          wsStatus: "stopped",
          notice: {
            kind: "error",
            message:
              code === 4003
                ? reason || "This account is banned."
                : "Your session expired. Sign in again.",
          },
        });
      },
    });
    socket.connect();
  }
  function beginRestoreTimeout(roomCode: string): void {
    clearRestoreTimer();
    restoreTimer = window.setTimeout(() => {
      restoreTimer = null;
      if (!get().restoringRoom) return;
      ignoredRoomCode = roomCode;
      joinedRoomCode = null;
      joinedRoomRole = "player";
      writeRoomRole(null);
      window.localStorage.removeItem(ROOM_STORAGE_KEY);
      socket?.stop();
      socket = null;
      connectSocket();
      set({
        restoringRoom: false,
        room: null,
        roomRole: null,
        observation: null,
        events: [],
        selection: null,
        actionPending: false,
        notice: {
          kind: "info",
          message:
            "Could not rejoin the remembered table. You are back in the lobby.",
        },
      });
      void get().refreshRooms().catch(() => undefined);
    }, 8000);
  }

  async function finishAuth(user: PublicUser, restoreRoom: boolean): Promise<void> {
    clearPendingAction();
    clearRestoreTimer();
    joinedRoomCode = restoreRoom
      ? window.localStorage.getItem(ROOM_STORAGE_KEY)
      : null;
    joinedRoomRole = restoreRoom ? readRoomRole() : "player";
    ignoredRoomCode = null;
    if (!restoreRoom) {
      writeRoomRole(null);
      window.localStorage.removeItem(ROOM_STORAGE_KEY);
    }
    set({
      authStatus: "authed",
      user,
      pendingUser: null,
      pendingMessage: null,
      notice: null,
      restoringRoom: Boolean(restoreRoom && joinedRoomCode),
      room: null,
      roomRole: joinedRoomCode ? joinedRoomRole : null,
      observation: null,
      events: [],
      selection: null,
      actionPending: false,
      decks: [],
      selectedDeckId: null,
      stats: null,
      statsStatus: "idle",
      statsError: null,
    });
    connectSocket();
    if (joinedRoomCode) beginRestoreTimeout(joinedRoomCode);
    try {
      await get().loadCatalog();
    } catch (err) {
      notify("error", errorMessage(err));
    }
    if (!restoreRoom) {
      await get().refreshRooms().catch(() => undefined);
    }
  }

  return {
    authStatus: "booting",
    user: null,
    pendingUser: null,
    pendingMessage: null,
    restoringRoom: false,
    notice: null,
    wsStatus: "stopped",
    packs: [],
    cards: {},
    decks: [],
    stats: null,
    statsStatus: "idle",
    statsError: null,
    emotes: [],
    selectedDeckId: null,
    rooms: [],
    room: null,
    roomRole: null,
    observation: null,
    events: [],
    selection: null,
    actionPending: false,
    roomBusy: false,
    emoteBubbles: [],

    boot: async () => {
      if (bootPromise) return bootPromise;
      bootPromise = (async () => {
        try {
          const { user } = await api.me();
          await finishAuth(user, true);
        } catch (err) {
          if (err instanceof ApiError && err.status === 401) {
            set({ authStatus: "anon" });
            return;
          }
          set({ authStatus: "anon" });
          notify("error", errorMessage(err));
        }
      })();
      return bootPromise;
    },

    login: async (username, password) => {
      try {
        const { user } = await api.login(username, password);
        await finishAuth(user, false);
      } catch (err) {
        if (err instanceof ApiError && err.code === "ACCOUNT_PENDING") {
          set({
            authStatus: "anon",
            pendingMessage:
              "This account is waiting for the table keeper's approval.",
          });
          return;
        }
        throw err;
      }
    },

    register: async (input) => {
      const { user } = await api.register(input);
      if (user.status === "pending") {
        set({
          authStatus: "anon",
          pendingUser: user,
          pendingMessage: "Your request has reached the table keeper.",
        });
        return;
      }
      await finishAuth(user, false);
    },

    logout: async () => {
      socket?.stop();
      socket = null;
      joinedRoomCode = null;
      joinedRoomRole = "player";
      ignoredRoomCode = null;
      clearRestoreTimer();
      clearPendingAction();
      writeRoomRole(null);
      window.localStorage.removeItem(ROOM_STORAGE_KEY);
      try {
        await api.logout();
      } catch {
        // Logging out locally is still useful if the session already expired.
      }
      bootPromise = Promise.resolve();
      set({
        authStatus: "anon",
        user: null,
        pendingUser: null,
        pendingMessage: null,
        restoringRoom: false,
        rooms: [],
        room: null,
        roomRole: null,
        observation: null,
        events: [],
        selection: null,
        packs: [],
        cards: {},
        decks: [],
        stats: null,
        statsStatus: "idle",
        statsError: null,
        emotes: [],
        selectedDeckId: null,
        wsStatus: "stopped",
        emoteBubbles: [],
        notice: null,
        actionPending: false,
        roomBusy: false,
      });
    },

    clearPending: () => set({ pendingUser: null, pendingMessage: null }),

    loadCatalog: async () => {
      const packsResponse = await api.packs();
      const cards = Object.fromEntries(
        packsResponse.cards.map((card) => [card.id, card]),
      );
      const emotes = packsResponse.packs.flatMap((pack) =>
        pack.emotes.map((emote) => ({ ...emote, packId: pack.id })),
      );
      let decks = packsResponse.presetDecks;
      try {
        const decksResponse = await api.decks();
        if (decksResponse.decks.length > 0) decks = decksResponse.decks;
      } catch {
        // Presets still let the player start even if the cabinet list fails.
      }
      const userId = get().user?.id;
      const current = get().selectedDeckId;
      const remembered = readSelectedDeckId(userId);
      const selectedDeckId =
        current && decks.some((deck) => deck.id === current)
          ? current
          : remembered && decks.some((deck) => deck.id === remembered)
            ? remembered
            : (decks[0]?.id ?? null);
      writeSelectedDeckId(userId, selectedDeckId);
      set({
        packs: packsResponse.packs,
        cards,
        decks,
        emotes,
        selectedDeckId,
      });
    },

    refreshRooms: async () => {
      const { rooms } = await api.rooms();
      set({ rooms });
    },

    selectDeck: (deckId) => {
      writeSelectedDeckId(get().user?.id, deckId);
      set({ selectedDeckId: deckId });
      const room = get().room;
      if (room && room.status === "waiting") {
        clearRoomBusyTimer();
        const sent = socket?.send({
          type: "room:select_deck",
          roomCode: room.code,
          deckId,
        });
        if (!sent) {
          notify("error", "Reconnecting. Pick your deck again in a moment.");
          return;
        }
        set({ roomBusy: true });
        roomBusyTimer = window.setTimeout(() => {
          roomBusyTimer = null;
          if (get().roomBusy) set({ roomBusy: false });
        }, 5000);
      }
    },

    createDeck: async (input) => {
      const { deck } = await api.createDeck(input);
      writeSelectedDeckId(get().user?.id, deck.id);
      set({ decks: [...get().decks, deck], selectedDeckId: deck.id });
      return deck;
    },

    updateDeck: async (deckId, input) => {
      const { deck } = await api.updateDeck(deckId, input);
      set({
        decks: get().decks.map((entry) => (entry.id === deck.id ? deck : entry)),
      });
      return deck;
    },

    deleteDeck: async (deckId) => {
      await api.deleteDeck(deckId);
      const decks = get().decks.filter((deck) => deck.id !== deckId);
      const selectedDeckId =
        get().selectedDeckId === deckId
          ? (decks[0]?.id ?? null)
          : get().selectedDeckId;
      writeSelectedDeckId(get().user?.id, selectedDeckId);
      set({ decks, selectedDeckId });
    },

    loadStats: async () => {
      set({ statsStatus: "loading", statsError: null });
      try {
        const stats = await api.stats();
        set({ stats, statsStatus: "ready", statsError: null });
      } catch (err) {
        set({ statsStatus: "error", statsError: errorMessage(err) });
      }
    },

    createRoom: async () => {
      const deckId = get().selectedDeckId;
      if (!deckId) {
        notify("error", "Choose a deck before opening a table.");
        return;
      }
      const { room } = await api.createRoom(deckId);
      get().enterRoom(room, "player");
    },

    joinRoom: async (code) => {
      const trimmed = code.trim().toUpperCase();
      if (trimmed.length === 0) {
        notify("error", "Enter the room code.");
        return;
      }
      await waitForPendingLeave(trimmed);
      const { room } = await api.joinRoom(
        trimmed,
        get().selectedDeckId ?? undefined,
      );
      get().enterRoom(room, "player");
    },

    spectateRoom: async (code) => {
      const trimmed = code.trim().toUpperCase();
      if (trimmed.length === 0) {
        notify("error", "Enter the room code to watch.");
        return;
      }
      await waitForPendingLeave(trimmed);
      const { room } = await api.spectateRoom(trimmed);
      get().enterRoom(room, "spectator");
    },

    enterRoom: (room, role = "player") => {
      const user = get().user;
      const own =
        room.p1?.userId === user?.id
          ? room.p1
          : room.p2?.userId === user?.id
            ? room.p2
            : null;
      const effectiveRole: RoomRole = own ? "player" : role;
      joinedRoomCode = room.code;
      joinedRoomRole = effectiveRole;
      ignoredRoomCode = null;
      clearRestoreTimer();
      clearPendingAction();
      window.localStorage.setItem(ROOM_STORAGE_KEY, room.code);
      writeRoomRole(effectiveRole);
      if (own?.deckId) writeSelectedDeckId(user?.id, own.deckId);
      set({
        room,
        roomRole: effectiveRole,
        restoringRoom: false,
        selection: null,
        ...(own?.deckId ? { selectedDeckId: own.deckId } : {}),
      });
      socket?.send({
        type: "room:join",
        roomCode: room.code,
        role: effectiveRole,
      });
      if (room.matchId) void get().refreshMatch(room.matchId);
    },

    refreshMatch: async (matchId) => {
      try {
        const { observation } = await api.matchState(matchId);
        if (get().room?.matchId !== matchId) return;
        const current = get().observation;
        if (current?.matchId === matchId) return;
        applyObservation(observation);
      } catch (err) {
        if (err instanceof ApiError && err.status === 404) return;
        notify("error", errorMessage(err));
      }
    },

    toggleReady: () => {
      const room = get().room;
      const user = get().user;
      if (!room || !user || room.status !== "waiting") return;
      const seat =
        room.p1?.userId === user.id
          ? room.p1
          : room.p2?.userId === user.id
            ? room.p2
            : null;
      if (!seat) {
        notify("error", "You are not seated at this table.");
        return;
      }
      const ready = !seat.ready;
      if (ready && !seat.deckId) {
        notify("error", "Pick a deck before you ready up.");
        return;
      }
      clearRoomBusyTimer();
      const sent = socket?.send({
        type: "room:ready",
        roomCode: room.code,
        ready,
      });
      if (!sent) {
        notify("error", "Still reconnecting. Try readying up again.");
        return;
      }
      set({ roomBusy: true });
      roomBusyTimer = window.setTimeout(() => {
        roomBusyTimer = null;
        if (get().roomBusy) set({ roomBusy: false });
      }, 5000);
    },

    rematch: async () => {
      const room = get().room;
      if (!room) return;
      try {
        clearPendingAction();
        const result = await api.rematch(room.code);
        set({
          room: result.room,
          roomRole: "player",
          observation: null,
          events: [],
          selection: null,
          actionPending: false,
          emoteBubbles: [],
        });
      } catch (err) {
        notify("error", errorMessage(err));
      }
    },

    leaveRoom: async () => {
      const room = get().room;
      const code = room?.code ?? joinedRoomCode;
      if (!code) {
        ignoredRoomCode = null;
        joinedRoomCode = null;
        joinedRoomRole = "player";
        writeRoomRole(null);
        window.localStorage.removeItem(ROOM_STORAGE_KEY);
        set({
          room: null,
          roomRole: null,
          observation: null,
          events: [],
          selection: null,
          actionPending: false,
          roomBusy: false,
          restoringRoom: false,
          emoteBubbles: [],
        });
        return;
      }
      if (pendingLeave?.code === code) {
        await pendingLeave.promise;
        return;
      }

      const leavePromise = (async () => {
        try {
          await api.leaveRoom(code);
        } catch (err) {
          if (
            err instanceof ApiError &&
            (err.code === "MATCH_IN_PROGRESS" || err.code === "MATCH_STARTING")
          ) {
            // The server refused to abandon an active match. Keep the room,
            // the remembered code and the observation so this browser can
            // recover instead of discarding its only way back to the table.
            notify(
              "info",
              "An active match cannot be left. Your seat and your way back are kept.",
            );
            const current = get().room;
            if (current?.matchId) void get().refreshMatch(current.matchId);
            return;
          }
          if (!(err instanceof ApiError && err.status === 404)) {
            notify(
              "error",
              "Could not leave the table. Your seat is still connected; try again.",
            );
            return;
          }
        }

        ignoredRoomCode = code;
        joinedRoomCode = null;
        joinedRoomRole = "player";
        clearRestoreTimer();
        clearPendingAction();
        clearRoomBusyTimer();
        writeRoomRole(null);
        window.localStorage.removeItem(ROOM_STORAGE_KEY);
        set({
          room: null,
          roomRole: null,
          observation: null,
          events: [],
          selection: null,
          actionPending: false,
          roomBusy: false,
          restoringRoom: false,
          emoteBubbles: [],
        });
        // The server detached this connection from the room before answering.
        // Keep the socket open for lobby traffic and future joins.
        void get().refreshRooms().catch(() => undefined);
      })();

      pendingLeave = { code, promise: leavePromise };
      try {
        await leavePromise;
      } finally {
        if (pendingLeave?.promise === leavePromise) pendingLeave = null;
      }
    },

    sendAction: async (action) => {
      const observation = get().observation;
      if (
        !observation ||
        observation.viewerSide === "spectator" ||
        pendingAction ||
        get().actionPending
      ) {
        return;
      }
      const latestSeq = (observation.recentEvents ?? []).reduce(
        (max, event) => Math.max(max, event.seq),
        0,
      );
      pendingAction = {
        action,
        matchId: observation.matchId,
        viewerSide: observation.viewerSide,
        sinceSeq: latestSeq,
        turn: observation.turn,
      };
      set({ actionPending: true, selection: null });
      const sent =
        get().wsStatus === "online" &&
        socket?.send({
          type: "match:action",
          matchId: observation.matchId,
          action,
        });
      if (sent) {
        clearActionTimer();
        actionTimer = window.setTimeout(() => {
          actionTimer = null;
          if (get().actionPending) {
            void get().submitActionViaRest(action, observation.matchId);
          }
        }, 8000);
        return;
      }
      await get().submitActionViaRest(action, observation.matchId);
    },

    submitActionViaRest: async (action, matchId) => {
      try {
        const result = await api.submitAction(matchId, action);
        if (get().observation?.matchId === matchId || get().room?.matchId === matchId) {
          applyObservation(result.observation);
          if (result.events.length > 0) {
            set({ events: mergeEvents(get().events, result.events) });
          }
        }
        clearPendingAction();
        set({ actionPending: false });
      } catch (err) {
        clearPendingAction();
        set({ actionPending: false });
        notify("error", errorMessage(err));
      }
    },

    selectSelection: (selection) => set({ selection }),

    sendEmote: (emoteId) => {
      const observation = get().observation;
      if (!observation) return;
      const sent = socket?.send({
        type: "match:emote",
        matchId: observation.matchId,
        emoteId,
      });
      if (!sent) notify("error", "Emotes are offline while reconnecting.");
    },

    dismissEmote: (id) => {
      set({
        emoteBubbles: get().emoteBubbles.filter((bubble) => bubble.id !== id),
      });
    },

    dismissNotice: () => set({ notice: null }),

    notify,
  };
});
