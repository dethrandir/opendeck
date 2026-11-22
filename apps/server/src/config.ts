import path from "node:path";
import dotenv from "dotenv";

export interface ServerConfig {
  port: number;
  host: string;
  nodeEnv: string;
  appOrigin: string;
  databasePath: string;
  packsDir: string;
  sessionSecret: string;
  cookieSecure: boolean;
  sessionTtlHours: number;
  adminUsername: string;
  adminPassword: string;
  adminDisplayName: string;
  unlockAllCards: boolean;
  webDistDir?: string;
  rateLimitMax: number;
  rateLimitTimeWindowMs: number;
}

function parseBoolean(raw: string | undefined, defaultValue: boolean): boolean {
  if (raw === undefined || raw === "") return defaultValue;
  return raw.toLowerCase() === "true" || raw === "1";
}

function parseIntOr(raw: string | undefined, defaultValue: number): number {
  if (!raw) return defaultValue;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : defaultValue;
}

export function loadConfig(overrides: Partial<ServerConfig> = {}): ServerConfig {
  dotenv.config({ quiet: true });

  const nodeEnv = overrides.nodeEnv ?? process.env.NODE_ENV ?? "development";
  const cookieSecureDefault = nodeEnv === "production";

  return {
    port: overrides.port ?? parseIntOr(process.env.PORT, 3001),
    host: overrides.host ?? process.env.HOST ?? "0.0.0.0",
    nodeEnv,
    appOrigin: overrides.appOrigin ?? process.env.APP_ORIGIN ?? "http://localhost:5173",
    databasePath:
      overrides.databasePath ??
      process.env.DATABASE_PATH ??
      path.resolve(process.cwd(), "data/opendeck.db"),
    packsDir:
      overrides.packsDir ??
      process.env.PACKS_DIR ??
      path.resolve(process.cwd(), "packs"),
    sessionSecret:
      overrides.sessionSecret ??
      process.env.SESSION_SECRET ??
      "change-me-to-a-long-random-secret-at-least-32-chars",
    cookieSecure:
      overrides.cookieSecure ??
      parseBoolean(process.env.COOKIE_SECURE, cookieSecureDefault),
    sessionTtlHours:
      overrides.sessionTtlHours ??
      parseIntOr(process.env.SESSION_TTL_HOURS, 24 * 14),
    adminUsername:
      overrides.adminUsername ?? process.env.ADMIN_USERNAME ?? "admin",
    adminPassword:
      overrides.adminPassword ??
      process.env.ADMIN_PASSWORD ??
      "change-me-admin-password",
    adminDisplayName:
      overrides.adminDisplayName ?? process.env.ADMIN_DISPLAY_NAME ?? "Admin",
    unlockAllCards:
      overrides.unlockAllCards ??
      parseBoolean(process.env.UNLOCK_ALL_CARDS, true),
    webDistDir: overrides.webDistDir ?? (process.env.WEB_DIST_DIR || undefined),
    rateLimitMax: overrides.rateLimitMax ?? 100,
    rateLimitTimeWindowMs: overrides.rateLimitTimeWindowMs ?? 60_000,
  };
}
