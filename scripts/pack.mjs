#!/usr/bin/env node
// OpenDeck content-pack tool. No game code is touched; it only reads and
// writes under packs/ and templates/.
//
//   pnpm pack:new <pack-id> [--name "Display Name"] [--author "You"] [--dir my-packs]
//   pnpm pack:validate [packs-dir]
//   pnpm pack:list [packs-dir]
//
// `pack:validate` loads every pack the same way the server does, then adds
// checks the server skips: Lua syntax, hook/trigger mismatches, id prefixes and
// preset deck legality.

import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_PACKS_DIR = path.join(ROOT, "packs");
const TEMPLATE_DIR = path.join(ROOT, "templates", "pack");

const KNOWN_HOOKS = new Set([
  "on_play",
  "on_active",
  "on_passive",
  "on_turn_start",
  "on_turn_end",
  "on_damaged",
  "on_destroy",
  "on_round_end",
  "valid_targets",
]);

const PACK_ID_RE = /^[a-z0-9-]+$/;
const TEXT_EXT = new Set([".json", ".lua", ".md", ".svg", ".txt"]);

function usage(code = 0) {
  console.log(`OpenDeck pack tool

  pnpm pack:new <pack-id> [--name "Display Name"] [--author "You"] [--dir my-packs]
      Create <dir>/<pack-id> (default dir: packs) from templates/pack.
  pnpm pack:validate [packs-dir]
      Check every pack: schemas, assets, Lua syntax, hooks, preset decks.
  pnpm pack:list [packs-dir]
      Show packs with card and deck counts.
`);
  process.exit(code);
}

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("--")) flags[key] = true;
      else {
        flags[key] = next;
        i++;
      }
    } else positional.push(a);
  }
  return { positional, flags };
}

function titleCase(id) {
  return id
    .split("-")
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join(" ");
}

function copyTemplate(src, dest, vars) {
  mkdirSync(dest, { recursive: true });
  for (const entry of readdirSync(src, { withFileTypes: true })) {
    const from = path.join(src, entry.name);
    const to = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyTemplate(from, to, vars);
    } else if (TEXT_EXT.has(path.extname(entry.name))) {
      let text = readFileSync(from, "utf8");
      for (const [k, v] of Object.entries(vars)) text = text.split(k).join(v);
      writeFileSync(to, text);
    } else {
      cpSync(from, to);
    }
  }
}

function cmdNew(positional, flags) {
  const id = positional[0];
  if (!id) usage(1);
  if (!PACK_ID_RE.test(id)) {
    console.error(`Invalid pack id "${id}". Use lowercase letters, digits and "-" only.`);
    process.exit(1);
  }
  const packsDir = typeof flags.dir === "string" ? path.resolve(flags.dir) : DEFAULT_PACKS_DIR;
  const dest = path.join(packsDir, id);
  const shown = path.relative(ROOT, dest) || dest;
  if (existsSync(dest)) {
    console.error(`${shown} already exists. Pick another id or remove it first.`);
    process.exit(1);
  }
  if (!existsSync(TEMPLATE_DIR)) {
    console.error("templates/pack is missing.");
    process.exit(1);
  }
  const name = typeof flags.name === "string" ? flags.name : titleCase(id);
  const author = typeof flags.author === "string" ? flags.author : "Your Name";
  copyTemplate(TEMPLATE_DIR, dest, {
    __PACK_ID__: id,
    __PACK_NAME__: name,
    __AUTHOR__: author,
  });
  console.log(`Created ${shown}`);
  console.log(`Next: edit the cards, then run \`pnpm pack:validate${flags.dir ? ` ${flags.dir}` : ""}\`.`);
  console.log("Guide: docs/MODDING.md");
}

async function loadLibs() {
  const engineEntry = path.join(ROOT, "packages", "engine", "dist", "index.js");
  const sharedEntry = path.join(ROOT, "packages", "shared", "dist", "index.js");
  if (!existsSync(engineEntry) || !existsSync(sharedEntry)) {
    console.error("Libraries are not built. Run `pnpm install && pnpm build:libs` first.");
    process.exit(1);
  }
  const [engine, shared] = await Promise.all([
    import(pathToFileURL(engineEntry).href),
    import(pathToFileURL(sharedEntry).href),
  ]);
  return { engine, shared };
}

const loadEngine = async () => (await loadLibs()).engine;

function resolvePacksDir(positional) {
  return path.resolve(positional[0] ?? DEFAULT_PACKS_DIR);
}

function readJson(file) {
  return JSON.parse(readFileSync(file, "utf8"));
}

