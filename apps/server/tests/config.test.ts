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

  it("does not trust forwarded headers by default", () => {
    vi.stubEnv("TRUST_PROXY", "");
    expect(loadConfig({ nodeEnv: "test" }).trustProxy).toBe(false);
    vi.stubEnv("TRUST_PROXY", "false");
    expect(loadConfig({ nodeEnv: "test" }).trustProxy).toBe(false);
  });

  it("accepts only explicit proxy addresses and CIDR ranges", () => {
    vi.stubEnv("TRUST_PROXY", "172.30.0.10");
    expect(loadConfig({ nodeEnv: "test" }).trustProxy).toBe("172.30.0.10");
    vi.stubEnv("TRUST_PROXY", "172.30.0.10, 2001:db8::/32");
    expect(loadConfig({ nodeEnv: "test" }).trustProxy).toEqual([
      "172.30.0.10",
      "2001:db8::/32",
    ]);
    vi.stubEnv("TRUST_PROXY", "true");
    expect(() => loadConfig({ nodeEnv: "test" })).toThrow(
      /explicit proxy IP addresses or CIDR ranges/,
    );
    vi.stubEnv("TRUST_PROXY", "not-an-ip");
    expect(() => loadConfig({ nodeEnv: "test" })).toThrow(
      /invalid proxy address/,
    );
  });
});
