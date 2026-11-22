import path from "node:path";
import { isIP } from "node:net";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../..",
);

const DEFAULT_SESSION_SECRET =
  "change-me-to-a-long-random-secret-at-least-32-chars";
const DEFAULT_ADMIN_PASSWORD = "change-me-admin-password";
const MIN_SESSION_SECRET_LENGTH = 32;
const MIN_ADMIN_PASSWORD_LENGTH = 12;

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
  trustProxy: boolean | string | string[];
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

function resolveRootPath(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  if (raw === ":memory:") return raw;
  return path.isAbsolute(raw) ? raw : path.resolve(REPO_ROOT, raw);
}

function parseTrustProxy(
  raw: string | undefined,
): boolean | string | string[] {
  const value = raw?.trim();
  if (!value || value.toLowerCase() === "false") return false;
  if (value.toLowerCase() === "true") {
    throw new Error(
      "TRUST_PROXY must list explicit proxy IP addresses or CIDR ranges; " +
        "boolean true would trust spoofable X-Forwarded-For headers.",
    );
  }

  const entries = value
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  if (entries.length === 0) return false;

  for (const entry of entries) {
    const [address, prefix, extra] = entry.split("/");
    const family = address ? isIP(address) : 0;
    const maxPrefix = family === 4 ? 32 : family === 6 ? 128 : -1;
    const prefixNumber =
      prefix === undefined ? undefined : Number.parseInt(prefix, 10);
    if (
      extra !== undefined ||
      family === 0 ||
      (prefix !== undefined &&
        (!/^\d+$/.test(prefix) ||
          prefixNumber === undefined ||
          prefixNumber < 0 ||
          prefixNumber > maxPrefix))
    ) {
      throw new Error(
        `TRUST_PROXY contains an invalid proxy address or CIDR range: ${entry}`,
      );
    }
  }

  return entries.length === 1 ? entries[0]! : entries;
}

function assertSafeProductionConfig(
  nodeEnv: string,
  sessionSecret: string,
  adminPassword: string,
): void {
  if (nodeEnv !== "production") return;
  const problems: string[] = [];
  if (
    sessionSecret === DEFAULT_SESSION_SECRET ||
    sessionSecret.length < MIN_SESSION_SECRET_LENGTH
  ) {
    problems.push(
      `SESSION_SECRET must be a unique value of at least ${MIN_SESSION_SECRET_LENGTH} characters`,
    );
  }
  if (
    adminPassword === DEFAULT_ADMIN_PASSWORD ||
    adminPassword.length < MIN_ADMIN_PASSWORD_LENGTH
  ) {
    problems.push(
      `ADMIN_PASSWORD must be a unique value of at least ${MIN_ADMIN_PASSWORD_LENGTH} characters`,
    );
  }
  if (problems.length > 0) {
    throw new Error(
      `Unsafe production configuration: ${problems.join("; ")}. ` +
        "Set these values in the repo-root .env or the process environment before starting production.",
    );
  }
}

export function loadConfig(overrides: Partial<ServerConfig> = {}): ServerConfig {
  // The documented .env lives at the workspace root, while pnpm runs the
  // server from apps/server. Load it explicitly so `pnpm dev` and the packaged
  // start command see the same configuration.
  dotenv.config({ path: path.join(REPO_ROOT, ".env"), quiet: true });

  const nodeEnv = overrides.nodeEnv ?? process.env.NODE_ENV ?? "development";
  const cookieSecureDefault = nodeEnv === "production";
  const sessionSecret =
    overrides.sessionSecret ??
    process.env.SESSION_SECRET ??
    DEFAULT_SESSION_SECRET;
  const adminPassword =
    overrides.adminPassword ??
    process.env.ADMIN_PASSWORD ??
    DEFAULT_ADMIN_PASSWORD;

  assertSafeProductionConfig(nodeEnv, sessionSecret, adminPassword);

  return {
    port: overrides.port ?? parseIntOr(process.env.PORT, 3001),
    host: overrides.host ?? process.env.HOST ?? "0.0.0.0",
    nodeEnv,
    appOrigin:
      overrides.appOrigin ??
      process.env.APP_ORIGIN ??
      "http://localhost:5173",
    databasePath:
      overrides.databasePath ??
      resolveRootPath(process.env.DATABASE_PATH) ??
      path.join(REPO_ROOT, "data/opendeck.db"),
    packsDir:
      overrides.packsDir ??
      resolveRootPath(process.env.PACKS_DIR) ??
      path.join(REPO_ROOT, "packs"),
    sessionSecret,
    cookieSecure:
      overrides.cookieSecure ??
      parseBoolean(process.env.COOKIE_SECURE, cookieSecureDefault),
    sessionTtlHours:
      overrides.sessionTtlHours ??
      parseIntOr(process.env.SESSION_TTL_HOURS, 24 * 14),
    adminUsername:
      overrides.adminUsername ?? process.env.ADMIN_USERNAME ?? "admin",
    adminPassword,
    adminDisplayName:
      overrides.adminDisplayName ?? process.env.ADMIN_DISPLAY_NAME ?? "Admin",
    unlockAllCards:
      overrides.unlockAllCards ??
      parseBoolean(process.env.UNLOCK_ALL_CARDS, true),
    webDistDir:
      overrides.webDistDir ?? resolveRootPath(process.env.WEB_DIST_DIR),
    rateLimitMax: overrides.rateLimitMax ?? 100,
    rateLimitTimeWindowMs: overrides.rateLimitTimeWindowMs ?? 60_000,
    trustProxy:
      overrides.trustProxy ?? parseTrustProxy(process.env.TRUST_PROXY),
  };
}

export const SERVER_REPO_ROOT = REPO_ROOT;
