import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { LegalAction, MatchObservation, WsServerFrame } from "@opendeck/shared";
import { loadConfig } from "../src/config.js";
import { openDatabase, runMigrations } from "../src/db/database.js";
import { DecksRepo } from "../src/db/repos/decks-repo.js";
import { MatchesRepo } from "../src/db/repos/matches-repo.js";
import { MetaRepo } from "../src/db/repos/meta-repo.js";
import { UsersRepo } from "../src/db/repos/users-repo.js";
import { DeckService } from "../src/services/deck-service.js";
import { MatchOrchestrator, type WsConnectionState } from "../src/services/match-orchestrator.js";
import { PackService } from "../src/services/pack-service.js";
import {
  createInviteAndRegisterUser,
  createTestApp,
  loginAsAdmin,
  PACKS_DIR,
} from "./helpers.js";

const appsToClose: FastifyInstance[] = [];

afterEach(async () => {
  while (appsToClose.length > 0) {
    const app = appsToClose.pop();
    if (app) await app.close();
  }
});

function pickSafeBotLikeAction(obs: MatchObservation) {
  const legal = obs.legalActions;
  const finishMulligan = legal.find((a) => a.type === "finish_mulligan");
  if (finishMulligan) return { type: "finish_mulligan" as const };

  const endTurn = legal.find((a) => a.type === "end_turn");
  if (endTurn) return { type: "end_turn" as const };

  const playCard = legal.find(
    (a): a is Extract<LegalAction, { type: "play_card" }> =>
      a.type === "play_card" && !a.requiresTarget,
  );
  if (playCard) {
    return {
      type: "play_card" as const,
      cardInstanceId: playCard.cardInstanceId,
      row: playCard.validRows[0],
    };
  }

  const anyPlay = legal.find(
    (a): a is Extract<LegalAction, { type: "play_card" }> =>
      a.type === "play_card",
  );
  if (anyPlay) {
    const firstTarget = anyPlay.validTargets?.[0];
    return {
      type: "play_card" as const,
      cardInstanceId: anyPlay.cardInstanceId,
      row: anyPlay.validRows[0],
      target:
        firstTarget?.kind === "unit"
          ? { kind: "unit" as const, instanceId: firstTarget.instanceId }
          : firstTarget?.kind === "row"
            ? { kind: "row" as const, side: firstTarget.side, row: firstTarget.row }
            : undefined,
    };
  }

  return { type: "pass" as const };
}

async function waitForWsFrame<T extends WsServerFrame["type"]>(
  messages: WsServerFrame[],
  predicate: (f: WsServerFrame) => f is Extract<WsServerFrame, { type: T }>,
  timeoutMs = 3000,
): Promise<Extract<WsServerFrame, { type: T }>> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const idx = messages.findIndex(predicate);
    if (idx !== -1) {
      const [found] = messages.splice(idx, 1);
      return found as Extract<WsServerFrame, { type: T }>;
    }
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`Timed out waiting for WS frame. Seen: ${JSON.stringify(messages.map((m) => m.type))}`);
}

