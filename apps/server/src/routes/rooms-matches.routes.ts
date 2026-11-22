import type { FastifyInstance } from "fastify";
import {
  AddBotToRoomRequestSchema,
  CreateRoomRequestSchema,
  JoinRoomRequestSchema,
  MatchActionRequestSchema,
} from "@opendeck/shared";
import type { AuthService } from "../auth/auth-service.js";
import type { StatsRepo } from "../db/repos/stats-repo.js";
import {
  type MatchOrchestrator,
  OrchestratorError,
} from "../services/match-orchestrator.js";
import type { PackService } from "../services/pack-service.js";

export function registerRoomsAndMatchesRoutes(
  app: FastifyInstance,
  deps: {
    authService: AuthService;
    orchestrator: MatchOrchestrator;
    statsRepo: StatsRepo;
    packService: PackService;
  },
): void {
  const { authService, orchestrator, statsRepo, packService } = deps;
  const roomsAuth = [authService.requireAuth({ scope: "rooms" })];
  const playAuth = [authService.requireAuth({ scope: "play" })];
  const statsAuth = [authService.requireAuth({ scope: "stats" })];

  app.get(
    "/api/v1/rooms",
    {
      preHandler: roomsAuth,
      schema: {
        tags: ["Rooms"],
        summary: "List active and waiting rooms",
        security: [{ cookieAuth: [] }, { bearerAuth: [] }],
      },
    },
    async (_request, reply) => {
      return reply.code(200).send({ rooms: orchestrator.listRooms() });
    },
  );

  app.post(
    "/api/v1/rooms",
    {
      preHandler: roomsAuth,
      schema: {
        tags: ["Rooms"],
        summary: "Create a PvP or vs-Bot room",
        security: [{ cookieAuth: [] }, { bearerAuth: [] }],
        body: { type: "object", additionalProperties: true },
      },
    },
    async (request, reply) => {
      const parsed = CreateRoomRequestSchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.code(400).send({
          code: "VALIDATION_ERROR",
          message: "Invalid room creation payload",
          details: parsed.error.flatten(),
        });
      }
      try {
        const room = orchestrator.createRoom(request.authUser!, parsed.data);
        return reply.code(201).send({ room });
      } catch (err) {
        if (err instanceof OrchestratorError) {
          return reply
            .code(err.status)
            .send({ code: err.code, message: err.message });
        }
        throw err;
      }
    },
  );

  app.post<{ Params: { code: string } }>(
    "/api/v1/rooms/:code/join",
    {
      preHandler: roomsAuth,
      schema: {
        tags: ["Rooms"],
        summary: "Join a waiting room as a player",
        security: [{ cookieAuth: [] }, { bearerAuth: [] }],
        params: {
          type: "object",
          properties: { code: { type: "string" } },
          required: ["code"],
        },
        body: { type: "object", additionalProperties: true },
      },
    },
    async (request, reply) => {
      const parsed = JoinRoomRequestSchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.code(400).send({
          code: "VALIDATION_ERROR",
          message: "Invalid join room payload",
          details: parsed.error.flatten(),
        });
      }
      try {
        const room = orchestrator.joinRoom(
          request.params.code,
          request.authUser!,
          parsed.data,
        );
        return reply.code(200).send({ room });
      } catch (err) {
        if (err instanceof OrchestratorError) {
          return reply
            .code(err.status)
            .send({ code: err.code, message: err.message });
        }
        throw err;
      }
    },
  );

  app.post<{ Params: { code: string } }>(
    "/api/v1/rooms/:code/leave",
    {
      preHandler: roomsAuth,
      schema: {
        tags: ["Rooms"],
        summary: "Leave a waiting/finished room and clear the seat",
        security: [{ cookieAuth: [] }, { bearerAuth: [] }],
        params: {
          type: "object",
          properties: { code: { type: "string" } },
          required: ["code"],
        },
      },
    },
    async (request, reply) => {
      try {
        const room = orchestrator.leaveRoomForUser(
          request.params.code,
          request.authUser!,
        );
        return reply.code(200).send({ ok: true, room });
      } catch (err) {
        if (err instanceof OrchestratorError) {
          return reply
            .code(err.status)
            .send({ code: err.code, message: err.message });
        }
        throw err;
      }
    },
  );

  app.post<{ Params: { code: string } }>(
    "/api/v1/rooms/:code/spectate",
    {
      preHandler: roomsAuth,
      schema: {
        tags: ["Rooms"],
        summary: "Join a room as a spectator",
        security: [{ cookieAuth: [] }, { bearerAuth: [] }],
        params: {
          type: "object",
          properties: { code: { type: "string" } },
          required: ["code"],
        },
      },
    },
    async (request, reply) => {
      try {
        const room = orchestrator.spectateRoom(
          request.params.code,
          request.authUser!,
        );
        return reply.code(200).send({ room });
      } catch (err) {
        if (err instanceof OrchestratorError) {
          return reply
            .code(err.status)
            .send({ code: err.code, message: err.message });
        }
        throw err;
      }
    },
  );

  app.post<{ Params: { code: string } }>(
    "/api/v1/rooms/:code/bot",
    {
      preHandler: roomsAuth,
      schema: {
        tags: ["Rooms"],
        summary: "Add built-in bot opponent to a waiting room",
        security: [{ cookieAuth: [] }, { bearerAuth: [] }],
        params: {
          type: "object",
          properties: { code: { type: "string" } },
          required: ["code"],
        },
        body: { type: "object", additionalProperties: true },
      },
    },
    async (request, reply) => {
      const parsed = AddBotToRoomRequestSchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.code(400).send({
          code: "VALIDATION_ERROR",
          message: "Invalid add-bot payload",
          details: parsed.error.flatten(),
        });
      }
      try {
        const room = orchestrator.addBotToRoom(
          request.params.code,
          request.authUser!,
          parsed.data,
        );
        return reply.code(200).send({ room });
      } catch (err) {
        if (err instanceof OrchestratorError) {
          return reply
            .code(err.status)
            .send({ code: err.code, message: err.message });
        }
        throw err;
      }
    },
  );

  app.post<{ Params: { code: string } }>(
    "/api/v1/rooms/:code/rematch",
    {
      preHandler: roomsAuth,
      schema: {
        tags: ["Rooms"],
        summary: "Reset a finished room for a rematch",
        security: [{ cookieAuth: [] }, { bearerAuth: [] }],
        params: {
          type: "object",
          properties: { code: { type: "string" } },
          required: ["code"],
        },
      },
    },
    async (request, reply) => {
      try {
        const room = orchestrator.rematchRoom(
          request.params.code,
          request.authUser!,
        );
        return reply.code(200).send({ room });
      } catch (err) {
        if (err instanceof OrchestratorError) {
          return reply
            .code(err.status)
            .send({ code: err.code, message: err.message });
        }
        throw err;
      }
    },
  );

  app.get<{ Params: { id: string } }>(
    "/api/v1/matches/:id/state",
    {
      preHandler: playAuth,
      schema: {
        tags: ["Matches"],
        summary: "Get fog-of-war filtered MatchObservation + legalActions",
        security: [{ cookieAuth: [] }, { bearerAuth: [] }],
        params: {
          type: "object",
          properties: { id: { type: "string" } },
          required: ["id"],
        },
      },
    },
    async (request, reply) => {
      const obs = orchestrator.getMatchObservationForUser(
        request.params.id,
        request.authUser!.id,
      );
      if (!obs) {
        return reply.code(404).send({
          code: "MATCH_NOT_FOUND",
          message: "Match not found",
        });
      }
      return reply.code(200).send({ observation: obs });
    },
  );

  app.post<{ Params: { id: string } }>(
    "/api/v1/matches/:id/action",
    {
      preHandler: playAuth,
      schema: {
        tags: ["Matches"],
        summary: "Submit a match action via REST (synced with WebSocket clients)",
        security: [{ cookieAuth: [] }, { bearerAuth: [] }],
        params: {
          type: "object",
          properties: { id: { type: "string" } },
          required: ["id"],
        },
        body: { type: "object", additionalProperties: true },
      },
    },
    async (request, reply) => {
      const parsed = MatchActionRequestSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({
          code: "VALIDATION_ERROR",
          message: "Invalid match action payload",
          details: parsed.error.flatten(),
        });
      }
      try {
        const res = await orchestrator.submitMatchAction(
          request.params.id,
          request.authUser!,
          parsed.data.action,
        );
        return reply.code(200).send(res);
      } catch (err) {
        if (err instanceof OrchestratorError) {
          return reply
            .code(err.status)
            .send({ code: err.code, message: err.message });
        }
        throw err;
      }
    },
  );

  app.get(
    "/api/v1/users/me/stats",
    {
      preHandler: statsAuth,
      schema: {
        tags: ["Stats"],
        summary: "Get current user's match aggregates, top cards, rivalries, and recent matches",
        security: [{ cookieAuth: [] }, { bearerAuth: [] }],
      },
    },
    async (request, reply) => {
      const stats = statsRepo.getUserStatsResponse(
        request.authUser!.id,
        packService.getRegistry(),
      );
      return reply.code(200).send(stats);
    },
  );
}
