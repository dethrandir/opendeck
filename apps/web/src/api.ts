import type {
  AdminInviteCreateResponse,
  AdminInviteDeleteResponse,
  AdminInvitesListResponse,
  AdminUserActionResponse,
  AdminUsersListResponse,
  ApiErrorResponse,
  AuthResponse,
  CreateApiKeyRequest,
  CreateApiKeyResponse,
  CreateDeckRequest,
  CreateInviteRequest,
  DeckDefinition,
  DeckResponse,
  DeleteDeckResponse,
  ListApiKeysResponse,
  MatchActionInput,
  MatchActionResponse,
  MatchStateResponse,
  PackReloadResponse,
  PacksListResponse,
  RevokeApiKeyResponse,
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

  // Admin
  adminUsers: () => request<AdminUsersListResponse>("/api/v1/admin/users"),
  approveUser: (userId: string) =>
    request<AdminUserActionResponse>(
      `/api/v1/admin/users/${encodeURIComponent(userId)}/approve`,
      { method: "POST" },
    ),
  rejectUser: (userId: string) =>
    request<AdminUserActionResponse>(
      `/api/v1/admin/users/${encodeURIComponent(userId)}/reject`,
      { method: "POST" },
    ),
  banUser: (userId: string) =>
    request<AdminUserActionResponse>(
      `/api/v1/admin/users/${encodeURIComponent(userId)}/ban`,
      { method: "POST" },
    ),
  unbanUser: (userId: string) =>
    request<AdminUserActionResponse>(
      `/api/v1/admin/users/${encodeURIComponent(userId)}/unban`,
      { method: "POST" },
    ),
  adminInvites: () =>
    request<AdminInvitesListResponse>("/api/v1/admin/invites"),
  createInvite: (input: CreateInviteRequest) =>
    request<AdminInviteCreateResponse>("/api/v1/admin/invites", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  deleteInvite: (inviteId: string) =>
    request<AdminInviteDeleteResponse>(
      `/api/v1/admin/invites/${encodeURIComponent(inviteId)}`,
      { method: "DELETE" },
    ),
  reloadPacks: () =>
    request<PackReloadResponse>("/api/v1/admin/packs/reload", {
      method: "POST",
    }),

  // API keys (session-only management)
  apiKeys: () => request<ListApiKeysResponse>("/api/v1/api-keys"),
  createApiKey: (input: CreateApiKeyRequest) =>
    request<CreateApiKeyResponse>("/api/v1/api-keys", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  revokeApiKey: (keyId: string) =>
    request<RevokeApiKeyResponse>(
      `/api/v1/api-keys/${encodeURIComponent(keyId)}`,
      { method: "DELETE" },
    ),
};
