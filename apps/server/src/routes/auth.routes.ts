import crypto from "node:crypto";
import type { FastifyInstance } from "fastify";
import { LoginRequestSchema, RegisterRequestSchema } from "@opendeck/shared";
import { AuthService, SESSION_COOKIE_NAME } from "../auth/auth-service.js";
import {
  generateSessionToken,
  hashPassword,
  sha256Hex,
  verifyPassword,
} from "../auth/crypto.js";
import type { ServerConfig } from "../config.js";
import { withTransaction } from "../db/database.js";
import type { InvitesRepo } from "../db/repos/invites-repo.js";
import type { SessionsRepo } from "../db/repos/sessions-repo.js";
import { toPublicUser, type UsersRepo } from "../db/repos/users-repo.js";
import type { DatabaseSync } from "node:sqlite";

function isSqliteUniqueConstraintError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const sqliteErr = err as Error & { errcode?: number };
  if (sqliteErr.errcode === 2067) return true; // SQLITE_CONSTRAINT_UNIQUE
  return sqliteErr.message.includes("UNIQUE constraint failed");
}

export function registerAuthRoutes(
  app: FastifyInstance,
  deps: {
    config: ServerConfig;
    db: DatabaseSync;
    authService: AuthService;
    usersRepo: UsersRepo;
    sessionsRepo: SessionsRepo;
    invitesRepo: InvitesRepo;
  },
): void {
  const { config, db, authService, usersRepo, sessionsRepo, invitesRepo } = deps;

  const authRateConfig = {
    rateLimit: {
      max: config.rateLimitMax,
      timeWindow: config.rateLimitTimeWindowMs,
    },
  };

  app.post(
    "/api/v1/auth/register",
    {
      config: authRateConfig,
      schema: {
        tags: ["Auth"],
        summary: "Register via invite code (active) or access request (pending)",
        body: { type: "object", additionalProperties: true },
      },
    },
    async (request, reply) => {
      const parsed = RegisterRequestSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({
          code: "VALIDATION_ERROR",
          message: "Invalid registration payload",
          details: parsed.error.flatten(),
        });
      }

      const { username, displayName, password, inviteCode } = parsed.data;
      if (usersRepo.findByUsername(username)) {
        return reply.code(409).send({
          code: "USERNAME_TAKEN",
          message: "Username is already taken",
        });
      }

      const passwordHash = await hashPassword(password);
      const userId = crypto.randomUUID();

      if (inviteCode) {
        let consumeResult: ReturnType<InvitesRepo["consumeCodeAtomically"]>;
        try {
          consumeResult = withTransaction(db, () => {
            if (usersRepo.findByUsername(username)) {
              throw new Error("DUPLICATE_USERNAME");
            }
            const existing = invitesRepo.findByCode(inviteCode);
            const nowIso = new Date().toISOString();
            if (!existing) {
              return { ok: false as const, reason: "NOT_FOUND" as const };
            }
            if (existing.expiresAt && existing.expiresAt <= nowIso) {
              return { ok: false as const, reason: "EXPIRED" as const };
            }
            if (existing.usedCount >= existing.maxUses) {
              return { ok: false as const, reason: "EXHAUSTED" as const };
            }
            const upd = db
              .prepare(
                `UPDATE invite_codes
                 SET used_count = used_count + 1
                 WHERE id = ? AND used_count < max_uses AND (expires_at IS NULL OR expires_at > ?)`,
              )
              .run(existing.id, nowIso);
            if (upd.changes === 0) {
              return { ok: false as const, reason: "EXHAUSTED" as const };
            }
            usersRepo.create({
              id: userId,
              username,
              displayName,
              passwordHash,
              role: "user",
              status: "active",
            });
            return { ok: true as const, invite: existing };
          });
        } catch (err) {
          if (
            (err instanceof Error && err.message === "DUPLICATE_USERNAME") ||
            isSqliteUniqueConstraintError(err)
          ) {
            return reply.code(409).send({
              code: "USERNAME_TAKEN",
              message: "Username is already taken",
            });
          }
          throw err;
        }

        if (!consumeResult.ok) {
          const status = consumeResult.reason === "NOT_FOUND" ? 400 : 403;
          return reply.code(status).send({
            code: `INVITE_${consumeResult.reason}`,
            message: `Invite code is ${consumeResult.reason.toLowerCase()}`,
          });
        }

        const created = usersRepo.findById(userId);
        if (!created) {
          return reply.code(500).send({
            code: "INTERNAL_ERROR",
            message: "Failed to create user",
          });
        }

        const rawToken = generateSessionToken();
        authService.createSessionForUser(created.id, rawToken);
        reply.setCookie(
          SESSION_COOKIE_NAME,
          rawToken,
          authService.getCookieOptions(config.sessionTtlHours * 3600),
        );

        return reply.code(201).send({ user: toPublicUser(created) });
      }

      // Access request registration -> pending, NO cookie
      try {
        const created = usersRepo.create({
          id: userId,
          username,
          displayName,
          passwordHash,
          role: "user",
          status: "pending",
        });
        return reply.code(201).send({ user: toPublicUser(created) });
      } catch (err) {
        if (isSqliteUniqueConstraintError(err)) {
          return reply.code(409).send({
            code: "USERNAME_TAKEN",
            message: "Username is already taken",
          });
        }
        throw err;
      }
    },
  );

  app.post(
    "/api/v1/auth/login",
    {
      config: authRateConfig,
      schema: {
        tags: ["Auth"],
        summary: "Log in with username and password",
        body: { type: "object", additionalProperties: true },
      },
    },
    async (request, reply) => {
      const parsed = LoginRequestSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({
          code: "VALIDATION_ERROR",
          message: "Invalid login payload",
          details: parsed.error.flatten(),
        });
      }

      const user = usersRepo.findByUsername(parsed.data.username);
      if (!user) {
        return reply.code(401).send({
          code: "INVALID_CREDENTIALS",
          message: "Invalid username or password",
        });
      }

      if (user.role === "bot") {
        return reply.code(403).send({
          code: "BOT_LOGIN_FORBIDDEN",
          message: "System bot accounts cannot log in",
        });
      }

      const ok = await verifyPassword(parsed.data.password, user.passwordHash);
      if (!ok) {
        return reply.code(401).send({
          code: "INVALID_CREDENTIALS",
          message: "Invalid username or password",
        });
      }

      if (user.status === "pending") {
        return reply.code(403).send({
          code: "ACCOUNT_PENDING",
          message: "Account is awaiting admin approval",
        });
      }
      if (user.status === "banned") {
        return reply.code(403).send({
          code: "ACCOUNT_BANNED",
          message: "Account is banned",
        });
      }

      const nowIso = new Date().toISOString();
      usersRepo.touchLastSeen(user.id, nowIso);
      const rawToken = generateSessionToken();
      authService.createSessionForUser(user.id, rawToken);
      reply.setCookie(
        SESSION_COOKIE_NAME,
        rawToken,
        authService.getCookieOptions(config.sessionTtlHours * 3600),
      );

      const refreshed = usersRepo.findById(user.id) ?? user;
      return reply.code(200).send({ user: toPublicUser(refreshed) });
    },
  );

  app.post(
    "/api/v1/auth/logout",
    {
      schema: {
        tags: ["Auth"],
        summary: "Log out and revoke current session cookie",
      },
    },
    async (request, reply) => {
      const token = request.cookies?.[SESSION_COOKIE_NAME];
      if (token) {
        sessionsRepo.deleteByTokenHash(sha256Hex(token));
      }
      reply.clearCookie(SESSION_COOKIE_NAME, authService.getCookieOptions());
      return reply.code(200).send({ ok: true });
    },
  );

  app.get(
    "/api/v1/auth/me",
    {
      preHandler: [authService.requireAuth()],
      schema: {
        tags: ["Auth"],
        summary: "Get current authenticated user",
        security: [{ cookieAuth: [] }, { bearerAuth: [] }],
      },
    },
    async (request, reply) => {
      const user = request.authUser!;
      return reply.code(200).send({ user: toPublicUser(user) });
    },
  );
}
