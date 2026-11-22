import { afterEach, describe, expect, it } from "vitest";
import type {
  CardDefinition,
  DeckDefinition,
  SandboxStateResponse,
} from "@opendeck/shared";
import {
  launchBrowser,
  type CdpBrowser,
  type CdpPage,
} from "../helpers/cdp-browser.js";
import { getEnvFlags, WEB_DIST_DIR } from "../helpers/env.js";
import type { HttpClient } from "../helpers/http-client.js";
import {
  createTempPacksDir,
  type PackFixtureBuilder,
} from "../helpers/pack-fixtures.js";
import { ensureTestServer, type ServerHandle } from "../helpers/server-harness.js";

const PLAYER = {
  username: "sandbox_curator",
  displayName: "Sandbox Curator",
  password: "sandbox-curator-password-1",
};

const PROBE_CARD_ID = "sandbox-probe-pack:sandbox-probe";
const BROKEN_CARD_ID = "hot-reload-broken:broken-card";

let browser: CdpBrowser | null = null;
let server: ServerHandle | null = null;
let fixturePacks: PackFixtureBuilder | null = null;

afterEach(async () => {
  await browser?.close().catch(() => undefined);
  browser = null;
  await server?.stop().catch(() => undefined);
  server = null;
  fixturePacks?.cleanup();
  fixturePacks = null;
});

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function count(page: CdpPage, selector: string): Promise<number> {
  return page.evaluate<number>(
    `document.querySelectorAll(${JSON.stringify(selector)}).length`,
  );
}

async function text(page: CdpPage, selector: string): Promise<string> {
  return (await page.getTextContent(selector)).trim();
}

async function waitFor(
  page: CdpPage,
  expression: string,
  timeoutMs = 15_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await page.evaluate<boolean>(`Boolean(${expression})`)) return;
    await sleep(100);
  }
  throw new Error(`Timed out waiting for: ${expression}`);
}

async function waitIdle(page: CdpPage, timeoutMs = 20_000): Promise<void> {
  await waitFor(
    page,
    `document.querySelector('[data-testid="sandbox"]')?.getAttribute("data-busy") === "false"`,
    timeoutMs,
  );
}

async function setSelect(
  page: CdpPage,
  testId: string,
  value: string,
): Promise<void> {
  await page.evaluate(
    `(() => {
      const el = document.querySelector('[data-testid=${JSON.stringify(testId)}]');
      if (!el) throw new Error('select not found: ${testId}');
      el.value = ${JSON.stringify(value)};
      el.dispatchEvent(new Event('change', { bubbles: true }));
    })()`,
  );
}

async function createInvite(admin: HttpClient): Promise<string> {
  const res = await admin.post<{ invite: { code: string } }>(
    "/api/v1/admin/invites",
    { maxUses: 1 },
  );
  expect(res.status, res.text).toBe(201);
  return res.json!.invite.code;
}

async function registerThroughUi(
  page: CdpPage,
  inviteCode: string,
): Promise<void> {
  await page.clickByText("Request access", { exact: true });
  await page.fillSelector("#register-display-name", PLAYER.displayName);
  await page.fillSelector("#register-username", PLAYER.username);
  await page.fillSelector("#register-password", PLAYER.password);
  await page.fillSelector("#register-invite", inviteCode);
  await page.clickSelector('[data-testid="auth-submit"]');
  await page.waitForSelector('[data-testid="lobby"]', 20_000);
}

async function loginThroughUi(
  page: CdpPage,
  username: string,
  password: string,
): Promise<void> {
  await page.waitForSelector("#auth-username", 20_000);
  await page.fillSelector("#auth-username", username);
  await page.fillSelector("#auth-password", password);
  await page.clickSelector('[data-testid="auth-submit"]');
  await page.waitForSelector('[data-testid="lobby"]', 20_000);
}

async function openSandboxTab(page: CdpPage): Promise<void> {
  await page.clickSelector('[data-testid="nav-sandbox"]');
  await page.waitForSelector('[data-testid="sandbox"]', 20_000);
}

