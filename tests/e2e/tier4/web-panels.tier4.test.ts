import { afterEach, describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import type {
  CardDefinition,
  DeckDefinition,
  LegalAction,
  MatchActionInput,
  MatchObservation,
  RoomState,
  UserStatsResponse,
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

async function values(page: CdpPage, selector: string): Promise<string[]> {
  return page.evaluate<string[]>(
    `[...document.querySelectorAll(${JSON.stringify(selector)})].map((el) => el.textContent.trim())`,
  );
}

async function visible(page: CdpPage, selector: string): Promise<boolean> {
  return page.evaluate<boolean>(`
    (() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return false;
      const style = getComputedStyle(el);
      return style.display !== "none" && style.visibility !== "hidden" &&
        el.getClientRects().length > 0;
    })()
  `);
}

async function activeTestId(page: CdpPage): Promise<string | null> {
  return page.evaluate<string | null>(
    `document.activeElement ? document.activeElement.getAttribute("data-testid") : null`,
  );
}

async function pressEscape(page: CdpPage): Promise<void> {
  await page.evaluate(
    `window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`,
  );
}

async function waitForEditor(
  page: CdpPage,
  dirty: "true" | "false",
  busy: "save" | "delete" | "false" = "false",
): Promise<void> {
  await page.waitForSelector(
    `[data-testid="deck-editor"][data-dirty="${dirty}"][data-busy="${busy}"]`,
    15_000,
  );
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

async function listDecks(client: HttpClient): Promise<DeckDefinition[]> {
  const res = await client.get<{ decks: DeckDefinition[] }>("/api/v1/decks");
  expect(res.status, res.text).toBe(200);
  return res.json!.decks;
}

async function playQuickPvpMatch(
  serverHandle: ServerHandle,
  p1: HttpClient,
  p2: HttpClient,
  roomCode: string,
  playCard: boolean,
): Promise<MatchObservation> {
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
    if (matchFrame.type !== "match:state") {
      throw new Error("No match state frame");
    }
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
      const play = sideObs.legalActions.find(
        (action): action is Extract<LegalAction, { type: "play_card" }> =>
          action.type === "play_card",
      );
      if (
        playCard &&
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
    return observation;
  } finally {
    p1Ws.close();
    p2Ws.close();
  }
}

async function createAndPlayRoom(
  serverHandle: ServerHandle,
  p1: HttpClient,
  p2: HttpClient,
  p1DeckId: string,
  p2DeckId: string,
  playCard: boolean,
): Promise<MatchObservation> {
  const roomRes = await p1.post<{ room: RoomState }>("/api/v1/rooms", {
    mode: "pvp",
    deckId: p1DeckId,
  });
  expect(roomRes.status, roomRes.text).toBe(201);
  const roomCode = roomRes.json!.room.code;
  const joinRes = await p2.post(`/api/v1/rooms/${roomCode}/join`, {
    deckId: p2DeckId,
  });
  expect(joinRes.status, joinRes.text).toBe(200);
  return playQuickPvpMatch(serverHandle, p1, p2, roomCode, playCard);
}

describe("Tier 4 — Player panels and match presentation", () => {
  it(
    "edits a saved deck with an empty description, guards dirty navigation, repairs unknown cards, persists selection and supports keyboard/mobile controls",
    async () => {
      server = await ensureTestServer({ env: { WEB_DIST_DIR } });
      const webUrl = getEnvFlags().webUrl ?? server.baseUrl;
      const admin = await server.loginAdmin();
      browser = await launchBrowser({ viewport: { width: 1440, height: 1000 } });
      const invite = await createInvite(admin);
      await browser.goto(webUrl, { waitUntilSelector: "#auth-username" });
      await registerThroughUi(browser, P1, invite);
      const p1 = await server.loginAs(P1.username, P1.password);
      const packs = await p1.get<{
        cards: CardDefinition[];
        presetDecks: DeckDefinition[];
      }>("/api/v1/packs");
      expect(packs.status, packs.text).toBe(200);
      const cards = packs.json!.cards;
      const preset = packs.json!.presetDecks[0]!;
      const nonLeaders = cards.filter((card) => card.type !== "leader");
      const leaders = cards.filter((card) => card.type === "leader");
      const baseLeader = cards.find((card) => card.id === preset.leaderCardId)!;
      const altLeader =
        leaders.find(
          (card) =>
            card.id !== baseLeader.id &&
            card.type === "leader" &&
            card.provisionBonus >=
              (baseLeader.type === "leader" ? baseLeader.provisionBonus : 0),
        ) ?? baseLeader;
      const uniqueCard = nonLeaders.find(
        (card) =>
          nonLeaders.filter((candidate) => candidate.name === card.name).length ===
          1,
      )!;
      const extraCard = nonLeaders.find(
        (card) =>
          !preset.cardIds.includes(card.id) &&
          (card.rarity === "common" || card.rarity === "rare"),
      )!;
      const replacementCard =
        nonLeaders.find(
          (card) =>
            !preset.cardIds.includes(card.id) &&
            card.id !== extraCard.id &&
            (card.rarity === "common" || card.rarity === "rare"),
        ) ?? extraCard;
      expect(uniqueCard).toBeTruthy();
      expect(extraCard).toBeTruthy();

      await browser.clickSelector('[data-testid="nav-decks"]');
      await browser.waitForSelector('[data-testid="decks-screen"]', 20_000);
      await browser.clickSelector(
        `[data-testid="deck-tile"][data-deck-id="${preset.id}"] [data-testid="clone-deck"]`,
      );
      await browser.waitForSelector('[data-testid="deck-editor"]', 20_000);
      await waitForEditor(browser, "true");
      expect(await text(browser, '[data-testid="deck-card-count"]')).toContain(
        String(preset.cardIds.length),
      );
      expect(await text(browser, '[data-testid="provision-count"]')).toMatch(
        /\d+\s*\/\s*\d+/,
      );
      expect(await text(browser, '[data-testid="skill-count"]')).toContain(
        "6 / 6",
      );

      // A seventh skilled unit is visible immediately and blocks saving.
      const overSkillCard = nonLeaders.find(
        (card) =>
          card.type === "unit" &&
          card.ability !== undefined &&
          !preset.cardIds.includes(card.id),
      )!;
      expect(overSkillCard).toBeTruthy();
      await browser.fillSelector(
        '[data-testid="card-search"]',
        overSkillCard.name,
      );
      await browser.clickSelector(
        `[data-testid="catalog-card"][data-card-id="${overSkillCard.id}"]`,
      );
      expect(await text(browser, '[data-testid="skill-count"]')).toContain(
        "7 / 6",
      );
      expect(
        await browser.evaluate<boolean>(
          'document.querySelector("[data-testid=save-deck]").disabled',
        ),
      ).toBe(true);
      await browser.clickSelector(
        `[data-testid="deck-card-row"][data-card-id="${overSkillCard.id}"] [data-testid="remove-card"]`,
      );
      expect(await text(browser, '[data-testid="skill-count"]')).toContain(
        "6 / 6",
      );
      await browser.fillSelector('[data-testid="card-search"]', "");

      const initialName = `Panel Forge ${Date.now()}`;
      const finalName = `${initialName} Edited`;
      await browser.fillSelector("#deck-name", initialName);
      await browser.fillSelector("#deck-description", "Original note");

      // Search, rarity and tag filters use the live catalog, not hardcoded counts.
      await browser.fillSelector('[data-testid="card-search"]', uniqueCard.name);
      await browser.waitForSelector(
        `[data-testid="catalog-card"][data-card-id="${uniqueCard.id}"]`,
        5_000,
      );
      const query = uniqueCard.name.toLowerCase();
      const expectedSearch = nonLeaders.filter(
        (card) =>
          card.name.toLowerCase().includes(query) ||
          card.tags.some((tag) => tag.toLowerCase().includes(query)),
      ).length;
      expect(await count(browser, '[data-testid="catalog-card"]')).toBe(
        expectedSearch,
      );
      await browser.fillSelector('[data-testid="card-search"]', "");

      await browser.clickSelector(
        `[data-testid="rarity-filter"][data-rarity="${uniqueCard.rarity}"]`,
      );
      const expectedRarity = nonLeaders.filter(
        (card) => card.rarity === uniqueCard.rarity,
      ).length;
      expect(await count(browser, '[data-testid="catalog-card"]')).toBe(
        expectedRarity,
      );
      expect(
        await pageValues(browser, '[data-testid="catalog-card"]', "data-rarity"),
      ).toEqual(Array(expectedRarity).fill(uniqueCard.rarity));
      await browser.clickSelector(
        '[data-testid="rarity-filter"][data-rarity="all"]',
      );

      const tag = nonLeaders
        .flatMap((card) => card.tags)
        .find((entry) => nonLeaders.some((card) => card.tags.includes(entry)))!;
      const expectedTag = nonLeaders.filter((card) =>
        card.tags.includes(tag),
      ).length;
      await browser.clickSelector(
        `[data-testid="tag-filter"][data-tag="${tag}"]`,
      );
      expect(await count(browser, '[data-testid="catalog-card"]')).toBe(
        expectedTag,
      );
      const tagValues = await pageValues(
        browser,
        '[data-testid="catalog-card"]',
        "data-tags",
      );
      expect(tagValues).toHaveLength(expectedTag);
      expect(
        tagValues.every((value) => value?.split("|").includes(tag)),
      ).toBe(true);
      await browser.clickSelector('[data-testid="tag-filter"][data-tag="all"]');

      // Adding and removing a card updates the count immediately.
      await browser.fillSelector('[data-testid="card-search"]', extraCard.name);
      await browser.clickSelector(
        `[data-testid="catalog-card"][data-card-id="${extraCard.id}"]`,
      );
      expect(await text(browser, '[data-testid="deck-card-count"]')).toContain(
        String(preset.cardIds.length + 1),
      );
      await browser.clickSelector(
        `[data-testid="deck-card-row"][data-card-id="${extraCard.id}"] [data-testid="remove-card"]`,
      );
      expect(await text(browser, '[data-testid="deck-card-count"]')).toContain(
        String(preset.cardIds.length),
      );
      await browser.fillSelector('[data-testid="card-search"]', "");

      await browser.clickSelector(
        `[data-testid="leader-option"][data-card-id="${altLeader.id}"]`,
      );
      expect(await text(browser, '[data-testid="deck-leader-name"]')).toContain(
        altLeader.name,
      );
      expect(await text(browser, '[data-testid="card-preview-name"]')).toContain(
        altLeader.name,
      );

      await browser.clickSelector('[data-testid="save-deck"]');
      await waitForEditor(browser, "false");
      const created = (await listDecks(p1)).find(
        (deck) => deck.name === initialName,
      )!;
      expect(created.description).toBe("Original note");
      expect(created.leaderCardId).toBe(altLeader.id);
      const customDeckId = created.id;

      // A clean back leaves immediately; Edit reopens the server state.
      await browser.clickSelector('[data-testid="back-to-decks"]');
      await browser.waitForSelector('[data-testid="decks-screen"]', 10_000);
      await browser.clickSelector(
        `[data-testid="deck-tile"][data-deck-id="${customDeckId}"] [data-testid="edit-deck"]`,
      );
      await browser.waitForSelector('[data-testid="deck-editor"]', 10_000);
      expect(
        await browser.evaluate<string>(
          'document.querySelector("#deck-description").value',
        ),
      ).toBe("Original note");

      // Real PUT path: clear the description, rename, then reload from the server.
      await browser.fillSelector("#deck-description", "");
      await browser.fillSelector("#deck-name", finalName);
      await browser.clickSelector('[data-testid="save-deck"]');
      await waitForEditor(browser, "false");
      const updated = (await listDecks(p1)).find(
        (deck) => deck.id === customDeckId,
      )!;
      expect(updated.name).toBe(finalName);
      expect(updated.description).toBe("");
      expect(updated.leaderCardId).toBe(altLeader.id);

      await browser.goto(webUrl, { waitUntilSelector: '[data-testid="lobby"]' });
      await browser.clickSelector('[data-testid="nav-decks"]');
      await browser.waitForSelector('[data-testid="decks-screen"]', 10_000);
      await browser.clickSelector(
        `[data-testid="deck-tile"][data-deck-id="${customDeckId}"] [data-testid="edit-deck"]`,
      );
      await browser.waitForSelector('[data-testid="deck-editor"]', 10_000);
      expect(
        await browser.evaluate<string>(
          'document.querySelector("#deck-description").value',
        ),
      ).toBe("");
      expect(await text(browser, '[data-testid="deck-leader-name"]')).toContain(
        altLeader.name,
      );

      // Dirty back is guarded; Escape restores focus to the opener.
      await browser.fillSelector("#deck-description", "Unsaved note");
      await waitForEditor(browser, "true");
      await browser.clickSelector('[data-testid="back-to-decks"]');
      await browser.waitForSelector('[data-testid="dirty-dialog"]', 5_000);
      expect(await activeTestId(browser)).toBe("keep-editing");
      await pressEscape(browser);
      await browser.waitForSelector('[data-testid="deck-editor"]', 5_000);
      expect(await count(browser, '[data-testid="dirty-dialog"]')).toBe(0);
      await browser.clickSelector('[data-testid="back-to-decks"]');
      await browser.waitForSelector('[data-testid="dirty-dialog"]', 5_000);
      await browser.clickSelector('[data-testid="discard-changes"]');
      await browser.waitForSelector('[data-testid="decks-screen"]', 10_000);

      // Reopen, then dirty navigation through the main header is also guarded.
      await browser.clickSelector(
        `[data-testid="deck-tile"][data-deck-id="${customDeckId}"] [data-testid="edit-deck"]`,
      );
      await browser.waitForSelector('[data-testid="deck-editor"]', 10_000);
      await browser.fillSelector("#deck-description", "Discard this");
      await browser.clickSelector('[data-testid="nav-profile"]');
      await browser.waitForSelector('[data-testid="dirty-dialog"]', 5_000);
      await browser.clickSelector('[data-testid="keep-editing"]');
      await browser.waitForSelector('[data-testid="deck-editor"]', 5_000);
      await browser.clickSelector('[data-testid="nav-profile"]');
      await browser.waitForSelector('[data-testid="dirty-dialog"]', 5_000);
      await browser.clickSelector('[data-testid="discard-changes"]');
      await browser.waitForSelector('[data-testid="profile-screen"]', 10_000);
      await browser.clickSelector('[data-testid="nav-decks"]');
      await browser.waitForSelector('[data-testid="decks-screen"]', 10_000);

      // In-flight save: mutations and Save are disabled until the PUT resolves.
      await browser.clickSelector(
        `[data-testid="deck-tile"][data-deck-id="${customDeckId}"] [data-testid="edit-deck"]`,
      );
      await browser.waitForSelector('[data-testid="deck-editor"]', 10_000);
      await browser.evaluate(`
        (() => {
          const original = window.fetch.bind(window);
          window.__opendeckOriginalFetch = original;
          window.fetch = (input, init) => {
            const method = String((init && init.method) || (input && input.method) || "GET").toUpperCase();
            if (method === "PUT") {
              return new Promise((resolve, reject) =>
                setTimeout(() => original(input, init).then(resolve, reject), 700),
              );
            }
            return original(input, init);
          };
          return true;
        })()
      `);
      await browser.fillSelector("#deck-description", "Race saved");
      const cardBeforeRace = await text(
        browser,
        '[data-testid="deck-card-count"]',
      );
      await browser.clickSelector('[data-testid="save-deck"]');
      await waitForEditor(browser, "true", "save");
      expect(
        await browser.evaluate<boolean>(
          'document.querySelector("[data-testid=save-deck]").disabled',
        ),
      ).toBe(true);
      expect(
        await browser.evaluate<boolean>(
          'document.querySelector("[data-testid=catalog-card]").disabled',
        ),
      ).toBe(true);
      expect(await text(browser, '[data-testid="deck-card-count"]')).toBe(
        cardBeforeRace,
      );
      await waitForEditor(browser, "false");
      await browser.evaluate(`window.fetch = window.__opendeckOriginalFetch`);
      const raced = (await listDecks(p1)).find(
        (deck) => deck.id === customDeckId,
      )!;
      expect(raced.description).toBe("Race saved");

      // A card removed from a pack becomes a removable warning row, not a dead end.
      expect(server.dbPath).toBeTruthy();
      const db = new DatabaseSync(server.dbPath!);
      try {
        const brokenIds = [...raced.cardIds];
        brokenIds[brokenIds.length - 1] = "starter-chaos:removed-card";
        db.prepare("UPDATE decks SET card_ids_json = ? WHERE id = ?").run(
          JSON.stringify(brokenIds),
          customDeckId,
        );
      } finally {
        db.close();
      }
      await browser.goto(webUrl, { waitUntilSelector: '[data-testid="lobby"]' });
      await browser.clickSelector('[data-testid="nav-decks"]');
      await browser.waitForSelector('[data-testid="decks-screen"]', 10_000);
      await browser.clickSelector(
        `[data-testid="deck-tile"][data-deck-id="${customDeckId}"] [data-testid="edit-deck"]`,
      );
      await browser.waitForSelector('[data-testid="deck-editor"]', 10_000);
      await browser.waitForSelector('[data-testid="unresolvable-row"]', 5_000);
      expect(await text(browser, '[data-testid="deck-card-count"]')).toContain(
        String(preset.cardIds.length - 1),
      );
      expect(
        await browser.evaluate<boolean>(
          'document.querySelector("[data-testid=save-deck]").disabled',
        ),
      ).toBe(true);
      await browser.clickSelector('[data-testid="remove-unresolvable"]');
      expect(await count(browser, '[data-testid="unresolvable-row"]')).toBe(0);
      await browser.fillSelector(
        '[data-testid="card-search"]',
        replacementCard.name,
      );
      await browser.clickSelector(
        `[data-testid="catalog-card"][data-card-id="${replacementCard.id}"]`,
      );
      expect(await text(browser, '[data-testid="deck-card-count"]')).toContain(
        String(preset.cardIds.length),
      );
      await browser.clickSelector('[data-testid="save-deck"]');
      await waitForEditor(browser, "false");
      const repaired = (await listDecks(p1)).find(
        (deck) => deck.id === customDeckId,
      )!;
      expect(repaired.cardIds).not.toContain("starter-chaos:removed-card");
      expect(repaired.cardIds).toHaveLength(preset.cardIds.length);

      // Selected deck is per user and survives a full reload.
      await browser.clickSelector('[data-testid="nav-play"]');
      await browser.waitForSelector('[data-testid="lobby"]', 10_000);
      await browser.clickSelector(
        `[data-testid="deck-choice"][data-deck-id="${preset.id}"]`,
      );
      await browser.goto(webUrl, { waitUntilSelector: '[data-testid="lobby"]' });
      expect(
        await count(
          browser,
          `[data-testid="deck-choice"][data-deck-id="${preset.id}"].is-selected`,
        ),
      ).toBe(1);
      await browser.clickSelector(
        `[data-testid="deck-choice"][data-deck-id="${customDeckId}"]`,
      );
      await browser.goto(webUrl, { waitUntilSelector: '[data-testid="lobby"]' });
      expect(
        await count(
          browser,
          `[data-testid="deck-choice"][data-deck-id="${customDeckId}"].is-selected`,
        ),
      ).toBe(1);

      // Mobile keeps the compact deck summary above the catalog and the full
      // deck list below it; delete is keyboard reachable.
      await browser.setViewport(390, 844);
      await browser.clickSelector('[data-testid="nav-decks"]');
      await browser.waitForSelector('[data-testid="decks-screen"]', 10_000);
      await browser.clickSelector(
        `[data-testid="deck-tile"][data-deck-id="${customDeckId}"] [data-testid="edit-deck"]`,
      );
      await browser.waitForSelector('[data-testid="deck-editor"]', 10_000);
      const mobileOrder = await browser.evaluate<{
        summary: number;
        catalog: number;
        deckList: number;
      }>(`
        (() => {
          const top = (selector) => {
            const el = document.querySelector(selector);
            return el ? el.getBoundingClientRect().top : Number.NaN;
          };
          return {
            summary: top('[data-testid="deck-leader-name"]'),
            catalog: top('.builder-catalog'),
            deckList: top('.builder-deck-list'),
          };
        })()
      `);
      expect(mobileOrder.summary).toBeLessThan(mobileOrder.catalog);
      expect(mobileOrder.catalog).toBeLessThan(mobileOrder.deckList);
      expect(await visible(browser, '[data-testid="delete-deck"]')).toBe(true);
      await browser.clickSelector('[data-testid="delete-deck"]');
      await browser.waitForSelector('[data-testid="delete-dialog"]', 5_000);
      expect(await activeTestId(browser)).toBe("cancel-delete");
      await pressEscape(browser);
      expect(await count(browser, '[data-testid="delete-dialog"]')).toBe(0);
      expect(await activeTestId(browser)).toBe("delete-deck");
      await browser.clickSelector('[data-testid="delete-deck"]');
      await browser.clickSelector('[data-testid="confirm-delete"]');
      await browser.waitForSelector('[data-testid="decks-screen"]', 10_000);
      expect(
        await count(
          browser,
          `[data-testid="deck-tile"][data-deck-id="${customDeckId}"]`,
        ),
      ).toBe(0);
      expect(browser.getPageErrors()).toEqual([]);
      expect(browser.getConsoleErrors()).toEqual([]);
    },
    240_000,
  );

  it(
    "renders exact numerical profile stats, per-leader records and card draw denominators on desktop and mobile",
    async () => {
      server = await ensureTestServer({ env: { WEB_DIST_DIR } });
      const webUrl = getEnvFlags().webUrl ?? server.baseUrl;
      const admin = await server.loginAdmin();
      browser = await launchBrowser({ viewport: { width: 1440, height: 1000 } });
      const invite = await createInvite(admin);
      await browser.goto(webUrl, { waitUntilSelector: "#auth-username" });
      await registerThroughUi(browser, P1, invite);
      const p1 = await server.loginAs(P1.username, P1.password);
      const p2 = await registerViaApi(server, admin, P2);
      const packs = await p1.get<{ presetDecks: DeckDefinition[] }>(
        "/api/v1/packs",
      );
      const presetA = packs.json!.presetDecks[0]!;
      const presetB = packs.json!.presetDecks[1]!;

      // One win with a card played, then one draw with no cards. This gives
      // exact aggregate, leader and per-card denominators.
      await createAndPlayRoom(server, p1, p2, presetA.id, presetB.id, true);
      await createAndPlayRoom(server, p1, p2, presetA.id, presetB.id, false);

      const statsRes = await p1.get<UserStatsResponse>("/api/v1/users/me/stats");
      expect(statsRes.status, statsRes.text).toBe(200);
      const stats = statsRes.json!;
      expect(stats.stats.matchesPlayed).toBe(2);
      expect(
        stats.stats.wins + stats.stats.losses + stats.stats.draws,
      ).toBe(2);
      expect(stats.stats.winRate).toBeCloseTo(
        stats.stats.wins / stats.stats.matchesPlayed,
      );

      const chronological = [...stats.recentMatches].reverse();
      let streak = 0;
      let best = 0;
      for (const match of chronological) {
        if (match.result === "win") streak += 1;
        else if (match.result === "loss") streak = 0;
        // Draws keep the streak on the server.
        best = Math.max(best, streak);
      }
      expect(stats.stats.currentWinStreak).toBe(streak);
      expect(stats.stats.bestWinStreak).toBe(best);

      const leader = stats.leaderStats.find(
        (entry) => entry.leaderCardId === presetA.leaderCardId,
      )!;
      expect(leader).toBeTruthy();
      expect(leader.matchesPlayed).toBe(2);
      expect(leader.wins + leader.losses + leader.draws).toBe(2);
      expect(leader.winRate).toBeCloseTo(leader.wins / leader.matchesPlayed);

      expect(stats.topCards.length).toBeGreaterThan(0);
      for (const entry of stats.topCards) {
        expect(entry.draws).toBeGreaterThanOrEqual(0);
        const decided = entry.wins + entry.losses + entry.draws;
        expect(entry.winRate).toBeCloseTo(
          decided > 0 ? entry.wins / decided : 0,
        );
      }
      const playedCard = stats.topCards[0]!;
      expect(stats.rivalries).toHaveLength(1);
      expect(stats.rivalries[0]!.matchesPlayed).toBe(2);
      expect(
        stats.rivalries[0]!.wins +
          stats.rivalries[0]!.losses +
          stats.rivalries[0]!.draws,
      ).toBe(2);

      await browser.clickSelector('[data-testid="nav-profile"]');
      await browser.waitForSelector('[data-testid="profile-screen"]', 15_000);
      await browser.waitForSelector('[data-testid="stat-matches"]', 15_000);
      expect(await text(browser, '[data-testid="stat-matches"]')).toBe("2");
      expect(await text(browser, '[data-testid="stat-winrate"]')).toBe(
        `${Math.round(stats.stats.winRate * 100)}%`,
      );
      expect(await text(browser, '[data-testid="stat-streak"]')).toBe(
        String(stats.stats.currentWinStreak),
      );
      expect(await text(browser, '[data-testid="stat-best-streak"]')).toBe(
        String(stats.stats.bestWinStreak),
      );
      expect(await count(browser, '[data-testid="history-row"]')).toBe(2);
      expect(await count(browser, '[data-testid="leader-stat-row"]')).toBe(
        stats.leaderStats.length,
      );
      const leaderRow = await text(browser, '[data-testid="leader-stat-row"]');
      expect(leaderRow).toContain(leader.leaderName);
      expect(leaderRow).toContain(
        `${Math.round(leader.winRate * 100)}%`,
      );
      const topCardRow = await text(browser, '[data-testid="top-card"]');
      expect(topCardRow).toContain(`${playedCard.wins}W`);
      expect(topCardRow).toContain(`${playedCard.losses}L`);
      expect(topCardRow).toContain(`${playedCard.draws}D`);
      expect(await text(browser, '[data-testid="top-card-winrate"]')).toBe(
        `${Math.round(playedCard.winRate * 100)}%`,
      );
      const rivalryRow = await text(browser, '[data-testid="rivalry-row"]');
      expect(rivalryRow).toContain(`${stats.rivalries[0]!.wins}W`);
      expect(rivalryRow).toContain(`${stats.rivalries[0]!.losses}L`);
      expect(rivalryRow).toContain(`${stats.rivalries[0]!.draws}D`);

      // Mobile must keep round score, duration, rivalry rate and leader rate.
      await browser.setViewport(390, 844);
      expect(await visible(browser, '[data-testid="history-rounds"]')).toBe(true);
      expect(await visible(browser, '[data-testid="history-when"]')).toBe(true);
      expect(await visible(browser, '[data-testid="rivalry-rate"]')).toBe(true);
      expect(await visible(browser, '[data-testid="leader-stat-row"]')).toBe(true);
      expect(
        await text(browser, '[data-testid="history-rounds"]'),
      ).toMatch(/Rounds/);
      expect(await text(browser, '[data-testid="history-when"]')).toMatch(/\d/);
      expect(await text(browser, '[data-testid="rivalry-rate"]')).toMatch(/%/);
      expect(browser.getPageErrors()).toEqual([]);
      expect(browser.getConsoleErrors()).toEqual([]);
    },
    240_000,
  );
});

async function pageValues(
  page: CdpPage,
  selector: string,
  attribute: string,
): Promise<string[]> {
  return page.evaluate<string[]>(
    `[...document.querySelectorAll(${JSON.stringify(selector)})].map((el) => el.getAttribute(${JSON.stringify(attribute)}))`,
  );
}
