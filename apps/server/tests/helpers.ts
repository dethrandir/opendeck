import path from "node:path";
import { fileURLToPath } from "node:url";
import type { FastifyInstance } from "fastify";
import { buildApp, type BuildAppOptions } from "../src/app.js";
import type { ServerConfig } from "../src/config.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const REPO_ROOT = path.resolve(__dirname, "../../..");
export const PACKS_DIR = path.join(REPO_ROOT, "packs");

export const DEFAULT_ADMIN = {
  username: "admin",
  password: "admin-test-password-123",
  displayName: "Test Admin",
};

export async function createTestApp(
  overrides: {
    config?: Partial<ServerConfig>;
    options?: Omit<BuildAppOptions, "config">;
  } = {},
): Promise<FastifyInstance> {
  return buildApp({
    logger: false,
    ...overrides.options,
    config: {
      databasePath: ":memory:",
      packsDir: PACKS_DIR,
      adminUsername: DEFAULT_ADMIN.username,
      adminPassword: DEFAULT_ADMIN.password,
      adminDisplayName: DEFAULT_ADMIN.displayName,
      sessionSecret: "test-session-secret-that-is-at-least-32-chars",
      cookieSecure: false,
      unlockAllCards: true,
      rateLimitMax: 1000,
      ...overrides.config,
    },
  });
}

export function extractSessionCookie(
  setCookieHeader: string | string[] | undefined,
): string {
  const cookies = Array.isArray(setCookieHeader)
    ? setCookieHeader
    : setCookieHeader
      ? [setCookieHeader]
      : [];
  for (const c of cookies) {
    const part = c.split(";")[0]?.trim();
    if (part && part.startsWith("opendeck_session=")) {
      return part;
    }
  }
  throw new Error(`No opendeck_session cookie found in: ${JSON.stringify(setCookieHeader)}`);
}

export async function loginAsAdmin(app: FastifyInstance): Promise<string> {
  const res = await app.inject({
    method: "POST",
    url: "/api/v1/auth/login",
    payload: {
      username: DEFAULT_ADMIN.username,
      password: DEFAULT_ADMIN.password,
    },
  });
  if (res.statusCode !== 200) {
    throw new Error(`Admin login failed (${res.statusCode}): ${res.body}`);
  }
  return extractSessionCookie(res.headers["set-cookie"]);
}

export async function createInviteAndRegisterUser(
  app: FastifyInstance,
  adminCookie: string,
  user: { username: string; displayName: string; password?: string },
): Promise<{ userId: string; cookie: string }> {
  const inviteRes = await app.inject({
    method: "POST",
    url: "/api/v1/admin/invites",
    headers: { cookie: adminCookie },
    payload: { maxUses: 1 },
  });
  if (inviteRes.statusCode !== 201) {
    throw new Error(`Create invite failed: ${inviteRes.statusCode} ${inviteRes.body}`);
  }
  const { invite } = inviteRes.json();

  const regRes = await app.inject({
    method: "POST",
    url: "/api/v1/auth/register",
    payload: {
      username: user.username,
      displayName: user.displayName,
      password: user.password ?? "player-password-123",
      inviteCode: invite.code,
    },
  });
  if (regRes.statusCode !== 201) {
    throw new Error(`Register failed: ${regRes.statusCode} ${regRes.body}`);
  }
  const body = regRes.json();
  return {
    userId: body.user.id,
    cookie: extractSessionCookie(regRes.headers["set-cookie"]),
  };
}
