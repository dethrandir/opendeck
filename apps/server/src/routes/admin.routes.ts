import crypto from "node:crypto";
import type { FastifyInstance } from "fastify";
import { CreateInviteRequestSchema } from "@opendeck/shared";
import type { AuthService } from "../auth/auth-service.js";
import { generateInviteCode } from "../auth/crypto.js";
import type { ApiKeysRepo } from "../db/repos/api-keys-repo.js";
import type { InvitesRepo } from "../db/repos/invites-repo.js";
import type { SessionsRepo } from "../db/repos/sessions-repo.js";
import {
  BOT_SYSTEM_USER_ID,
  toPublicUser,
  type UsersRepo,
} from "../db/repos/users-repo.js";
import type { MatchOrchestrator } from "../services/match-orchestrator.js";
import type { PackService } from "../services/pack-service.js";

export function registerAdminRoutes(
  app: FastifyInstance,
  deps: {
    authService: AuthService;
    usersRepo: UsersRepo;
    sessionsRepo: SessionsRepo;
    invitesRepo: InvitesRepo;
    apiKeysRepo: ApiKeysRepo;
    packService: PackService;
    orchestrator: MatchOrchestrator;
  },
): void {
  const {
    authService,
    usersRepo,
    sessionsRepo,
    invitesRepo,
    apiKeysRepo,
    packService,
    orchestrator,
  } = deps;
  const adminOnly = [authService.requireAdmin()];

  app.get(
    "/api/v1/admin/users",
    {
      preHandler: adminOnly,
      schema: {
        tags: ["Admin"],
        summary: "List all users (admin)",
        security: [{ cookieAuth: [] }, { bearerAuth: [] }],
      },
    },
    async (_request, reply) => {
      const users = usersRepo.listAll().map(toPublicUser);
      return reply.code(200).send({ users });
    },
  );

  app.post<{ Params: { id: string } }>(
    "/api/v1/admin/users/:id/approve",
    {
      preHandler: adminOnly,
      schema: {
        tags: ["Admin"],
        summary: "Approve a pending user account",
        security: [{ cookieAuth: [] }, { bearerAuth: [] }],
        params: {
          type: "object",
          properties: { id: { type: "string" } },
          required: ["id"],
        },
      },
    },
    async (request, reply) => {
      const target = usersRepo.findById(request.params.id);
      if (!target || target.role === "bot") {
        return reply.code(404).send({
          code: "USER_NOT_FOUND",
          message: "User not found",
        });
      }
      if (target.status !== "pending") {
        return reply.code(400).send({
          code: "INVALID_USER_STATE",
          message: "Only pending users can be approved",
        });
      }
      const updated = usersRepo.updateStatus(target.id, "active")!;
      return reply.code(200).send({
        ok: true,
        user: toPublicUser(updated),
        id: updated.id,
        status: "active",
      });
    },
  );

  app.post<{ Params: { id: string } }>(
    "/api/v1/admin/users/:id/reject",
    {
      preHandler: adminOnly,
      schema: {
        tags: ["Admin"],
        summary: "Reject and delete a pending user account",
        security: [{ cookieAuth: [] }, { bearerAuth: [] }],
        params: {
          type: "object",
          properties: { id: { type: "string" } },
          required: ["id"],
        },
      },
    },
    async (request, reply) => {
      const target = usersRepo.findById(request.params.id);
      if (!target || target.role === "bot") {
        return reply.code(404).send({
          code: "USER_NOT_FOUND",
          message: "User not found",
        });
      }
      if (target.status !== "pending") {
        return reply.code(400).send({
          code: "INVALID_USER_STATE",
          message: "Only pending users can be rejected",
        });
      }
      usersRepo.deleteById(target.id);
      return reply.code(200).send({
        ok: true,
        id: target.id,
        status: "rejected",
      });
    },
  );

  app.post<{ Params: { id: string } }>(
    "/api/v1/admin/users/:id/ban",
    {
      preHandler: adminOnly,
      schema: {
        tags: ["Admin"],
        summary: "Ban a user and revoke active sessions & WebSockets",
        security: [{ cookieAuth: [] }, { bearerAuth: [] }],
        params: {
          type: "object",
          properties: { id: { type: "string" } },
          required: ["id"],
        },
      },
    },
    async (request, reply) => {
      const admin = request.authUser!;
      const targetId = request.params.id;
      if (targetId === admin.id) {
        return reply.code(400).send({
          code: "CANNOT_BAN_SELF",
          message: "Administrators cannot ban themselves",
        });
      }
      if (targetId === BOT_SYSTEM_USER_ID) {
        return reply.code(400).send({
          code: "CANNOT_BAN_BOT",
          message: "Cannot ban system bot user",
        });
      }
      const target = usersRepo.findById(targetId);
      if (!target) {
        return reply.code(404).send({
          code: "USER_NOT_FOUND",
          message: "User not found",
        });
      }
      const updated = usersRepo.updateStatus(target.id, "banned")!;
      sessionsRepo.deleteAllForUser(target.id);
      apiKeysRepo.revokeAllForUser(target.id);
      orchestrator.disconnectUserSockets(target.id);

      return reply.code(200).send({
        ok: true,
        user: toPublicUser(updated),
        id: updated.id,
        status: "banned",
      });
    },
  );

  app.post<{ Params: { id: string } }>(
    "/api/v1/admin/users/:id/unban",
    {
      preHandler: adminOnly,
      schema: {
        tags: ["Admin"],
        summary: "Restore a banned user account",
        security: [{ cookieAuth: [] }, { bearerAuth: [] }],
        params: {
          type: "object",
          properties: { id: { type: "string" } },
          required: ["id"],
        },
      },
    },
    async (request, reply) => {
      const target = usersRepo.findById(request.params.id);
      if (!target || target.role === "bot") {
        return reply.code(404).send({
          code: "USER_NOT_FOUND",
          message: "User not found",
        });
      }
      if (target.status !== "banned") {
        return reply.code(400).send({
          code: "INVALID_USER_STATE",
          message: "Only banned users can be unbanned",
        });
      }
      const updated = usersRepo.updateStatus(target.id, "active")!;
      return reply.code(200).send({
        ok: true,
        user: toPublicUser(updated),
        id: updated.id,
        status: "active",
      });
    },
  );

  app.get(
    "/api/v1/admin/invites",
    {
      preHandler: adminOnly,
      schema: {
        tags: ["Admin"],
        summary: "List all invite codes",
        security: [{ cookieAuth: [] }, { bearerAuth: [] }],
      },
    },
    async (_request, reply) => {
      return reply.code(200).send({ invites: invitesRepo.listAll() });
    },
  );

  app.post(
    "/api/v1/admin/invites",
    {
      preHandler: adminOnly,
      schema: {
        tags: ["Admin"],
        summary: "Create a new invite code",
        security: [{ cookieAuth: [] }, { bearerAuth: [] }],
        body: { type: "object", additionalProperties: true },
      },
    },
    async (request, reply) => {
      const parsed = CreateInviteRequestSchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.code(400).send({
          code: "VALIDATION_ERROR",
          message: "Invalid invite creation payload",
          details: parsed.error.flatten(),
        });
      }

      const code = parsed.data.code ?? generateInviteCode();
      if (invitesRepo.findByCode(code)) {
        return reply.code(409).send({
          code: "INVITE_EXISTS",
          message: "Invite code already exists",
        });
      }

      const expiresAt = parsed.data.expiresInHours
        ? new Date(
            Date.now() + parsed.data.expiresInHours * 3600_000,
          ).toISOString()
        : null;

      const invite = invitesRepo.create({
        id: crypto.randomUUID(),
        code,
        createdBy: request.authUser!.id,
        maxUses: parsed.data.maxUses,
        expiresAt,
      });

      return reply.code(201).send({ invite });
    },
  );

  app.delete<{ Params: { id: string } }>(
    "/api/v1/admin/invites/:id",
    {
      preHandler: adminOnly,
      schema: {
        tags: ["Admin"],
        summary: "Delete an invite code",
        security: [{ cookieAuth: [] }, { bearerAuth: [] }],
        params: {
          type: "object",
          properties: { id: { type: "string" } },
          required: ["id"],
        },
      },
    },
    async (request, reply) => {
      const deleted = invitesRepo.deleteById(request.params.id);
      if (!deleted) {
        return reply.code(404).send({
          code: "INVITE_NOT_FOUND",
          message: "Invite not found",
        });
      }
      return reply.code(200).send({ ok: true, id: request.params.id });
    },
  );

  app.post(
    "/api/v1/admin/packs/reload",
    {
      preHandler: adminOnly,
      schema: {
        tags: ["Admin"],
        summary: "Hot-reload content packs from disk",
        security: [{ cookieAuth: [] }, { bearerAuth: [] }],
      },
    },
    async (_request, reply) => {
      const registry = await packService.reload();
      return reply.code(200).send({
        packs: Array.from(registry.packs.values()).map((p) => p.manifest),
        cardCount: registry.cards.size,
        presetDeckCount: registry.decks.size,
        errors: registry.errors.map((err) => ({
          packDir: err.file ? `${err.packId}/${err.file}` : err.packId,
          message: err.message,
        })),
      });
    },
  );
}
