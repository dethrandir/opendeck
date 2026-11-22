import type {
  ApiErrorResponse,
  DeckDefinition,
  MatchActionInput,
  MatchEvent,
  MatchObservation,
  PackManifest,
  PublicUser,
  RoomState,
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

async function request<T>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  let response: Response;
  try {
    const headers = new Headers(init.headers);
    if (init.body !== undefined && !headers.has("content-type")) {
      headers.set("content-type", "application/json");
    }
    response = await fetch(path, {
      credentials: "include",
      ...init,
      headers,
    });
  } catch {
    throw new ApiError(0, "NETWORK_ERROR", "The table server is unreachable.");
  }

  const text = await response.text();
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

export interface PacksResponse {
  packs: PackManifest[];
  cards: import("@opendeck/shared").CardDefinition[];
  presetDecks: DeckDefinition[];
  unlockAllCards: boolean;
}

export interface AuthResponse {
  user: PublicUser;
}

export interface MatchActionResponse {
  observation: MatchObservation;
  events: MatchEvent[];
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
  packs: () => request<PacksResponse>("/api/v1/packs"),
  decks: () => request<{ decks: DeckDefinition[] }>("/api/v1/decks"),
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
  rematch: (code: string) =>
    request<{ room: RoomState }>(
      `/api/v1/rooms/${encodeURIComponent(code)}/rematch`,
      { method: "POST" },
    ),
  matchState: (matchId: string) =>
    request<{ observation: MatchObservation }>(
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
