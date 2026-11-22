import type { FastifyInstance } from "fastify";
import { CreateDeckRequestSchema, UpdateDeckRequestSchema } from "@opendeck/shared";
import type { AuthService } from "../auth/auth-service.js";
import type { DeckService } from "../services/deck-service.js";

export function registerDecksRoutes(
  app: FastifyInstance,
  deps: {
    authService: AuthService;
    deckService: DeckService;
  },
): void {
  const { authService, deckService } = deps;
  const authOnly = [authService.requireAuth({ scope: "decks" })];

  app.get(
    "/api/v1/decks",
    {
      preHandler: authOnly,
      schema: {
        tags: ["Decks"],
        summary: "List preset decks and current user's custom decks",
        security: [{ cookieAuth: [] }, { bearerAuth: [] }],
      },
    },
    async (request, reply) => {
      const decks = deckService.listForUser(request.authUser!.id);
      return reply.code(200).send({ decks });
    },
  );

  app.post(
    "/api/v1/decks",
    {
      preHandler: authOnly,
      schema: {
        tags: ["Decks"],
        summary: "Create and validate a custom deck",
        security: [{ cookieAuth: [] }, { bearerAuth: [] }],
        body: { type: "object", additionalProperties: true },
      },
    },
    async (request, reply) => {
      const parsed = CreateDeckRequestSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({
          code: "VALIDATION_ERROR",
          message: "Invalid deck payload",
          details: parsed.error.flatten(),
        });
      }

      const res = deckService.createDeck(request.authUser!.id, parsed.data);
      if (!res.ok) {
        return reply.code(400).send({
          code: "INVALID_DECK",
          message: "Deck failed validation rules",
          errors: res.validation.errors,
          totalCards: res.validation.totalCards,
          totalProvision: res.validation.totalProvision,
          provisionBudget: res.validation.provisionBudget,
          skilledUnits: res.validation.skilledUnits,
          skilledLimit: res.validation.skilledLimit,
        });
      }

      return reply.code(201).send({
        deck: res.deck,
        validation: res.validation,
      });
    },
  );

  app.put<{ Params: { id: string } }>(
    "/api/v1/decks/:id",
    {
      preHandler: authOnly,
      schema: {
        tags: ["Decks"],
        summary: "Update and re-validate a custom deck",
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
      const parsed = UpdateDeckRequestSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({
          code: "VALIDATION_ERROR",
          message: "Invalid deck update payload",
          details: parsed.error.flatten(),
        });
      }

      const res = deckService.updateDeck(
        request.authUser!.id,
        request.params.id,
        parsed.data,
      );
      if (!res.ok) {
        if (res.validation) {
          return reply.code(400).send({
            code: "INVALID_DECK",
            message: res.message,
            errors: res.validation.errors,
            totalCards: res.validation.totalCards,
            totalProvision: res.validation.totalProvision,
            provisionBudget: res.validation.provisionBudget,
            skilledUnits: res.validation.skilledUnits,
            skilledLimit: res.validation.skilledLimit,
          });
        }
        return reply.code(res.status).send({
          code: res.code,
          message: res.message,
        });
      }

      return reply.code(200).send({
        deck: res.deck,
        validation: res.validation,
      });
    },
  );

  app.delete<{ Params: { id: string } }>(
    "/api/v1/decks/:id",
    {
      preHandler: authOnly,
      schema: {
        tags: ["Decks"],
        summary: "Delete a custom deck",
        security: [{ cookieAuth: [] }, { bearerAuth: [] }],
        params: {
          type: "object",
          properties: { id: { type: "string" } },
          required: ["id"],
        },
      },
    },
    async (request, reply) => {
      const res = deckService.deleteDeck(request.authUser!.id, request.params.id);
      if (!res.ok) {
        return reply.code(res.status).send({
          code: res.code,
          message: res.message,
        });
      }
      return reply.code(200).send({ ok: true, id: request.params.id });
    },
  );
}
