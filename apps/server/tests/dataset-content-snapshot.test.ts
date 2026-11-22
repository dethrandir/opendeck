import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { verifyDataset } from "../src/dataset/replay.js";
import {
  createTestApp,
  loginAsAdmin,
  PACKS_DIR,
} from "./helpers.js";
import { exportDataset } from "./dataset-helpers.js";

const tempDirs: string[] = [];
const apps: FastifyInstance[] = [];

afterEach(async () => {
  while (apps.length > 0) {
    const app = apps.pop();
    if (app) await app.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("episode content snapshot is independent of live packs", () => {
  it("still replays after the pack directory is edited and reloaded", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "opendeck-dataset-packs-"));
    tempDirs.push(dir);
    const packsDir = path.join(dir, "packs");
    cpSync(PACKS_DIR, packsDir, { recursive: true });

    const app = await createTestApp({ config: { packsDir } });
    apps.push(app);
    const adminCookie = await loginAsAdmin(app);

    const create = await app.inject({
      method: "POST",
      url: "/api/v1/sandbox/matches",
      headers: { cookie: adminCookie },
      payload: { mode: "control_both", seed: "snapshot-live-edit", skipMulligan: true },
    });
    expect(create.statusCode, create.body).toBe(201);
    const matchId = create.json().matchId as string;
    const action = await app.inject({
      method: "POST",
      url: `/api/v1/sandbox/matches/${matchId}/action`,
      headers: { cookie: adminCookie },
      payload: { side: "p1", action: { type: "pass" } },
    });
    expect(action.statusCode, action.body).toBe(200);
    const dispose = await app.inject({
      method: "DELETE",
      url: `/api/v1/sandbox/matches/${matchId}`,
      headers: { cookie: adminCookie },
    });
    expect(dispose.statusCode).toBe(200);

    const exported = await exportDataset(app, adminCookie, {
      view: "truth",
    });
    expect(exported.statusCode).toBe(200);
    const beforeHealth = await app.inject({ method: "GET", url: "/health" });
    const contentHashBefore = beforeHealth.json().contentHash as string;
    expect(contentHashBefore).toMatch(/^sha256:/);

    // Edit live content and hot reload. The old episode must keep its snapshot.
    const cardFile = path.join(packsDir, "starter-chaos/cards/red-guard.json");
    const card = JSON.parse(readFileSync(cardFile, "utf8")) as { name: string };
    card.name = `${card.name} (post-recording edit)`;
    writeFileSync(cardFile, JSON.stringify(card, null, 2));
    const reload = await app.inject({
      method: "POST",
      url: "/api/v1/admin/packs/reload",
      headers: { cookie: adminCookie },
    });
    expect(reload.statusCode, reload.body).toBe(200);
    const afterHealth = await app.inject({ method: "GET", url: "/health" });
    expect(afterHealth.json().contentHash).not.toBe(contentHashBefore);

    const summary = await verifyDataset(exported.text);
    expect(summary.episodes).toBe(1);
    expect(summary.interrupted).toBe(1);
    expect(summary.steps).toBe(1);
  }, 30_000);
});
