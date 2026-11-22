import { afterEach, describe, expect, it } from "vitest";
import type {
  LegalAction,
  MatchObservation,
  TargetSpec,
} from "@opendeck/shared";
import {
  launchBrowser,
  type CdpBrowser,
  type CdpPage,
} from "../helpers/cdp-browser.js";
import { getEnvFlags, WEB_DIST_DIR } from "../helpers/env.js";
import { HttpClient } from "../helpers/http-client.js";
import { ensureTestServer, type ServerHandle } from "../helpers/server-harness.js";

const P1 = {
  username: "web_duelist_one",
  displayName: "Duelist One",
  password: "web-duelist-password-1",
};
const P2 = {
  username: "web_duelist_two",
  displayName: "Duelist Two",
  password: "web-duelist-password-2",
};
const PENDING = {
  username: "web_pending_guest",
  displayName: "Pending Guest",
  password: "web-pending-password-1",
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

async function exists(page: CdpPage, selector: string): Promise<boolean> {
  return page.evaluate<boolean>(
    `Boolean(document.querySelector(${JSON.stringify(selector)}))`,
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

async function loginThroughUi(
  page: CdpPage,
  user: { username: string; password: string },
): Promise<void> {
  await page.clickByText("Sign in", { exact: true });
  await page.fillSelector("#auth-username", user.username);
  await page.fillSelector("#auth-password", user.password);
  await page.clickSelector('[data-testid="auth-submit"]');
  await page.waitForSelector('[data-testid="lobby"]', 20_000);
}

async function selectDeck(page: CdpPage, deckId: string): Promise<void> {
  await page.clickSelector(
    `[data-testid="deck-choice"][data-deck-id="${deckId}"]`,
  );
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

function signature(obs: MatchObservation): string {
  return JSON.stringify(obs);
}

async function waitForObservationChange(
  client: HttpClient,
  matchId: string,
  before: string,
): Promise<MatchObservation> {
  for (let attempt = 0; attempt < 80; attempt++) {
    await sleep(100);
    const next = await getObservation(client, matchId);
    if (signature(next) !== before || next.phase === "finished") {
      return next;
    }
  }
  throw new Error("Timed out waiting for the match observation to change");
}

function targetKey(target: TargetSpec): string {
  return target.kind === "unit"
    ? `unit:${target.instanceId}`
    : `row:${target.side}:${target.row}`;
}

async function submitLegalActionThroughUi(
  page: CdpPage,
  action: LegalAction,
): Promise<void> {
  switch (action.type) {
    case "play_card": {
      await page.clickSelector(
        `[data-testid="hand-card"][data-instance-id="${action.cardInstanceId}"]`,
      );
      if (action.validRows.length > 1) {
        await page.clickSelector(
          `[data-testid="row"][data-row="${action.validRows[0]}"][data-legal-row="true"]`,
        );
      }
      if (action.requiresTarget && action.validTargets?.length) {
        await page.clickSelector(
          `[data-testid="target"][data-target-key="${targetKey(action.validTargets[0]!)}"]`,
        );
      }
      return;
    }
    case "use_order":
      await page.clickSelector(
        `[data-testid="order-action"][data-instance-id="${action.sourceInstanceId}"]`,
      );
      if (action.requiresTarget && action.validTargets?.length) {
        await page.clickSelector(
          `[data-testid="target"][data-target-key="${targetKey(action.validTargets[0]!)}"]`,
        );
      }
      return;
    case "use_leader":
      await page.clickSelector('[data-testid="leader-action"]');
      if (action.requiresTarget && action.validTargets?.length) {
        await page.clickSelector(
          `[data-testid="target"][data-target-key="${targetKey(action.validTargets[0]!)}"]`,
        );
      }
      return;
    case "pass":
      await page.clickSelector('[data-testid="pass"]');
      return;
    case "end_turn":
      await page.clickSelector('[data-testid="end-turn"]');
      return;
    case "mulligan":
      await page.clickSelector(
        `[data-testid="hand-card"][data-instance-id="${action.cardInstanceId}"]`,
      );
      return;
    case "finish_mulligan":
      await page.clickSelector('[data-testid="finish-mulligan"]');
      return;
  }
}

describe("Tier 4 — Playable browser PvP milestone", () => {
  it(
    "registers, lobbies, reloads mid-match, and finishes a real two-player match through the UI",
    async () => {
      server = await ensureTestServer({
        env: { WEB_DIST_DIR },
      });
      const webUrl = getEnvFlags().webUrl ?? server.baseUrl;
      const admin = await server.loginAdmin();
      browser = await launchBrowser({ viewport: { width: 1440, height: 900 } });
      const p1Page = browser;
      const p2Page = await browser.newIncognitoPage();

      // 1. Access-request registration remains pending and gives no session.
      await p1Page.goto(webUrl, { waitUntilSelector: "#auth-username" });
      await p1Page.clickByText("Request access", { exact: true });
      await p1Page.fillSelector("#register-display-name", PENDING.displayName);
      await p1Page.fillSelector("#register-username", PENDING.username);
      await p1Page.fillSelector("#register-password", PENDING.password);
      await p1Page.clickSelector('[data-testid="auth-submit"]');
      await p1Page.waitForText("Awaiting approval", 20_000);
      expect(await exists(p1Page, '[data-testid="lobby"]')).toBe(false);

      // 2. Invite-backed registration signs both players in.
      const invite1 = await createInvite(admin);
      const invite2 = await createInvite(admin);
      await p1Page.clickByText("Back to sign in", { exact: true });
      await registerThroughUi(p1Page, P1, invite1);
      await p2Page.goto(webUrl, { waitUntilSelector: "#auth-username" });
      await registerThroughUi(p2Page, P2, invite2);

      const p1 = await server.loginAs(P1.username, P1.password);
      const p2 = await server.loginAs(P2.username, P2.password);

      // 3. Sign out and back in through the UI to verify the login path.
      await p1Page.clickSelector('button[aria-label="Sign out"]');
      await p1Page.waitForSelector("#auth-username", 20_000);
      await loginThroughUi(p1Page, P1);

      const packsRes = await p1.get<{
        presetDecks: Array<{ id: string; name: string }>;
      }>("/api/v1/packs");
      expect(packsRes.status, packsRes.text).toBe(200);
      const deckId = packsRes.json!.presetDecks[0]!.id;

      // 3. Create, join, pick a preset deck, and ready up through the lobby.
      await selectDeck(p1Page, deckId);
      await p1Page.clickSelector('[data-testid="create-room"]');
      await p1Page.waitForSelector('[data-testid="room-code"]', 20_000);
      const roomCode = (
        await p1Page.getTextContent('[data-testid="room-code"]')
      )
        .trim()
        .toUpperCase();
      expect(roomCode.length).toBeGreaterThan(3);

      await selectDeck(p2Page, deckId);
      await p2Page.fillSelector("#join-code", roomCode);
      await p2Page.clickSelector('[data-testid="join-room"]');
      await p2Page.waitForSelector('[data-testid="room-seat-p2"]', 20_000);
      await p2Page.waitForText(P2.displayName, 20_000);

      await p1Page.clickSelector('[data-testid="ready"]');
      await p2Page.clickSelector('[data-testid="ready"]');
      await p1Page.waitForSelector('[data-testid="match-board"]', 30_000);
      await p2Page.waitForSelector('[data-testid="match-board"]', 30_000);

      const roomsRes = await p1.get<{
        rooms: Array<{ code: string; matchId: string | null }>;
      }>("/api/v1/rooms");
      expect(roomsRes.status, roomsRes.text).toBe(200);
      const room = roomsRes.json!.rooms.find((r) => r.code === roomCode);
      expect(room?.matchId).toBeTruthy();
      const matchId = room!.matchId!;

      // 4. Complete the round-one mulligan through the board UI.
      if (await exists(p1Page, '[data-testid="finish-mulligan"]')) {
        await p1Page.clickSelector('[data-testid="finish-mulligan"]');
      }
      await p1Page.waitForSelector('[data-testid="turn-banner"]', 20_000);
      await p2Page.waitForSelector('[data-testid="turn-banner"]', 20_000);

      // 5. Play the real match through DOM actions until the server reports a finish.
      let observation = await getObservation(p1, matchId);
      const clients: Record<"p1" | "p2", HttpClient> = { p1, p2 };
      const pages: Record<"p1" | "p2", CdpPage> = { p1: p1Page, p2: p2Page };
      let mulliganRounds = 0;
      let reloadedMidMatch = false;

      for (let step = 0; step < 240 && observation.phase !== "finished"; step++) {
        if (observation.phase === "mulligan") {
          mulliganRounds += 1;
          for (const side of ["p1", "p2"] as const) {
            const sideObs = await getObservation(clients[side], matchId);
            if (
              sideObs.phase === "mulligan" &&
              !sideObs[side].mulliganFinished
            ) {
              const finish = sideObs.legalActions.find(
                (a) => a.type === "finish_mulligan",
              );
              if (finish) {
                await submitLegalActionThroughUi(pages[side], finish);
              }
            }
          }
          observation = await waitForObservationChange(p1, matchId, signature(observation));
          continue;
        }

        // Reload one player after the board has real cards: remembered room rejoin + state recovery.
        if (!reloadedMidMatch && step >= 5) {
          await p1Page.goto(webUrl, {
            waitUntilSelector: '[data-testid="match-board"]',
          });
          expect(await exists(p1Page, '[data-testid="hand-card"]')).toBe(true);
          expect(await exists(p1Page, '[data-testid="row"]')).toBe(true);
          reloadedMidMatch = true;
          observation = await getObservation(p1, matchId);
          continue;
        }

        const activeSide = observation.activeSide;
        expect(activeSide === "p1" || activeSide === "p2", "active side expected").toBe(
          true,
        );
        const side = activeSide as "p1" | "p2";
        const sideObs = await getObservation(clients[side], matchId);
        if (sideObs.phase === "finished") {
          observation = sideObs;
          break;
        }
        const legal = sideObs.legalActions;
        expect(legal.length, `no legal actions for ${side} in ${sideObs.phase}`).toBeGreaterThan(
          0,
        );
        const action =
          legal.find((a) => a.type === "play_card") ??
          legal.find((a) => a.type === "use_order") ??
          legal.find((a) => a.type === "use_leader") ??
          legal.find((a) => a.type === "pass") ??
          legal.find((a) => a.type === "end_turn")!;

        const before = signature(sideObs);
        await submitLegalActionThroughUi(pages[side], action);
        observation = await waitForObservationChange(
          clients[side],
          matchId,
          before,
        );
      }

      expect(observation.phase).toBe("finished");
      expect(mulliganRounds).toBeGreaterThanOrEqual(1);
      expect(reloadedMidMatch).toBe(true);
      await p1Page.waitForSelector('[data-testid="match-result"]', 30_000);
      await p2Page.waitForSelector('[data-testid="match-result"]', 30_000);
      expect(await p1Page.getTextContent('[data-testid="round-history"]')).toMatch(/\d/);

      // 7. A finished match keeps its final observation across a reload.
      await p1Page.goto(webUrl, { waitUntilSelector: '[data-testid="match-result"]' });
      expect(await exists(p1Page, '[data-testid="match-result"]')).toBe(true);

      // 8. Rematch returns both players to a waiting room and clears the match view.
      await p1Page.clickSelector('[data-testid="rematch"]');
      await p1Page.waitForSelector('[data-testid="room-seat-p1"]', 20_000);
      await p2Page.waitForSelector('[data-testid="room-seat-p1"]', 20_000);
      expect(await exists(p1Page, '[data-testid="match-result"]')).toBe(false);
      expect(await exists(p2Page, '[data-testid="match-result"]')).toBe(false);

      expect(p1Page.getPageErrors()).toEqual([]);
      expect(p2Page.getPageErrors()).toEqual([]);
      expect(p1Page.getConsoleErrors()).toEqual([]);
      expect(p2Page.getConsoleErrors()).toEqual([]);
    },
    240_000,
  );
});
