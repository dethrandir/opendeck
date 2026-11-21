import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import {
  CardDefinitionSchema,
  DeckDefinitionSchema,
  PackManifestSchema,
  type CardDefinition,
  type DeckDefinition,
  type Emote,
  type PackManifest,
} from "@opendeck/shared";
import { EngineError } from "./errors.js";

export interface PackLoadError {
  packId: string;
  file?: string;
  message: string;
  details?: unknown;
}

export interface LoadedPack {
  manifest: PackManifest;
  rootDir: string;
  cards: CardDefinition[];
  decks: DeckDefinition[];
  scripts: Map<string, string>;
}

export interface PackRegistry {
  packs: Map<string, LoadedPack>;
  cards: Map<string, CardDefinition>;
  emotes: Map<string, Emote>;
  decks: Map<string, DeckDefinition>;
  scripts: Map<string, string>;
  packRootByCardId: Map<string, string>;
  errors: PackLoadError[];
}

function resolveContainedPath(packRoot: string, relativePath: string): string {
  const resolvedRoot = path.resolve(packRoot);
  const candidate = path.resolve(resolvedRoot, relativePath);
  const rel = path.relative(resolvedRoot, candidate);
  if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new EngineError(
      "PACK_PATH_ESCAPE",
      `Path escapes pack directory: ${relativePath}`,
    );
  }
  return candidate;
}

function assertFileExists(packRoot: string, relativePath: string): string {
  const fullPath = resolveContainedPath(packRoot, relativePath);
  if (!existsSync(fullPath) || !statSync(fullPath).isFile()) {
    throw new EngineError(
      "PACK_ASSET_MISSING",
      `Referenced file does not exist: ${relativePath}`,
    );
  }
  return fullPath;
}

