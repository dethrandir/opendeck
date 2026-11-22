import crypto from "node:crypto";
import type { CardDefinition, DeckDefinition, PackManifest } from "@opendeck/shared";
import { canonicalJson } from "./canonical-json.js";
import type { PackRegistry } from "./pack-loader.js";

export const CONTENT_SNAPSHOT_SCHEMA_VERSION = 1;

/**
 * Versioned, self-contained description of the content a match was created
 * with. It intentionally excludes absolute paths, asset bytes, load errors and
 * timestamps so the same pack content hashes identically across installs and
 * processes.
 */
export interface ContentSnapshot {
  schemaVersion: number;
  packs: PackManifest[];
  cards: CardDefinition[];
  decks: DeckDefinition[];
  scripts: Record<string, string>;
}

function compareById(a: { id: string }, b: { id: string }): number {
  return a.id.localeCompare(b.id);
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function createContentSnapshot(registry: PackRegistry): ContentSnapshot {
  const packs: PackManifest[] = Array.from(registry.packs.values())
    .map((pack) => cloneJson(pack.manifest))
    .sort(compareById);
  const cards: CardDefinition[] = Array.from(registry.cards.values())
    .map((card) => cloneJson(card))
    .sort(compareById);
  const decks: DeckDefinition[] = Array.from(registry.decks.values())
    .map((deck) => cloneJson(deck))
    .sort(compareById);

  const scripts: Record<string, string> = {};
  for (const cardId of Array.from(registry.scripts.keys()).sort()) {
    scripts[cardId] = registry.scripts.get(cardId)!;
  }

  return {
    schemaVersion: CONTENT_SNAPSHOT_SCHEMA_VERSION,
    packs,
    cards,
    decks,
    scripts,
  };
}

export function contentSnapshotHash(snapshot: ContentSnapshot): string {
  return `sha256:${crypto
    .createHash("sha256")
    .update(canonicalJson(snapshot))
    .digest("hex")}`;
}

/**
 * Rebuild the maps the engine needs to replay an old episode. The live pack
 * directory is deliberately not consulted, so later edits or a hot reload
 * cannot change an existing episode's rules.
 */
export function registryFromContentSnapshot(snapshot: ContentSnapshot): PackRegistry {
  const registry: PackRegistry = {
    packs: new Map(),
    cards: new Map(),
    emotes: new Map(),
    decks: new Map(),
    scripts: new Map(),
    packRootByCardId: new Map(),
    errors: [],
  };

  for (const manifest of snapshot.packs) {
    registry.packs.set(manifest.id, {
      manifest,
      rootDir: "",
      cards: [],
      decks: [],
      scripts: new Map(),
    });
  }
  for (const card of snapshot.cards) {
    registry.cards.set(card.id, cloneJson(card));
  }
  for (const deck of snapshot.decks) {
    registry.decks.set(deck.id, cloneJson(deck));
  }
  for (const [cardId, source] of Object.entries(snapshot.scripts)) {
    registry.scripts.set(cardId, source);
  }

  return registry;
}

const snapshotCache = new WeakMap<PackRegistry, { snapshot: ContentSnapshot; hash: string }>();

/**
 * Cache by registry identity. PackService.reload() creates a new registry, so a
 * reload is never mistaken for the content an older session used.
 */
export function getCachedContentSnapshot(registry: PackRegistry): {
  snapshot: ContentSnapshot;
  hash: string;
} {
  const cached = snapshotCache.get(registry);
  if (cached) return cached;
  const snapshot = createContentSnapshot(registry);
  const value = { snapshot, hash: contentSnapshotHash(snapshot) };
  snapshotCache.set(registry, value);
  return value;
}
