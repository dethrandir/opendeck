import { afterEach, describe, expect, it } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import net from "node:net";
import fs from "node:fs";
import path from "node:path";
import { REPO_ROOT } from "../helpers/env.js";
import { HttpClient } from "../helpers/http-client.js";

const children: ChildProcess[] = [];
const databaseFiles: string[] = [];

afterEach(async () => {
  while (children.length > 0) {
    const child = children.pop();
    if (child) await stopChild(child);
  }
  for (const file of databaseFiles.splice(0)) {
    for (const suffix of ["", "-shm", "-wal"]) {
      fs.rmSync(`${file}${suffix}`, { force: true });
    }
  }
});

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close(() => reject(new Error("Could not allocate a free port")));
        return;
      }
      server.close((error) => (error ? reject(error) : resolve(address.port)));
    });
  });
}

function startChild(
  command: string,
  args: string[],
  env: Record<string, string>,
): ChildProcess {
  const child = spawn(command, args, {
    cwd: REPO_ROOT,
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe"],
    detached: process.platform !== "win32",
  });
  children.push(child);
  return child;
}

async function stopChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const signal = (name: NodeJS.Signals) => {
    try {
      if (child.pid && process.platform !== "win32") {
        process.kill(-child.pid, name);
      } else {
        child.kill(name);
      }
    } catch {
      // already gone
    }
  };
  signal("SIGTERM");
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) return;
    await sleep(50);
  }
  signal("SIGKILL");
}

async function waitForHttp(
  url: string,
  predicate: (response: Response) => boolean,
  timeoutMs = 30_000,
): Promise<Response> {
  const deadline = Date.now() + timeoutMs;
  let lastError = "no response";
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (predicate(response)) return response;
      lastError = `HTTP ${response.status}`;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await sleep(150);
  }
  throw new Error(`Timed out waiting for ${url}: ${lastError}`);
}

async function waitForExit(
  child: ChildProcess,
  timeoutMs = 15_000,
): Promise<{ code: number | null; stderr: string }> {
  let stderr = "";
  child.stderr?.on("data", (chunk: Buffer) => {
    stderr += chunk.toString("utf8");
  });
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      return { code: child.exitCode, stderr };
    }
    await sleep(50);
  }
  throw new Error(`Process did not exit within ${timeoutMs}ms. stderr: ${stderr}`);
}

async function assertBothPresetsAndAssets(baseUrl: string, password: string) {
  const client = new HttpClient(baseUrl);
  const login = await client.post("/api/v1/auth/login", {
    username: "admin",
    password,
  });
  expect(login.status, login.text).toBe(200);
  const packs = await client.get<{
    presetDecks: Array<{ id: string }>;
    cards: Array<{ id: string }>;
  }>("/api/v1/packs");
  expect(packs.status, packs.text).toBe(200);
  expect(packs.json!.presetDecks).toHaveLength(2);
  expect(packs.json!.cards.length).toBeGreaterThan(10);
  const asset = await client.get(
    "/api/v1/assets/starter-chaos/assets/images/gandalf.svg",
  );
  expect(asset.status, asset.text).toBe(200);
  expect(asset.headers["content-type"]).toContain("image/svg+xml");
  return client;
}

const SESSION_SECRET = "documented-startup-session-secret-0123456789";
const ADMIN_PASSWORD = "documented-admin-password-123";

describe("documented startup commands", () => {
  it("runs the documented development command with root paths, proxy, and both presets", async () => {
    const apiPort = await freePort();
    const webPort = await freePort();
    const db = path.join(REPO_ROOT, "data", `e2e-dev-${Date.now()}.sqlite`);
    databaseFiles.push(db);
    startChild("pnpm", ["dev"], {
      PORT: String(apiPort),
      HOST: "127.0.0.1",
      NODE_ENV: "development",
      APP_ORIGIN: `http://localhost:${webPort}`,
      DATABASE_PATH: path.relative(REPO_ROOT, db),
      PACKS_DIR: "./packs",
      SESSION_SECRET,
      COOKIE_SECURE: "false",
      ADMIN_USERNAME: "admin",
      ADMIN_PASSWORD,
      ADMIN_DISPLAY_NAME: "Startup Admin",
      UNLOCK_ALL_CARDS: "true",
      WEB_PORT: String(webPort),
      OPENDECK_SERVER_URL: `http://127.0.0.1:${apiPort}`,
    });
    await waitForHttp(`http://127.0.0.1:${apiPort}/health`, (r) => r.ok);
    await waitForHttp(`http://localhost:${webPort}/`, (r) => r.ok);
    // Go through the Vite proxy exactly as a browser would.
    await assertBothPresetsAndAssets(
      `http://localhost:${webPort}`,
      ADMIN_PASSWORD,
    );
  }, 90_000);

  it("serves the built SPA with relative repo-root paths in production mode", async () => {
    const port = await freePort();
    const db = path.join(
      REPO_ROOT,
      "data",
      `e2e-prod-${Date.now()}.sqlite`,
    );
    databaseFiles.push(db);
    startChild("pnpm", ["--filter", "@opendeck/server", "start"], {
      PORT: String(port),
      HOST: "127.0.0.1",
      NODE_ENV: "production",
      APP_ORIGIN: `http://127.0.0.1:${port}`,
      WEB_DIST_DIR: "apps/web/dist",
      PACKS_DIR: "./packs",
      DATABASE_PATH: path.relative(REPO_ROOT, db),
      SESSION_SECRET,
      COOKIE_SECURE: "false",
      ADMIN_USERNAME: "admin",
      ADMIN_PASSWORD,
      ADMIN_DISPLAY_NAME: "Startup Admin",
      UNLOCK_ALL_CARDS: "true",
    });
    await waitForHttp(`http://127.0.0.1:${port}/health`, (r) => r.ok);
    const root = await waitForHttp(`http://127.0.0.1:${port}/`, (r) => r.ok);
    expect(await root.text()).toContain('id="root"');
    await assertBothPresetsAndAssets(
      `http://127.0.0.1:${port}`,
      ADMIN_PASSWORD,
    );
  }, 60_000);

  it("refuses to boot production with placeholder secrets", async () => {
    const port = await freePort();
    const child = startChild("pnpm", ["--filter", "@opendeck/server", "start"], {
      PORT: String(port),
      HOST: "127.0.0.1",
      NODE_ENV: "production",
      APP_ORIGIN: `http://127.0.0.1:${port}`,
      WEB_DIST_DIR: "apps/web/dist",
      PACKS_DIR: "./packs",
      DATABASE_PATH: "./data/e2e-unsafe-production.sqlite",
      SESSION_SECRET: "change-me-to-a-long-random-secret-at-least-32-chars",
      ADMIN_PASSWORD: "change-me-admin-password",
      COOKIE_SECURE: "false",
    });
    const result = await waitForExit(child);
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain("Unsafe production configuration");
  }, 30_000);
});