export async function loadPacksFromDir(
  packsDir: string,
  options?: { strict?: boolean },
): Promise<PackRegistry> {
  const strict = options?.strict ?? false;
  const registry: PackRegistry = {
    packs: new Map(),
    cards: new Map(),
    emotes: new Map(),
    decks: new Map(),
    scripts: new Map(),
    packRootByCardId: new Map(),
    errors: [],
  };

  const resolvedPacksDir = path.resolve(packsDir);
  if (!existsSync(resolvedPacksDir)) {
    if (strict) {
      throw new EngineError(
        "PACKS_DIR_MISSING",
        `Packs directory not found: ${resolvedPacksDir}`,
      );
    }
    registry.errors.push({
      packId: "_root",
      message: `Packs directory not found: ${resolvedPacksDir}`,
    });
    return registry;
  }

  const entries = readdirSync(resolvedPacksDir, { withFileTypes: true }).sort(
    (a, b) => a.name.localeCompare(b.name),
  );

  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const packRoot = path.join(resolvedPacksDir, entry.name);
    let packIdForError = entry.name;

    try {
      const manifestPath = path.join(packRoot, "pack.json");
      if (!existsSync(manifestPath)) {
        throw new EngineError("PACK_MANIFEST_MISSING", "Missing pack.json");
      }
      const manifestRaw = JSON.parse(readFileSync(manifestPath, "utf8"));
      const manifest = PackManifestSchema.parse(manifestRaw);
      packIdForError = manifest.id;

      if (registry.packs.has(manifest.id)) {
        throw new EngineError(
          "DUPLICATE_PACK_ID",
          `Duplicate pack ID: ${manifest.id}`,
        );
      }

      const localEmotes = new Map<string, Emote>();
      for (const emote of manifest.emotes) {
        if (registry.emotes.has(emote.id) || localEmotes.has(emote.id)) {
          throw new EngineError(
            "DUPLICATE_EMOTE_ID",
            `Duplicate emote ID: ${emote.id}`,
          );
        }
        assertFileExists(packRoot, emote.image);
        if (emote.sfx) {
          assertFileExists(packRoot, emote.sfx);
        }
        localEmotes.set(emote.id, emote);
      }

      const localCards: CardDefinition[] = [];
      const localCardMap = new Map<string, CardDefinition>();
      const localScripts = new Map<string, string>();
      const cardsDir = path.join(packRoot, "cards");
      if (existsSync(cardsDir) && statSync(cardsDir).isDirectory()) {
        const cardFiles = readdirSync(cardsDir)
          .filter((f) => f.endsWith(".json"))
          .sort();
        for (const cardFile of cardFiles) {
          const cardPath = path.join(cardsDir, cardFile);
          const raw = JSON.parse(readFileSync(cardPath, "utf8"));
          const card = CardDefinitionSchema.parse(raw);

          if (registry.cards.has(card.id) || localCardMap.has(card.id)) {
            throw new EngineError(
              "DUPLICATE_CARD_ID",
              `Duplicate card ID: ${card.id}`,
            );
          }

          assertFileExists(packRoot, card.assets.portrait);
          if (card.assets.sfxPlay) assertFileExists(packRoot, card.assets.sfxPlay);
          if (card.assets.sfxActive) {
            assertFileExists(packRoot, card.assets.sfxActive);
          }
          if (card.assets.sfxDestroy) {
            assertFileExists(packRoot, card.assets.sfxDestroy);
          }

          if (card.script) {
            const scriptFull = assertFileExists(packRoot, card.script);
            const scriptSrc = readFileSync(scriptFull, "utf8");
            localScripts.set(card.id, scriptSrc);
          }

          localCards.push(card);
          localCardMap.set(card.id, card);
        }
      }

      const localDecks: DeckDefinition[] = [];
      const localDeckMap = new Map<string, DeckDefinition>();
      const decksDir = path.join(packRoot, "decks");
      if (existsSync(decksDir) && statSync(decksDir).isDirectory()) {
        const deckFiles = readdirSync(decksDir)
          .filter((f) => f.endsWith(".json"))
          .sort();
        for (const deckFile of deckFiles) {
          const deckPath = path.join(decksDir, deckFile);
          const raw = JSON.parse(readFileSync(deckPath, "utf8"));
          const deck = DeckDefinitionSchema.parse({
            ...raw,
            isPreset: true,
          });

          if (registry.decks.has(deck.id) || localDeckMap.has(deck.id)) {
            throw new EngineError(
              "DUPLICATE_DECK_ID",
              `Duplicate deck ID: ${deck.id}`,
            );
          }

          const leader =
            localCardMap.get(deck.leaderCardId) ??
            registry.cards.get(deck.leaderCardId);
          if (!leader || leader.type !== "leader") {
            throw new EngineError(
              "INVALID_PRESET_DECK",
              `Preset deck ${deck.id} references invalid leader ${deck.leaderCardId}`,
            );
          }
          for (const cid of deck.cardIds) {
            const c = localCardMap.get(cid) ?? registry.cards.get(cid);
            if (!c || c.type === "leader") {
              throw new EngineError(
                "INVALID_PRESET_DECK",
                `Preset deck ${deck.id} references invalid card ${cid}`,
              );
            }
          }

          localDecks.push(deck);
          localDeckMap.set(deck.id, deck);
        }
      }

      const loadedPack: LoadedPack = {
        manifest,
        rootDir: packRoot,
        cards: localCards,
        decks: localDecks,
        scripts: localScripts,
      };
      registry.packs.set(manifest.id, loadedPack);
      for (const [eid, emote] of localEmotes) registry.emotes.set(eid, emote);
      for (const card of localCards) {
        registry.cards.set(card.id, card);
        registry.packRootByCardId.set(card.id, packRoot);
      }
      for (const [cid, script] of localScripts) registry.scripts.set(cid, script);
      for (const deck of localDecks) registry.decks.set(deck.id, deck);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (strict) {
        throw err instanceof EngineError
          ? err
          : new EngineError("PACK_LOAD_ERROR", msg, err);
      }
      registry.errors.push({
        packId: packIdForError,
        message: msg,
        details: err,
      });
    }
  }

  return registry;
}
