import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  contentSnapshotHash,
  createContentSnapshot,
  loadPacksFromDir,
  registryFromContentSnapshot,
} from "../src/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const realPacksDir = path.resolve(__dirname, "../../../packs");
const tmpParent = path.resolve(__dirname, ".tmp-content-snapshot");

function tempRoot(): string {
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

describe("content snapshot", () => {
  it("hashes two independent loads identically and changes after a pack edit", async () => {
    const first = await loadPacksFromDir(realPacksDir, { strict: true });
    const second = await loadPacksFromDir(realPacksDir, { strict: true });
    const a = createContentSnapshot(first);
    const b = createContentSnapshot(second);

    expect(contentSnapshotHash(a)).toBe(contentSnapshotHash(b));
    expect(a.packs.map((p) => p.id)).toEqual([...a.packs.map((p) => p.id)].sort());
    expect(a.cards.map((c) => c.id)).toEqual([...a.cards.map((c) => c.id)].sort());

    const root = tempRoot();
    const copy = path.join(root, "packs");
    cpSync(realPacksDir, copy, { recursive: true });
    const cardFile = path.join(copy, "starter-chaos/cards/red-guard.json");
    const card = JSON.parse(readFileSync(cardFile, "utf8")) as { name: string };
    card.name = `${card.name} (edited for snapshot test)`;
    writeFileSync(cardFile, JSON.stringify(card, null, 2));

    const edited = await loadPacksFromDir(copy, { strict: true });
    const changed = createContentSnapshot(edited);
    expect(contentSnapshotHash(changed)).not.toBe(contentSnapshotHash(a));
  });

  it("allowlists deck content and drops user ids/timestamps", async () => {
    const root = tempRoot();
    const copy = path.join(root, "packs");
    cpSync(realPacksDir, copy, { recursive: true });
    const deckFile = path.join(copy, "starter-chaos/decks/historical-alliance.json");
    const deck = JSON.parse(readFileSync(deckFile, "utf8")) as Record<string, unknown>;
    deck.userId = "raw-user-id-must-not-appear";
    deck.createdAt = "2026-01-01T00:00:00.000Z";
    deck.updatedAt = "2026-01-02T00:00:00.000Z";
    writeFileSync(deckFile, JSON.stringify(deck, null, 2));

    const registry = await loadPacksFromDir(copy, { strict: true });
    const json = JSON.stringify(createContentSnapshot(registry));
    expect(json).not.toContain("raw-user-id-must-not-appear");
    expect(json).not.toContain("2026-01-01T00:00:00.000Z");
    expect(json).not.toContain("2026-01-02T00:00:00.000Z");
  });

  it("round-trips the maps the engine needs for replay", async () => {
    const registry = await loadPacksFromDir(realPacksDir, { strict: true });
    const snapshot = createContentSnapshot(registry);
    const restored = registryFromContentSnapshot(snapshot);

    expect(restored.cards.size).toBe(registry.cards.size);
    expect(restored.decks.size).toBe(registry.decks.size);
    expect(restored.packs.size).toBe(registry.packs.size);
    expect([...restored.scripts.keys()].sort()).toEqual(
      [...registry.scripts.keys()].sort(),
    );
    expect(contentSnapshotHash(createContentSnapshot(restored))).toBe(
      contentSnapshotHash(snapshot),
    );
  });

  it("does not include absolute pack roots or timestamps in the hash", async () => {
    const registry = await loadPacksFromDir(realPacksDir, { strict: true });
    const snapshot = createContentSnapshot(registry);
    const json = JSON.stringify(snapshot);
    expect(json).not.toContain(realPacksDir);
    expect(json).not.toContain("rootDir");
    expect(json).not.toContain("createdAt");
  });
});
