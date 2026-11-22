import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import {
  createInviteAndRegisterUser,
  createTestApp,
  DEFAULT_ADMIN,
  extractSessionCookie,
  loginAsAdmin,
} from "./helpers.js";

const appsToClose: FastifyInstance[] = [];

afterEach(async () => {
  while (appsToClose.length > 0) {
    const app = appsToClose.pop();
    if (app) await app.close();
  }
});

describe("Features #20 & #21: Seed Admin, Invite/Approval Auth, Admin Routes & Bot API Keys", () => {
  it("handles seeded admin login, invite-code active registration, exhausted/expired invites, and pending approval flow", async () => {
    const app = await createTestApp();
    appsToClose.push(app);

    // Admin login sets HttpOnly SameSite=Lax cookie
    const adminLogin = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      payload: {
        username: DEFAULT_ADMIN.username,
        password: DEFAULT_ADMIN.password,
      },
    });
    expect(adminLogin.statusCode).toBe(200);
    const rawCookie = String(adminLogin.headers["set-cookie"]);
    expect(rawCookie).toContain("HttpOnly");
    expect(rawCookie.toLowerCase()).toContain("samesite=lax");
    const adminCookie = extractSessionCookie(adminLogin.headers["set-cookie"]);

    // Bot system user login must be rejected with 403
    const botLogin = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      payload: { username: "bot_system", password: "anything" },
    });
    expect(botLogin.statusCode).toBe(403);

    // 1. Admin creates single-use invite
    const invRes = await app.inject({
      method: "POST",
      url: "/api/v1/admin/invites",
      headers: { cookie: adminCookie },
      payload: { maxUses: 1, code: "VIPCODE1" },
    });
    expect(invRes.statusCode).toBe(201);
    expect(invRes.json().invite.code).toBe("VIPCODE1");

    // Register with valid invite -> active + session cookie
    const regActive = await app.inject({
      method: "POST",
      url: "/api/v1/auth/register",
      payload: {
        username: "invited_alice",
        displayName: "Alice",
        password: "password-1234",
        inviteCode: "VIPCODE1",
      },
    });
    expect(regActive.statusCode).toBe(201);
    expect(regActive.json().user.status).toBe("active");
    const aliceCookie = extractSessionCookie(regActive.headers["set-cookie"]);

    // Duplicate username -> 409
    const dupReg = await app.inject({
      method: "POST",
      url: "/api/v1/auth/register",
      payload: {
        username: "invited_alice",
        displayName: "Alice2",
        password: "password-1234",
      },
    });
    expect(dupReg.statusCode).toBe(409);

    // Exhausted invite -> 400 or 403
    const regExhausted = await app.inject({
      method: "POST",
      url: "/api/v1/auth/register",
      payload: {
        username: "bob_late",
        displayName: "Bob",
        password: "password-1234",
        inviteCode: "VIPCODE1",
      },
    });
    expect([400, 403]).toContain(regExhausted.statusCode);

    // Alice cannot access admin routes -> 403
    const aliceAdmin = await app.inject({
      method: "GET",
      url: "/api/v1/admin/users",
      headers: { cookie: aliceCookie },
    });
    expect(aliceAdmin.statusCode).toBe(403);

    // 2. Register without invite -> pending, NO session cookie
    const regPending = await app.inject({
      method: "POST",
      url: "/api/v1/auth/register",
      payload: {
        username: "pending_bob",
        displayName: "Pending Bob",
        password: "password-1234",
      },
    });
    expect(regPending.statusCode).toBe(201);
    expect(regPending.json().user.status).toBe("pending");
    expect(regPending.headers["set-cookie"]).toBeUndefined();
    const bobId = regPending.json().user.id;

    // Pending user cannot login -> 403
    const pendingLogin = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      payload: { username: "pending_bob", password: "password-1234" },
    });
    expect(pendingLogin.statusCode).toBe(403);

    // Admin approves Bob -> active -> Bob can login
    const approveRes = await app.inject({
      method: "POST",
      url: `/api/v1/admin/users/${bobId}/approve`,
      headers: { cookie: adminCookie },
    });
    expect(approveRes.statusCode).toBe(200);
    expect(approveRes.json().status).toBe("active");

    const bobLogin = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      payload: { username: "pending_bob", password: "password-1234" },
    });
    expect(bobLogin.statusCode).toBe(200);
    const bobCookie = extractSessionCookie(bobLogin.headers["set-cookie"]);

    // Connect a WS socket as Bob to verify banning closes active WS connections
    const bobWs = await app.injectWS("/ws", {
      headers: { cookie: bobCookie },
    });
    const bobWsClosed = new Promise<number>((resolve) => {
      bobWs.on("close", (code: number) => resolve(code));
    });

    // 3. Register pending_carol and admin rejects -> deleted
    const regCarol = await app.inject({
      method: "POST",
      url: "/api/v1/auth/register",
      payload: {
        username: "pending_carol",
        displayName: "Carol",
        password: "password-1234",
      },
    });
    const carolId = regCarol.json().user.id;

    const rejectRes = await app.inject({
      method: "POST",
      url: `/api/v1/admin/users/${carolId}/reject`,
      headers: { cookie: adminCookie },
    });
    expect(rejectRes.statusCode).toBe(200);
    expect(rejectRes.json()).toEqual({ ok: true, id: carolId, status: "rejected" });

    // 4. Admin cannot self-ban
    const meAdmin = await app.inject({
      method: "GET",
      url: "/api/v1/auth/me",
      headers: { cookie: adminCookie },
    });
    const adminId = meAdmin.json().user.id;
    const selfBan = await app.inject({
      method: "POST",
      url: `/api/v1/admin/users/${adminId}/ban`,
      headers: { cookie: adminCookie },
    });
    expect(selfBan.statusCode).toBe(400);

    // Admin bans Bob -> Bob's active session is immediately revoked, WS closed & login rejected
    const banRes = await app.inject({
      method: "POST",
      url: `/api/v1/admin/users/${bobId}/ban`,
      headers: { cookie: adminCookie },
    });
    expect(banRes.statusCode).toBe(200);
    expect(banRes.json().status).toBe("banned");
    expect(await bobWsClosed).toBe(4003);

    const bobMeAfterBan = await app.inject({
      method: "GET",
      url: "/api/v1/auth/me",
      headers: { cookie: bobCookie },
    });
    expect(bobMeAfterBan.statusCode).toBe(401);

    const bobLoginAfterBan = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      payload: { username: "pending_bob", password: "password-1234" },
    });
    expect(bobLoginAfterBan.statusCode).toBe(403);

    // Logout clears session
    const logoutRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/logout",
      headers: { cookie: aliceCookie },
    });
    expect(logoutRes.statusCode).toBe(200);
    const aliceMeAfterLogout = await app.inject({
      method: "GET",
      url: "/api/v1/auth/me",
      headers: { cookie: aliceCookie },
    });
    expect(aliceMeAfterLogout.statusCode).toBe(401);

    // List & delete invite
    const listInv = await app.inject({
      method: "GET",
      url: "/api/v1/admin/invites",
      headers: { cookie: adminCookie },
    });
    expect(listInv.statusCode).toBe(200);
    const invId = listInv.json().invites[0].id;
    const delInv = await app.inject({
      method: "DELETE",
      url: `/api/v1/admin/invites/${invId}`,
      headers: { cookie: adminCookie },
    });
    expect(delInv.statusCode).toBe(200);
  });

  it("restores a banned account without resurrecting its revoked sessions", async () => {
    const app = await createTestApp();
    appsToClose.push(app);

    const adminCookie = await loginAsAdmin(app);
    const { userId, cookie: userCookie } = await createInviteAndRegisterUser(
      app,
      adminCookie,
      { username: "unban_friend", displayName: "Unban Friend" },
    );

    const banRes = await app.inject({
      method: "POST",
      url: `/api/v1/admin/users/${userId}/ban`,
      headers: { cookie: adminCookie },
    });
    expect(banRes.statusCode).toBe(200);

    const unbanRes = await app.inject({
      method: "POST",
      url: `/api/v1/admin/users/${userId}/unban`,
      headers: { cookie: adminCookie },
    });
    expect(unbanRes.statusCode).toBe(200);
    expect(unbanRes.json().status).toBe("active");

    // The pre-ban session stays revoked.
    const staleSession = await app.inject({
      method: "GET",
      url: "/api/v1/auth/me",
      headers: { cookie: userCookie },
    });
    expect(staleSession.statusCode).toBe(401);

    const loginRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      payload: {
        username: "unban_friend",
        password: "player-password-123",
      },
    });
    expect(loginRes.statusCode).toBe(200);

    const invalidUnban = await app.inject({
      method: "POST",
      url: `/api/v1/admin/users/${userId}/unban`,
      headers: { cookie: adminCookie },
    });
    expect(invalidUnban.statusCode).toBe(400);
  });

  it("creates, authenticates with Bearer odk_..., tracks lastUsedAt, and revokes Bot API keys", async () => {
    const app = await createTestApp();
    appsToClose.push(app);

    const adminCookie = await loginAsAdmin(app);

    const createKey = await app.inject({
      method: "POST",
      url: "/api/v1/api-keys",
      headers: { cookie: adminCookie },
      payload: { name: "llm-bot-key", scopes: ["play", "rooms"] },
    });
    expect(createKey.statusCode).toBe(201);
    const { apiKey, plaintextKey } = createKey.json();
    expect(plaintextKey).toMatch(/^odk_/);
    expect(apiKey.keyPrefix).toBe(plaintextKey.slice(0, 12));
    expect(apiKey.lastUsedAt).toBeNull();

    // Authenticate with Bearer token
    const meRes = await app.inject({
      method: "GET",
      url: "/api/v1/auth/me",
      headers: { authorization: `Bearer ${plaintextKey}` },
    });
    expect(meRes.statusCode).toBe(200);
    expect(meRes.json().user.username).toBe(DEFAULT_ADMIN.username);

    // List keys -> no plaintext exposed, lastUsedAt updated
    const listRes = await app.inject({
      method: "GET",
      url: "/api/v1/api-keys",
      headers: { cookie: adminCookie },
    });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.json().apiKeys).toHaveLength(1);
    expect(listRes.json().apiKeys[0].lastUsedAt).not.toBeNull();
    expect(JSON.stringify(listRes.json())).not.toContain(plaintextKey);

    // Revoke key -> subsequent Bearer fails 401
    const revokeRes = await app.inject({
      method: "DELETE",
      url: `/api/v1/api-keys/${apiKey.id}`,
      headers: { cookie: adminCookie },
    });
    expect(revokeRes.statusCode).toBe(200);

    const meAfterRevoke = await app.inject({
      method: "GET",
      url: "/api/v1/auth/me",
      headers: { authorization: `Bearer ${plaintextKey}` },
    });
    expect(meAfterRevoke.statusCode).toBe(401);
  });

  it("sets Secure cookie when cookieSecure is true", async () => {
    const app = await createTestApp({ config: { cookieSecure: true } });
    appsToClose.push(app);
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      payload: {
        username: DEFAULT_ADMIN.username,
        password: DEFAULT_ADMIN.password,
      },
    });
    expect(res.statusCode).toBe(200);
    expect(String(res.headers["set-cookie"])).toContain("Secure");
  });

  it("returns 409 USERNAME_TAKEN instead of 500 on concurrent non-invite registration race", async () => {
    const app = await createTestApp();
    appsToClose.push(app);

    const payload = {
      username: "concurrent_pending",
      displayName: "Concurrent User",
      password: "password-1234",
    };

    const [r1, r2] = await Promise.all([
      app.inject({ method: "POST", url: "/api/v1/auth/register", payload }),
      app.inject({ method: "POST", url: "/api/v1/auth/register", payload }),
    ]);

    const sorted = [r1, r2].sort((a, b) => a.statusCode - b.statusCode);
    expect(sorted[0]!.statusCode).toBe(201);
    expect(sorted[1]!.statusCode).toBe(409);
    expect(sorted[1]!.json().code).toBe("USERNAME_TAKEN");
  });

  it("proactively closes active WebSockets authenticated with a revoked API key (4001) without closing other connections", async () => {
    const app = await createTestApp();
    appsToClose.push(app);

    const adminCookie = await loginAsAdmin(app);
    const { cookie: userCookie } = await createInviteAndRegisterUser(
      app,
      adminCookie,
      { username: "ws_key_owner", displayName: "WS Key Owner" },
    );

    const k1Res = await app.inject({
      method: "POST",
      url: "/api/v1/api-keys",
      headers: { cookie: userCookie },
      payload: { name: "revokable-key" },
    });
    expect(k1Res.statusCode).toBe(201);
    const key1 = k1Res.json();

    const k2Res = await app.inject({
      method: "POST",
      url: "/api/v1/api-keys",
      headers: { cookie: userCookie },
      payload: { name: "keeper-key" },
    });
    expect(k2Res.statusCode).toBe(201);
    const key2 = k2Res.json();

    const address = await app.listen({ port: 0, host: "127.0.0.1" });
    const wsBase = address.replace("http://", "ws://");

    const wsQuery = new WebSocket(`${wsBase}/ws?token=${encodeURIComponent(key1.plaintextKey)}`);
    const wsFrame = new WebSocket(`${wsBase}/ws`);
    const wsOtherKey = new WebSocket(`${wsBase}/ws?token=${encodeURIComponent(key2.plaintextKey)}`);

    const waitOpen = (ws: WebSocket) =>
      new Promise<void>((resolve, reject) => {
        ws.addEventListener("open", () => resolve());
        ws.addEventListener("error", (e) => reject(e));
      });

    const waitAuthOk = (ws: WebSocket) =>
      new Promise<void>((resolve) => {
        ws.addEventListener("message", (ev) => {
          const msg = JSON.parse(String(ev.data)) as { type: string };
          if (msg.type === "auth:ok") resolve();
        });
      });

    try {
      const qAuthOk = waitAuthOk(wsQuery);
      const oAuthOk = waitAuthOk(wsOtherKey);
      await Promise.all([waitOpen(wsQuery), waitOpen(wsFrame), waitOpen(wsOtherKey)]);

      const fAuthOk = waitAuthOk(wsFrame);
      wsFrame.send(JSON.stringify({ type: "auth", token: key1.plaintextKey }));
      await Promise.all([qAuthOk, fAuthOk, oAuthOk]);

      const queryClosed = new Promise<{ code: number; reason: string }>((resolve) => {
        wsQuery.addEventListener("close", (ev) => resolve({ code: ev.code, reason: ev.reason }));
      });
      const frameClosed = new Promise<{ code: number; reason: string }>((resolve) => {
        wsFrame.addEventListener("close", (ev) => resolve({ code: ev.code, reason: ev.reason }));
      });

      const delRes = await app.inject({
        method: "DELETE",
        url: `/api/v1/api-keys/${key1.apiKey.id}`,
        headers: { cookie: userCookie },
      });
      expect(delRes.statusCode).toBe(200);

      const [c1, c2] = await Promise.all([queryClosed, frameClosed]);
      expect(c1.code).toBe(4001);
      expect(c1.reason).toBe("API key revoked");
      expect(c2.code).toBe(4001);
      expect(c2.reason).toBe("API key revoked");

      // Unrelated API key connection remains open
      expect(wsOtherKey.readyState).toBe(WebSocket.OPEN);
    } finally {
      wsQuery.close();
      wsFrame.close();
      wsOtherKey.close();
    }
  });
});