async function startSandbox(page: CdpPage): Promise<void> {
  await page.waitForSelector('[data-testid="sandbox-start"]:not([disabled])', 20_000);
  await page.clickSelector('[data-testid="sandbox-start"]');
  await page.waitForSelector('[data-testid="sandbox-board"]', 25_000);
}

async function sandboxState(client: HttpClient, matchId: string) {
  const res = await client.get<SandboxStateResponse>(
    `/api/v1/sandbox/matches/${matchId}`,
  );
  return res;
}

describe("Tier 4 — Solo sandbox", () => {
  it(
    "drives both seats against the real API, spawns cards, shows Lua output, respects ownership, reloads packs as admin and recovers from a restart",
    async () => {
      fixturePacks = createTempPacksDir({ includeStarterChaos: true });
      fixturePacks.addPack({
        id: "sandbox-probe-pack",
        name: "Sandbox Probe Pack",
        cards: [
          {
            fileName: "sandbox-probe.json",
            def: {
              id: PROBE_CARD_ID,
              name: "Sandbox Probe",
              type: "unit",
              rarity: "common",
              tags: ["test", "probe"],
              basePower: 3,
              armor: 0,
              provision: 4,
              row: "melee",
              ability: {
                trigger: "deploy",
                name: "Probe",
                description: "Writes a line to the sandbox console.",
                targeting: "none",
              },
              assets: { portrait: "assets/images/sandbox-probe.svg" },
              script: "scripts/sandbox-probe.lua",
            },
            lua: `function on_play(ctx, self)
  ctx:log("sandbox probe online")
end
`,
          },
        ],
      });

      server = await ensureTestServer({
        packsDir: fixturePacks.dir,
        env: { WEB_DIST_DIR },
      });
      const webUrl = getEnvFlags().webUrl ?? server.baseUrl;
      const admin = await server.loginAdmin();
      const invite = await createInvite(admin);

      browser = await launchBrowser({ viewport: { width: 1560, height: 1100 } });
      const page = browser;
      await page.goto(webUrl, { waitUntilSelector: "#auth-username" });
      await registerThroughUi(page, invite);

      const playerClient = await server.loginAs(PLAYER.username, PLAYER.password);
      const decksRes = await playerClient.get<{
        cards: CardDefinition[];
        presetDecks: DeckDefinition[];
      }>("/api/v1/packs");
      expect(decksRes.status, decksRes.text).toBe(200);
      expect(
        decksRes.json!.cards.some((card) => card.id === PROBE_CARD_ID),
      ).toBe(true);
      expect(decksRes.json!.presetDecks.length).toBeGreaterThanOrEqual(2);

      await openSandboxTab(page);
      await page.waitForSelector('[data-testid="sandbox-reload-locked"]');
      expect(await count(page, '[data-testid="sandbox-reload-packs"]')).toBe(0);

      // Control both sides: real create, real deck choices, no WebSocket.
      await page.clickSelector('[data-testid="sandbox-mode-control-both"]');
      await startSandbox(page);
      await page.waitForSelector('[data-testid="sandbox-phase"]');
      expect(await text(page, '[data-testid="sandbox-phase"]')).toContain("Round");
      expect(await count(page, '[data-testid="sandbox-legal-actions"]')).toBe(1);
      expect(await count(page, '[data-testid="sandbox-log-console"]')).toBe(1);

      const stored = await page.evaluate<{ matchId: string } | null>(
        `(() => {
          const raw = localStorage.getItem("opendeck.sandbox.session.v1");
          return raw ? JSON.parse(raw) : null;
        })()`,
      );
      expect(stored?.matchId).toMatch(/^sandbox_/);

      // Spawn a real Lua card and read its ctx:log output.
      await setSelect(page, "sandbox-spawn-card", PROBE_CARD_ID);
      await setSelect(page, "sandbox-spawn-side", "p1");
      await setSelect(page, "sandbox-spawn-zone", "board");
      await page.clickSelector('[data-testid="sandbox-spawn-submit"]');
      await page.waitForSelector(
        '[data-testid="sandbox-log-entry"][data-card-id="' + PROBE_CARD_ID + '"]',
        20_000,
      );
      await waitFor(
        page,
        `document.querySelector('[data-testid="sandbox-board"] [data-testid="board-card"][data-card-id="${PROBE_CARD_ID}"]')`,
        20_000,
      );
      expect(
        await page.evaluate<string>(
          `Array.from(document.querySelectorAll('[data-testid="sandbox-log-entry"]')).map((el) => el.textContent).join(" ")`,
        ),
      ).toContain("sandbox probe online");

      // Spawn into the other hand, follow that seat, then play it through the
      // legal-action UI rather than a direct API call.
      await setSelect(page, "sandbox-spawn-side", "p2");
      await setSelect(page, "sandbox-spawn-zone", "hand");
      await page.clickSelector('[data-testid="sandbox-spawn-submit"]');
      await page.waitForSelector(
        `[data-testid="hand-card"][data-card-id="${PROBE_CARD_ID}"]`,
        20_000,
      );
      await waitFor(
        page,
        `document.querySelector('[data-testid="sandbox-control-p2"]').getAttribute("aria-pressed") === "true"`,
      );
      // P1 is still the active seat after a spawn. Pass P1 so P2 can play the
      // freshly spawned hand card through the board UI.
      await page.clickSelector('[data-testid="sandbox-control-p1"]');
      await page.waitForSelector(
        '[data-testid="sandbox-pass"]:not([disabled])',
        20_000,
      );
      await page.clickSelector('[data-testid="sandbox-pass"]');
      await waitFor(
        page,
        `document.querySelector('[data-testid="sandbox-control-p2"]').getAttribute("aria-pressed") === "true"`,
        20_000,
      );
      await page.clickSelector(
        `[data-testid="hand-card"][data-card-id="${PROBE_CARD_ID}"]`,
      );
      await waitFor(
        page,
        `document.querySelector('[data-testid="row"][data-side="p2"][data-row="melee"] [data-testid="board-card"][data-card-id="${PROBE_CARD_ID}"]')`,
        20_000,
      );

      // Ending the turn hands play to the other seat and the panel follows it.
      await page.waitForSelector(
        '[data-testid="sandbox-end-turn"]:not([disabled])',
        20_000,
      );
      await page.clickSelector('[data-testid="sandbox-end-turn"]');
      await waitFor(
        page,
        `!document.querySelector('[data-testid="sandbox-end-turn"]:not([disabled])')`,
        20_000,
      );
      const afterTurn = await sandboxState(playerClient, stored!.matchId);
      expect(afterTurn.status, afterTurn.text).toBe(200);
      const activeSide = afterTurn.json!.observations.p1.activeSide;
      if (afterTurn.json!.observations.p1.phase === "playing" && activeSide) {
        await waitFor(
          page,
          `document.querySelector('[data-testid="sandbox-control-${activeSide}"]').getAttribute("aria-pressed") === "true"`,
          20_000,
        );
        expect(await text(page, '[data-testid="sandbox-turn"]')).toContain(
          activeSide === "p1" ? "P1" : "P2",
        );
      }

      // A standard user cannot invoke the global admin reload endpoint.
      const forbiddenReload = await playerClient.post<{ code: string }>(
        "/api/v1/admin/packs/reload",
      );
      expect(forbiddenReload.status, forbiddenReload.text).toBe(403);

      // Ownership is enforced by the API as well as hidden in the UI.
      const crossOwner = await sandboxState(admin, stored!.matchId);
      expect(crossOwner.status, crossOwner.text).toBe(403);
      const unauthenticated = await server.createClient().get(
        `/api/v1/sandbox/matches/${stored!.matchId}`,
      );
      expect(unauthenticated.status, unauthenticated.text).toBe(401);

      // A normal refresh restores the remembered sandbox and its board/log.
      await page.goto(server.baseUrl, { waitUntilSelector: '[data-testid="lobby"]' });
      await openSandboxTab(page);
      await page.waitForSelector('[data-testid="sandbox-board"]', 25_000);
      expect(
        await count(
          page,
          `[data-testid="sandbox-board"] [data-testid="board-card"][data-card-id="${PROBE_CARD_ID}"]`,
        ),
      ).toBeGreaterThanOrEqual(2);
      expect(
        await page.evaluate<string>(
          `Array.from(document.querySelectorAll('[data-testid="sandbox-log-entry"]')).map((el) => el.textContent).join(" ")`,
        ),
      ).toContain("sandbox probe online");

      // The built-in bot option disables the P2 seat while keeping P1 live.
      await page.clickSelector('[data-testid="sandbox-new"]');
      await page.waitForSelector('[data-testid="sandbox-start"]');
      await page.clickSelector('[data-testid="sandbox-mode-vs-bot"]');
      await page.waitForSelector('[data-testid="sandbox-p1-deck"]:not([disabled])');
      await setSelect(page, "sandbox-bot-strategy", "strategic");
      await page.clickSelector('[data-testid="sandbox-start"]');
      await page.waitForSelector('[data-testid="sandbox-board"]', 25_000);
      await waitFor(
        page,
        `document.querySelector('[data-testid="sandbox-control-p2"]').disabled === true`,
      );
      expect(await text(page, ".sandbox-toolbar-copy")).toContain("strategic");

      const botStored = await page.evaluate<{
        matchId: string;
        botStrategy: string;
      } | null>(
        `(() => {
          const raw = localStorage.getItem("opendeck.sandbox.session.v1");
          return raw ? JSON.parse(raw) : null;
        })()`,
      );
      expect(botStored?.matchId).toMatch(/^sandbox_/);
      expect(botStored?.botStrategy).toBe("strategic");

      // Both seats can also finish a real mulligan, one after the other.
      await page.clickSelector('[data-testid="sandbox-new"]');
      await page.waitForSelector('[data-testid="sandbox-start"]');
      await page.clickSelector('[data-testid="sandbox-mode-control-both"]');
      await page.clickSelector('[data-testid="sandbox-skip-mulligan"]');
      await page.clickSelector('[data-testid="sandbox-start"]');
      await page.waitForSelector('[data-testid="sandbox-mulligan"]', 25_000);
      await page.clickSelector('[data-testid="sandbox-finish-mulligan"]');
      await waitFor(
        page,
        `document.querySelector('[data-testid="sandbox-control-p2"]').getAttribute("aria-pressed") === "true"`,
        20_000,
      );
      await page.waitForSelector('[data-testid="sandbox-mulligan"]', 20_000);
      await page.clickSelector('[data-testid="sandbox-finish-mulligan"]');
      await page.waitForSelector('[data-testid="sandbox-phase"]', 20_000);
      await waitFor(
        page,
        `!document.querySelector('[data-testid="sandbox-mulligan"]')`,
        20_000,
      );

      // Restarting the API disposes in-memory sandboxes. Keep the old match id,
      // reload the SPA at the new origin, and verify a clean recovery error
      // instead of a stuck board.
      await server.restart();
      const restartedUrl = server.baseUrl;
      await page.goto(restartedUrl, { waitUntilSelector: '[data-testid="lobby"]' });
      await page.evaluate(
        `localStorage.setItem("opendeck.sandbox.session.v1", JSON.stringify({
          matchId: ${JSON.stringify(stored!.matchId)},
          mode: "control_both",
          p1DeckId: "starter-chaos:deck-historical",
          p2DeckId: "starter-chaos:deck-meme-wizards"
        }))`,
      );
      await openSandboxTab(page);
      await page.waitForSelector('[data-testid="sandbox-expired"]', 20_000);
      expect(await text(page, '[data-testid="sandbox-expired"]')).toContain(
        "disposed",
      );
      await startSandbox(page);

      // Admin-only hot reload: add a broken script pack, reload, reset to pick
      // up the new registry, then verify a contained Lua runtime error in the
      // console. Remove it and reload clean again.
      await page.clickSelector('[aria-label="Sign out"]');
      await page.waitForSelector("#auth-username", 20_000);
      await page.evaluate(
        `localStorage.removeItem("opendeck.sandbox.session.v1")`,
      );
      await loginThroughUi(
        page,
        server.adminCredentials.username,
        server.adminCredentials.password,
      );
      await openSandboxTab(page);
      await page.waitForSelector('[data-testid="sandbox-reload-packs"]');
      await startSandbox(page);

      fixturePacks.addPack({
        id: "hot-reload-broken",
        name: "Broken Lua Pack",
        cards: [
          {
            fileName: "broken-card.json",
            def: {
              id: BROKEN_CARD_ID,
              name: "Broken Lua Card",
              type: "unit",
              rarity: "common",
              tags: ["test"],
              basePower: 3,
              armor: 0,
              provision: 4,
              row: "melee",
              ability: {
                trigger: "deploy",
                name: "Broken",
                description: "Throws a contained Lua error.",
                targeting: "none",
              },
              assets: { portrait: "assets/images/broken.svg" },
              script: "scripts/broken.lua",
            },
            lua: `function on_play(ctx, self)
  error("boom runtime")
end
`,
          },
        ],
      });
      await page.clickSelector('[data-testid="sandbox-reload-packs"]');
      await page.waitForSelector('[data-testid="sandbox-reload-result"]', 25_000);
      await waitFor(
        page,
        `document.querySelector('[data-testid="sandbox-reload-result"]')?.textContent?.includes("23 cards") === true`,
        20_000,
      );
      await page.waitForSelector('[data-testid="sandbox-reset"]:not([disabled])');
      await page.clickSelector('[data-testid="sandbox-reset"]');
      await sleep(400);
      await waitIdle(page);
      await waitFor(
        page,
        `document.querySelector('[data-testid="sandbox-spawn-card"]') && Array.from(document.querySelector('[data-testid="sandbox-spawn-card"]').options).some((option) => option.value === "${BROKEN_CARD_ID}")`,
        20_000,
      );
      await setSelect(page, "sandbox-spawn-card", BROKEN_CARD_ID);
      await setSelect(page, "sandbox-spawn-zone", "board");
      await page.clickSelector('[data-testid="sandbox-spawn-submit"]');
      await page.waitForSelector(
        '[data-testid="sandbox-log-entry"][data-level="error"]',
        20_000,
      );
      expect(
        await page.evaluate<string>(
          `Array.from(document.querySelectorAll('[data-testid="sandbox-log-entry"][data-level="error"]')).map((el) => el.textContent).join(" ")`,
        ),
      ).toContain("boom runtime");
      expect(await text(page, '[data-testid="sandbox-log-count"]')).toContain("1 err");

      fixturePacks.removeFile("hot-reload-broken");
      await page.clickSelector('[data-testid="sandbox-reload-packs"]');
      await waitFor(
        page,
        `document.querySelector('[data-testid="sandbox-reload-result"]')?.textContent?.includes("22 cards") === true`,
        20_000,
      );
      await page.clickSelector('[data-testid="sandbox-reset"]');
      await sleep(400);
      await waitIdle(page);
      await waitFor(
        page,
        `!Array.from(document.querySelector('[data-testid="sandbox-spawn-card"]').options).some((option) => option.value === "${BROKEN_CARD_ID}")`,
        20_000,
      );

      // The probe card remains available after the clean reload.
      expect(
        await page.evaluate<boolean>(
          `Array.from(document.querySelector('[data-testid="sandbox-spawn-card"]').options).some((option) => option.value === "${PROBE_CARD_ID}")`,
        ),
      ).toBe(true);

      // Landscape phone: the table stays reachable without sideways overflow.
      await page.setViewport(844, 390, true);
      await page.waitForSelector('[data-testid="sandbox-board"]');
      await waitFor(
        page,
        `document.documentElement.scrollWidth <= window.innerWidth + 1`,
        15_000,
      );
      expect(
        await page.evaluate<number>(
          `document.documentElement.scrollWidth - window.innerWidth`,
        ),
      ).toBeLessThanOrEqual(1);
    },
    240_000,
  );
});
