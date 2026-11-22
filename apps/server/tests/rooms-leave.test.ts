import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { WsServerFrame } from "@opendeck/shared";
import {
  createInviteAndRegisterUser,
  createTestApp,
  loginAsAdmin,
} from "./helpers.js";

const appsToClose: FastifyInstance[] = [];
afterEach(async () => {
  while (appsToClose.length > 0) {
    const app = appsToClose.pop();
    if (app) await app.close();
  }
});

async function waitForWsFrame<T extends WsServerFrame["type"]>(
  messages: WsServerFrame[],
  predicate: (frame: WsServerFrame) => frame is Extract<WsServerFrame, { type: T }>,
  timeoutMs = 3000,
): Promise<Extract<WsServerFrame, { type: T }>> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const index = messages.findIndex(predicate);
    if (index !== -1) {
      const [found] = messages.splice(index, 1);
      return found as Extract<WsServerFrame, { type: T }>;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(
    `Timed out waiting for WS frame. Seen: ${JSON.stringify(messages.map((m) => m.type))}`,
  );
}

async function connectAuthedWs(
  wsBase: string,
  token: string,
): Promise<{ ws: WebSocket; messages: WsServerFrame[] }> {
  const messages: WsServerFrame[] = [];
  const ws = new WebSocket(
    `${wsBase}/ws?token=${encodeURIComponent(token)}`,
  );
  ws.addEventListener("message", (event) => {
    messages.push(JSON.parse(String(event.data)) as WsServerFrame);
  });
  await new Promise<void>((resolve) =>
    ws.addEventListener("open", () => resolve(), { once: true }),
  );
  await waitForWsFrame(
    messages,
    (frame): frame is Extract<WsServerFrame, { type: "auth:ok" }> =>
      frame.type === "auth:ok",
  );
  return { ws, messages };
}

async function createApiKey(
  app: FastifyInstance,
  cookie: string,
  name: string,
): Promise<string> {
  const response = await app.inject({
    method: "POST",
    url: "/api/v1/api-keys",
    headers: { cookie },
    payload: { name },
  });
  expect(response.statusCode, response.body).toBe(201);
  return response.json().plaintextKey;
}

