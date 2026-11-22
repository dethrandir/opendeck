import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.js";
import { openDatabase } from "../src/db/database.js";
import { verifyDataset } from "../src/dataset/replay.js";
import {
  createInviteAndRegisterUser,
  extractSessionCookie,
  loginAsAdmin,
  PACKS_DIR,
} from "./helpers.js";

const ADMIN_PASSWORD = "restart-admin-password-123";
const SESSION_SECRET = "restart-session-secret-0123456789abcdef";
const tempDirs: string[] = [];
const apps: FastifyInstance[] = [];

afterEach(async () => {
  while (apps.length > 0) {
    const app = apps.pop();
    if (app) await app.close();
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function configFor(databasePath: string) {
  return {
    databasePath,
    packsDir: PACKS_DIR,
    adminUsername: "admin",
    adminPassword: ADMIN_PASSWORD,
    adminDisplayName: "Restart Admin",
    sessionSecret: SESSION_SECRET,
    cookieSecure: false,
    unlockAllCards: true,
    rateLimitMax: 1000,
  };
}

describe("dataset restart reconciliation", () => {
  it("labels active episodes from a dead process as interrupted/server_restart and replays them", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "opendeck-dataset-restart-"));
    tempDirs.push(dir);
    const dbPath = path.join(dir, "opendeck.sqlite");

    // First "process": the App writes a live sandbox episode, then the DB is
    // closed without onClose, mimicking SIGKILL (the e2e tier also does this).
    const db1 = openDatabase(dbPath);
    const app1 = await buildApp({ config: configFor(dbPath), db: db1, logger: false });
    const admin1 = await loginAsAdminWith(app1, ADMIN_PASSWORD);
    const create = await app1.inject({
      method: "POST",
      url: "/api/v1/sandbox/matches",
      headers: { cookie: admin1 },
      payload: {
        mode: "control_both",
        seed: "restart-sandbox-seed",
        skipMulligan: true,
      },
    });
    expect(create.statusCode).toBe(201);
    const matchId = create.json().matchId as string;

    const active = db1
      .prepare("SELECT id, status FROM episodes WHERE match_id = ?")
      .all(matchId) as Array<{ id: string; status: string }>;
    expect(active).toHaveLength(1);
    expect(active[0]!.status).toBe("active");
    const activeEpisodeId = active[0]!.id;

    // A ranked match row left active must also be closed honestly on boot.
    db1
      .prepare(
        "INSERT INTO matches (id, room_code, mode, status, winner_user_id, rounds_json, seed, started_at, finished_at) VALUES (?, ?, 'pvp', 'active', NULL, '[]', ?, ?, NULL)",
      )
      .run("leftover-active-match", "AAAAAA", "seed", new Date().toISOString());
    db1.close();

    // Second "process" boots against the same file.
    const app2 = await buildApp({
      config: configFor(dbPath),
      logger: false,
    });
    apps.push(app2);
    const admin2 = await loginAsAdminWith(app2, ADMIN_PASSWORD);

    const summaries = await app2.inject({
      method: "GET",
      url: "/api/v1/admin/dataset/episodes",
      headers: { cookie: admin2 },
    });
    expect(summaries.statusCode).toBe(200);
    const episode = (
      summaries.json().episodes as Array<Record<string, unknown>>
    ).find((candidate) => candidate.episodeId === activeEpisodeId);
    expect(episode).toMatchObject({
      status: "interrupted",
      interruptionReason: "server_restart",
      kind: "sandbox",
    });

    const inspect = openDatabase(dbPath);
    const leftoverMatch = inspect
      .prepare("SELECT status, finished_at FROM matches WHERE id = ?")
      .get("leftover-active-match") as {
      status: string;
      finished_at: string | null;
    };
    expect(leftoverMatch.status).toBe("aborted");
    expect(leftoverMatch.finished_at).not.toBeNull();
    inspect.close();

    const exportRes = await app2.inject({
      method: "GET",
      url: "/api/v1/admin/dataset/export?view=truth",
      headers: { cookie: admin2 },
    });
    expect(exportRes.statusCode).toBe(200);
    const summary = await verifyDataset(exportRes.body);
    expect(summary.episodes).toBe(1);
    expect(summary.interrupted).toBe(1);
    expect(summary.completed).toBe(0);
    expect(exportRes.body).toContain("server_restart");

    // The database closed above is owned by app2 now; app2.close() shuts it.
  }, 30_000);
});

