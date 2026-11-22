import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { DatabaseSync } from "node:sqlite";
import type { WsServerFrame } from "@opendeck/shared";
import { openDatabase } from "../src/db/database.js";
import {
  createInviteAndRegisterUser,
  createTestApp,
  loginAsAdmin,
} from "./helpers.js";

const apps: FastifyInstance[] = [];
const dbs: DatabaseSync[] = [];

afterEach(async () => {
  while (apps.length > 0) await apps.pop()?.close();
  while (dbs.length > 0) dbs.pop()?.close();
});

const VALID_CARDS = [
  "starter-chaos:stalin",
  "starter-chaos:napoleon",
  "starter-chaos:julius-caesar",
  "starter-chaos:gigachad",
  "starter-chaos:meteor-strike",
  "starter-chaos:red-guard",
  "starter-chaos:red-guard",
  "starter-chaos:field-medic",
  "starter-chaos:shield-knight",
  "starter-chaos:shield-knight",
  "starter-chaos:trench-sniper",
  "starter-chaos:trench-sniper",
  "starter-chaos:propaganda-radio",
  "starter-chaos:propaganda-radio",
  "starter-chaos:troll-spy",
];

const OLD_OVER_CAP_CARDS = [
  "starter-chaos:stalin",
  "starter-chaos:napoleon",
  "starter-chaos:julius-caesar",
  "starter-chaos:gigachad",
  "starter-chaos:gandalf",
  "starter-chaos:harry-potter",
  "starter-chaos:shrek",
  "starter-chaos:red-guard",
  "starter-chaos:red-guard",
  "starter-chaos:shield-knight",
  "starter-chaos:shield-knight",
  "starter-chaos:trench-sniper",
  "starter-chaos:trench-sniper",
  "starter-chaos:keyboard-warrior",
  "starter-chaos:keyboard-warrior",
];

