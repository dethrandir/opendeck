import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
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

describe("Features #28 & #29: Solo Sandbox API & OpenAPI 3.1 Docs", () => {
  it("supports sandbox match creation, control_both actions, card spawning, Lua logs, reset, and vs_bot mode", async () => {
    const app = await createTestApp();
    appsToClose.push(app);
    const adminCookie = await loginAsAdmin(app);

    // Create control_both sandbox match
    const createRes = await app.inject({
      method: "POST",
      url: "/api/v1/sandbox/matches",
      headers: { cookie: adminCookie },
      payload: { mode: "control_both", skipMulligan: true, seed: "sandbox-seed-1" },
    });
    expect(createRes.statusCode).toBe(201);
    const created = createRes.json();
    const matchId = created.matchId;
    expect(created.mode).toBe("control_both");
    expect(created.observations.p1.phase).toBe("playing");
    expect(created.spawnableCardIds).toContain("starter-chaos:shrek");
    expect(created.spawnableCardIds).not.toContain("starter-chaos:iron-marshal");

    // Non-session 404s keep the live table intact.
    const unknownSpawn = await app.inject({
      method: "POST",
      url: `/api/v1/sandbox/matches/${matchId}/spawn`,
      headers: { cookie: adminCookie },
      payload: { side: "p1", cardId: "missing:card", zone: "hand" },
    });
    expect(unknownSpawn.statusCode).toBe(404);
    expect(unknownSpawn.json().code).toBe("UNKNOWN_CARD");
    const afterUnknownSpawn = await app.inject({
      method: "GET",
      url: `/api/v1/sandbox/matches/${matchId}`,
      headers: { cookie: adminCookie },
    });
    expect(afterUnknownSpawn.statusCode).toBe(200);

    const missingDeckReset = await app.inject({
      method: "POST",
      url: `/api/v1/sandbox/matches/${matchId}/reset`,
      headers: { cookie: adminCookie },
      payload: { p1DeckId: "missing:deck", skipMulligan: true },
    });
    expect(missingDeckReset.statusCode).toBe(404);
    expect(missingDeckReset.json().code).toBe("DECK_NOT_FOUND");
    const afterMissingDeck = await app.inject({
      method: "GET",
      url: `/api/v1/sandbox/matches/${matchId}`,
      headers: { cookie: adminCookie },
    });
    expect(afterMissingDeck.statusCode).toBe(200);

    // Spawn a card onto board and hand
    const spawnBoard = await app.inject({
      method: "POST",
      url: `/api/v1/sandbox/matches/${matchId}/spawn`,
      headers: { cookie: adminCookie },
      payload: {
        side: "p1",
        cardId: "starter-chaos:shrek",
        zone: "board",
        row: "melee",
      },
    });
    expect(spawnBoard.statusCode).toBe(200);
    expect(
      spawnBoard.json().observations.p1.p1.rows.melee.some(
        (c: { cardId: string }) => c.cardId === "starter-chaos:shrek",
      ),
    ).toBe(true);

    // Act as active side
    const activeSide = spawnBoard.json().observations.p1.activeSide;
    const actionRes = await app.inject({
      method: "POST",
      url: `/api/v1/sandbox/matches/${matchId}/action`,
      headers: { cookie: adminCookie },
      payload: { side: activeSide, action: { type: "pass" } },
    });
    expect(actionRes.statusCode).toBe(200);

    // Fetch state & logs
    const getRes = await app.inject({
      method: "GET",
      url: `/api/v1/sandbox/matches/${matchId}`,
      headers: { cookie: adminCookie },
    });
    expect(getRes.statusCode).toBe(200);

    const logsRes = await app.inject({
      method: "GET",
      url: `/api/v1/sandbox/matches/${matchId}/logs`,
      headers: { cookie: adminCookie },
    });
    expect(logsRes.statusCode).toBe(200);
    expect(logsRes.json().matchId).toBe(matchId);
    expect(Array.isArray(logsRes.json().logs)).toBe(true);

    // Reset disposes old session & creates clean board
    const resetRes = await app.inject({
      method: "POST",
      url: `/api/v1/sandbox/matches/${matchId}/reset`,
      headers: { cookie: adminCookie },
      payload: { skipMulligan: true },
    });
    expect(resetRes.statusCode).toBe(200);
    expect(resetRes.json().observations.p1.p1.rows.melee).toEqual([]);

    // vs_bot sandbox match
    const vsBotRes = await app.inject({
      method: "POST",
      url: "/api/v1/sandbox/matches",
      headers: { cookie: adminCookie },
      payload: {
        mode: "vs_bot",
        skipMulligan: true,
        botStrategy: "strategic",
      },
    });
    expect(vsBotRes.statusCode).toBe(201);
    expect(vsBotRes.json().botStrategy).toBe("strategic");
    const botMatchId = vsBotRes.json().matchId;
    const resetBot = await app.inject({
      method: "POST",
      url: `/api/v1/sandbox/matches/${botMatchId}/reset`,
      headers: { cookie: adminCookie },
      payload: { skipMulligan: true, botStrategy: "random" },
    });
    expect(resetBot.statusCode).toBe(200);
    expect(resetBot.json().botStrategy).toBe("random");
    const p1Pass = await app.inject({
      method: "POST",
      url: `/api/v1/sandbox/matches/${botMatchId}/action`,
      headers: { cookie: adminCookie },
      payload: { side: "p1", action: { type: "pass" } },
    });
    expect(p1Pass.statusCode).toBe(200);
  });

  it("disposes a sandbox only for its owner and leaves other sessions alive", async () => {
    const app = await createTestApp();
    appsToClose.push(app);
    const adminCookie = await loginAsAdmin(app);
    const other = await createInviteAndRegisterUser(app, adminCookie, {
      username: "sandbox_other",
      displayName: "Other Sandbox Player",
    });

    const adminCreate = await app.inject({
      method: "POST",
      url: "/api/v1/sandbox/matches",
      headers: { cookie: adminCookie },
      payload: { mode: "control_both", skipMulligan: true },
    });
    expect(adminCreate.statusCode).toBe(201);
    const adminMatchId = adminCreate.json().matchId;

    const otherCreate = await app.inject({
      method: "POST",
      url: "/api/v1/sandbox/matches",
      headers: { cookie: other.cookie },
      payload: { mode: "control_both", skipMulligan: true },
    });
    expect(otherCreate.statusCode).toBe(201);
    const otherMatchId = otherCreate.json().matchId;

    const foreignDelete = await app.inject({
      method: "DELETE",
      url: `/api/v1/sandbox/matches/${adminMatchId}`,
      headers: { cookie: other.cookie },
    });
    expect(foreignDelete.statusCode).toBe(403);
    expect(foreignDelete.json().code).toBe("FORBIDDEN");

    const adminStillThere = await app.inject({
      method: "GET",
      url: `/api/v1/sandbox/matches/${adminMatchId}`,
      headers: { cookie: adminCookie },
    });
    expect(adminStillThere.statusCode).toBe(200);

    const ownerDelete = await app.inject({
      method: "DELETE",
      url: `/api/v1/sandbox/matches/${adminMatchId}`,
      headers: { cookie: adminCookie },
    });
    expect(ownerDelete.statusCode).toBe(200);
    expect(ownerDelete.json()).toEqual({ ok: true, id: adminMatchId });

    const disposed = await app.inject({
      method: "GET",
      url: `/api/v1/sandbox/matches/${adminMatchId}`,
      headers: { cookie: adminCookie },
    });
    expect(disposed.statusCode).toBe(404);
    expect(disposed.json().code).toBe("SANDBOX_NOT_FOUND");

    const otherStillThere = await app.inject({
      method: "GET",
      url: `/api/v1/sandbox/matches/${otherMatchId}`,
      headers: { cookie: other.cookie },
    });
    expect(otherStillThere.statusCode).toBe(200);

    const unauthenticated = await app.inject({
      method: "DELETE",
      url: `/api/v1/sandbox/matches/${otherMatchId}`,
    });
    expect(unauthenticated.statusCode).toBe(401);
  });

  it("serves OpenAPI 3.1 JSON at /api/docs and /api/docs/json with X-Robots-Tag", async () => {
    const app = await createTestApp();
    appsToClose.push(app);

    for (const docsUrl of ["/api/docs", "/api/docs/json"]) {
      const res = await app.inject({ method: "GET", url: docsUrl });
      expect(res.statusCode).toBe(200);
      expect(res.headers["x-robots-tag"]).toBe("noindex, nofollow, noarchive");
      const spec = res.json();
      expect(spec.openapi).toBe("3.1.0");
      expect(spec.info.title).toContain("OpenDeck");
      expect(spec.paths).toBeDefined();
      const pathKeys = Object.keys(spec.paths);
      expect(pathKeys).toContain("/api/v1/auth/login");
      expect(pathKeys).toContain("/api/v1/packs");
      expect(pathKeys).toContain("/api/v1/decks");
      expect(pathKeys).toContain("/api/v1/rooms");
      expect(pathKeys).toContain("/api/v1/matches/{id}/state");
      expect(pathKeys).toContain("/api/v1/users/me/stats");
      expect(pathKeys).toContain("/api/v1/api-keys");
      expect(pathKeys).toContain("/api/v1/sandbox/matches");
    }
  });
});
