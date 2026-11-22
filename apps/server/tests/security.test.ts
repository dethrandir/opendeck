import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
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

describe("Feature #19: Private-by-Default Security, Health & Protected Assets", () => {
  it("serves /robots.txt Disallow, /health, and X-Robots-Tag on every response including errors", async () => {
    const app = await createTestApp();
    appsToClose.push(app);

    const robots = await app.inject({ method: "GET", url: "/robots.txt" });
    expect(robots.statusCode).toBe(200);
    expect(robots.headers["content-type"]).toContain("text/plain");
    expect(robots.headers["x-robots-tag"]).toBe("noindex, nofollow, noarchive");
    expect(robots.body).toContain("User-agent: *");
    expect(robots.body).toContain("Disallow: /");

    const health = await app.inject({ method: "GET", url: "/health" });
    expect(health.statusCode).toBe(200);
    expect(health.headers["x-robots-tag"]).toBe("noindex, nofollow, noarchive");
    const healthJson = health.json();
    expect(healthJson.ok).toBe(true);
    expect(healthJson.packsLoaded).toBeGreaterThanOrEqual(1);
    expect(healthJson.cardCount).toBe(21);

    // 401 error must also carry X-Robots-Tag
    const unauth = await app.inject({ method: "GET", url: "/api/v1/packs" });
    expect(unauth.statusCode).toBe(401);
    expect(unauth.headers["x-robots-tag"]).toBe("noindex, nofollow, noarchive");

    // 404 must also carry X-Robots-Tag
    const notFound = await app.inject({ method: "GET", url: "/does-not-exist" });
    expect(notFound.statusCode).toBe(404);
    expect(notFound.headers["x-robots-tag"]).toBe("noindex, nofollow, noarchive");
  });

  it("gates /api/v1/assets/:packId/* behind auth and blocks path traversal & symlinks", async () => {
    const app = await createTestApp();
    appsToClose.push(app);

    const assetUrl = "/api/v1/assets/starter-chaos/assets/images/julius-caesar.svg";

    // Unauthenticated -> 401
    const unauthRes = await app.inject({ method: "GET", url: assetUrl });
    expect(unauthRes.statusCode).toBe(401);
    expect(unauthRes.headers["x-robots-tag"]).toBe("noindex, nofollow, noarchive");

    // Authenticate as normal user
    const adminCookie = await loginAsAdmin(app);
    const { cookie: userCookie } = await createInviteAndRegisterUser(
      app,
      adminCookie,
      { username: "asset_reader", displayName: "Asset Reader" },
    );

    // Also create API key to test Bearer & ?token=
    const keyRes = await app.inject({
      method: "POST",
      url: "/api/v1/api-keys",
      headers: { cookie: userCookie },
      payload: { name: "asset-key" },
    });
    expect(keyRes.statusCode).toBe(201);
    const { plaintextKey } = keyRes.json();

    // Cookie auth -> 200 image/svg+xml
    const okCookie = await app.inject({
      method: "GET",
      url: assetUrl,
      headers: { cookie: userCookie },
    });
    expect(okCookie.statusCode).toBe(200);
    expect(okCookie.headers["content-type"]).toContain("image/svg+xml");
    expect(okCookie.headers["x-robots-tag"]).toBe("noindex, nofollow, noarchive");
    expect(okCookie.body).toContain("<svg");

    // Bearer auth -> 200
    const okBearer = await app.inject({
      method: "GET",
      url: assetUrl,
      headers: { authorization: `Bearer ${plaintextKey}` },
    });
    expect(okBearer.statusCode).toBe(200);

    // Query token auth -> 200
    const okQuery = await app.inject({
      method: "GET",
      url: `${assetUrl}?token=${encodeURIComponent(plaintextKey)}`,
    });
    expect(okQuery.statusCode).toBe(200);

    // Traversal attempts via inject (encoded slashes / backslashes that WHATWG URL doesn't collapse) -> 403
    for (const badPath of [
      "/api/v1/assets/starter-chaos/..%2Fpack.json",
      "/api/v1/assets/starter-chaos/..%2F..%2Fpackage.json",
      "/api/v1/assets/starter-chaos/assets%5C..%5C..%5Cpack.json",
    ]) {
      const trav = await app.inject({
        method: "GET",
        url: badPath,
        headers: { cookie: userCookie },
      });
      expect(trav.statusCode).toBe(403);
    }

    // Raw unnormalized traversal over real HTTP socket (both .. and %2e%2e) -> 403
    const address = await app.listen({ port: 0, host: "127.0.0.1" });
    const parsedAddr = new URL(address);
    for (const rawBadPath of [
      "/api/v1/assets/starter-chaos/assets/../../pack.json",
      "/api/v1/assets/starter-chaos/%2e%2e/pack.json",
    ]) {
      const rawStatus = await new Promise<number>((resolve, reject) => {
        const req = http.request(
          {
            hostname: parsedAddr.hostname,
            port: Number(parsedAddr.port),
            path: rawBadPath,
            method: "GET",
            headers: { cookie: userCookie },
          },
          (res) => {
            res.resume();
            resolve(res.statusCode ?? 0);
          },
        );
        req.on("error", reject);
        req.end();
      });
      expect(rawStatus).toBe(403);
    }

    // Missing asset -> 404
    const missing = await app.inject({
      method: "GET",
      url: "/api/v1/assets/starter-chaos/assets/images/does-not-exist.svg",
      headers: { cookie: userCookie },
    });
    expect(missing.statusCode).toBe(404);
  });

  it("blocks symlink escapes inside a pack directory", async () => {
    const tmpBase = path.join(path.dirname(fileURLToPath(import.meta.url)), ".tmp-sec");
    mkdirSync(tmpBase, { recursive: true });
    const tmpPacks = mkdtempSync(path.join(tmpBase, "symlink-"));
    const secretFile = path.join(tmpPacks, "secret.txt");
    writeFileSync(secretFile, "TOP_SECRET", "utf8");

    const packDir = path.join(tmpPacks, "symlink-pack");
    mkdirSync(path.join(packDir, "assets"), { recursive: true });
    writeFileSync(
      path.join(packDir, "pack.json"),
      JSON.stringify({
        id: "symlink-pack",
        name: "Symlink Pack",
        version: "1.0.0",
        author: "Tester",
        description: "",
        emotes: [],
      }),
      "utf8",
    );
    symlinkSync(secretFile, path.join(packDir, "assets", "escape.svg"));

    try {
      const app = await createTestApp({ config: { packsDir: tmpPacks } });
      appsToClose.push(app);
      const adminCookie = await loginAsAdmin(app);

      const res = await app.inject({
        method: "GET",
        url: "/api/v1/assets/symlink-pack/assets/escape.svg",
        headers: { cookie: adminCookie },
      });
      expect(res.statusCode).toBe(403);
    } finally {
      rmSync(tmpBase, { recursive: true, force: true });
    }
  });

  it("optionally serves static SPA from WEB_DIST_DIR without hijacking /api, /health, or /robots.txt", async () => {
    const tmpBase = path.join(path.dirname(fileURLToPath(import.meta.url)), ".tmp-sec");
    mkdirSync(tmpBase, { recursive: true });
    const tmpWeb = mkdtempSync(path.join(tmpBase, "webdist-"));
    mkdirSync(path.join(tmpWeb, "assets"), { recursive: true });
    writeFileSync(path.join(tmpWeb, "index.html"), "<html><body>OpenDeck SPA</body></html>");
    writeFileSync(path.join(tmpWeb, "assets", "app.js"), "console.log('ok');");

    try {
      const app = await createTestApp({
        config: { packsDir: PACKS_DIR, webDistDir: tmpWeb },
      });
      appsToClose.push(app);

      const spaRoot = await app.inject({ method: "GET", url: "/" });
      expect(spaRoot.statusCode).toBe(200);
      expect(spaRoot.headers["content-type"]).toContain("text/html");
      expect(spaRoot.headers["x-robots-tag"]).toBe("noindex, nofollow, noarchive");
      expect(spaRoot.body).toContain("OpenDeck SPA");

      const spaFallback = await app.inject({ method: "GET", url: "/lobby/room-123" });
      expect(spaFallback.statusCode).toBe(200);
      expect(spaFallback.body).toContain("OpenDeck SPA");

      const staticJs = await app.inject({ method: "GET", url: "/assets/app.js" });
      expect(staticJs.statusCode).toBe(200);
      expect(staticJs.headers["content-type"]).toContain("javascript");

      // API and system endpoints remain unaffected
      const robots = await app.inject({ method: "GET", url: "/robots.txt" });
      expect(robots.statusCode).toBe(200);
      expect(robots.body).toContain("Disallow: /");

      const apiUnknown = await app.inject({ method: "GET", url: "/api/v1/nonexistent" });
      expect(apiUnknown.statusCode).toBe(404);
    } finally {
      rmSync(tmpBase, { recursive: true, force: true });
    }
  });

  it("enforces APP_ORIGIN CORS allowlisting and rejects arbitrary origins from credentialed reflection", async () => {
    const app = await createTestApp({
      config: { appOrigin: "http://localhost:5173" },
    });
    appsToClose.push(app);

    // Allowed origin receives ACAO + ACAC
    const allowedRes = await app.inject({
      method: "GET",
      url: "/health",
      headers: { origin: "http://localhost:5173" },
    });
    expect(allowedRes.statusCode).toBe(200);
    expect(allowedRes.headers["access-control-allow-origin"]).toBe("http://localhost:5173");
    expect(allowedRes.headers["access-control-allow-credentials"]).toBe("true");

    // Arbitrary third-party origin must NOT be reflected
    const evilGet = await app.inject({
      method: "GET",
      url: "/health",
      headers: { origin: "https://evil.example" },
    });
    expect(evilGet.headers["access-control-allow-origin"]).toBeUndefined();

    const evilPreflight = await app.inject({
      method: "OPTIONS",
      url: "/api/v1/auth/me",
      headers: {
        origin: "https://evil.example",
        "access-control-request-method": "GET",
      },
    });
    expect(evilPreflight.headers["access-control-allow-origin"]).toBeUndefined();

    // Production without APP_ORIGIN disables cross-origin reflection
    const prodApp = await createTestApp({
      config: { nodeEnv: "production", appOrigin: "" },
    });
    appsToClose.push(prodApp);
    const prodEvil = await prodApp.inject({
      method: "GET",
      url: "/health",
      headers: { origin: "https://evil.example" },
    });
    expect(prodEvil.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("serves WEB_DIST_DIR via env var with SPA fallback, X-Robots-Tag preservation, traversal safety, and API non-hijacking", async () => {
    const tmpBase = path.join(path.dirname(fileURLToPath(import.meta.url)), ".tmp-sec");
    mkdirSync(tmpBase, { recursive: true });
    const tmpRoot = mkdtempSync(path.join(tmpBase, "env-webdist-"));
    const tmpWeb = path.join(tmpRoot, "dist");
    mkdirSync(path.join(tmpWeb, "assets"), { recursive: true });
    writeFileSync(path.join(tmpRoot, "outside-secret.txt"), "SHOULD_NOT_LEAK", "utf8");
    writeFileSync(
      path.join(tmpWeb, "index.html"),
      "<!doctype html><html><body>OpenDeck Env SPA</body></html>",
      "utf8",
    );
    writeFileSync(path.join(tmpWeb, "assets", "bundle.js"), "console.log('bundle');", "utf8");

    const prevWebDistDir = process.env.WEB_DIST_DIR;
    process.env.WEB_DIST_DIR = tmpWeb;
    try {
      const app = await createTestApp({ config: { packsDir: PACKS_DIR } });
      appsToClose.push(app);

      // Deep SPA route falls back to index.html with X-Robots-Tag
      const deepSpa = await app.inject({ method: "GET", url: "/decks/builder/123" });
      expect(deepSpa.statusCode).toBe(200);
      expect(deepSpa.headers["content-type"]).toContain("text/html");
      expect(deepSpa.headers["x-robots-tag"]).toBe("noindex, nofollow, noarchive");
      expect(deepSpa.body).toContain("OpenDeck Env SPA");

      // Static JS asset served with correct MIME and X-Robots-Tag
      const asset = await app.inject({ method: "GET", url: "/assets/bundle.js" });
      expect(asset.statusCode).toBe(200);
      expect(asset.headers["content-type"]).toContain("javascript");
      expect(asset.headers["x-robots-tag"]).toBe("noindex, nofollow, noarchive");

      // /health, /robots.txt, /api, /api/v1/*, and non-GET routes are NOT hijacked
      const health = await app.inject({ method: "GET", url: "/health" });
      expect(health.statusCode).toBe(200);
      expect(health.json().ok).toBe(true);

      const apiRoot = await app.inject({ method: "GET", url: "/api" });
      expect(apiRoot.statusCode).toBe(404);
      expect(apiRoot.headers["x-robots-tag"]).toBe("noindex, nofollow, noarchive");
      expect(apiRoot.json().code).toBe("NOT_FOUND");

      const apiMissing = await app.inject({ method: "GET", url: "/api/v1/does-not-exist" });
      expect(apiMissing.statusCode).toBe(404);
      expect(apiMissing.headers["x-robots-tag"]).toBe("noindex, nofollow, noarchive");
      expect(apiMissing.json().code).toBe("NOT_FOUND");

      const postSpa = await app.inject({ method: "POST", url: "/decks/builder/123" });
      expect(postSpa.statusCode).toBe(404);
      expect(postSpa.headers["x-robots-tag"]).toBe("noindex, nofollow, noarchive");
      expect(postSpa.json().code).toBe("NOT_FOUND");

      // Traversal outside WEB_DIST_DIR never leaks outside files
      const trav = await app.inject({ method: "GET", url: "/..%2Foutside-secret.txt" });
      expect(trav.body).not.toContain("SHOULD_NOT_LEAK");
    } finally {
      if (prevWebDistDir === undefined) {
        delete process.env.WEB_DIST_DIR;
      } else {
        process.env.WEB_DIST_DIR = prevWebDistDir;
      }
      rmSync(tmpBase, { recursive: true, force: true });
    }
  });
});
