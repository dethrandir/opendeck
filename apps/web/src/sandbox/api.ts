import type {
  MatchActionInput,
  PackManifest,
  PlayerSide,
  SandboxCreateRequest,
  SandboxLogsResponse,
  SandboxResetRequest,
  SandboxSpawnRequest,
  SandboxStateResponse,
} from "@opendeck/shared";
import { request } from "../api.js";

export interface SandboxReloadResponse {
  packs: PackManifest[];
  cardCount: number;
  presetDeckCount: number;
  errors: Array<{ packDir: string; message: string }>;
}

/**
 * Client calls for the solo sandbox. These stay outside the shared app store so
 * a sandbox session never inherits a live room, WebSocket or spectator state.
 * The server remains authoritative: ownership, action legality and the admin
 * boundary for the global pack reload are all enforced there.
 */
export const sandboxApi = {
  create: (input: SandboxCreateRequest) =>
    request<SandboxStateResponse>("/api/v1/sandbox/matches", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  state: (matchId: string) =>
    request<SandboxStateResponse>(
      `/api/v1/sandbox/matches/${encodeURIComponent(matchId)}`,
    ),
  action: (
    matchId: string,
    input: { side: PlayerSide; action: MatchActionInput },
  ) =>
    request<SandboxStateResponse>(
      `/api/v1/sandbox/matches/${encodeURIComponent(matchId)}/action`,
      {
        method: "POST",
        body: JSON.stringify(input),
      },
    ),
  spawn: (matchId: string, input: SandboxSpawnRequest) =>
    request<SandboxStateResponse>(
      `/api/v1/sandbox/matches/${encodeURIComponent(matchId)}/spawn`,
      {
        method: "POST",
        body: JSON.stringify(input),
      },
    ),
  reset: (matchId: string, input: SandboxResetRequest) =>
    request<SandboxStateResponse>(
      `/api/v1/sandbox/matches/${encodeURIComponent(matchId)}/reset`,
      {
        method: "POST",
        body: JSON.stringify(input),
      },
    ),
  logs: (matchId: string) =>
    request<SandboxLogsResponse>(
      `/api/v1/sandbox/matches/${encodeURIComponent(matchId)}/logs`,
    ),
  dispose: (matchId: string) =>
    request<{ ok: true; id: string }>(
      `/api/v1/sandbox/matches/${encodeURIComponent(matchId)}`,
      { method: "DELETE" },
    ),
  /**
   * Global pack hot reload is deliberately an administrator action: it swaps
   * the registry used by every live table and bot on the server.
   */
  reloadPacks: () =>
    request<SandboxReloadResponse>("/api/v1/admin/packs/reload", {
      method: "POST",
    }),
};
