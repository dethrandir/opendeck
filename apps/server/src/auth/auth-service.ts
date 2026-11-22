import crypto from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { ServerConfig } from "../config.js";
import type { ApiKeysRepo } from "../db/repos/api-keys-repo.js";
import type { SessionsRepo } from "../db/repos/sessions-repo.js";
import { type UserRow, UsersRepo } from "../db/repos/users-repo.js";
import { hashPassword, sha256Hex } from "./crypto.js";

export const SESSION_COOKIE_NAME = "opendeck_session";

export interface AuthResult {
  user: UserRow;
  apiKeyId: string | null;
}

export class AuthService {
  constructor(
    private readonly config: ServerConfig,
    private readonly usersRepo: UsersRepo,
    private readonly sessionsRepo: SessionsRepo,
    private readonly apiKeysRepo: ApiKeysRepo,
  ) {}

  async ensureSeedUsers(): Promise<void> {
    this.usersRepo.seedBotSystem();
    if (!this.usersRepo.hasAnyAdmin()) {
      const passwordHash = await hashPassword(this.config.adminPassword);
      this.usersRepo.create({
        id: crypto.randomUUID(),
        username: this.config.adminUsername,
        displayName: this.config.adminDisplayName,
        passwordHash,
        role: "admin",
        status: "active",
      });
    }
  }

  getCookieOptions(maxAgeSeconds?: number) {
    return {
      httpOnly: true,
      sameSite: "lax" as const,
      path: "/",
      secure: this.config.cookieSecure,
      ...(maxAgeSeconds !== undefined ? { maxAge: maxAgeSeconds } : {}),
    };
  }

  createSessionForUser(userId: string, rawToken: string): { expiresAt: string } {
    const expiresAt = new Date(
      Date.now() + this.config.sessionTtlHours * 3600_000,
    ).toISOString();
    this.sessionsRepo.create({
      id: crypto.randomUUID(),
      userId,
      tokenHash: sha256Hex(rawToken),
      expiresAt,
    });
    return { expiresAt };
  }

  authenticateCredentialsWithContext(opts: {
    cookieToken?: string;
    bearerToken?: string;
    queryToken?: string;
  }): AuthResult | null {
    // 1. Bearer / query token (API key odk_... or raw session token)
    const token = opts.bearerToken ?? opts.queryToken;
    if (token) {
      if (token.startsWith("odk_")) {
        const key = this.apiKeysRepo.findActiveByHash(sha256Hex(token));
        if (!key) return null;
        const user = this.usersRepo.findById(key.userId);
        if (!user || user.status !== "active" || user.role === "bot") {
          return null;
        }
        this.apiKeysRepo.touchLastUsed(key.id);
        this.usersRepo.touchLastSeen(user.id);
        return { user, apiKeyId: key.id };
      }
      // Also allow raw session token if passed via Bearer/query
      const sess = this.sessionsRepo.findValidByTokenHash(sha256Hex(token));
      if (sess) {
        const user = this.usersRepo.findById(sess.userId);
        if (!user || user.status !== "active" || user.role === "bot") {
          return null;
        }
        return { user, apiKeyId: null };
      }
      return null;
    }

    // 2. Session cookie
    if (opts.cookieToken) {
      const sess = this.sessionsRepo.findValidByTokenHash(
        sha256Hex(opts.cookieToken),
      );
      if (!sess) return null;
      const user = this.usersRepo.findById(sess.userId);
      if (!user || user.status !== "active" || user.role === "bot") {
        return null;
      }
      return { user, apiKeyId: null };
    }

    return null;
  }

  authenticateFromCredentials(opts: {
    cookieToken?: string;
    bearerToken?: string;
    queryToken?: string;
  }): UserRow | null {
    return this.authenticateCredentialsWithContext(opts)?.user ?? null;
  }

  authenticateRequestWithContext(
    request: FastifyRequest,
    options: { allowQueryToken?: boolean } = {},
  ): AuthResult | null {
    const authHeader = request.headers.authorization;
    let bearerToken: string | undefined;
    if (typeof authHeader === "string" && authHeader.startsWith("Bearer ")) {
      bearerToken = authHeader.slice(7).trim();
    }

    let queryToken: string | undefined;
    if (options.allowQueryToken) {
      const q = request.query as Record<string, unknown> | undefined;
      if (q && typeof q.token === "string" && q.token.length > 0) {
        queryToken = q.token;
      }
    }

    const cookieToken = request.cookies?.[SESSION_COOKIE_NAME];

    return this.authenticateCredentialsWithContext({
      cookieToken,
      bearerToken,
      queryToken,
    });
  }

  authenticateRequest(
    request: FastifyRequest,
    options: { allowQueryToken?: boolean } = {},
  ): UserRow | null {
    return this.authenticateRequestWithContext(request, options)?.user ?? null;
  }

  requireAuth(options: { allowQueryToken?: boolean } = {}) {
    return async (request: FastifyRequest, reply: FastifyReply) => {
      const user = this.authenticateRequest(request, options);
      if (!user) {
        return reply.code(401).send({
          code: "UNAUTHORIZED",
          message: "Authentication required",
        });
      }
      request.authUser = user;
    };
  }

  requireAdmin() {
    return async (request: FastifyRequest, reply: FastifyReply) => {
      const user = this.authenticateRequest(request);
      if (!user) {
        return reply.code(401).send({
          code: "UNAUTHORIZED",
          message: "Authentication required",
        });
      }
      if (user.role !== "admin") {
        return reply.code(403).send({
          code: "FORBIDDEN",
          message: "Administrator privileges required",
        });
      }
      request.authUser = user;
    };
  }
}

declare module "fastify" {
  interface FastifyRequest {
    authUser?: UserRow;
  }
}