describe("Features #24–27: Rooms, WS, REST Match Sync, Bot AI, Emote Rate Limiter & Stats", () => {
  it("runs a full PvP match over real WebSocket + REST sync, enforces FOW redaction, burst emote rate limiting, and persists stats", async () => {
    const app = await createTestApp();
    appsToClose.push(app);

    const adminCookie = await loginAsAdmin(app);
    const p1 = await createInviteAndRegisterUser(app, adminCookie, {
      username: "pvp_p1",
      displayName: "Player One",
    });
    const p2 = await createInviteAndRegisterUser(app, adminCookie, {
      username: "pvp_p2",
      displayName: "Player Two",
    });
    const spec = await createInviteAndRegisterUser(app, adminCookie, {
      username: "pvp_spec",
      displayName: "Spectator",
    });

    // API key for p2 to test real WebSocket ?token= auth over listen({ port: 0 })
    const keyRes = await app.inject({
      method: "POST",
      url: "/api/v1/api-keys",
      headers: { cookie: p2.cookie },
      payload: { name: "p2-ws-key" },
    });
    const p2Token = keyRes.json().plaintextKey;

    const specKeyRes = await app.inject({
      method: "POST",
      url: "/api/v1/api-keys",
      headers: { cookie: spec.cookie },
      payload: { name: "spec-ws-key" },
    });
    const specToken = specKeyRes.json().plaintextKey;

    // Create room via REST
    const createRoomRes = await app.inject({
      method: "POST",
      url: "/api/v1/rooms",
      headers: { cookie: p1.cookie },
      payload: { mode: "pvp", deckId: "starter-chaos:deck-historical" },
    });
    expect(createRoomRes.statusCode).toBe(201);
    const roomCode = createRoomRes.json().room.code;

    const listRoomsRes = await app.inject({
      method: "GET",
      url: "/api/v1/rooms",
      headers: { cookie: p2.cookie },
    });
    expect(listRoomsRes.statusCode).toBe(200);
    expect(
      listRoomsRes.json().rooms.some((r: { code: string }) => r.code === roomCode),
    ).toBe(true);

    // p2 joins via REST, spec spectates via REST
    const joinRes = await app.inject({
      method: "POST",
      url: `/api/v1/rooms/${roomCode}/join`,
      headers: { cookie: p2.cookie },
      payload: { deckId: "starter-chaos:deck-meme-wizards" },
    });
    expect(joinRes.statusCode).toBe(200);

    const specRes = await app.inject({
      method: "POST",
      url: `/api/v1/rooms/${roomCode}/spectate`,
      headers: { cookie: spec.cookie },
    });
    expect(specRes.statusCode).toBe(200);

    // Start real HTTP/WS listener on ephemeral port
    const address = await app.listen({ port: 0, host: "127.0.0.1" });
    const wsBase = address.replace("http://", "ws://");

    const p1KeyRes = await app.inject({
      method: "POST",
      url: "/api/v1/api-keys",
      headers: { cookie: p1.cookie },
      payload: { name: "p1-ws-key" },
    });
    const p1Token = p1KeyRes.json().plaintextKey;

    const p1Msgs: WsServerFrame[] = [];
    const p2Msgs: WsServerFrame[] = [];
    const specMsgs: WsServerFrame[] = [];

    // p1 connects unauthenticated and sends first { type: "auth", token } frame
    const ws1 = new WebSocket(`${wsBase}/ws`);
    // p2 connects using ?token= query param
    const ws2 = new WebSocket(`${wsBase}/ws?token=${encodeURIComponent(p2Token)}`);
    // spec connects using ?token=
    const wsSpec = new WebSocket(`${wsBase}/ws?token=${encodeURIComponent(specToken)}`);

    ws1.addEventListener("message", (ev) => p1Msgs.push(JSON.parse(String(ev.data))));
    ws2.addEventListener("message", (ev) => p2Msgs.push(JSON.parse(String(ev.data))));
    wsSpec.addEventListener("message", (ev) => specMsgs.push(JSON.parse(String(ev.data))));

    await Promise.all([
      new Promise<void>((res) => ws1.addEventListener("open", () => res())),
      new Promise<void>((res) => ws2.addEventListener("open", () => res())),
      new Promise<void>((res) => wsSpec.addEventListener("open", () => res())),
    ]);

    try {
      ws1.send(JSON.stringify({ type: "auth", token: p1Token }));
      await waitForWsFrame(p1Msgs, (f): f is Extract<WsServerFrame, { type: "auth:ok" }> => f.type === "auth:ok");
      await waitForWsFrame(p2Msgs, (f): f is Extract<WsServerFrame, { type: "auth:ok" }> => f.type === "auth:ok");
      await waitForWsFrame(specMsgs, (f): f is Extract<WsServerFrame, { type: "auth:ok" }> => f.type === "auth:ok");

      ws1.send(JSON.stringify({ type: "room:join", roomCode, role: "player" }));
      ws2.send(JSON.stringify({ type: "room:join", roomCode, role: "player" }));
      wsSpec.send(JSON.stringify({ type: "room:join", roomCode, role: "spectator" }));

      // Ready up via WS (with omitted roomCode to verify connection-tracked room)
      ws1.send(JSON.stringify({ type: "room:ready", ready: true }));
      ws2.send(JSON.stringify({ type: "room:ready", ready: true }));

      const state1 = await waitForWsFrame(
        p1Msgs,
        (f): f is Extract<WsServerFrame, { type: "match:state" }> => f.type === "match:state",
      );
      const state2 = await waitForWsFrame(
        p2Msgs,
        (f): f is Extract<WsServerFrame, { type: "match:state" }> => f.type === "match:state",
      );
      const stateSpec = await waitForWsFrame(
        specMsgs,
        (f): f is Extract<WsServerFrame, { type: "match:state" }> => f.type === "match:state",
      );

      // Fog of War assertions
      expect(state1.observation.viewerSide).toBe("p1");
      expect(state1.observation.p1.hand).toBeDefined();
      expect(state1.observation.p2.hand).toBeUndefined();

      expect(state2.observation.viewerSide).toBe("p2");
      expect(state2.observation.p2.hand).toBeDefined();
      expect(state2.observation.p1.hand).toBeUndefined();

      expect(stateSpec.observation.viewerSide).toBe("spectator");
      expect(stateSpec.observation.p1.hand).toBeUndefined();
      expect(stateSpec.observation.p2.hand).toBeUndefined();
      expect(stateSpec.observation.legalActions).toEqual([]);

      const matchId = state1.observation.matchId;

      // Emote burst rate limiter: 5 rapid emotes succeed, flood gets RATE_LIMITED without disconnect
      for (let i = 0; i < 5; i++) {
        ws1.send(
          JSON.stringify({
            type: "match:emote",
            matchId,
            emoteId: "starter-chaos:heheheha",
          }),
        );
      }
      for (let i = 0; i < 5; i++) {
        const emoteFrame = await waitForWsFrame(
          p2Msgs,
          (f): f is Extract<WsServerFrame, { type: "match:emote" }> => f.type === "match:emote",
        );
        expect(emoteFrame.side).toBe("p1");
        expect(emoteFrame.emoteId).toBe("starter-chaos:heheheha");
      }

      // Send 6 more rapidly to trigger rate limiter
      for (let i = 0; i < 6; i++) {
        ws1.send(
          JSON.stringify({
            type: "match:emote",
            matchId,
            emoteId: "starter-chaos:heheheha",
          }),
        );
      }
      const rateLimitErr = await waitForWsFrame(
        p1Msgs,
        (f): f is Extract<WsServerFrame, { type: "error" }> => f.type === "error",
      );
      expect(rateLimitErr.code).toBe("RATE_LIMITED");
      expect(ws1.readyState).toBe(WebSocket.OPEN);

      // Play match to completion mixing REST POST /api/v1/matches/:id/action and WS
      let latestP1 = state1.observation;
      let latestP2 = state2.observation;

      // Finish mulligan for p1 via REST, verifying WS broadcast to p2
      const restMulligan = await app.inject({
        method: "POST",
        url: `/api/v1/matches/${matchId}/action`,
        headers: { cookie: p1.cookie },
        payload: { action: { type: "finish_mulligan" } },
      });
      expect(restMulligan.statusCode).toBe(200);
      latestP1 = restMulligan.json().observation;

      // Finish mulligan for p2 via WS
      ws2.send(
        JSON.stringify({
          type: "match:action",
          matchId,
          action: { type: "finish_mulligan" },
        }),
      );
      const afterMulligan2 = await waitForWsFrame(
        p2Msgs,
        (f): f is Extract<WsServerFrame, { type: "match:state" }> =>
          f.type === "match:state" && f.observation.phase === "playing",
      );
      latestP2 = afterMulligan2.observation;
      const afterMulligan1 = await waitForWsFrame(
        p1Msgs,
        (f): f is Extract<WsServerFrame, { type: "match:state" }> =>
          f.type === "match:state" && f.observation.phase === "playing",
      );
      latestP1 = afterMulligan1.observation;

      let safetySteps = 0;
      while (latestP1.phase !== "finished" && safetySteps < 200) {
        safetySteps++;
        if (latestP1.phase === "mulligan") {
          if (!latestP1.p1.mulliganFinished) {
            const r = await app.inject({
              method: "POST",
              url: `/api/v1/matches/${matchId}/action`,
              headers: { cookie: p1.cookie },
              payload: { action: { type: "finish_mulligan" } },
            });
            latestP1 = r.json().observation;
          }
          if (!latestP2.p2.mulliganFinished) {
            const r = await app.inject({
              method: "POST",
              url: `/api/v1/matches/${matchId}/action`,
              headers: { cookie: p2.cookie },
              payload: { action: { type: "finish_mulligan" } },
            });
            latestP2 = r.json().observation;
          }
          const s1 = await app.inject({
            method: "GET",
            url: `/api/v1/matches/${matchId}/state`,
            headers: { cookie: p1.cookie },
          });
          latestP1 = s1.json().observation;
          const s2 = await app.inject({
            method: "GET",
            url: `/api/v1/matches/${matchId}/state`,
            headers: { cookie: p2.cookie },
          });
          latestP2 = s2.json().observation;
          continue;
        }

        const actorSide = latestP1.activeSide;
        if (actorSide === "p1") {
          const act = pickSafeBotLikeAction(latestP1);
          const r = await app.inject({
            method: "POST",
            url: `/api/v1/matches/${matchId}/action`,
            headers: { cookie: p1.cookie },
            payload: { action: act },
          });
          expect(r.statusCode).toBe(200);
          latestP1 = r.json().observation;
          const s2 = await app.inject({
            method: "GET",
            url: `/api/v1/matches/${matchId}/state`,
            headers: { cookie: p2.cookie },
          });
          latestP2 = s2.json().observation;
        } else {
          const act = pickSafeBotLikeAction(latestP2);
          const r = await app.inject({
            method: "POST",
            url: `/api/v1/matches/${matchId}/action`,
            headers: { cookie: p2.cookie },
            payload: { action: act },
          });
          expect(r.statusCode).toBe(200);
          latestP2 = r.json().observation;
          const s1 = await app.inject({
            method: "GET",
            url: `/api/v1/matches/${matchId}/state`,
            headers: { cookie: p1.cookie },
          });
          latestP1 = s1.json().observation;
        }
      }

      expect(latestP1.phase).toBe("finished");

      // Post-finish GET /api/v1/matches/:id/state still works cleanly
      const finalState = await app.inject({
        method: "GET",
        url: `/api/v1/matches/${matchId}/state`,
        headers: { cookie: p1.cookie },
      });
      expect(finalState.statusCode).toBe(200);
      expect(finalState.json().observation.phase).toBe("finished");

      // Stats persisted and exposed via GET /api/v1/users/me/stats
      const statsRes = await app.inject({
        method: "GET",
        url: "/api/v1/users/me/stats",
        headers: { cookie: p1.cookie },
      });
      expect(statsRes.statusCode).toBe(200);
      const statsBody = statsRes.json();
      expect(statsBody.stats.matchesPlayed).toBe(1);
      expect(statsBody.stats.totalEmotesSent).toBeGreaterThanOrEqual(5);
      expect(statsBody.rivalries).toHaveLength(1);
      expect(statsBody.rivalries[0].opponentUsername).toBe("pvp_p2");
      expect(statsBody.recentMatches).toHaveLength(1);
      expect(statsBody.topCards.length).toBeGreaterThan(0);

      // Rematch resets room cleanly
      const rematchRes = await app.inject({
        method: "POST",
        url: `/api/v1/rooms/${roomCode}/rematch`,
        headers: { cookie: p1.cookie },
      });
      expect(rematchRes.statusCode).toBe(200);
      expect(rematchRes.json().room.status).toBe("waiting");
    } finally {
      ws1.close();
      ws2.close();
      wsSpec.close();
    }
  });

  it("plays a complete vs-Bot room match automatically handling bot mulligan & turns", async () => {
    const app = await createTestApp();
    appsToClose.push(app);

    const adminCookie = await loginAsAdmin(app);
    const p1 = await createInviteAndRegisterUser(app, adminCookie, {
      username: "bot_challenger",
      displayName: "Human",
    });

    // Create room and add bot
    const roomRes = await app.inject({
      method: "POST",
      url: "/api/v1/rooms",
      headers: { cookie: p1.cookie },
      payload: { mode: "pvp", deckId: "starter-chaos:deck-historical" },
    });
    const roomCode = roomRes.json().room.code;

    const addBot = await app.inject({
      method: "POST",
      url: `/api/v1/rooms/${roomCode}/bot`,
      headers: { cookie: p1.cookie },
      payload: { deckId: "starter-chaos:deck-meme-wizards", difficulty: "heuristic" },
    });
    expect(addBot.statusCode).toBe(200);
    expect(addBot.json().room.mode).toBe("bot");
    expect(addBot.json().room.p2.isBot).toBe(true);

    // Join and ready via injectWS
    const ws = await app.injectWS("/ws", {
      headers: { cookie: p1.cookie },
    });
    const frames: WsServerFrame[] = [];
    ws.on("message", (data: Buffer) => {
      frames.push(JSON.parse(data.toString("utf8")));
    });

    ws.send(JSON.stringify({ type: "room:join", roomCode, role: "player" }));
    ws.send(JSON.stringify({ type: "room:ready", roomCode, ready: true }));

    const initialState = await waitForWsFrame(
      frames,
      (f): f is Extract<WsServerFrame, { type: "match:state" }> => f.type === "match:state",
    );
    const matchId = initialState.observation.matchId;

    // Human finishes mulligan via REST -> Bot AI should automatically finish its mulligan too
    let obs: MatchObservation = (
      await app.inject({
        method: "POST",
        url: `/api/v1/matches/${matchId}/action`,
        headers: { cookie: p1.cookie },
        payload: { action: { type: "finish_mulligan" } },
      })
    ).json().observation;

    // Poll slightly if bot runs asynchronously or check immediately if synchronous
    for (let i = 0; i < 30 && obs.phase === "mulligan"; i++) {
      await new Promise((r) => setTimeout(r, 15));
      obs = (
        await app.inject({
          method: "GET",
          url: `/api/v1/matches/${matchId}/state`,
          headers: { cookie: p1.cookie },
        })
      ).json().observation;
    }
    expect(obs.phase).toBe("playing");

    let steps = 0;
    while (obs.phase !== "finished" && steps < 100) {
      steps++;
      if (obs.phase === "mulligan" && !obs.p1.mulliganFinished) {
        obs = (
          await app.inject({
            method: "POST",
            url: `/api/v1/matches/${matchId}/action`,
            headers: { cookie: p1.cookie },
            payload: { action: { type: "finish_mulligan" } },
          })
        ).json().observation;
      } else if (obs.phase === "playing" && obs.activeSide === "p1") {
        obs = (
          await app.inject({
            method: "POST",
            url: `/api/v1/matches/${matchId}/action`,
            headers: { cookie: p1.cookie },
            payload: { action: { type: "pass" } },
          })
        ).json().observation;
      } else {
        await new Promise((r) => setTimeout(r, 15));
        obs = (
          await app.inject({
            method: "GET",
            url: `/api/v1/matches/${matchId}/state`,
            headers: { cookie: p1.cookie },
          })
        ).json().observation;
      }
    }

    expect(obs.phase).toBe("finished");

    const stats = await app.inject({
      method: "GET",
      url: "/api/v1/users/me/stats",
      headers: { cookie: p1.cookie },
    });
    expect(stats.statusCode).toBe(200);
    expect(stats.json().stats.matchesPlayed).toBe(1);
    expect(stats.json().recentMatches[0].mode).toBe("bot");

    ws.close();
  });

  it("prevents async re-entrancy race on concurrent room:ready frames (single match created, single DB row, zero orphaned sessions)", async () => {
    const db = openDatabase(":memory:");
    const app = await createTestApp({ options: { db } });
    appsToClose.push(app);

    try {
      const adminCookie = await loginAsAdmin(app);
      const p1 = await createInviteAndRegisterUser(app, adminCookie, {
        username: "ready_racer",
        displayName: "Ready Racer",
      });

      const keyRes = await app.inject({
        method: "POST",
        url: "/api/v1/api-keys",
        headers: { cookie: p1.cookie },
        payload: { name: "racer-key" },
      });
      const token = keyRes.json().plaintextKey;

      const roomRes = await app.inject({
        method: "POST",
        url: "/api/v1/rooms",
        headers: { cookie: p1.cookie },
        payload: { mode: "bot", deckId: "starter-chaos:deck-historical" },
      });
      expect(roomRes.statusCode).toBe(201);
      const roomCode = roomRes.json().room.code;

      const address = await app.listen({ port: 0, host: "127.0.0.1" });
      const wsBase = address.replace("http://", "ws://");

      const frames1: WsServerFrame[] = [];
      const frames2: WsServerFrame[] = [];
      const ws1 = new WebSocket(`${wsBase}/ws?token=${encodeURIComponent(token)}`);
      const ws2 = new WebSocket(`${wsBase}/ws?token=${encodeURIComponent(token)}`);

      ws1.addEventListener("message", (ev) => frames1.push(JSON.parse(String(ev.data))));
      ws2.addEventListener("message", (ev) => frames2.push(JSON.parse(String(ev.data))));

      await Promise.all([
        new Promise<void>((res) => ws1.addEventListener("open", () => res())),
        new Promise<void>((res) => ws2.addEventListener("open", () => res())),
      ]);

      try {
        await waitForWsFrame(frames1, (f): f is Extract<WsServerFrame, { type: "auth:ok" }> => f.type === "auth:ok");
        await waitForWsFrame(frames2, (f): f is Extract<WsServerFrame, { type: "auth:ok" }> => f.type === "auth:ok");

        ws1.send(JSON.stringify({ type: "room:join", roomCode, role: "player" }));
        ws2.send(JSON.stringify({ type: "room:join", roomCode, role: "player" }));
        await waitForWsFrame(frames1, (f): f is Extract<WsServerFrame, { type: "room:update" }> => f.type === "room:update");
        await waitForWsFrame(frames2, (f): f is Extract<WsServerFrame, { type: "room:update" }> => f.type === "room:update");

        // Fire concurrent room:ready frames from both sockets + double-send in the same tick
        await Promise.all([
          Promise.resolve().then(() => ws1.send(JSON.stringify({ type: "room:ready", roomCode, ready: true }))),
          Promise.resolve().then(() => ws2.send(JSON.stringify({ type: "room:ready", roomCode, ready: true }))),
          Promise.resolve().then(() => ws1.send(JSON.stringify({ type: "room:ready", roomCode, ready: true }))),
        ]);

        const stateFrame = await waitForWsFrame(
          frames1,
          (f): f is Extract<WsServerFrame, { type: "match:state" }> => f.type === "match:state",
        );
        // Allow any in-flight duplicate startMatchForRoom calls to settle
        await new Promise((r) => setTimeout(r, 250));

        const allMatchIds = new Set(
          [...frames1, ...frames2, stateFrame]
            .filter((f): f is Extract<WsServerFrame, { type: "match:state" }> => f.type === "match:state")
            .map((f) => f.observation.matchId),
        );
        expect(allMatchIds.size).toBe(1);

        const countRow = db
          .prepare("SELECT COUNT(*) AS cnt FROM matches WHERE room_code = ?")
          .get(roomCode) as { cnt: number };
        expect(countRow.cnt).toBe(1);

        // Room's matchId matches the single DB match row
        const roomsList = await app.inject({
          method: "GET",
          url: "/api/v1/rooms",
          headers: { cookie: p1.cookie },
        });
        const room = roomsList.json().rooms.find((r: { code: string }) => r.code === roomCode);
        expect(room.status).toBe("in_match");
        expect(room.matchId).toBe(stateFrame.observation.matchId);
      } finally {
        ws1.close();
        ws2.close();
      }
    } finally {
      const appToClose = appsToClose.pop();
      if (appToClose) await appToClose.close();
      db.close();
    }
  });

  it("cleans up matchLocks after finalization and caps finishedSnapshots with LRU eviction", async () => {
    const db = openDatabase(":memory:");
    runMigrations(db);
    try {
      const config = loadConfig({ databasePath: ":memory:", packsDir: PACKS_DIR });
      const usersRepo = new UsersRepo(db);
      usersRepo.seedBotSystem();
      const user = usersRepo.create({
        id: "user-lru-1",
        username: "lru_tester",
        displayName: "LRU Tester",
        passwordHash: "hash",
        role: "user",
        status: "active",
      });

      const packService = await PackService.create(PACKS_DIR);
      const deckService = new DeckService(
        config,
        packService,
        new DecksRepo(db),
        new MetaRepo(db),
      );
      const orchestrator = new MatchOrchestrator(
        packService,
        deckService,
        new MatchesRepo(db),
        { maxFinishedSnapshots: 2 },
      );

      const conn: WsConnectionState = {
        id: "conn-lru-1",
        user,
        apiKeyId: null,
        socket: { readyState: 1, send: () => {}, close: () => {} },
        currentRoomCode: null,
      };
      orchestrator.registerConnection(conn);

      const playQuickMatch = async (): Promise<string> => {
        const room = orchestrator.createRoom(user, {
          mode: "bot",
          deckId: "starter-chaos:deck-historical",
        });
        await orchestrator.wsJoinRoom(conn, room.code, "player");
        await orchestrator.wsSetReady(conn, room.code, true);
        const updatedRoom = orchestrator.getRoom(room.code)!;
        const matchId = updatedRoom.matchId!;

        let obs = orchestrator.getMatchObservationForUser(matchId, user.id)!;
        let guard = 0;
        while (obs.phase !== "finished" && guard < 30) {
          guard++;
          if (obs.phase === "mulligan") {
            obs = (
              await orchestrator.submitMatchAction(matchId, user, {
                type: "finish_mulligan",
              })
            ).observation;
          } else {
            obs = (
              await orchestrator.submitMatchAction(matchId, user, {
                type: "pass",
              })
            ).observation;
          }
        }
        expect(obs.phase).toBe("finished");
        return matchId;
      };

      const m1 = await playQuickMatch();
      expect(orchestrator.getActiveMatchCount()).toBe(0);
      expect(orchestrator.getMatchLockCount()).toBe(0);
      expect(orchestrator.getFinishedSnapshotCount()).toBe(1);

      const m2 = await playQuickMatch();
      expect(orchestrator.getFinishedSnapshotCount()).toBe(2);

      // Touch m1 via read so m2 becomes LRU and gets evicted when m3 finishes
      expect(orchestrator.getMatchObservationForUser(m1, user.id)).not.toBeNull();

      const m3 = await playQuickMatch();
      expect(orchestrator.getMatchLockCount()).toBe(0);
      expect(orchestrator.getFinishedSnapshotCount()).toBe(2);
      expect(orchestrator.getMatchObservationForUser(m1, user.id)).not.toBeNull();
      expect(orchestrator.getMatchObservationForUser(m2, user.id)).toBeNull();
      expect(orchestrator.getMatchObservationForUser(m3, user.id)).not.toBeNull();

      orchestrator.disposeAll();
    } finally {
      db.close();
    }
  });
});
