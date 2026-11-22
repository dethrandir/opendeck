import { cpSync, mkdirSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { loadPacksFromDir, ENGINE_VERSION } from "../src/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const realPacksDir = path.resolve(__dirname, "../../../packs");
const tmpParent = path.resolve(__dirname, ".tmp-packs");

function createTempPacksRoot(): string {
  const dir = path.join(
    tmpParent,
    `run_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
  );
  mkdirSync(dir, { recursive: true });
  return dir;
}

afterEach(() => {
  rmSync(tmpParent, { recursive: true, force: true });
});

describe("PackLoader", () => {
  it("exports ENGINE_VERSION", () => {
    expect(ENGINE_VERSION).toBe("0.1.0");
  });

  it("loads packs/starter-chaos with 21 cards, 6 emotes, 2 preset decks, and 17 scripts", async () => {
    const registry = await loadPacksFromDir(realPacksDir, { strict: true });
    expect(registry.errors).toEqual([]);
    expect(registry.packs.size).toBe(1);
    expect(registry.cards.size).toBe(21);
    expect(registry.emotes.size).toBe(6);
    expect(registry.decks.size).toBe(2);
    expect(registry.scripts.size).toBe(17);
    for (const cardId of [
      "starter-chaos:red-guard",
      "starter-chaos:shield-knight",
      "starter-chaos:trench-sniper",
      "starter-chaos:keyboard-warrior",
    ]) {
      expect(registry.scripts.has(cardId), cardId).toBe(false);
    }

    const pack = registry.packs.get("starter-chaos");
    expect(pack).toBeDefined();
    expect(pack?.manifest.name).toBe("Starter Chaos");
    expect(pack?.decks.every((d) => d.isPreset)).toBe(true);
    expect(registry.packRootByCardId.get("starter-chaos:stalin")).toBe(
      path.join(realPacksDir, "starter-chaos"),
    );
  });

  it("rejects path traversal in card script or asset paths", async () => {
    const root = createTempPacksRoot();
    const packDir = path.join(root, "starter-chaos");
    cpSync(path.join(realPacksDir, "starter-chaos"), packDir, { recursive: true });

    const cardPath = path.join(packDir, "cards", "stalin.json");
    const card = JSON.parse(readFileSync(cardPath, "utf8"));
    card.script = "../../etc/passwd";
    writeFileSync(cardPath, JSON.stringify(card, null, 2));

    await expect(loadPacksFromDir(root, { strict: true })).rejects.toThrow(
      /escapes/i,
    );

    const nonStrict = await loadPacksFromDir(root, { strict: false });
    expect(nonStrict.errors.length).toBeGreaterThan(0);
    expect(nonStrict.packs.size).toBe(0);
  });

  it("rejects missing portrait asset or missing Lua script", async () => {
    const root = createTempPacksRoot();
    const packDir = path.join(root, "starter-chaos");
    cpSync(path.join(realPacksDir, "starter-chaos"), packDir, { recursive: true });

    rmSync(path.join(packDir, "scripts", "stalin.lua"));
    const nonStrict = await loadPacksFromDir(root, { strict: false });
    expect(nonStrict.errors.some((e) => e.message.includes("stalin.lua"))).toBe(true);
  });

  it("isolates invalid packs in non-strict mode while keeping valid packs loaded", async () => {
    const root = createTempPacksRoot();
    cpSync(
      path.join(realPacksDir, "starter-chaos"),
      path.join(root, "starter-chaos"),
      { recursive: true },
    );
    const badPack = path.join(root, "broken-pack");
    mkdirSync(badPack, { recursive: true });
    writeFileSync(path.join(badPack, "pack.json"), "{ invalid json");

    const registry = await loadPacksFromDir(root, { strict: false });
    expect(registry.packs.has("starter-chaos")).toBe(true);
    expect(registry.cards.size).toBe(21);
    expect(registry.errors.length).toBe(1);
    expect(registry.errors[0]?.packId).toBe("broken-pack");
  });

  it("rejects duplicate card IDs across packs", async () => {
    const root = createTempPacksRoot();
    cpSync(
      path.join(realPacksDir, "starter-chaos"),
      path.join(root, "starter-chaos"),
      { recursive: true },
    );
    const dupPack = path.join(root, "dup-pack");
    cpSync(path.join(realPacksDir, "starter-chaos"), dupPack, { recursive: true });
    const manifestPath = path.join(dupPack, "pack.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.id = "dup-pack";
    manifest.emotes = [];
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

    const registry = await loadPacksFromDir(root, { strict: false });
    expect(
      registry.errors.some((e) => /duplicate/i.test(e.message)),
    ).toBe(true);
  });
});
