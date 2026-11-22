import { afterEach, describe, expect, it } from "vitest";
import type {
  LegalAction,
  MatchObservation,
  RoomState,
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

interface TestUser {
  username: string;
  displayName: string;
  password: string;
}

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

async function registerThroughApi(
  admin: HttpClient,
  user: TestUser,
): Promise<void> {
  const inviteCode = await createInvite(admin);
  const res = await server!.createClient().post("/api/v1/auth/register", {
    username: user.username,
    displayName: user.displayName,
    password: user.password,
    inviteCode,
  });
  expect(res.status, res.text).toBe(201);
}

async function loginThroughUi(
  page: CdpPage,
  webUrl: string,
  user: TestUser,
): Promise<void> {
  await page.goto(webUrl, { waitUntilSelector: "#auth-username" });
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
  timeoutMs = 9000,
): Promise<MatchObservation> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await sleep(80);
    const next = await getObservation(client, matchId);
    if (signature(next) !== before || next.phase === "finished") return next;
  }
  throw new Error("Timed out waiting for the match observation to change");
}

async function waitForRoomState(
  client: HttpClient,
  roomCode: string,
  predicate: (room: RoomState) => boolean,
  timeoutMs = 8000,
): Promise<RoomState> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const response = await client.get<{ rooms: RoomState[] }>("/api/v1/rooms");
    expect(response.status, response.text).toBe(200);
    const room = response.json!.rooms.find((entry) => entry.code === roomCode);
    if (room && predicate(room)) return room;
    await sleep(100);
  }
  throw new Error(`Timed out waiting for room ${roomCode}`);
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

async function finishMulliganBoth(
  clients: Record<"p1" | "p2", HttpClient>,
  pages: Record<"p1" | "p2", CdpPage>,
  matchId: string,
): Promise<void> {
  for (const side of ["p1", "p2"] as const) {
    const obs = await getObservation(clients[side], matchId);
    if (obs.phase === "mulligan" && !obs[side].mulliganFinished) {
      const finish = obs.legalActions.find((a) => a.type === "finish_mulligan");
      if (finish) await submitLegalActionThroughUi(pages[side], finish);
    }
  }
}

async function waitForMulliganOverlayGone(page: CdpPage): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (!(await exists(page, '[data-testid="finish-mulligan"]'))) return;
    await sleep(75);
  }
  throw new Error("Timed out waiting for the mulligan overlay to close");
}

async function openMatch(
  prefix: string,
  chromeArgs?: string[],
  reducedMotion = false,
): Promise<{
  p1Page: CdpPage;
  p2Page: CdpPage;
  p1: HttpClient;
  p2: HttpClient;
  matchId: string;
  roomCode: string;
}> {
  server = await ensureTestServer({ env: { WEB_DIST_DIR } });
  const webUrl = getEnvFlags().webUrl ?? server.baseUrl;
  const admin = await server.loginAdmin();
  const p1User: TestUser = {
    username: `${prefix}_one`,
    displayName: "Effects One",
    password: "effects-password-one",
  };
  const p2User: TestUser = {
    username: `${prefix}_two`,
    displayName: "Effects Two",
    password: "effects-password-two",
  };
  await registerThroughApi(admin, p1User);
  await registerThroughApi(admin, p2User);

  browser = await launchBrowser({
    viewport: { width: 1440, height: 900 },
    chromeArgs,
  });
  const p1Page = browser;
  const p2Page = await browser.newIncognitoPage();
  if (reducedMotion) {
    const features = [{ name: "prefers-reduced-motion", value: "reduce" }];
    await p1Page.setEmulatedMedia(features);
    await p2Page.setEmulatedMedia(features);
  }
  await loginThroughUi(p1Page, webUrl, p1User);
  await loginThroughUi(p2Page, webUrl, p2User);

  const p1 = await server.loginAs(p1User.username, p1User.password);
  const p2 = await server.loginAs(p2User.username, p2User.password);
  const packs = await p1.get<{ presetDecks: Array<{ id: string }> }>(
    "/api/v1/packs",
  );
  expect(packs.status, packs.text).toBe(200);
  const decks = packs.json!.presetDecks;
  expect(decks.length).toBeGreaterThanOrEqual(2);

  await selectDeck(p1Page, decks[0]!.id);
  await p1Page.clickSelector('[data-testid="create-room"]');
  await p1Page.waitForSelector('[data-testid="room-code"]', 20_000);
  const roomCode = (
    await p1Page.getTextContent('[data-testid="room-code"]')
  )
    .trim()
    .toUpperCase();

  await selectDeck(p2Page, decks[1]!.id);
  await p2Page.fillSelector("#join-code", roomCode);
  await p2Page.clickSelector('[data-testid="join-room"]');
  await p2Page.waitForSelector('[data-testid="room-seat-p2"]', 20_000);
  await p2Page.waitForText(p2User.displayName, 20_000);

  await p1Page.clickSelector('[data-testid="ready"]');
  await p2Page.clickSelector('[data-testid="ready"]');
  const room = await waitForRoomState(p1, roomCode, (entry) =>
    Boolean(entry.matchId),
  );
  const matchId = room.matchId!;
  await p1Page.waitForSelector('[data-testid="match-board"]', 30_000);
  await p2Page.waitForSelector('[data-testid="match-board"]', 30_000);

  return { p1Page, p2Page, p1, p2, matchId, roomCode };
}

