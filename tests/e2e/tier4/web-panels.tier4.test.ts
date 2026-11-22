import { afterEach, describe, expect, it } from "vitest";
import type {
  MatchActionInput,
  MatchObservation,
  RoomState,
} from "@opendeck/shared";
import { launchBrowser, type CdpBrowser, type CdpPage } from "../helpers/cdp-browser.js";
import { getEnvFlags, WEB_DIST_DIR } from "../helpers/env.js";
import type { HttpClient } from "../helpers/http-client.js";
import { ensureTestServer, type ServerHandle } from "../helpers/server-harness.js";

const P1 = {
  username: "panel_duelist_one",
  displayName: "Panel Duelist",
  password: "panel-duelist-password-1",
};
const P2 = {
  username: "panel_duelist_two",
  displayName: "Rival Duelist",
  password: "panel-duelist-password-2",
};

let browser: CdpBrowser | null = null;
let server: ServerHandle | null = null;

afterEach(async () => {
  await browser?.close().catch(() => undefined);
  browser = null;
  await server?.stop().catch(() => undefined);
  server = null;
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

async function registerThroughUi(
  page: CdpPage,
  user: { username: string; displayName: string; password: string },
  inviteCode: string,
): Promise<void> {
  await page.clickByText("Request access", { exact: true });
  await page.fillSelector("#register-display-name", user.displayName);
  await page.fillSelector("#register-username", user.username);
  await page.fillSelector("#register-password", user.password);
  await page.fillSelector("#register-invite", inviteCode);
  await page.clickSelector('[data-testid="auth-submit"]');
  await page.waitForSelector('[data-testid="lobby"]', 20_000);
}

async function createInvite(admin: HttpClient): Promise<string> {
  const res = await admin.post<{ invite: { code: string } }>(
    "/api/v1/admin/invites",
    { maxUses: 1 },
  );
  expect(res.status, res.text).toBe(201);
  return res.json!.invite.code;
}

async function getObservation(
  client: HttpClient,
  matchId: string,
): Promise<MatchObservation> {
  const res = await client.get<{ observation: MatchObservation }>(
    `/api/v1/matches/${matchId}/state`,
  );
  expect(res.status, res.text).toBe(200);
  return res.json!.observation;
}

async function registerViaApi(
  serverHandle: ServerHandle,
  admin: HttpClient,
  user: { username: string; displayName: string; password: string },
): Promise<HttpClient> {
  const invite = await createInvite(admin);
  const client = serverHandle.createClient();
  const res = await client.post("/api/v1/auth/register", {
    username: user.username,
    displayName: user.displayName,
    password: user.password,
    inviteCode: invite,
  });
  expect(res.status, res.text).toBe(201);
  return client;
}

async function playQuickPvpMatch(
  serverHandle: ServerHandle,
  p1: HttpClient,
  p2: HttpClient,
  roomCode: string,
): Promise<void> {
  const p1Ws = await serverHandle.connectWs({
    cookieHeader: p1.getCookieHeader(),
  });
  const p2Ws = await serverHandle.connectWs({
    cookieHeader: p2.getCookieHeader(),
  });
  try {
    p1Ws.send({ type: "room:join", roomCode, role: "player" });
    p2Ws.send({ type: "room:join", roomCode, role: "player" });
    p1Ws.send({ type: "room:ready", roomCode, ready: true });
    p2Ws.send({ type: "room:ready", roomCode, ready: true });

    const matchFrame = await p1Ws.waitForFrame("match:state", undefined, 15_000);
    expect(matchFrame.type).toBe("match:state");
    if (matchFrame.type !== "match:state") return;
    const matchId = matchFrame.observation.matchId;
    let observation = await getObservation(p1, matchId);
    let p1PlayedCard = false;

    for (let step = 0; step < 120 && observation.phase !== "finished"; step++) {
      if (observation.phase === "mulligan") {
        for (const [side, client] of [
          ["p1", p1],
          ["p2", p2],
        ] as const) {
          const sideObs = await getObservation(client, matchId);
          if (!sideObs[side].mulliganFinished) {
            const res = await client.post(
              `/api/v1/matches/${matchId}/action`,
              { action: { type: "finish_mulligan" } },
            );
            expect(res.status, res.text).toBe(200);
          }
        }
        observation = await getObservation(p1, matchId);
        continue;
      }

      const activeSide = observation.activeSide;
      const client = activeSide === "p1" ? p1 : p2;
      const sideObs = await getObservation(client, matchId);

      // Let p1 put one real card on the board so per-card stats exist.
      const play = sideObs.legalActions.find(
        (action): action is Extract<typeof action, { type: "play_card" }> =>
          action.type === "play_card",
      );
      if (
        activeSide === "p1" &&
        !p1PlayedCard &&
        play &&
        (!play.requiresTarget || (play.validTargets?.length ?? 0) > 0)
      ) {
        const target = play.validTargets?.[0];
        const action: MatchActionInput = {
          type: "play_card",
          cardInstanceId: play.cardInstanceId,
          row: play.validRows[0],
          ...(target
            ? {
                target:
                  target.kind === "unit"
                    ? { kind: "unit" as const, instanceId: target.instanceId }
                    : { kind: "row" as const, side: target.side, row: target.row },
              }
            : {}),
        };
        const res = await client.post(`/api/v1/matches/${matchId}/action`, {
          action,
        });
        expect(res.status, res.text).toBe(200);
        p1PlayedCard = true;
        observation = await getObservation(p1, matchId);
        continue;
      }

      const endTurn = sideObs.legalActions.find(
        (action) => action.type === "end_turn",
      );
      if (endTurn) {
        const res = await client.post(`/api/v1/matches/${matchId}/action`, {
          action: { type: "end_turn" },
        });
        expect(res.status, res.text).toBe(200);
        observation = await getObservation(p1, matchId);
        continue;
      }

      const canPass = sideObs.legalActions.some((action) => action.type === "pass");
      if (!canPass) {
        await sleep(25);
        observation = await getObservation(p1, matchId);
        continue;
      }
      const res = await client.post(`/api/v1/matches/${matchId}/action`, {
        action: { type: "pass" },
      });
      expect(res.status, res.text).toBe(200);
      observation = await getObservation(p1, matchId);
    }

    expect(observation.phase).toBe("finished");
  } finally {
    p1Ws.close();
    p2Ws.close();
  }
}

describe("Tier 4 — Player panels and match presentation", () => {
  it(
    "builds, clones, saves, reloads and selects a custom deck, then shows real profile stats",
    async () => {
      server = await ensureTestServer({ env: { WEB_DIST_DIR } });
      const webUrl = getEnvFlags().webUrl ?? server.baseUrl;
      const admin = await server.loginAdmin();
      browser = await launchBrowser({ viewport: { width: 1440, height: 1000 } });

      const invite = await createInvite(admin);
      await browser.goto(webUrl, { waitUntilSelector: "#auth-username" });
      await registerThroughUi(browser, P1, invite);
      const p1 = await server.loginAs(P1.username, P1.password);

      // Navigation exposes the deck cabinet and profile.
      await browser.clickSelector('[data-testid="nav-decks"]');
      await browser.waitForSelector('[data-testid="decks-screen"]', 20_000);
      expect(await count(browser, '[data-testid="deck-tile"]')).toBeGreaterThanOrEqual(2);

      // Clone a preset into a draft so the builder opens with a legal base.
      await browser.clickSelector(
        '[data-testid="deck-tile"][data-deck-id="starter-chaos:deck-historical"] [data-testid="clone-deck"]',
      );
      await browser.waitForSelector('[data-testid="deck-editor"]', 20_000);
      expect(await text(browser, '[data-testid="deck-card-count"]')).toContain("15");
      expect(await text(browser, '[data-testid="provision-count"]')).toMatch(
        /\d+\s*\/\s*\d+/,
      );

      const deckName = `Browser Forged ${Date.now()}`;
      await browser.fillSelector("#deck-name", deckName);

      // Search narrows the catalog by name and tag.
      await browser.fillSelector('[data-testid="card-search"]', "gandalf");
      await browser.waitForSelector(
        '[data-testid="catalog-card"][data-card-id="starter-chaos:gandalf"]',
        5_000,
      );
      expect(await count(browser, '[data-testid="catalog-card"]')).toBe(1);
      await browser.fillSelector('[data-testid="card-search"]', "");
      expect(await count(browser, '[data-testid="catalog-card"]')).toBeGreaterThan(1);

      // Rarity and tag filters both work and stay distinguishable.
      await browser.clickSelector(
        '[data-testid="rarity-filter"][data-rarity="legendary"]',
      );
      expect(await count(browser, '[data-testid="catalog-card"]')).toBe(3);
      await browser.clickSelector(
        '[data-testid="rarity-filter"][data-rarity="all"]',
      );
      await browser.clickSelector(
        '[data-testid="tag-filter"][data-tag="fantasy"]',
      );
      expect(await count(browser, '[data-testid="catalog-card"]')).toBe(6);
      await browser.clickSelector('[data-testid="tag-filter"][data-tag="all"]');

      // Adding and removing a card updates the deck counter.
      await browser.clickSelector(
        '[data-testid="catalog-card"][data-card-id="starter-chaos:coffee-buff"]',
      );
      expect(await text(browser, '[data-testid="deck-card-count"]')).toContain("16");
      await browser.clickSelector(
        '[data-testid="deck-card-row"][data-card-id="starter-chaos:coffee-buff"] [data-testid="remove-card"]',
      );
      expect(await text(browser, '[data-testid="deck-card-count"]')).toContain("15");

      // Leader selection updates the deck summary portrait and name.
      await browser.clickSelector(
        '[data-testid="leader-option"][data-card-id="starter-chaos:archmage-troll"]',
      );
      expect(await text(browser, '[data-testid="deck-leader-name"]')).toContain(
        "Kaos Büyücüsü",
      );
      expect(await text(browser, '[data-testid="card-preview-name"]')).toContain(
        "Kaos Büyücüsü",
      );

      await browser.clickSelector('[data-testid="save-deck"]');
      await browser.waitForText("Deck saved", 10_000);
      await browser.clickSelector('[data-testid="back-to-decks"]');
      await browser.waitForSelector('[data-testid="decks-screen"]', 10_000);
      await browser.waitForText(deckName, 10_000);

      // Reload proves the deck came back from the server, not component state.
      await browser.goto(webUrl, { waitUntilSelector: '[data-testid="lobby"]' });
      await browser.clickSelector('[data-testid="nav-decks"]');
      await browser.waitForSelector('[data-testid="decks-screen"]', 10_000);
      await browser.waitForText(deckName, 10_000);
      const customDeckId = await browser.evaluate<string>(`
        (() => {
          const tile = [...document.querySelectorAll('[data-testid="deck-tile"]')]
            .find((candidate) => candidate.textContent.includes(${JSON.stringify(deckName)}));
          return tile ? tile.getAttribute("data-deck-id") : "";
        })()
      `);
      expect(customDeckId).toBeTruthy();
      expect(customDeckId).not.toBe("starter-chaos:deck-historical");

      // Play this deck returns to the lobby with the custom deck selected, and
      // the real room endpoint accepts it.
      await browser.clickSelector(
        `[data-testid="deck-tile"][data-deck-id="${customDeckId}"] [data-testid="play-deck"]`,
      );
      await browser.waitForSelector('[data-testid="lobby"]', 10_000);
      expect(
        await count(
          browser,
          `[data-testid="deck-choice"][data-deck-id="${customDeckId}"].is-selected`,
        ),
      ).toBe(1);
      await browser.clickSelector('[data-testid="create-room"]');
      await browser.waitForSelector('[data-testid="room-code"]', 20_000);
      const roomCode = (await text(browser, '[data-testid="room-code"]')).toUpperCase();
      const rooms = await p1.get<{ rooms: RoomState[] }>("/api/v1/rooms");
      expect(rooms.status, rooms.text).toBe(200);
      const room = rooms.json!.rooms.find((entry) => entry.code === roomCode);
      expect(room?.p1?.deckId).toBe(customDeckId);
      await browser.clickByText("Leave table", { exact: true });
      await browser.waitForSelector('[data-testid="lobby"]', 20_000);

      // Finish a real PvP match so the profile has genuine stats, a rivalry
      // and match history to present.
      const p2 = await registerViaApi(server, admin, P2);
      const roomRes = await p1.post<{ room: RoomState }>("/api/v1/rooms", {
        mode: "pvp",
        deckId: customDeckId,
      });
      expect(roomRes.status, roomRes.text).toBe(201);
      const quickRoomCode = roomRes.json!.room.code;
      const joinRes = await p2.post(`/api/v1/rooms/${quickRoomCode}/join`, {
        deckId: "starter-chaos:deck-meme-wizards",
      });
      expect(joinRes.status, joinRes.text).toBe(200);
      await playQuickPvpMatch(server, p1, p2, quickRoomCode);

      const statsRes = await p1.get<{
        stats: { matchesPlayed: number };
        rivalries: Array<{ opponentDisplayName: string }>;
        recentMatches: Array<{ matchId: string }>;
      }>("/api/v1/users/me/stats");
      expect(statsRes.status, statsRes.text).toBe(200);
      expect(statsRes.json!.stats.matchesPlayed).toBeGreaterThanOrEqual(1);
      expect(statsRes.json!.rivalries[0]?.opponentDisplayName).toBe(P2.displayName);
      expect(statsRes.json!.recentMatches.length).toBeGreaterThanOrEqual(1);

      await browser.clickSelector('[data-testid="nav-profile"]');
      await browser.waitForSelector('[data-testid="profile-screen"]', 15_000);
      await browser.waitForSelector('[data-testid="stat-matches"]', 15_000);
      expect(await text(browser, '[data-testid="stat-matches"]')).toMatch(/[1-9]/);
      expect(await text(browser, '[data-testid="stat-winrate"]')).toMatch(/%/);
      expect(await count(browser, '[data-testid="rivalry-row"]')).toBe(1);
      await browser.waitForText(P2.displayName, 10_000);
      expect(await count(browser, '[data-testid="history-row"]')).toBeGreaterThanOrEqual(1);
      expect(await count(browser, '[data-testid="top-card"]')).toBeGreaterThanOrEqual(1);

      // Delete is a real server operation and removes the tile from the cabinet.
      await browser.clickSelector('[data-testid="nav-decks"]');
      await browser.waitForSelector('[data-testid="decks-screen"]', 10_000);
      await browser.clickSelector(
        `[data-testid="deck-tile"][data-deck-id="${customDeckId}"] [data-testid="edit-deck"]`,
      );
      await browser.waitForSelector('[data-testid="deck-editor"]', 10_000);
      await browser.clickSelector('[data-testid="delete-deck"]');
      await browser.clickSelector('[data-testid="confirm-delete"]');
      await browser.waitForSelector('[data-testid="decks-screen"]', 10_000);
      expect(
        await count(browser, `[data-testid="deck-tile"][data-deck-id="${customDeckId}"]`),
      ).toBe(0);

      expect(browser.getPageErrors()).toEqual([]);
      expect(browser.getConsoleErrors()).toEqual([]);
    },
    240_000,
  );
});