async function waitForFrame<T extends WsServerFrame["type"]>(
  messages: WsServerFrame[],
  predicate: (frame: WsServerFrame) => frame is Extract<WsServerFrame, { type: T }>,
  timeoutMs = 3000,
): Promise<Extract<WsServerFrame, { type: T }>> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const index = messages.findIndex(predicate);
    if (index !== -1) {
      return messages.splice(index, 1)[0] as Extract<WsServerFrame, { type: T }>;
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
  const ws = new WebSocket(`${wsBase}/ws?token=${encodeURIComponent(token)}`);
  ws.addEventListener("message", (event) => {
    messages.push(JSON.parse(String(event.data)) as WsServerFrame);
  });
  await new Promise<void>((resolve) =>
    ws.addEventListener("open", () => resolve(), { once: true }),
  );
  await waitForFrame(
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
  return response.json().plaintextKey as string;
}

describe("play-time deck validation", () => {
  it("rejects an existing over-cap deck with an actionable error, starts after repair, and ignores later drift in progress", async () => {
    const db = openDatabase(":memory:");
    dbs.push(db);
    const app = await createTestApp({ options: { db } });
    apps.push(app);
    const adminCookie = await loginAsAdmin(app);
    const p1 = await createInviteAndRegisterUser(app, adminCookie, {
      username: "play_p1",
      displayName: "Play One",
    });
    const p2 = await createInviteAndRegisterUser(app, adminCookie, {
      username: "play_p2",
      displayName: "Play Two",
    });
    const p1Key = await createApiKey(app, p1.cookie, "play-p1");
    const p2Key = await createApiKey(app, p2.cookie, "play-p2");

    const createDeck = await app.inject({
      method: "POST",
      url: "/api/v1/decks",
      headers: { cookie: p1.cookie },
      payload: {
        name: "Legacy Skilled Deck",
        leaderCardId: "starter-chaos:iron-marshal",
        cardIds: VALID_CARDS,
      },
    });
    expect(createDeck.statusCode, createDeck.body).toBe(201);
    const deckId = createDeck.json().deck.id as string;

    // Simulate a deck saved under 1.0.0 that is now over the cap.
    db.prepare("UPDATE decks SET card_ids_json = ? WHERE id = ?").run(
      JSON.stringify(OLD_OVER_CAP_CARDS),
      deckId,
    );

    const roomRes = await app.inject({
      method: "POST",
      url: "/api/v1/rooms",
      headers: { cookie: p1.cookie },
      payload: { mode: "pvp", deckId },
    });
    expect(roomRes.statusCode, roomRes.body).toBe(201);
    const roomCode = roomRes.json().room.code as string;
    const joinRes = await app.inject({
      method: "POST",
      url: `/api/v1/rooms/${roomCode}/join`,
      headers: { cookie: p2.cookie },
      payload: { deckId: "starter-chaos:deck-historical" },
    });
    expect(joinRes.statusCode, joinRes.body).toBe(200);

    const address = await app.listen({ port: 0, host: "127.0.0.1" });
    const wsBase = address.replace("http://", "ws://");
    const ws1 = await connectAuthedWs(wsBase, p1Key);
    const ws2 = await connectAuthedWs(wsBase, p2Key);
    try {
      ws1.ws.send(JSON.stringify({ type: "room:join", roomCode, role: "player" }));
      ws2.ws.send(JSON.stringify({ type: "room:join", roomCode, role: "player" }));
      await waitForFrame(
        ws1.messages,
        (frame): frame is Extract<WsServerFrame, { type: "room:update" }> =>
          frame.type === "room:update" && frame.room.p2?.username === "play_p2",
      );

      ws1.ws.send(JSON.stringify({ type: "room:ready", roomCode, ready: true }));
      const error = await waitForFrame(
        ws1.messages,
        (frame): frame is Extract<WsServerFrame, { type: "error" }> =>
          frame.type === "error",
      );
      expect(error.code).toBe("INVALID_DECK");
      expect(error.message).toContain('Deck "Legacy Skilled Deck"');
      expect(error.message).toContain("7/6 skilled units");
      expect(error.message).toContain("Deck Builder");

      const waiting = await app.inject({
        method: "GET",
        url: "/api/v1/rooms",
        headers: { cookie: p1.cookie },
      });
      expect(waiting.statusCode, waiting.body).toBe(200);
      const waitingRoom = waiting
        .json()
        .rooms.find((room: { code: string }) => room.code === roomCode);
      expect(waitingRoom.status).toBe("waiting");
      expect(waitingRoom.matchId).toBeNull();

      // The owner repairs the same deck; readying now starts a real PvP match
      // against P2's valid preset.
      const repair = await app.inject({
        method: "PUT",
        url: `/api/v1/decks/${deckId}`,
        headers: { cookie: p1.cookie },
        payload: { cardIds: VALID_CARDS },
      });
      expect(repair.statusCode, repair.body).toBe(200);

      ws1.ws.send(JSON.stringify({ type: "room:ready", roomCode, ready: true }));
      await waitForFrame(
        ws1.messages,
        (frame): frame is Extract<WsServerFrame, { type: "room:update" }> =>
          frame.type === "room:update" && frame.room.p1?.ready === true,
      );
      ws2.ws.send(JSON.stringify({ type: "room:ready", roomCode, ready: true }));
      const started = await waitForFrame(
        ws2.messages,
        (frame): frame is Extract<WsServerFrame, { type: "room:update" }> =>
          frame.type === "room:update" && frame.room.status === "in_match",
        5000,
      );
      const matchId = started.room.matchId!;
      expect(matchId).toBeTruthy();

      // A mid-match content/database drift is not revalidated: the active
      // session keeps playing.
      db.prepare("UPDATE decks SET card_ids_json = ? WHERE id = ?").run(
        JSON.stringify(OLD_OVER_CAP_CARDS),
        deckId,
      );
      const action = await app.inject({
        method: "POST",
        url: `/api/v1/matches/${matchId}/action`,
        headers: { cookie: p1.cookie },
        payload: { action: { type: "finish_mulligan" } },
      });
      expect(action.statusCode, action.body).toBe(200);
    } finally {
      ws1.ws.close();
      ws2.ws.close();
    }
  });

  it("rejects the same old over-cap deck in a new sandbox and still starts a valid preset sandbox", async () => {
    const db = openDatabase(":memory:");
    dbs.push(db);
    const app = await createTestApp({ options: { db } });
    apps.push(app);
    const adminCookie = await loginAsAdmin(app);
    const p1 = await createInviteAndRegisterUser(app, adminCookie, {
      username: "sandbox_play_p1",
      displayName: "Sandbox Play",
    });

    const createDeck = await app.inject({
      method: "POST",
      url: "/api/v1/decks",
      headers: { cookie: p1.cookie },
      payload: {
        name: "Sandbox Legacy Deck",
        leaderCardId: "starter-chaos:iron-marshal",
        cardIds: VALID_CARDS,
      },
    });
    expect(createDeck.statusCode, createDeck.body).toBe(201);
    const deckId = createDeck.json().deck.id as string;
    db.prepare("UPDATE decks SET card_ids_json = ? WHERE id = ?").run(
      JSON.stringify(OLD_OVER_CAP_CARDS),
      deckId,
    );

    const invalid = await app.inject({
      method: "POST",
      url: "/api/v1/sandbox/matches",
      headers: { cookie: p1.cookie },
      payload: {
        mode: "control_both",
        p1DeckId: deckId,
        p2DeckId: "starter-chaos:deck-historical",
        skipMulligan: true,
      },
    });
    expect(invalid.statusCode, invalid.body).toBe(400);
    expect(invalid.json().code).toBe("INVALID_DECK");
    expect(invalid.json().message).toContain("Sandbox Legacy Deck");
    expect(invalid.json().message).toContain("Deck Builder");

    const valid = await app.inject({
      method: "POST",
      url: "/api/v1/sandbox/matches",
      headers: { cookie: p1.cookie },
      payload: {
        mode: "control_both",
        p1DeckId: "starter-chaos:deck-historical",
        p2DeckId: "starter-chaos:deck-meme-wizards",
        skipMulligan: true,
      },
    });
    expect(valid.statusCode, valid.body).toBe(201);
    expect(valid.json().observations.p1.p1.leader.cardId).toBe(
      "starter-chaos:iron-marshal",
    );
    expect(valid.json().observations.p1.p2.leader.cardId).toBe(
      "starter-chaos:archmage-troll",
    );
  });
});
