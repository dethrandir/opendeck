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

function optional<T>(key: string, value: T | undefined): Record<string, T> {
  return value === undefined ? {} : { [key]: value };
}

function projectManifest(manifest: PackManifest): PackManifest {
  return {
    id: manifest.id,
    name: manifest.name,
    version: manifest.version,
    author: manifest.author,
    description: manifest.description,
    emotes: manifest.emotes.map((emote) => ({
      id: emote.id,
      name: emote.name,
      image: emote.image,
      ...optional("sfx", emote.sfx),
      ...optional("text", emote.text),
      ...optional("tone", emote.tone),
    })),
  };
}

function projectAbility(ability: CardDefinition["ability"]): unknown {
  if (!ability) return undefined;
  return {
    trigger: ability.trigger,
    name: ability.name,
    description: ability.description,
    targeting: ability.targeting,
    ...optional("charges", ability.charges),
    ...optional("cooldown", ability.cooldown),
    ...optional("zeal", ability.zeal),
  };
}

function commonCard(card: CardDefinition) {
  return {
    id: card.id,
    name: card.name,
    ...optional("title", card.title),
    ...optional("quote", card.quote),
    rarity: card.rarity,
    ...optional("frame", card.frame),
    tags: [...card.tags],
    keywords: [...card.keywords],
    assets: {
      portrait: card.assets.portrait,
      ...optional("sfxPlay", card.assets.sfxPlay),
      ...optional("sfxActive", card.assets.sfxActive),
      ...optional("sfxDestroy", card.assets.sfxDestroy),
    },
    ...optional("script", card.script),
  };
}

function projectCard(card: CardDefinition): CardDefinition {
  const common = commonCard(card);
  switch (card.type) {
    case "unit":
      return {
        ...common,
        type: "unit",
        basePower: card.basePower,
        armor: card.armor,
        provision: card.provision,
        row: card.row,
        ...(card.ability ? { ability: projectAbility(card.ability) } : {}),
      } as CardDefinition;
    case "special":
      return {
        ...common,
        type: "special",
        provision: card.provision,
        ability: projectAbility(card.ability),
      } as CardDefinition;
    case "artifact":
      return {
        ...common,
        type: "artifact",
        provision: card.provision,
        row: card.row,
        ability: projectAbility(card.ability),
      } as CardDefinition;
    case "leader":
      return {
        ...common,
        type: "leader",
        provisionBonus: card.provisionBonus,
        ability: projectAbility(card.ability),
      } as CardDefinition;
  }
}

function projectDeck(deck: DeckDefinition): DeckDefinition {
  return {
    id: deck.id,
    name: deck.name,
    ...optional("description", deck.description),
    leaderCardId: deck.leaderCardId,
    cardIds: [...deck.cardIds],
    isPreset: deck.isPreset,
    // userId and createdAt/updatedAt are deliberately excluded: deck snapshots
    // are content, not user data, and timestamps would break cross-install hashes.
  };
}

export function createContentSnapshot(registry: PackRegistry): ContentSnapshot {
  const packs: PackManifest[] = Array.from(registry.packs.values())
    .map((pack) => projectManifest(pack.manifest))
    .sort(compareById);
  const cards: CardDefinition[] = Array.from(registry.cards.values())
    .map((card) => projectCard(card))
    .sort(compareById);
  const decks: DeckDefinition[] = Array.from(registry.decks.values())
    .map((deck) => projectDeck(deck))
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