describe("explicit room leave", () => {
  it("ready -> leave -> other ready does not start or resurrect the match", async () => {
    const app = await createTestApp();
    appsToClose.push(app);
    const adminCookie = await loginAsAdmin(app);
    const p1 = await createInviteAndRegisterUser(app, adminCookie, {
      username: "leave_p1",
      displayName: "Leave One",
    });
    const p2 = await createInviteAndRegisterUser(app, adminCookie, {
      username: "leave_p2",
      displayName: "Leave Two",
    });
    const p1Key = await createApiKey(app, p1.cookie, "leave-p1");
    const p2Key = await createApiKey(app, p2.cookie, "leave-p2");

    const createRes = await app.inject({
      method: "POST",
      url: "/api/v1/rooms",
      headers: { cookie: p1.cookie },
      payload: {
        mode: "pvp",
        deckId: "starter-chaos:deck-historical",
      },
    });
    expect(createRes.statusCode, createRes.body).toBe(201);
    const roomCode = createRes.json().room.code as string;
    const joinRes = await app.inject({
      method: "POST",
      url: `/api/v1/rooms/${roomCode}/join`,
      headers: { cookie: p2.cookie },
      payload: { deckId: "starter-chaos:deck-meme-wizards" },
    });
    expect(joinRes.statusCode, joinRes.body).toBe(200);

    const address = await app.listen({ port: 0, host: "127.0.0.1" });
    const wsBase = address.replace("http://", "ws://");
    const ws1 = await connectAuthedWs(wsBase, p1Key);
    const ws2 = await connectAuthedWs(wsBase, p2Key);
    try {
      ws1.ws.send(JSON.stringify({ type: "room:join", roomCode, role: "player" }));
      ws2.ws.send(JSON.stringify({ type: "room:join", roomCode, role: "player" }));
      await waitForWsFrame(
        ws1.messages,
        (frame): frame is Extract<WsServerFrame, { type: "room:update" }> =>
          frame.type === "room:update" && frame.room.p2?.username === "leave_p2",
      );
      await waitForWsFrame(
        ws2.messages,
        (frame): frame is Extract<WsServerFrame, { type: "room:update" }> =>
          frame.type === "room:update",
      );

      ws1.ws.send(JSON.stringify({ type: "room:ready", roomCode, ready: true }));
      const readyUpdate = await waitForWsFrame(
        ws2.messages,
        (frame): frame is Extract<WsServerFrame, { type: "room:update" }> =>
          frame.type === "room:update" && frame.room.p1?.ready === true,
      );
      expect(readyUpdate.room.p2?.ready).toBe(false);

      ws1.ws.send(JSON.stringify({ type: "room:leave", roomCode }));
      const leftUpdate = await waitForWsFrame(
        ws2.messages,
        (frame): frame is Extract<WsServerFrame, { type: "room:update" }> =>
          frame.type === "room:update" && frame.room.p1 === null,
      );
      expect(leftUpdate.room.status).toBe("waiting");
      expect(leftUpdate.room.p2?.ready).toBe(false);
      expect(leftUpdate.room.matchId).toBeNull();

      // The remaining player can ready again, but no match may start without p1.
      ws2.ws.send(JSON.stringify({ type: "room:ready", roomCode, ready: true }));
      await waitForWsFrame(
        ws2.messages,
        (frame): frame is Extract<WsServerFrame, { type: "room:update" }> =>
          frame.type === "room:update" && frame.room.p2?.ready === true,
      );
      await new Promise((resolve) => setTimeout(resolve, 150));
      const waiting = await app.inject({
        method: "GET",
        url: "/api/v1/rooms",
        headers: { cookie: p1.cookie },
      });
      const waitingRoom = waiting
        .json()
        .rooms.find((room: { code: string }) => room.code === roomCode);
      expect(waitingRoom.status).toBe("waiting");
      expect(waitingRoom.matchId).toBeNull();
      expect(waitingRoom.p1).toBeNull();
      expect(waitingRoom.p2.ready).toBe(true);

      // The leaver can take the open seat again; the already-ready p2 starts
      // the match as soon as p1 readies, proving the seat was really cleared.
      const rejoin = await app.inject({
        method: "POST",
        url: `/api/v1/rooms/${roomCode}/join`,
        headers: { cookie: p1.cookie },
        payload: { deckId: "starter-chaos:deck-historical" },
      });
      expect(rejoin.statusCode, rejoin.body).toBe(200);
      ws1.ws.send(JSON.stringify({ type: "room:join", roomCode, role: "player" }));
      await waitForWsFrame(
        ws1.messages,
        (frame): frame is Extract<WsServerFrame, { type: "room:update" }> =>
          frame.type === "room:update" && frame.room.p1?.username === "leave_p1",
      );
      ws1.ws.send(JSON.stringify({ type: "room:ready", roomCode, ready: true }));
      const state1 = await waitForWsFrame(
        ws1.messages,
        (frame): frame is Extract<WsServerFrame, { type: "match:state" }> =>
          frame.type === "match:state",
      );
      const state2 = await waitForWsFrame(
        ws2.messages,
        (frame): frame is Extract<WsServerFrame, { type: "match:state" }> =>
          frame.type === "match:state",
      );
      expect(state1.observation.matchId).toBe(state2.observation.matchId);
      expect(state1.observation.viewerSide).toBe("p1");
      expect(state2.observation.viewerSide).toBe("p2");
    } finally {
      ws1.ws.close();
      ws2.ws.close();
    }
  });

  it("REST leave frees seats while an unexpected disconnect keeps them for reconnect", async () => {
    const app = await createTestApp();
    appsToClose.push(app);
    const adminCookie = await loginAsAdmin(app);
    const p1 = await createInviteAndRegisterUser(app, adminCookie, {
      username: "drop_p1",
      displayName: "Drop One",
    });
    const p2 = await createInviteAndRegisterUser(app, adminCookie, {
      username: "drop_p2",
      displayName: "Drop Two",
    });
    const p2Key = await createApiKey(app, p2.cookie, "drop-p2");

    const createRes = await app.inject({
      method: "POST",
      url: "/api/v1/rooms",
      headers: { cookie: p1.cookie },
      payload: {
        mode: "pvp",
        deckId: "starter-chaos:deck-historical",
      },
    });
    expect(createRes.statusCode).toBe(201);
    const roomCode = createRes.json().room.code as string;
    const joinRes = await app.inject({
      method: "POST",
      url: `/api/v1/rooms/${roomCode}/join`,
      headers: { cookie: p2.cookie },
      payload: { deckId: "starter-chaos:deck-meme-wizards" },
    });
    expect(joinRes.statusCode).toBe(200);

    const address = await app.listen({ port: 0, host: "127.0.0.1" });
    const wsBase = address.replace("http://", "ws://");
    const p2Ws = await connectAuthedWs(wsBase, p2Key);
    p2Ws.ws.send(JSON.stringify({ type: "room:join", roomCode, role: "player" }));
    await waitForWsFrame(
      p2Ws.messages,
      (frame): frame is Extract<WsServerFrame, { type: "room:update" }> =>
        frame.type === "room:update",
    );
    p2Ws.ws.close();
    await new Promise((resolve) => setTimeout(resolve, 100));

    // A dropped socket is not a leave: the seat survives for reconnect.
    const afterDrop = await app.inject({
      method: "GET",
      url: "/api/v1/rooms",
      headers: { cookie: p1.cookie },
    });
    const droppedRoom = afterDrop
      .json()
      .rooms.find((room: { code: string }) => room.code === roomCode);
    expect(droppedRoom.p2?.username).toBe("drop_p2");

    const reconnect = await connectAuthedWs(wsBase, p2Key);
    try {
      reconnect.ws.send(
        JSON.stringify({ type: "room:join", roomCode, role: "player" }),
      );
      const recovered = await waitForWsFrame(
        reconnect.messages,
        (frame): frame is Extract<WsServerFrame, { type: "room:update" }> =>
          frame.type === "room:update",
      );
      expect(recovered.room.p2?.username).toBe("drop_p2");

      const leave1 = await app.inject({
        method: "POST",
        url: `/api/v1/rooms/${roomCode}/leave`,
        headers: { cookie: p1.cookie },
      });
      expect(leave1.statusCode, leave1.body).toBe(200);
      expect(leave1.json().room.p1).toBeNull();
      expect(leave1.json().room.p2?.username).toBe("drop_p2");

      reconnect.ws.send(JSON.stringify({ type: "room:leave", roomCode }));
      await waitForWsFrame(
        reconnect.messages,
        (frame): frame is Extract<WsServerFrame, { type: "error" }> =>
          frame.type === "error" && frame.code === "ROOM_CLOSED",
      );
    } finally {
      reconnect.ws.close();
    }

    const afterBothLeave = await app.inject({
      method: "GET",
      url: "/api/v1/rooms",
      headers: { cookie: p1.cookie },
    });
    expect(
      afterBothLeave
        .json()
        .rooms.some((room: { code: string }) => room.code === roomCode),
    ).toBe(false);
  });

  it("a spectator leaving keeps player readiness and an active match intact", async () => {
    const app = await createTestApp();
    appsToClose.push(app);
    const adminCookie = await loginAsAdmin(app);
    const p1 = await createInviteAndRegisterUser(app, adminCookie, {
      username: "watch_p1",
      displayName: "Watch One",
    });
    const p2 = await createInviteAndRegisterUser(app, adminCookie, {
      username: "watch_p2",
      displayName: "Watch Two",
    });
    const spec = await createInviteAndRegisterUser(app, adminCookie, {
      username: "watch_spec",
      displayName: "Watch Spec",
    });
    const p1Key = await createApiKey(app, p1.cookie, "watch-p1");
    const p2Key = await createApiKey(app, p2.cookie, "watch-p2");
    const specKey = await createApiKey(app, spec.cookie, "watch-spec");

    const createRes = await app.inject({
      method: "POST",
      url: "/api/v1/rooms",
      headers: { cookie: p1.cookie },
      payload: { mode: "pvp", deckId: "starter-chaos:deck-historical" },
    });
    expect(createRes.statusCode, createRes.body).toBe(201);
    const roomCode = createRes.json().room.code as string;
    const joinRes = await app.inject({
      method: "POST",
      url: `/api/v1/rooms/${roomCode}/join`,
      headers: { cookie: p2.cookie },
      payload: { deckId: "starter-chaos:deck-meme-wizards" },
    });
    expect(joinRes.statusCode, joinRes.body).toBe(200);

    const address = await app.listen({ port: 0, host: "127.0.0.1" });
    const wsBase = address.replace("http://", "ws://");
    const ws1 = await connectAuthedWs(wsBase, p1Key);
    const ws2 = await connectAuthedWs(wsBase, p2Key);
    const wsSpec = await connectAuthedWs(wsBase, specKey);
    try {
      ws1.ws.send(JSON.stringify({ type: "room:join", roomCode, role: "player" }));
      ws2.ws.send(JSON.stringify({ type: "room:join", roomCode, role: "player" }));
      wsSpec.ws.send(
        JSON.stringify({ type: "room:join", roomCode, role: "spectator" }),
      );
      await waitForWsFrame(
        ws1.messages,
        (frame): frame is Extract<WsServerFrame, { type: "room:update" }> =>
          frame.type === "room:update" &&
          frame.room.spectators.some((entry) => entry.username === "watch_spec"),
      );
      ws1.ws.send(JSON.stringify({ type: "room:ready", roomCode, ready: true }));
      await waitForWsFrame(
        ws1.messages,
        (frame): frame is Extract<WsServerFrame, { type: "room:update" }> =>
          frame.type === "room:update" && frame.room.p1?.ready === true,
      );

      // A spectator leaving a waiting room must not unready either player.
      wsSpec.ws.send(JSON.stringify({ type: "room:leave", roomCode }));
      const afterSpectatorLeave = await waitForWsFrame(
        ws1.messages,
        (frame): frame is Extract<WsServerFrame, { type: "room:update" }> =>
          frame.type === "room:update" &&
          frame.room.spectators.length === 0 &&
          frame.room.p1?.ready === true,
      );
      expect(afterSpectatorLeave.room.status).toBe("waiting");
      expect(afterSpectatorLeave.room.p1?.ready).toBe(true);
      expect(afterSpectatorLeave.room.p2?.ready).toBe(false);
      expect(afterSpectatorLeave.room.matchId).toBeNull();

      ws2.ws.send(JSON.stringify({ type: "room:ready", roomCode, ready: true }));
      const state1 = await waitForWsFrame(
        ws1.messages,
        (frame): frame is Extract<WsServerFrame, { type: "match:state" }> =>
          frame.type === "match:state",
      );
      expect(state1.observation.viewerSide).toBe("p1");
      const matchId = state1.observation.matchId;

      // The spectator can rejoin the live match, then leave without touching
      // the seats, the match id or either player's board.
      const specRejoin = await app.inject({
        method: "POST",
        url: `/api/v1/rooms/${roomCode}/spectate`,
        headers: { cookie: spec.cookie },
      });
      expect(specRejoin.statusCode, specRejoin.body).toBe(200);
      const specLeave = await app.inject({
        method: "POST",
        url: `/api/v1/rooms/${roomCode}/leave`,
        headers: { cookie: spec.cookie },
      });
      expect(specLeave.statusCode, specLeave.body).toBe(200);
      expect(specLeave.json().room.status).toBe("in_match");
      expect(specLeave.json().room.matchId).toBe(matchId);
      expect(specLeave.json().room.p1?.username).toBe("watch_p1");
      expect(specLeave.json().room.p2?.username).toBe("watch_p2");
      expect(
        specLeave
          .json()
          .room.spectators.some((entry: { username: string }) => entry.username === "watch_spec"),
      ).toBe(false);

      // An active player cannot leave. The refused request must not clear the
      // seat, detach the socket or discard the match.
      const refusedLeave = await app.inject({
        method: "POST",
        url: `/api/v1/rooms/${roomCode}/leave`,
        headers: { cookie: p1.cookie },
      });
      expect(refusedLeave.statusCode, refusedLeave.body).toBe(409);
      expect(refusedLeave.json().code).toBe("MATCH_IN_PROGRESS");

      const rooms = await app.inject({
        method: "GET",
        url: "/api/v1/rooms",
        headers: { cookie: p1.cookie },
      });
      const activeRoom = rooms
        .json()
        .rooms.find((room: { code: string }) => room.code === roomCode);
      expect(activeRoom.status).toBe("in_match");
      expect(activeRoom.matchId).toBe(matchId);
      expect(activeRoom.p1?.username).toBe("watch_p1");
      expect(activeRoom.p2?.username).toBe("watch_p2");

      const stateRes = await app.inject({
        method: "GET",
        url: `/api/v1/matches/${matchId}/state`,
        headers: { cookie: p1.cookie },
      });
      expect(stateRes.statusCode, stateRes.body).toBe(200);
      expect(stateRes.json().observation.matchId).toBe(matchId);
      expect(stateRes.json().observation.viewerSide).toBe("p1");
      expect(stateRes.json().observation.p1.hand).toBeDefined();
      expect(stateRes.json().observation.p2.hand).toBeUndefined();
    } finally {
      ws1.ws.close();
      ws2.ws.close();
      wsSpec.ws.close();
    }
  });
});