function listJson(dir) {
  if (!existsSync(dir) || !statSync(dir).isDirectory()) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort();
}

function fileExists(root, rel) {
  const full = path.resolve(root, rel);
  const inside = path.relative(root, full);
  if (inside === "" || inside.startsWith("..") || path.isAbsolute(inside)) return "escape";
  return existsSync(full) && statSync(full).isFile() ? "ok" : "missing";
}

async function cmdValidate(positional) {
  const packsDir = resolvePacksDir(positional);
  const { engine, shared } = await loadLibs();
  const { loadPacksFromDir, validateDeck, LuaSandbox } = engine;
  const { PackManifestSchema, CardDefinitionSchema, DeckDefinitionSchema } = shared;

  const errors = [];
  const warnings = [];
  const err = (packId, where, msg) => errors.push({ packId, where, msg });
  const warn = (packId, where, msg) => warnings.push({ packId, where, msg });

  if (!existsSync(packsDir)) {
    console.error(`Packs directory not found: ${packsDir}`);
    process.exit(1);
  }

  const parse = (schema, file, packId, where) => {
    try {
      return schema.parse(readJson(file));
    } catch (e) {
      err(packId, where, formatZod(e) ?? (e instanceof Error ? e.message : String(e)));
      return null;
    }
  };

  const checkAsset = (root, packId, where, rel) => {
    const state = fileExists(root, rel);
    if (state === "missing") err(packId, where, `file not found: ${rel}`);
    if (state === "escape") err(packId, where, `path leaves the pack folder: ${rel}`);
    return state === "ok";
  };

  // Pass 1: read every file individually so each problem is reported with its path.
  const packs = [];
  const seenPackIds = new Map();
  const seenCardIds = new Map();
  const seenDeckIds = new Map();
  const seenEmoteIds = new Map();
  const cardMap = new Map();

  const dirs = readdirSync(packsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith("."))
    .sort((a, b) => a.name.localeCompare(b.name));

  for (const dir of dirs) {
    const root = path.join(packsDir, dir.name);
    const manifestFile = path.join(root, "pack.json");
    if (!existsSync(manifestFile)) {
      err(dir.name, `${dir.name}/pack.json`, "missing pack.json");
      continue;
    }
    const manifest = parse(PackManifestSchema, manifestFile, dir.name, `${dir.name}/pack.json`);
    if (!manifest) continue;
    const packId = manifest.id;
    const rel = (p) => `${dir.name}/${p}`;

    if (seenPackIds.has(packId)) err(packId, rel("pack.json"), `duplicate pack id (also in ${seenPackIds.get(packId)})`);
    seenPackIds.set(packId, dir.name);
    if (dir.name !== packId) warn(packId, rel("pack.json"), `folder is "${dir.name}" but id is "${packId}"; keep them equal`);

    for (const emote of manifest.emotes) {
      if (seenEmoteIds.has(emote.id)) err(packId, rel("pack.json"), `duplicate emote id ${emote.id}`);
      seenEmoteIds.set(emote.id, packId);
      checkAsset(root, packId, rel("pack.json"), emote.image);
      if (emote.sfx) checkAsset(root, packId, rel("pack.json"), emote.sfx);
    }

    const pack = { id: packId, root, dirName: dir.name, cards: [], decks: [] };
    packs.push(pack);

    for (const f of listJson(path.join(root, "cards"))) {
      const where = rel(`cards/${f}`);
      const card = parse(CardDefinitionSchema, path.join(root, "cards", f), packId, where);
      if (!card) continue;
      if (seenCardIds.has(card.id)) err(packId, where, `duplicate card id ${card.id} (also in ${seenCardIds.get(card.id)})`);
      seenCardIds.set(card.id, where);
      if (!card.id.startsWith(`${packId}:`)) warn(packId, where, `card id "${card.id}" should start with "${packId}:"`);
      checkAsset(root, packId, where, card.assets.portrait);
      for (const key of ["sfxPlay", "sfxActive", "sfxDestroy"]) {
        if (card.assets[key]) checkAsset(root, packId, where, card.assets[key]);
      }
      let script = null;
      if (card.script && checkAsset(root, packId, where, card.script)) {
        script = readFileSync(path.join(root, card.script), "utf8");
      }
      cardMap.set(card.id, card);
      pack.cards.push({ card, where, script });
    }

    for (const f of listJson(path.join(root, "decks"))) {
      const where = rel(`decks/${f}`);
      const deck = parse(DeckDefinitionSchema, path.join(root, "decks", f), packId, where);
      if (!deck) continue;
      if (seenDeckIds.has(deck.id)) err(packId, where, `duplicate deck id ${deck.id}`);
      seenDeckIds.set(deck.id, where);
      pack.decks.push({ deck, where });
    }
  }

  // Pass 2: Lua scripts.
  const sandbox = await LuaSandbox.create();
  try {
    for (const pack of packs) {
      for (const { card, where, script } of pack.cards) {
        const trigger = card.ability?.trigger;
        if (!script) {
          if (card.ability && trigger !== "none") {
            warn(pack.id, where, `ability "${card.ability.name}" has no script, so it will do nothing`);
          }
          continue;
        }
        const scriptWhere = `${pack.dirName}/${card.script}`;
        try {
          sandbox.compileCardScript(card.id, script);
        } catch (e) {
          err(pack.id, scriptWhere, `Lua error: ${e instanceof Error ? e.message : String(e)}`);
          continue;
        }
        for (const m of script.matchAll(/^\s*function\s+([A-Za-z_]\w*)\s*\(/gm)) {
          const name = m[1];
          if (name.startsWith("on_") && !KNOWN_HOOKS.has(name)) {
            err(pack.id, scriptWhere, `unknown hook "${name}" (known: ${[...KNOWN_HOOKS].join(", ")})`);
          }
        }
        const hooks = [...KNOWN_HOOKS].filter((h) => sandbox.hasHook(card.id, h));
        if (hooks.length === 0) warn(pack.id, scriptWhere, "no hook function found; the script never runs");
        if (trigger === "deploy" && !hooks.includes("on_play")) warn(pack.id, scriptWhere, 'trigger is "deploy" but on_play is not defined');
        if (trigger === "order" && !hooks.includes("on_active")) warn(pack.id, scriptWhere, 'trigger is "order" but on_active is not defined');
        if (trigger === "passive" && !hooks.includes("on_passive")) warn(pack.id, scriptWhere, 'trigger is "passive" but on_passive is not defined');
      }
    }
  } finally {
    sandbox.dispose();
  }

  // Pass 3: preset decks use the same rules as the deck builder.
  for (const pack of packs) {
    for (const { deck, where } of pack.decks) {
      const result = validateDeck(deck, { cards: cardMap });
      for (const e of result.errors) err(pack.id, where, `${e.code}: ${e.message}`);
    }
  }

  // Pass 4: the real loader must agree. Only surface its errors when pass 1-3
  // found nothing, otherwise they repeat the same problems.
  if (errors.length === 0) {
    const registry = await loadPacksFromDir(packsDir, { strict: false });
    for (const e of registry.errors) {
      err(e.packId, e.file ?? "", formatZod(e.details) ?? e.message);
    }
  }

  if (packs.length === 0 && errors.length === 0) warn("-", packsDir, "no packs found");

  for (const w of warnings) console.log(`warn   ${w.packId}  ${w.where}  ${w.msg}`);
  for (const e of errors) console.log(`ERROR  ${e.packId}  ${e.where}  ${e.msg}`);

  const deckCount = packs.reduce((n, p) => n + p.decks.length, 0);
  console.log(
    `\n${packs.length} pack(s), ${cardMap.size} card(s), ${deckCount} preset deck(s): ${errors.length} error(s), ${warnings.length} warning(s)`,
  );
  process.exit(errors.length > 0 ? 1 : 0);
}

function formatZod(details) {
  const issues = details?.issues;
  if (!Array.isArray(issues) || issues.length === 0) return null;
  return issues
    .map((i) => `${(i.path ?? []).join(".") || "(root)"}: ${i.message}`)
    .join("; ");
}

async function cmdList(positional) {
  const packsDir = resolvePacksDir(positional);
  const { loadPacksFromDir } = await loadEngine();
  const registry = await loadPacksFromDir(packsDir, { strict: false });
  for (const pack of registry.packs.values()) {
    const m = pack.manifest;
    console.log(
      `${m.id}  v${m.version}  by ${m.author}  ${pack.cards.length} cards, ${pack.decks.length} decks, ${m.emotes.length} emotes`,
    );
  }
  for (const e of registry.errors) console.log(`BROKEN ${e.packId}: ${e.message}`);
  if (registry.packs.size === 0 && registry.errors.length === 0) console.log("No packs found.");
}

const [command, ...rest] = process.argv.slice(2);
const { positional, flags } = parseArgs(rest);

switch (command) {
  case "new":
    cmdNew(positional, flags);
    break;
  case "validate":
    await cmdValidate(positional);
    break;
  case "list":
    await cmdList(positional);
    break;
  case "-h":
  case "--help":
  case undefined:
    usage(0);
    break;
  default:
    console.error(`Unknown command: ${command}`);
    usage(1);
}
