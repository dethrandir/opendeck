import crypto from "node:crypto";
import type { FastifyInstance } from "fastify";
import { WsClientFrameSchema, type WsServerFrame } from "@opendeck/shared";
import { hasApiKeyScope, type AuthService } from "../auth/auth-service.js";
import { toPublicUser } from "../db/repos/users-repo.js";
import {
  type MatchOrchestrator,
  OrchestratorError,
  type WsConnectionState,
  type WsSocketLike,
} from "../services/match-orchestrator.js";

function sendWs(socket: WsSocketLike, frame: WsServerFrame): void {
  if (socket.readyState !== 1) return;
  socket.send(JSON.stringify(frame));
}

function requiredScopeForFrame(type: string): "rooms" | "play" | null {
  switch (type) {
    case "room:join":
    case "room:select_deck":
    case "room:ready":
    case "room:leave":
      return "rooms";
    case "match:action":
    case "match:emote":
      return "play";
    default:
      return null;
  }
}

export function registerWsRoute(
  app: FastifyInstance,
  deps: {
    authService: AuthService;
    orchestrator: MatchOrchestrator;
  },
): void {
  const { authService, orchestrator } = deps;

  app.get(
    "/ws",
    { websocket: true },
    (socket, request) => {
      const wsSocket = socket as unknown as WsSocketLike & {
        on(event: string, listener: (...args: unknown[]) => void): void;
      };

      const initialAuth = authService.authenticateRequestWithContext(request, {
        allowQueryToken: true,
      });

      const conn: WsConnectionState = {
        id: crypto.randomUUID(),
        user: initialAuth?.user ?? null,
        apiKeyId: initialAuth?.apiKeyId ?? null,
        apiKeyScopes: initialAuth?.apiKeyScopes ?? null,
        socket: wsSocket,
        currentRoomCode: null,
      };
      orchestrator.registerConnection(conn);

      if (initialAuth) {
        sendWs(wsSocket, {
          type: "auth:ok",
          user: toPublicUser(initialAuth.user),
        });
      }

      wsSocket.on("close", () => {
        orchestrator.unregisterConnection(conn);
      });

      wsSocket.on("message", async (rawData: unknown) => {
        let parsedJson: unknown;
        try {
          const text =
            typeof rawData === "string"
              ? rawData
              : Buffer.isBuffer(rawData)
                ? rawData.toString("utf8")
                : String(rawData);
          parsedJson = JSON.parse(text);
        } catch {
          sendWs(wsSocket, {
            type: "error",
            code: "INVALID_JSON",
            message: "WebSocket message must be valid JSON",
          });
          return;
        }

        const frameResult = WsClientFrameSchema.safeParse(parsedJson);
        if (!frameResult.success) {
          sendWs(wsSocket, {
            type: "error",
            code: "INVALID_FRAME",
            message: "Invalid WebSocket frame schema",
          });
          return;
        }

        const frame = frameResult.data;

        if (frame.type === "auth") {
          const authResult = authService.authenticateCredentialsWithContext({
            bearerToken: frame.token,
          });
          if (!authResult) {
            sendWs(wsSocket, {
              type: "error",
              code: "UNAUTHORIZED",
              message: "Invalid API key or session token",
            });
            wsSocket.close(4001, "Unauthorized");
            return;
          }
          conn.user = authResult.user;
          conn.apiKeyId = authResult.apiKeyId;
          conn.apiKeyScopes = authResult.apiKeyScopes;
          sendWs(wsSocket, {
            type: "auth:ok",
            user: toPublicUser(authResult.user),
          });
          return;
        }

        if (!conn.user) {
          sendWs(wsSocket, {
            type: "error",
            code: "UNAUTHORIZED",
            message: "Authenticate before sending room or match frames",
          });
          return;
        }

        const requiredScope = requiredScopeForFrame(frame.type);
        if (
          requiredScope &&
          conn.apiKeyId !== null &&
          !hasApiKeyScope(conn.apiKeyScopes ?? null, requiredScope)
        ) {
          sendWs(wsSocket, {
            type: "error",
            code: "API_KEY_SCOPE_REQUIRED",
            message: `API key lacks the required "${requiredScope}" scope`,
          });
          return;
        }

        try {
          switch (frame.type) {
            case "room:join":
              await orchestrator.wsJoinRoom(conn, frame.roomCode, frame.role);
              break;
            case "room:select_deck":
              await orchestrator.wsSelectDeck(conn, frame.roomCode, frame.deckId);
              break;
            case "room:ready":
              await orchestrator.wsSetReady(conn, frame.roomCode, frame.ready);
              break;
            case "room:leave":
              await orchestrator.wsLeaveRoom(conn, frame.roomCode);
              break;
            case "match:action":
              await orchestrator.submitMatchAction(
                frame.matchId,
                conn.user,
                frame.action,
              );
              break;
            case "match:emote":
              orchestrator.handleMatchEmote(
                conn,
                frame.matchId,
                frame.emoteId,
              );
              break;
          }
        } catch (err) {
          if (err instanceof OrchestratorError) {
            sendWs(wsSocket, {
              type: "error",
              code: err.code,
              message: err.message,
            });
            return;
          }
          sendWs(wsSocket, {
            type: "error",
            code: "INTERNAL_ERROR",
            message: err instanceof Error ? err.message : "Internal server error",
          });
        }
      });
    },
  );
}