async function openSettings(page: CdpPage): Promise<void> {
  if (!(await exists(page, '[data-testid="table-settings-panel"]'))) {
    await page.clickSelector('[data-testid="table-settings"]');
  }
  await page.waitForSelector('[data-testid="table-settings-panel"]', 5_000);
}

async function closeSettings(page: CdpPage): Promise<void> {
  if (await exists(page, '[data-testid="table-settings-panel"]')) {
    await page.clickSelector('[data-testid="table-settings"]');
  }
}

async function setEffects(page: CdpPage, level: "full" | "low"): Promise<void> {
  await openSettings(page);
  const checked = await page.evaluate<boolean>(
    `document.querySelector('[data-testid="setting-effects"]').getAttribute('aria-checked') === 'true'`,
  );
  const wanted = level === "full";
  if (checked !== wanted) {
    await page.clickSelector('[data-testid="setting-effects"]');
  }
  await closeSettings(page);
}

describe("Tier 4 — Production match-board presentation", () => {
  it(
    "persists low-effects/mute, renders four static rarity frames, drags and taps legally, and survives narrow landscape",
    async () => {
      const { p1Page, p2Page, p1, p2, matchId } = await openMatch("effects_main");
      const clients = { p1, p2 } as const;
      const pages = { p1: p1Page, p2: p2Page } as const;

      // Presentation is available before the first card is played.
      await openSettings(p1Page);
      const samples = await p1Page.evaluate<
        Array<{ rarity: string; frame: string; label: string; border: string }>
      >(`Array.from(document.querySelectorAll('[data-testid="rarity-sample"]')).map((el) => ({
        rarity: el.getAttribute('data-rarity'),
        frame: el.getAttribute('data-rarity-frame'),
        label: el.querySelector('.rarity-sample-label').textContent.trim(),
        border: getComputedStyle(el.querySelector('.rarity-frame')).borderColor,
      }))`);
      expect(samples.map((sample) => sample.rarity)).toEqual([
        "common",
        "rare",
        "epic",
        "legendary",
      ]);
      expect(new Set(samples.map((sample) => sample.frame)).size).toBe(4);
      expect(samples.map((sample) => sample.label)).toEqual([
        "Common",
        "Rare",
        "Epic",
        "Legendary",
      ]);
      expect(new Set(samples.map((sample) => sample.border)).size).toBe(4);
      const sampleLabelPx = await p1Page.evaluate<number>(
        `parseFloat(getComputedStyle(document.querySelector('.rarity-sample-label')).fontSize)`,
      );
      expect(sampleLabelPx).toBeGreaterThanOrEqual(9);

      // Explicit low effects: persisted, particles off, no WebGL canvas.
      await p1Page.clickSelector('[data-testid="setting-effects"]');
      await closeSettings(p1Page);
      const lowState = await p1Page.evaluate<{
        effects: string | undefined;
        particles: string | undefined;
        motion: string | undefined;
        mode: string | null;
        canvases: number;
      }>(`({
        effects: document.documentElement.dataset.effects,
        particles: document.documentElement.dataset.particles,
        motion: document.documentElement.dataset.motion,
        mode: document.querySelector('[data-testid="table-fx"]')?.getAttribute('data-mode'),
        canvases: document.querySelectorAll('.table-fx-canvas').length,
      })`);
      expect(lowState).toMatchObject({
        effects: "low",
        particles: "off",
        motion: "low",
        mode: "low",
        canvases: 0,
      });

      // The settings popover behaves as a non-modal dialog: focus moves to
      // its first switch and Escape closes it back to the trigger.
      await openSettings(p1Page);
      await sleep(80);
      expect(
        await p1Page.evaluate<boolean>(
          `document.querySelector('[data-testid="table-settings-panel"]').contains(document.activeElement) &&
           document.activeElement?.getAttribute('role') === 'switch'`,
        ),
      ).toBe(true);
      await p1Page.evaluate(
        `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`,
      );
      await sleep(80);
      expect(await exists(p1Page, '[data-testid="table-settings-panel"]')).toBe(false);
      expect(
        await p1Page.evaluate<boolean>(
          `document.activeElement?.getAttribute('data-testid') === 'table-settings'`,
        ),
      ).toBe(true);

      // A reload must keep the explicit mute and effects choices.
      await openSettings(p1Page);
      await p1Page.clickSelector('[data-testid="setting-sound"]');
      await closeSettings(p1Page);
      expect(
        await p1Page.evaluate<string | undefined>(
          "document.documentElement.dataset.soundMuted",
        ),
      ).toBe("true");

      await finishMulliganBoth(clients, pages, matchId);
      await waitForMulliganOverlayGone(p1Page);
      await waitForMulliganOverlayGone(p2Page);
      await p1Page.waitForSelector('[data-testid="turn-banner"]', 20_000);

      // Sound mute must not hide opponent emote art, and emote mute is a
      // separate switch. Both remain persisted preferences.
      await p2Page.clickSelector(".emote-toggle");
      await p2Page.waitForSelector('[data-testid="emote-button"]', 5_000);
      await p2Page.clickSelector('[data-testid="emote-button"]');
      await p1Page.waitForSelector('[data-testid="emote-bubble"]', 8_000);
      expect(
        await p1Page.evaluate<{ sound: string | undefined; emotes: string | undefined }>(
          `({ sound: document.documentElement.dataset.soundMuted, emotes: document.documentElement.dataset.emotesMuted })`,
        ),
      ).toEqual({ sound: "true", emotes: "false" });
      expect(await exists(p1Page, ".emote-flash")).toBe(false);

      const bubblesBeforeMute = await p1Page.evaluate<number>(
        `document.querySelectorAll('[data-testid="emote-bubble"]').length`,
      );
      await p1Page.clickSelector(".emote-toggle");
      await p1Page.waitForSelector('[data-testid="emote-button"]', 5_000);
      await p1Page.clickSelector('[aria-label="Mute emotes"]');
      expect(
        await p1Page.evaluate<string | undefined>(
          "document.documentElement.dataset.emotesMuted",
        ),
      ).toBe("true");
      if (!(await exists(p2Page, '[data-testid="emote-button"]'))) {
        await p2Page.clickSelector(".emote-toggle");
        await p2Page.waitForSelector('[data-testid="emote-button"]', 5_000);
      }
      await p2Page.clickSelector('[data-testid="emote-button"]');
      await sleep(700);
      expect(
        await p1Page.evaluate<number>(
          `document.querySelectorAll('[data-testid="emote-bubble"]').length`,
        ),
      ).toBe(bubblesBeforeMute);

      await p1Page.clickSelector('[aria-label="Show emotes"]');
      expect(
        await p1Page.evaluate<string | undefined>(
          "document.documentElement.dataset.emotesMuted",
        ),
      ).toBe("false");
      await p2Page.clickSelector('[data-testid="emote-button"]');
      await sleep(700);
      expect(
        await p1Page.evaluate<number>(
          `document.querySelectorAll('[data-testid="emote-bubble"]').length`,
        ),
      ).toBeGreaterThan(bubblesBeforeMute);
      await p1Page.clickSelector('[aria-label="Close emotes"]');
      expect(
        await p1Page.evaluate<string | undefined>(
          "document.documentElement.dataset.soundMuted",
        ),
      ).toBe("true");
      expect(
        await p1Page.evaluate<string | undefined>(
          "document.documentElement.dataset.emotesMuted",
        ),
      ).toBe("false");

      // Narrow landscape must keep the table and settings reachable.
      await p1Page.setViewport(740, 420);
      await sleep(350);
      const narrow = await p1Page.evaluate<{
        overflow: number;
        hand: number;
        rows: number;
        board: boolean;
        banner: boolean;
      }>(`({
        overflow: document.documentElement.scrollWidth - window.innerWidth,
        hand: document.querySelectorAll('[data-testid="hand-card"]').length,
        rows: document.querySelectorAll('[data-testid="row"]').length,
        board: Boolean(document.querySelector('[data-testid="match-board"]')),
        banner: Boolean(document.querySelector('[data-testid="turn-banner"]')),
      })`);
      expect(narrow.overflow).toBeLessThanOrEqual(1);
      expect(narrow.hand).toBeGreaterThan(0);
      expect(narrow.rows).toBe(4);
      expect(narrow.board).toBe(true);
      expect(narrow.banner).toBe(true);
      await openSettings(p1Page);
      const panelInside = await p1Page.evaluate<boolean>(`(() => {
        const panel = document.querySelector('[data-testid="table-settings-panel"]');
        const rect = panel.getBoundingClientRect();
        return rect.left >= -1 && rect.right <= window.innerWidth + 1 &&
          rect.top >= -1 && rect.bottom <= window.innerHeight + 1;
      })()`);
      expect(panelInside).toBe(true);
      await closeSettings(p1Page);
      await p1Page.setViewport(1440, 900);
      await sleep(250);

      // Restore full effects and prove WebGL either starts or degrades.
      await setEffects(p1Page, "full");
      const fullState = await p1Page.evaluate<{
        mode: string | null;
        webgl: string | null;
        canvases: number;
        contexts: string | null;
      }>(`({
        mode: document.querySelector('[data-testid="table-fx"]')?.getAttribute('data-mode'),
        webgl: document.querySelector('[data-testid="table-fx"]')?.getAttribute('data-webgl'),
        canvases: document.querySelectorAll('.table-fx-canvas').length,
        contexts: document.querySelector('[data-testid="table-fx"]')?.getAttribute('data-webgl-contexts'),
      })`);
      expect(fullState.mode).toBe("full");
      expect(["ready", "unavailable"]).toContain(fullState.webgl);
      if (fullState.webgl === "ready") {
        expect(fullState.canvases).toBe(1);
        expect(fullState.contexts).toBe("1");
      } else {
        expect(fullState.canvases).toBe(0);
      }

      // Repeated mount/unmount must reuse one context, not leak one per toggle.
      for (let cycle = 0; cycle < 4; cycle++) {
        await setEffects(p1Page, "low");
        expect(
          await p1Page.evaluate<number>(
            `document.querySelectorAll('.table-fx-canvas').length`,
          ),
        ).toBe(0);
        await setEffects(p1Page, "full");
      }
      if (fullState.webgl === "ready") {
        const lifecycle = await p1Page.evaluate<{
          canvases: number;
          contexts: string | null;
        }>(`({
          canvases: document.querySelectorAll('.table-fx-canvas').length,
          contexts: document.querySelector('[data-testid="table-fx"]')?.getAttribute('data-webgl-contexts'),
        })`);
        expect(lifecycle).toEqual({ canvases: 1, contexts: "1" });
      }

      // A live OS reduced-motion change tears the layer down without reload,
      // then restores it on the same context when the OS preference is undone.
      await p1Page.setEmulatedMedia([
        { name: "prefers-reduced-motion", value: "reduce" },
      ]);
      await sleep(250);
      const liveReduced = await p1Page.evaluate<{
        motion: string | undefined;
        webgl: string | null;
        canvases: number;
        effects: string | undefined;
      }>(`({
        motion: document.documentElement.dataset.motion,
        webgl: document.querySelector('[data-testid="table-fx"]')?.getAttribute('data-webgl'),
        canvases: document.querySelectorAll('.table-fx-canvas').length,
        effects: document.documentElement.dataset.effects,
      })`);
      expect(liveReduced).toMatchObject({
        motion: "reduced",
        effects: "full",
        canvases: 0,
        webgl: "disabled",
      });
      await p1Page.setEmulatedMedia([
        { name: "prefers-reduced-motion", value: "no-preference" },
      ]);
      await sleep(300);
      expect(
        await p1Page.evaluate<{ motion: string | undefined; canvases: number }>(
          `({ motion: document.documentElement.dataset.motion, canvases: document.querySelectorAll('.table-fx-canvas').length })`,
        ),
      ).toEqual({ motion: "full", canvases: 1 });

      // Reload mid-match: presentation choices and the real board recover.
      await p1Page.goto(getEnvFlags().webUrl ?? server!.baseUrl, {
        waitUntilSelector: '[data-testid="match-board"]',
        timeoutMs: 20_000,
      });
      expect(
        await p1Page.evaluate<string | undefined>(
          "document.documentElement.dataset.effects",
        ),
      ).toBe("full");
      expect(
        await p1Page.evaluate<string | undefined>(
          "document.documentElement.dataset.soundMuted",
        ),
      ).toBe("true");
      await openSettings(p1Page);
      expect(
        await p1Page.evaluate<string>(
          `document.querySelector('[data-testid="setting-effects"]').getAttribute('aria-checked')`,
        ),
      ).toBe("true");
      expect(
        await p1Page.evaluate<string>(
          `document.querySelector('[data-testid="setting-sound"]').getAttribute('aria-checked')`,
        ),
      ).toBe("false");
      await p1Page.clickSelector('[data-testid="setting-sound"]');
      await closeSettings(p1Page);

      // Drive real turns until both drag-drop and tap targeting have landed.
      let dragDone = false;
      let tapDone = false;
      let targetedDragDone = false;
      let flightSeen = false;
      let cueSeen = false;
      let logEntries = 0;
      let observation = await getObservation(p1, matchId);

      for (let step = 0; step < 32 && (!dragDone || !tapDone); step++) {
        if (observation.phase === "finished") break;
        if (observation.phase === "mulligan") {
          await finishMulliganBoth(clients, pages, matchId);
          await waitForMulliganOverlayGone(p1Page);
          observation = await getObservation(p1, matchId);
          continue;
        }
        const active = observation.activeSide;
        expect(active === "p1" || active === "p2").toBe(true);
        const side = active as "p1" | "p2";
        const sideObs = await getObservation(clients[side], matchId);
        const legal = sideObs.legalActions;
        const play = legal.find(
          (action): action is Extract<LegalAction, { type: "play_card" }> =>
            action.type === "play_card" && action.validRows.length > 0,
        );
        // Prefer a targeted unit for the drag regression so the test proves
        // one target click completes the play, not a second fallback click.
        const targetedPlay = legal.find(
          (action): action is Extract<LegalAction, { type: "play_card" }> =>
            action.type === "play_card" &&
            action.validRows.length > 0 &&
            action.requiresTarget &&
            Boolean(action.validTargets?.length),
        );

        if (side === "p1" && targetedPlay && !dragDone) {
          const row = targetedPlay.validRows[0]!;
          const before = signature(sideObs);

          // A drag can be cancelled with Escape before any drop. The ghost and
          // legal-row state must disappear without sending an action.
          await p1Page.evaluate(
            `(() => {
              const card = document.querySelector('[data-testid="hand-card"][data-instance-id="${targetedPlay.cardInstanceId}"]');
              const rect = card.getBoundingClientRect();
              card.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: 7, pointerType: 'mouse', button: 0, buttons: 1, clientX: rect.left + 12, clientY: rect.top + 12 }));
              window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, cancelable: true, pointerId: 7, pointerType: 'mouse', button: 0, buttons: 1, clientX: rect.left + 48, clientY: rect.top - 90 }));
            })()`,
          );
          await sleep(80);
          expect(await exists(p1Page, '[data-testid="drag-ghost"]')).toBe(true);
          expect(
            await p1Page.evaluate<number>(
              `document.querySelectorAll('[data-legal-row="true"]').length`,
            ),
          ).toBeGreaterThan(0);
          await p1Page.evaluate(
            `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`,
          );
          await sleep(80);
          expect(await exists(p1Page, '[data-testid="drag-ghost"]')).toBe(false);
          expect(
            await p1Page.evaluate<number>(
              `document.querySelectorAll('[data-legal-row="true"]').length`,
            ),
          ).toBe(0);
          expect(signature(await getObservation(p1, matchId))).toBe(before);

          await p1Page.dragSelector(
            `[data-testid="hand-card"][data-instance-id="${targetedPlay.cardInstanceId}"]`,
            `[data-testid="row"][data-row="${row}"][data-legal-row="true"]`,
          );
          await sleep(120);
          await p1Page.clickSelector(
            `[data-testid="target"][data-target-key="${targetKey(targetedPlay.validTargets![0]!)}"]`,
          );
          const flight = await p1Page
            .waitForSelector('[data-testid="card-flight"]', 2_500)
            .then(() => true)
            .catch(() => false);
          flightSeen = flightSeen || flight;
          const after = await waitForObservationChange(p1, matchId, before);
          const boardIds = new Set(
            (["melee", "ranged"] as const).flatMap((rowName) => [
              ...after.p1.rows[rowName].map((card) => card.instanceId),
              ...after.p2.rows[rowName].map((card) => card.instanceId),
            ]),
          );
          expect(boardIds.has(targetedPlay.cardInstanceId)).toBe(true);
          expect(
            (after.p1.hand ?? []).some(
              (card) => card.instanceId === targetedPlay.cardInstanceId,
            ),
          ).toBe(false);
          observation = after;
          dragDone = true;
          targetedDragDone = true;
          continue;
        }

        if (side === "p1" && play && !tapDone) {
          const before = signature(sideObs);
          await submitLegalActionThroughUi(p1Page, play);
          observation = await waitForObservationChange(p1, matchId, before);
          tapDone = true;
          continue;
        }

        // Advance the table with any other legal action, using the real UI.
        const action =
          legal.find((entry) => entry.type === "play_card") ??
          legal.find((entry) => entry.type === "use_order") ??
          legal.find((entry) => entry.type === "use_leader") ??
          legal.find((entry) => entry.type === "pass") ??
          legal.find((entry) => entry.type === "end_turn");
        if (!action) break;
        const before = signature(sideObs);
        await submitLegalActionThroughUi(pages[side], action);
        observation = await waitForObservationChange(clients[side], matchId, before);
      }

      expect(dragDone, "drag-and-drop play did not complete").toBe(true);
      expect(targetedDragDone, "a targeted drag did not complete with one target click").toBe(true);
      expect(tapDone, "tap-target play did not complete").toBe(true);
      expect(flightSeen, "Framer Motion card flight was not observed").toBe(true);
      expect(
        await p1Page.evaluate<string | undefined>(
          "document.documentElement.dataset.audio",
        ),
      ).toBe("ready");

      // Cue derivation from authoritative events updates the effect layer.
      const cueState = await p1Page.evaluate<{
        last: string | null;
        count: string | null;
      }>(`({
        last: document.querySelector('[data-testid="table-fx"]')?.getAttribute('data-last-cue'),
        count: document.querySelector('[data-testid="table-fx"]')?.getAttribute('data-cue-count'),
      })`);
      cueSeen = Boolean(cueState.last);
      expect(cueSeen, "no effect cue reached the table layer").toBe(true);
      expect(Number(cueState.count ?? 0)).toBeGreaterThan(0);

      logEntries = await p1Page.evaluate<number>(
        `document.querySelectorAll('[data-testid="match-log"] li').length`,
      );
      expect(logEntries).toBeGreaterThan(0);
      expect(
        await p1Page.evaluate<boolean>(
          `Boolean(document.querySelector('[data-testid="match-log"] li[data-seq]'))`,
        ),
      ).toBe(true);

      // Every real hand/board card carries the same static frame + label
      // contract as the rarity key, not only the samples.
      const styledCards = await p1Page.evaluate<{
        total: number;
        framed: number;
        labelled: number;
      }>(`(() => {
        const cards = Array.from(document.querySelectorAll('[data-testid="hand-card"], [data-testid="board-card"]'));
        return {
          total: cards.length,
          framed: cards.filter((el) => el.getAttribute('data-rarity-frame') && el.querySelector('.rarity-frame')).length,
          labelled: cards.filter((el) => (el.querySelector('[data-testid="card-rarity"]')?.textContent ?? '').trim().length > 0).length,
        };
      })()`);
      expect(styledCards.total).toBeGreaterThan(0);
      expect(styledCards.framed).toBe(styledCards.total);
      expect(styledCards.labelled).toBe(styledCards.total);
      const cardLabelPx = await p1Page.evaluate<number>(
        `Math.min(...Array.from(document.querySelectorAll('[data-testid="card-rarity"]')).map((el) => parseFloat(getComputedStyle(el).fontSize)))`,
      );
      expect(cardLabelPx).toBeGreaterThanOrEqual(9.5);

      // Emote burst still renders and stays out of the targeting path.
      await p1Page.clickSelector(".emote-toggle");
      await p1Page.waitForSelector('[data-testid="emote-button"]', 5_000);
      await p1Page.clickSelector('[data-testid="emote-button"]');
      await p1Page.waitForSelector('[data-testid="emote-bubble"]', 8_000);
      await p2Page.waitForSelector('[data-testid="emote-bubble"]', 8_000);
      const targetingIntact = await p1Page.evaluate<boolean>(
        `document.querySelector('[data-testid="table-fx"]').classList.contains('table-effects') &&
         getComputedStyle(document.querySelector('[data-testid="table-fx"]')).pointerEvents === 'none'`,
      );
      expect(targetingIntact).toBe(true);

      // Audio is optional: removing Web Audio must not break the table.
      await p1Page.evaluate(
        `(() => {
          Object.defineProperty(window, 'AudioContext', { value: undefined, configurable: true });
          Object.defineProperty(window, 'webkitAudioContext', { value: undefined, configurable: true });
        })()`,
      );
      await openSettings(p1Page);
      await p1Page.clickSelector('[data-testid="setting-sound"]');
      await closeSettings(p1Page);
      expect(
        await p1Page.evaluate<string | undefined>(
          "document.documentElement.dataset.audio",
        ),
      ).toBe("unavailable");

      expect(p1Page.getPageErrors()).toEqual([]);
      expect(p2Page.getPageErrors()).toEqual([]);
      expect(p1Page.getConsoleErrors()).toEqual([]);
      expect(p2Page.getConsoleErrors()).toEqual([]);
    },
    240_000,
  );

  it(
    "honours reduced motion with a static default before any explicit settings",
    async () => {
      const { p1Page } = await openMatch("effects_motion", undefined, true);

      const state = await p1Page.evaluate<{
        effects: string | undefined;
        particles: string | undefined;
        motion: string | undefined;
        mode: string | null;
        canvases: number;
      }>(`({
        effects: document.documentElement.dataset.effects,
        particles: document.documentElement.dataset.particles,
        motion: document.documentElement.dataset.motion,
        mode: document.querySelector('[data-testid="table-fx"]')?.getAttribute('data-mode'),
        canvases: document.querySelectorAll('.table-fx-canvas').length,
      })`);
      expect(state).toEqual({
        effects: "low",
        particles: "off",
        motion: "reduced",
        mode: "low",
        canvases: 0,
      });

      await openSettings(p1Page);
      expect(
        await p1Page.evaluate<string>(
          `document.querySelector('[data-testid="setting-effects"]').getAttribute('aria-checked')`,
        ),
      ).toBe("false");
      const animations = await p1Page.evaluate<{
        epic: string;
        legendary: string;
      }>(`(() => {
        const epic = document.querySelector('[data-testid="rarity-sample"][data-rarity="epic"] .rarity-frame');
        const legendary = document.querySelector('[data-testid="rarity-sample"][data-rarity="legendary"] .rarity-frame');
        return {
          epic: getComputedStyle(epic, '::after').animationName,
          legendary: getComputedStyle(legendary, '::after').animationName,
        };
      })()`);
      expect(animations).toEqual({ epic: "none", legendary: "none" });
      await closeSettings(p1Page);

      expect(p1Page.getPageErrors()).toEqual([]);
      expect(p1Page.getConsoleErrors()).toEqual([]);
    },
    240_000,
  );

  it(
    "keeps the board fully playable when WebGL is unavailable",
    async () => {
      const { p1Page, p2Page, p1, p2, matchId } = await openMatch(
        "effects_nowebgl",
        ["--disable-webgl", "--disable-webgl2"],
      );
      const clients = { p1, p2 } as const;
      const pages = { p1: p1Page, p2: p2Page } as const;

      const fallback = await p1Page.evaluate<{
        webgl: string | null;
        canvases: number;
        board: boolean;
        settings: boolean;
      }>(`({
        webgl: document.querySelector('[data-testid="table-fx"]')?.getAttribute('data-webgl'),
        canvases: document.querySelectorAll('.table-fx-canvas').length,
        board: Boolean(document.querySelector('[data-testid="match-board"]')),
        settings: Boolean(document.querySelector('[data-testid="table-settings"]')),
      })`);
      expect(fallback).toEqual({
        webgl: "unavailable",
        canvases: 0,
        board: true,
        settings: true,
      });

      // The four static frames are still readable with particles unavailable.
      await openSettings(p1Page);
      await p1Page.clickSelector('[data-testid="setting-effects"]');
      const frames = await p1Page.evaluate<string[]>(
        `Array.from(document.querySelectorAll('[data-testid="rarity-sample"]')).map((el) => el.getAttribute('data-rarity'))`,
      );
      expect(frames).toEqual(["common", "rare", "epic", "legendary"]);
      await closeSettings(p1Page);
      expect(
        await p1Page.evaluate<string | undefined>(
          "document.documentElement.dataset.effects",
        ),
      ).toBe("low");

      await finishMulliganBoth(clients, pages, matchId);
      await waitForMulliganOverlayGone(p1Page);
      const obs = await getObservation(p1, matchId);
      const play = obs.legalActions.find(
        (action): action is Extract<LegalAction, { type: "play_card" }> =>
          action.type === "play_card",
      );
      if (play) {
        const before = signature(obs);
        await submitLegalActionThroughUi(p1Page, play);
        await waitForObservationChange(p1, matchId, before);
      }

      expect(await exists(p1Page, '[data-testid="match-board"]')).toBe(true);
      expect(await exists(p1Page, '[data-testid="table-fx"]')).toBe(true);
      expect(p1Page.getPageErrors()).toEqual([]);
      expect(p2Page.getPageErrors()).toEqual([]);
      expect(p1Page.getConsoleErrors()).toEqual([]);
      expect(p2Page.getConsoleErrors()).toEqual([]);
    },
    240_000,
  );
});
