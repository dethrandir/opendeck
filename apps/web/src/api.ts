import type {
  ApiErrorResponse,
  AuthResponse,
  CreateDeckRequest,
  DeckDefinition,
  DeckResponse,
  DeleteDeckResponse,
  MatchActionInput,
  MatchActionResponse,
  MatchStateResponse,
  PacksListResponse,
  RoomState,
  UpdateDeckRequest,
  UserStatsResponse,
} from "@opendeck/shared";

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

const REQUEST_TIMEOUT_MS = 15_000;

export async function request<T>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  let response: Response;
  let text: string;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  const forwardAbort = () => controller.abort();
  if (init.signal) {
    if (init.signal.aborted) controller.abort();
    else init.signal.addEventListener("abort", forwardAbort, { once: true });
  }
  try {
    const headers = new Headers(init.headers);
    if (init.body !== undefined && !headers.has("content-type")) {
      headers.set("content-type", "application/json");
    }
    response = await fetch(path, {
      credentials: "include",
      ...init,
      signal: controller.signal,
      headers,
    });
    text = await response.text();
  } catch {
    if (controller.signal.aborted) {
      throw new ApiError(
        408,
        "REQUEST_TIMEOUT",
        "The table server took too long to answer. Try again.",
      );
    }
    throw new ApiError(0, "NETWORK_ERROR", "The table server is unreachable.");
  } finally {
    clearTimeout(timeout);
    init.signal?.removeEventListener("abort", forwardAbort);
  }

  let payload: unknown = undefined;
  if (text.length > 0) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = undefined;
    }
  }

  if (!response.ok) {
    const error = (payload ?? {}) as Partial<ApiErrorResponse>;
    throw new ApiError(
      response.status,
      typeof error.code === "string" ? error.code : "REQUEST_FAILED",
      typeof error.message === "string"
        ? error.message
        : `Request failed with ${response.status}`,
      error.details,
    );
  }

  return payload as T;
}

export const api = {
  me: () => request<AuthResponse>("/api/v1/auth/me"),
  login: (username: string, password: string) =>
    request<AuthResponse>("/api/v1/auth/login", {
      method: "POST",
      body: JSON.stringify({ username, password }),
    }),
  register: (input: {
    username: string;
    displayName: string;
    password: string;
    inviteCode?: string;
  }) =>
    request<AuthResponse>("/api/v1/auth/register", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  logout: () =>
    request<{ ok: true }>("/api/v1/auth/logout", { method: "POST" }),
  packs: () => request<PacksListResponse>("/api/v1/packs"),
  decks: () => request<{ decks: DeckDefinition[] }>("/api/v1/decks"),
  createDeck: (input: CreateDeckRequest) =>
    request<DeckResponse>("/api/v1/decks", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  updateDeck: (deckId: string, input: UpdateDeckRequest) =>
    request<DeckResponse>(`/api/v1/decks/${encodeURIComponent(deckId)}`, {
      method: "PUT",
      body: JSON.stringify(input),
    }),
  deleteDeck: (deckId: string) =>
    request<DeleteDeckResponse>(`/api/v1/decks/${encodeURIComponent(deckId)}`, {
      method: "DELETE",
    }),
  stats: () => request<UserStatsResponse>("/api/v1/users/me/stats"),
  rooms: () => request<{ rooms: RoomState[] }>("/api/v1/rooms"),
  createRoom: (deckId: string) =>
    request<{ room: RoomState }>("/api/v1/rooms", {
      method: "POST",
      body: JSON.stringify({ mode: "pvp", deckId }),
    }),
  joinRoom: (code: string, deckId?: string) =>
    request<{ room: RoomState }>(`/api/v1/rooms/${encodeURIComponent(code)}/join`, {
      method: "POST",
      body: JSON.stringify(deckId ? { deckId } : {}),
    }),
  spectateRoom: (code: string) =>
    request<{ room: RoomState }>(
      `/api/v1/rooms/${encodeURIComponent(code)}/spectate`,
      { method: "POST" },
    ),
  leaveRoom: (code: string) =>
    request<{ ok: true; room: RoomState | null }>(
      `/api/v1/rooms/${encodeURIComponent(code)}/leave`,
      { method: "POST" },
    ),
  rematch: (code: string) =>
    request<{ room: RoomState }>(
      `/api/v1/rooms/${encodeURIComponent(code)}/rematch`,
      { method: "POST" },
    ),
  matchState: (matchId: string) =>
    request<MatchStateResponse>(
      `/api/v1/matches/${encodeURIComponent(matchId)}/state`,
    ),
  submitAction: (matchId: string, action: MatchActionInput) =>
    request<MatchActionResponse>(
      `/api/v1/matches/${encodeURIComponent(matchId)}/action`,
      {
        method: "POST",
        body: JSON.stringify({ action }),
      },
    ),
};
