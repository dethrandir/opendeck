import { createReadStream } from "node:fs";
import type { FastifyInstance } from "fastify";
import type { AuthService } from "../auth/auth-service.js";
import type { ServerConfig } from "../config.js";
import type { PackService } from "../services/pack-service.js";

export function registerPacksRoutes(
  app: FastifyInstance,
  deps: {
    config: ServerConfig;
    authService: AuthService;
    packService: PackService;
  },
): void {
  const { config, authService, packService } = deps;
  const playAuth = [authService.requireAuth({ scope: "play" })];

  app.get(
    "/api/v1/packs",
    {
      preHandler: playAuth,
      schema: {
        tags: ["Packs"],
        summary: "List loaded content packs, cards, and preset decks",
        security: [{ cookieAuth: [] }, { bearerAuth: [] }],
      },
    },
    async (_request, reply) => {
      const registry = packService.getRegistry();
      return reply.code(200).send({
        packs: Array.from(registry.packs.values()).map((p) => p.manifest),
        cards: Array.from(registry.cards.values()),
        presetDecks: Array.from(registry.decks.values()),
        unlockAllCards: config.unlockAllCards,
      });
    },
  );

  app.get<{ Params: { packId: string; "*": string } }>(
    "/api/v1/assets/:packId/*",
    {
      preHandler: [
        authService.requireAuth({ allowQueryToken: true, scope: "play" }),
      ],
      schema: {
        tags: ["Packs"],
        summary: "Serve auth-gated pack asset with strict path containment",
        security: [{ cookieAuth: [] }, { bearerAuth: [] }],
        params: {
          type: "object",
          properties: {
            packId: { type: "string" },
            "*": { type: "string" },
          },
          required: ["packId"],
        },
      },
    },
    async (request, reply) => {
      const rawUrl = request.raw.url?.split("?")[0] ?? "";
      if (rawUrl.includes("..") || rawUrl.toLowerCase().includes("%2e%2e")) {
        return reply.code(403).send({
          code: "FORBIDDEN_ASSET_PATH",
          message: "Asset path traversal is forbidden",
        });
      }

      const relPath = request.params["*"] ?? "";
      const resolution = packService.resolveAsset(request.params.packId, relPath);
      if (!resolution.ok) {
        return reply.code(resolution.status).send({
          code: resolution.code,
          message: resolution.message,
        });
      }

      return reply
        .code(200)
        .header("content-type", resolution.contentType)
        .header("cache-control", "private, max-age=3600")
        .send(createReadStream(resolution.fullPath));
    },
  );
}
