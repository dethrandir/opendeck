import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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

const VALID_CUSTOM_CARDS = [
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

describe("Features #22 & #23: Packs, Hot-Reload & Deck CRUD", () => {
  it("lists loaded packs, preset decks, and supports admin-only hot-reload with mapped PackLoadErrors", async () => {
    const tmpBase = path.join(path.dirname(fileURLToPath(import.meta.url)), ".tmp-packs");
    mkdirSync(tmpBase, { recursive: true });
    const tmpPacks = mkdtempSync(path.join(tmpBase, "reload-"));
    cpSync(path.join(PACKS_DIR, "starter-chaos"), path.join(tmpPacks, "starter-chaos"), {
      recursive: true,
    });

    try {
      const app = await createTestApp({ config: { packsDir: tmpPacks } });
      appsToClose.push(app);

      const adminCookie = await loginAsAdmin(app);
      const { cookie: userCookie } = await createInviteAndRegisterUser(
        app,
        adminCookie,
        { username: "deck_user", displayName: "Deck User" },
      );

      // GET /api/v1/packs
      const packsRes = await app.inject({
        method: "GET",
        url: "/api/v1/packs",
        headers: { cookie: userCookie },
      });
      expect(packsRes.statusCode).toBe(200);
      const packsBody = packsRes.json();
      expect(packsBody.packs).toHaveLength(1);
      expect(packsBody.cards).toHaveLength(21);
      expect(packsBody.presetDecks).toHaveLength(2);
      expect(packsBody.unlockAllCards).toBe(true);

      // Non-admin cannot reload -> 403
      const userReload = await app.inject({
        method: "POST",
        url: "/api/v1/admin/packs/reload",
        headers: { cookie: userCookie },
      });
      expect(userReload.statusCode).toBe(403);

      // Introduce a broken pack folder and reload
      const brokenDir = path.join(tmpPacks, "broken-pack");
      cpSync(path.join(PACKS_DIR, "starter-chaos"), brokenDir, { recursive: true });
      writeFileSync(path.join(brokenDir, "pack.json"), "{ invalid json", "utf8");

      const adminReload = await app.inject({
        method: "POST",
        url: "/api/v1/admin/packs/reload",
        headers: { cookie: adminCookie },
      });
      expect(adminReload.statusCode).toBe(200);
      const reloadBody = adminReload.json();
      expect(reloadBody.cardCount).toBe(21);
      expect(reloadBody.errors.length).toBeGreaterThanOrEqual(1);
      expect(reloadBody.errors[0]).toHaveProperty("packDir");
      expect(reloadBody.errors[0]).toHaveProperty("message");
    } finally {
      rmSync(tmpBase, { recursive: true, force: true });
    }
  });

  it("supports Deck CRUD with engine validation, owner-only edit/delete, and UNLOCK_ALL_CARDS=false ownership enforcement", async () => {
    const app = await createTestApp();
    appsToClose.push(app);

    const adminCookie = await loginAsAdmin(app);
    const { cookie: aliceCookie } = await createInviteAndRegisterUser(
      app,
      adminCookie,
      { username: "alice_decks", displayName: "Alice" },
    );
    const { cookie: bobCookie } = await createInviteAndRegisterUser(
      app,
      adminCookie,
      { username: "bob_decks", displayName: "Bob" },
    );

    // Preset decks returned in GET /api/v1/decks
    const initialList = await app.inject({
      method: "GET",
      url: "/api/v1/decks",
      headers: { cookie: aliceCookie },
    });
    expect(initialList.statusCode).toBe(200);
    expect(initialList.json().decks.some((d: { isPreset: boolean }) => d.isPreset)).toBe(true);

    // Invalid deck (< 15 cards) -> 400 INVALID_DECK
    const invalidCreate = await app.inject({
      method: "POST",
      url: "/api/v1/decks",
      headers: { cookie: aliceCookie },
      payload: {
        name: "Too Small",
        leaderCardId: "starter-chaos:iron-marshal",
        cardIds: ["starter-chaos:stalin"],
      },
    });
    expect(invalidCreate.statusCode).toBe(400);
    expect(invalidCreate.json().code).toBe("INVALID_DECK");
    expect(invalidCreate.json().errors.length).toBeGreaterThan(0);

    // Valid custom deck -> 201
    const validCreate = await app.inject({
      method: "POST",
      url: "/api/v1/decks",
      headers: { cookie: aliceCookie },
      payload: {
        name: "Alice Custom",
        description: "Test deck",
        leaderCardId: "starter-chaos:iron-marshal",
        cardIds: VALID_CUSTOM_CARDS,
      },
    });
    expect(validCreate.statusCode).toBe(201);
    const deckId = validCreate.json().deck.id;
    expect(validCreate.json().validation.valid).toBe(true);
    expect(validCreate.json().validation.skilledUnits).toBe(6);
    expect(validCreate.json().validation.skilledLimit).toBe(6);

    // Seven skilled copies in a 15-card deck -> 400 SKILL_LIMIT_EXCEEDED.
    const overSkilled = await app.inject({
      method: "POST",
      url: "/api/v1/decks",
      headers: { cookie: aliceCookie },
      payload: {
        name: "Too Skilled",
        leaderCardId: "starter-chaos:iron-marshal",
        cardIds: [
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
        ],
      },
    });
    expect(overSkilled.statusCode).toBe(400);
    expect(overSkilled.json().code).toBe("INVALID_DECK");
    expect(overSkilled.json().skilledUnits).toBe(7);
    expect(overSkilled.json().skilledLimit).toBe(6);
    expect(
      overSkilled
        .json()
        .errors.some(
          (e: { code: string }) => e.code === "SKILL_LIMIT_EXCEEDED",
        ),
    ).toBe(true);

    // Bob cannot edit or delete Alice's deck -> 403
    const bobPut = await app.inject({
      method: "PUT",
      url: `/api/v1/decks/${deckId}`,
      headers: { cookie: bobCookie },
      payload: { name: "Hijacked" },
    });
    expect(bobPut.statusCode).toBe(403);

    const bobDel = await app.inject({
      method: "DELETE",
      url: `/api/v1/decks/${deckId}`,
      headers: { cookie: bobCookie },
    });
    expect(bobDel.statusCode).toBe(403);

    // Cannot edit preset deck -> 403
    const presetPut = await app.inject({
      method: "PUT",
      url: "/api/v1/decks/starter-chaos:deck-historical",
      headers: { cookie: aliceCookie },
      payload: { name: "Mod Preset" },
    });
    expect(presetPut.statusCode).toBe(403);

    // Alice updates and deletes her deck. Clearing the description must reach
    // the server instead of being omitted from the JSON payload.
    const alicePut = await app.inject({
      method: "PUT",
      url: `/api/v1/decks/${deckId}`,
      headers: { cookie: aliceCookie },
      payload: {
        name: "Alice Renamed",
        description: "",
        leaderCardId: "starter-chaos:iron-marshal",
        cardIds: VALID_CUSTOM_CARDS,
      },
    });
    expect(alicePut.statusCode).toBe(200);
    expect(alicePut.json().deck.name).toBe("Alice Renamed");
    expect(alicePut.json().deck.description).toBe("");

    const afterUpdateList = await app.inject({
      method: "GET",
      url: "/api/v1/decks",
      headers: { cookie: aliceCookie },
    });
    expect(afterUpdateList.statusCode).toBe(200);
    expect(
      afterUpdateList
        .json()
        .decks.find((deck: { id: string }) => deck.id === deckId).description,
    ).toBe("");

    const aliceDel = await app.inject({
      method: "DELETE",
      url: `/api/v1/decks/${deckId}`,
      headers: { cookie: aliceCookie },
    });
    expect(aliceDel.statusCode).toBe(200);

    // UNLOCK_ALL_CARDS=false checks user_card_ownership
    const lockedApp = await createTestApp({ config: { unlockAllCards: false } });
    appsToClose.push(lockedApp);
    const lockedAdminCookie = await loginAsAdmin(lockedApp);
    const { cookie: lockedUserCookie } = await createInviteAndRegisterUser(
      lockedApp,
      lockedAdminCookie,
      { username: "locked_user", displayName: "Locked" },
    );

    const lockedRes = await lockedApp.inject({
      method: "POST",
      url: "/api/v1/decks",
      headers: { cookie: lockedUserCookie },
      payload: {
        name: "Unowned Cards",
        leaderCardId: "starter-chaos:iron-marshal",
        cardIds: VALID_CUSTOM_CARDS,
      },
    });
    expect(lockedRes.statusCode).toBe(400);
    expect(lockedRes.json().code).toBe("INVALID_DECK");
    expect(
      lockedRes.json().errors.some((e: { code: string }) => e.code === "CARD_NOT_OWNED"),
    ).toBe(true);
  });
});
