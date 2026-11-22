import { afterEach, describe, expect, it, vi } from "vitest";
import path from "node:path";
import { loadConfig, SERVER_REPO_ROOT } from "../src/config.js";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("server configuration for documented startup", () => {
  it("resolves workspace-root .env paths from the repo root, not the package cwd", () => {
    vi.stubEnv("PACKS_DIR", "./packs");
    vi.stubEnv("DATABASE_PATH", "./data/startup-check.sqlite");
    vi.stubEnv("WEB_DIST_DIR", "apps/web/dist");
    const config = loadConfig({ nodeEnv: "test" });
    expect(config.packsDir).toBe(path.join(SERVER_REPO_ROOT, "packs"));
    expect(config.databasePath).toBe(
      path.join(SERVER_REPO_ROOT, "data/startup-check.sqlite"),
    );
    expect(config.webDistDir).toBe(
      path.join(SERVER_REPO_ROOT, "apps/web/dist"),
    );
  });

  it("defaults packs and the database to workspace-root locations", () => {
    vi.stubEnv("PACKS_DIR", "");
    vi.stubEnv("DATABASE_PATH", "");
    vi.stubEnv("WEB_DIST_DIR", "");
    const config = loadConfig({ nodeEnv: "test" });
    expect(config.packsDir).toBe(path.join(SERVER_REPO_ROOT, "packs"));
    expect(config.databasePath).toBe(
      path.join(SERVER_REPO_ROOT, "data/opendeck.db"),
    );
    expect(config.webDistDir).toBeUndefined();
  });

  it("rejects placeholder production secrets instead of booting insecurely", () => {
    expect(() =>
      loadConfig({
        nodeEnv: "production",
        sessionSecret: "change-me-to-a-long-random-secret-at-least-32-chars",
        adminPassword: "change-me-admin-password",
      }),
    ).toThrow(/Unsafe production configuration/);

    expect(() =>
      loadConfig({
        nodeEnv: "production",
        sessionSecret: "too-short",
        adminPassword: "short",
      }),
    ).toThrow(/SESSION_SECRET.*ADMIN_PASSWORD/);
  });

  it("accepts unique, sufficiently long production secrets", () => {
    const config = loadConfig({
      nodeEnv: "production",
      sessionSecret: "production-test-session-secret-0123456789",
      adminPassword: "production-admin-password-123",
    });
    expect(config.cookieSecure).toBe(true);
    expect(config.sessionSecret.length).toBeGreaterThanOrEqual(32);
  });
});
