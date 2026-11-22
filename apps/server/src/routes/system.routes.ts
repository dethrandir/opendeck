import type { FastifyInstance } from "fastify";
import {
  ENGINE_VERSION,
  getCachedContentSnapshot,
} from "@opendeck/engine";
import { OPENDECK_PROTOCOL_VERSION } from "@opendeck/shared";
import type { PackService } from "../services/pack-service.js";
import { SERVER_VERSION } from "../version.js";

export function registerSystemRoutes(
  app: FastifyInstance,
  packService: PackService,
): void {
  app.get(
    "/robots.txt",
    {
      schema: {
        tags: ["System"],
        summary: "Private-by-default robots.txt",
      },
    },
    async (_req, reply) => {
      return reply
        .code(200)
        .header("content-type", "text/plain; charset=utf-8")
        .send("User-agent: *\nDisallow: /\n");
    },
  );

  app.get(
    "/health",
    {
      schema: {
        tags: ["System"],
        summary: "Server health and loaded pack status",
      },
    },
    async (_req, reply) => {
      const registry = packService.getRegistry();
      const { hash } = getCachedContentSnapshot(registry);
      return reply.code(200).send({
        ok: true,
        service: "@opendeck/server",
        version: SERVER_VERSION,
        engineVersion: ENGINE_VERSION,
        protocolVersion: OPENDECK_PROTOCOL_VERSION,
        packsLoaded: registry.packs.size,
        cardCount: registry.cards.size,
        contentHash: hash,
      });
    },
  );

  app.get(
    "/api/docs",
    {
      schema: {
        hide: true,
      },
    },
    async (_req, reply) => {
      return reply
        .code(200)
        .header("content-type", "application/json; charset=utf-8")
        .send(app.swagger());
    },
  );

  app.get(
    "/api/docs/json",
    {
      schema: {
        hide: true,
      },
    },
    async (_req, reply) => {
      return reply
        .code(200)
        .header("content-type", "application/json; charset=utf-8")
        .send(app.swagger());
    },
  );
}
