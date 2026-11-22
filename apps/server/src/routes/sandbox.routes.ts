import type { FastifyInstance } from "fastify";
import {
  SandboxActionRequestSchema,
  SandboxCreateRequestSchema,
  SandboxResetRequestSchema,
  SandboxSpawnRequestSchema,
} from "@opendeck/shared";
import type { AuthService } from "../auth/auth-service.js";
import { OrchestratorError } from "../services/match-orchestrator.js";
import type { SandboxService } from "../services/sandbox-service.js";

export function registerSandboxRoutes(
  app: FastifyInstance,
  deps: {
    authService: AuthService;
    sandboxService: SandboxService;
  },
): void {
  const { authService, sandboxService } = deps;
  const authOnly = [authService.requireAuth({ sessionOnly: true })];

  app.post(
    "/api/v1/sandbox/matches",
    {
      preHandler: authOnly,
      schema: {
        tags: ["Sandbox"],
        summary: "Create a Solo Sandbox match (control_both or vs_bot)",
        security: [{ cookieAuth: [] }, { bearerAuth: [] }],
        body: { type: "object", additionalProperties: true },
      },
    },
    async (request, reply) => {
      const parsed = SandboxCreateRequestSchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.code(400).send({
          code: "VALIDATION_ERROR",
          message: "Invalid sandbox creation payload",
          details: parsed.error.flatten(),
        });
      }
      try {
        const res = await sandboxService.create(request.authUser!.id, parsed.data);
        return reply.code(201).send(res);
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
    "/api/v1/sandbox/matches/:id",
    {
      preHandler: authOnly,
      schema: {
        tags: ["Sandbox"],
        summary: "Get sandbox match observations and logs",
        security: [{ cookieAuth: [] }, { bearerAuth: [] }],
        params: {
          type: "object",
          properties: { id: { type: "string" } },
          required: ["id"],
        },
      },
    },
    async (request, reply) => {
      try {
        const res = sandboxService.getState(
          request.params.id,
          request.authUser!.id,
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

  app.post<{ Params: { id: string } }>(
    "/api/v1/sandbox/matches/:id/action",
    {
      preHandler: authOnly,
      schema: {
        tags: ["Sandbox"],
        summary: "Execute a match action in sandbox",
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
      const parsed = SandboxActionRequestSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({
          code: "VALIDATION_ERROR",
          message: "Invalid sandbox action payload",
          details: parsed.error.flatten(),
        });
      }
      try {
        const res = sandboxService.submitAction(
          request.params.id,
          request.authUser!.id,
          parsed.data.side,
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

  app.post<{ Params: { id: string } }>(
    "/api/v1/sandbox/matches/:id/spawn",
    {
      preHandler: authOnly,
      schema: {
        tags: ["Sandbox"],
        summary: "Spawn a card onto board or hand in sandbox",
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
      const parsed = SandboxSpawnRequestSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({
          code: "VALIDATION_ERROR",
          message: "Invalid sandbox spawn payload",
          details: parsed.error.flatten(),
        });
      }
      try {
        const res = sandboxService.spawn(
          request.params.id,
          request.authUser!.id,
          parsed.data,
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

  app.post<{ Params: { id: string } }>(
    "/api/v1/sandbox/matches/:id/reset",
    {
      preHandler: authOnly,
      schema: {
        tags: ["Sandbox"],
        summary: "Reset sandbox match and dispose prior Lua sandbox",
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
      const parsed = SandboxResetRequestSchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.code(400).send({
          code: "VALIDATION_ERROR",
          message: "Invalid sandbox reset payload",
          details: parsed.error.flatten(),
        });
      }
      try {
        const res = await sandboxService.reset(
          request.params.id,
          request.authUser!.id,
          parsed.data,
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

  app.delete<{ Params: { id: string } }>(
    "/api/v1/sandbox/matches/:id",
    {
      preHandler: authOnly,
      schema: {
        tags: ["Sandbox"],
        summary: "Dispose a solo sandbox session owned by the caller",
        security: [{ cookieAuth: [] }, { bearerAuth: [] }],
        params: {
          type: "object",
          properties: { id: { type: "string" } },
          required: ["id"],
        },
      },
    },
    async (request, reply) => {
      try {
        sandboxService.dispose(request.params.id, request.authUser!.id);
        return reply.code(200).send({ ok: true, id: request.params.id });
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
    "/api/v1/sandbox/matches/:id/logs",
    {
      preHandler: authOnly,
      schema: {
        tags: ["Sandbox"],
        summary: "Fetch sandbox Lua ctx:log and error entries",
        security: [{ cookieAuth: [] }, { bearerAuth: [] }],
        params: {
          type: "object",
          properties: { id: { type: "string" } },
          required: ["id"],
        },
      },
    },
    async (request, reply) => {
      try {
        const logs = sandboxService.getLogs(
          request.params.id,
          request.authUser!.id,
        );
        return reply.code(200).send({
          matchId: request.params.id,
          logs,
        });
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
}