async function loginAsAdminWith(
  app: FastifyInstance,
  password: string,
): Promise<string> {
  const res = await app.inject({
    method: "POST",
    url: "/api/v1/auth/login",
    payload: { username: "admin", password },
  });
  expect(res.statusCode, res.body).toBe(200);
  return extractSessionCookie(res.headers["set-cookie"]);
}

describe("dataset bot restart reconciliation", () => {
  it("reconciles an active PvP/bot room and replays the labelled partial episode", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "opendeck-dataset-bot-restart-"));
    tempDirs.push(dir);
    const dbPath = path.join(dir, "opendeck.sqlite");
    const db1 = openDatabase(dbPath);
    const app1 = await buildApp({ config: configFor(dbPath), db: db1, logger: false });
    const admin = await loginAsAdminWith(app1, ADMIN_PASSWORD);
    const player = await createInviteAndRegisterUser(app1, admin, {
      username: "bot_restart_player",
      displayName: "Bot Restart Player",
      password: "bot-restart-password-123",
    });
    const decks = await app1.inject({
      method: "GET",
      url: "/api/v1/decks",
      headers: { cookie: player.cookie },
    });
    const presets = (decks.json().decks as Array<{ id: string; isPreset: boolean }>)
      .filter((deck) => deck.isPreset)
      .map((deck) => deck.id);
    const room = await app1.inject({
      method: "POST",
      url: "/api/v1/rooms",
      headers: { cookie: player.cookie },
      payload: { mode: "pvp", deckId: presets[0] },
    });
    const roomCode = room.json().room.code as string;
    const bot = await app1.inject({
      method: "POST",
      url: `/api/v1/rooms/${roomCode}/bot`,
      headers: { cookie: player.cookie },
      payload: { deckId: presets[1], difficulty: "strategic" },
    });
    expect(bot.statusCode, bot.body).toBe(200);
    const ws = await app1.injectWS("/ws", { headers: { cookie: player.cookie } });
    ws.send(JSON.stringify({ type: "room:join", roomCode, role: "player" }));
    ws.send(JSON.stringify({ type: "room:ready", roomCode, ready: true }));
    let matchId: string | null = null;
    const deadline = Date.now() + 5000;
    while (!matchId && Date.now() < deadline) {
      const rooms = await app1.inject({
        method: "GET",
        url: "/api/v1/rooms",
        headers: { cookie: player.cookie },
      });
      matchId =
        (rooms.json().rooms as Array<{ code: string; matchId?: string | null }>).find(
          (candidate) => candidate.code === roomCode,
        )?.matchId ?? null;
      if (!matchId) await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(matchId).toBeTruthy();
    ws.close();
    const episode = db1
      .prepare("SELECT id, status FROM episodes WHERE match_id = ?")
      .get(matchId) as { id: string; status: string };
    expect(episode.status).toBe("active");
    db1.close();

    const app2 = await buildApp({ config: configFor(dbPath), logger: false });
    apps.push(app2);
    const admin2 = await loginAsAdminWith(app2, ADMIN_PASSWORD);
    const exportRes = await app2.inject({
      method: "GET",
      url: "/api/v1/admin/dataset/export?view=truth",
      headers: { cookie: admin2 },
    });
    expect(exportRes.statusCode, exportRes.body).toBe(200);
    const summary = await verifyDataset(exportRes.body);
    expect(summary.episodes).toBe(1);
    expect(summary.interrupted).toBe(1);
    expect(exportRes.body).toContain("server_restart");
    expect(exportRes.body).toContain('"kind":"bot"');
  }, 30_000);
});
