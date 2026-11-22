import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { verifyDataset } from "../../../apps/server/src/dataset/replay.js";
import {
  makeTempDir,
  removeTempDir,
  REPO_ROOT,
  SERVER_ENTRY,
} from "../helpers/env.js";
import { HttpClient } from "../helpers/http-client.js";

const ADMIN_PASSWORD = "dataset-e2e-admin-password-123";
const SESSION_SECRET = "dataset-e2e-session-secret-0123456789abcdef";
const tempDirs: string[] = [];
const children: ChildProcess[] = [];

afterEach(async () => {
  while (children.length > 0) {
    const child = children.pop();
    if (child) await killForcefully(child);
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) removeTempDir(dir);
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
        server.close(() => reject(new Error("no port")));
        return;
      }
      server.close((error) => (error ? reject(error) : resolve(address.port)));
    });
  });
}

function startServer(dbPath: string, port: number): ChildProcess {
  const child = spawn(process.execPath, [SERVER_ENTRY], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      HOST: "127.0.0.1",
      NODE_ENV: "test",
      APP_ORIGIN: `http://127.0.0.1:${port}`,
      DATABASE_PATH: dbPath,
      PACKS_DIR: path.join(REPO_ROOT, "packs"),
      SESSION_SECRET,
      COOKIE_SECURE: "false",
      ADMIN_USERNAME: "admin",
      ADMIN_PASSWORD,
      ADMIN_DISPLAY_NAME: "Dataset E2E Admin",
      UNLOCK_ALL_CARDS: "true",
      OPENDECK_BUILD_ID: "dataset-e2e-build",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.push(child);
  return child;
}

async function waitForHealth(baseUrl: string, child: ChildProcess): Promise<void> {
  const deadline = Date.now() + 30_000;
  let lastError = "no response";
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`server exited early with ${child.exitCode}`);
    }
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) {
        const body = (await response.json()) as { contentHash?: string };
        expect(body.contentHash).toMatch(/^sha256:/);
        return;
      }
      lastError = `HTTP ${response.status}`;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await sleep(100);
  }
  throw new Error(`server never became healthy: ${lastError}`);
}

async function killForcefully(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill("SIGKILL");
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) return;
    await sleep(25);
  }
}

async function login(baseUrl: string): Promise<HttpClient> {
  const client = new HttpClient(baseUrl);
  const res = await client.post("/api/v1/auth/login", {
    username: "admin",
    password: ADMIN_PASSWORD,
  });
  expect(res.status, res.text).toBe(200);
  return client;
}

describe("dataset survives a forced process restart", () => {
  it("SIGKILLs a live sandbox, reconciles the episode on boot, exports and replays it", async () => {
    const dir = makeTempDir("opendeck-dataset-kill-");
    tempDirs.push(dir);
    const dbPath = path.join(dir, "opendeck.sqlite");

    const port1 = await freePort();
    const base1 = `http://127.0.0.1:${port1}`;
    const server1 = startServer(dbPath, port1);
    await waitForHealth(base1, server1);

    const admin1 = await login(base1);
    const decksRes = await admin1.get<{ decks: Array<{ id: string; isPreset: boolean }> }>(
      "/api/v1/decks",
    );
    expect(decksRes.status, decksRes.text).toBe(200);
    const presets = decksRes.json!.decks.filter((deck) => deck.isPreset);
    expect(presets.length).toBeGreaterThanOrEqual(2);

    const create = await admin1.post<{
      matchId: string;
      observations: {
        p1: { legalActions: Array<{ type: string }> };
      };
    }>("/api/v1/sandbox/matches", {
      mode: "control_both",
      p1DeckId: presets[0]!.id,
      p2DeckId: presets[1]!.id,
      seed: "e2e-forced-restart-seed",
      skipMulligan: true,
    });
    expect(create.status, create.text).toBe(201);
    const matchId = create.json!.matchId;

    const action = await admin1.post(
      `/api/v1/sandbox/matches/${matchId}/action`,
      { side: "p1", action: { type: "pass" } },
    );
    expect(action.status, action.text).toBe(200);

    // Crash, not a graceful shutdown: no onClose reconciliation may run.
    await killForcefully(server1);
    expect(server1.exitCode !== null || server1.signalCode !== null).toBe(true);

    const port2 = await freePort();
    const base2 = `http://127.0.0.1:${port2}`;
    const server2 = startServer(dbPath, port2);
    await waitForHealth(base2, server2);

    const admin2 = await login(base2);
    const summaries = await admin2.get<{
      episodes: Array<Record<string, unknown>>;
    }>("/api/v1/admin/dataset/episodes");
    expect(summaries.status, summaries.text).toBe(200);
    expect(summaries.json!.episodes).toHaveLength(1);
    expect(summaries.json!.episodes[0]).toMatchObject({
      kind: "sandbox",
      status: "interrupted",
      interruptionReason: "server_restart",
      steps: 1,
    });

    const exported = await admin2.get(
      "/api/v1/admin/dataset/export?view=truth",
    );
    expect(exported.status, exported.text).toBe(200);
    expect(exported.text).toContain("server_restart");
    expect(exported.text).not.toContain(ADMIN_PASSWORD);
    expect(exported.text).not.toContain("opendeck_session");
    const summary = await verifyDataset(exported.text);
    expect(summary.episodes).toBe(1);
    expect(summary.interrupted).toBe(1);
    expect(summary.steps).toBe(1);

    await killForcefully(server2);
    expect(fs.existsSync(dbPath)).toBe(true);
  }, 90_000);
});
