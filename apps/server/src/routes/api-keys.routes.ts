import crypto from "node:crypto";
import type { FastifyInstance } from "fastify";
import { CreateApiKeyRequestSchema } from "@opendeck/shared";
import type { AuthService } from "../auth/auth-service.js";
import { generateApiKeyToken } from "../auth/crypto.js";
import { type ApiKeysRepo, toApiKeyMetadata } from "../db/repos/api-keys-repo.js";
import type { MatchOrchestrator } from "../services/match-orchestrator.js";

export function registerApiKeysRoutes(
  app: FastifyInstance,
  deps: {
    authService: AuthService;
    apiKeysRepo: ApiKeysRepo;
    orchestrator: MatchOrchestrator;
  },
): void {
  const { authService, apiKeysRepo, orchestrator } = deps;
  // Key management is deliberately session-only: a bot key can never mint,
  // list or revoke keys, even when its owner is an administrator.
  const authOnly = [authService.requireAuth({ sessionOnly: true })];

  app.get(
    "/api/v1/api-keys",
    {
      preHandler: authOnly,
      schema: {
        tags: ["API Keys"],
        summary: "List user's Bot/LLM API keys",
        security: [{ cookieAuth: [] }, { bearerAuth: [] }],
      },
    },
    async (request, reply) => {
      const keys = apiKeysRepo
        .listByUser(request.authUser!.id)
        .map(toApiKeyMetadata);
      return reply
        .code(200)
        .header("cache-control", "no-store")
        .send({ apiKeys: keys });
    },
  );

  app.post(
    "/api/v1/api-keys",
    {
      preHandler: authOnly,
      schema: {
        tags: ["API Keys"],
        summary: "Create a Bot/LLM API key (returns plaintext once)",
        security: [{ cookieAuth: [] }, { bearerAuth: [] }],
        body: { type: "object", additionalProperties: true },
      },
    },
    async (request, reply) => {
      const parsed = CreateApiKeyRequestSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({
          code: "VALIDATION_ERROR",
          message: "Invalid API key payload",
          details: parsed.error.flatten(),
        });
      }

      const generated = generateApiKeyToken();
      const row = apiKeysRepo.create({
        id: crypto.randomUUID(),
        userId: request.authUser!.id,
        name: parsed.data.name,
        keyPrefix: generated.keyPrefix,
        keyHash: generated.keyHash,
        scopes: parsed.data.scopes,
      });

      return reply
        .code(201)
        .header("cache-control", "no-store")
        .send({
          apiKey: toApiKeyMetadata(row),
          plaintextKey: generated.plaintextKey,
        });
    },
  );

  app.delete<{ Params: { id: string } }>(
    "/api/v1/api-keys/:id",
    {
      preHandler: authOnly,
      schema: {
        tags: ["API Keys"],
        summary: "Revoke a Bot/LLM API key",
        security: [{ cookieAuth: [] }, { bearerAuth: [] }],
        params: {
          type: "object",
          properties: { id: { type: "string" } },
          required: ["id"],
        },
      },
    },
    async (request, reply) => {
      const key = apiKeysRepo.findById(request.params.id);
      if (!key) {
        return reply.code(404).send({
          code: "API_KEY_NOT_FOUND",
          message: "API key not found",
        });
      }
      if (key.userId !== request.authUser!.id && request.authUser!.role !== "admin") {
        return reply.code(403).send({
          code: "FORBIDDEN",
          message: "You do not own this API key",
        });
      }
      apiKeysRepo.revoke(key.id);
      orchestrator.disconnectApiKeySockets(key.id, "API key revoked");
      return reply.code(200).send({ ok: true, id: key.id });
    },
  );
}
