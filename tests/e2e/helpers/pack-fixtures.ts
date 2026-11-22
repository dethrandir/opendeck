import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Emote } from "@opendeck/shared";
import { STARTER_PACK_DIR, makeTempDir, removeTempDir } from "./env.js";

export interface FixtureCardSpec {
  fileName?: string;
  def: Record<string, unknown>;
  lua?: string;
}

export interface FixturePackSpec {
  id: string;
  dirName?: string;
  name?: string;
  version?: string;
  author?: string;
  description?: string;
  emotes?: Emote[];
  cards?: FixtureCardSpec[];
  decks?: Array<{ fileName?: string; def: Record<string, unknown> }>;
  assets?: Record<string, string | Uint8Array>;
}

export type BrokenLuaMode = "syntax_error" | "runtime_error" | "infinite_loop";
export type InvalidPackMode =
  | "bad_json"
  | "missing_script"
  | "path_traversal"
  | "missing_pack_json";

export interface PackFixtureBuilder {
  readonly dir: string;
  addPack(spec: FixturePackSpec): string;
  addBrokenLuaPack(id?: string, mode?: BrokenLuaMode): string;
  addInvalidPack(id?: string, mode?: InvalidPackMode): string;
  corruptJson(relativePath: string, rawContent?: string): void;
  removeFile(relativePath: string): void;
  cleanup(): void;
}

const MINIMAL_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="#1e293b"/><circle cx="32" cy="32" r="20" fill="#38bdf8"/></svg>\n`;

// Minimal valid 1-sample PCM WAV header + silence
const MINIMAL_WAV = Buffer.from([
  0x52, 0x49, 0x46, 0x46, 0x26, 0x00, 0x00, 0x00, 0x57, 0x41, 0x56, 0x45,
  0x66, 0x6d, 0x74, 0x20, 0x10, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00,
  0x44, 0xac, 0x00, 0x00, 0x88, 0x58, 0x01, 0x00, 0x02, 0x00, 0x10, 0x00,
  0x64, 0x61, 0x74, 0x61, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00,
]);

function isContainedIn(root: string, relPath: string): boolean {
  const resolvedRoot = path.resolve(root);
  const candidate = path.resolve(resolvedRoot, relPath);
  const rel = path.relative(resolvedRoot, candidate);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

function writeAssetStubIfMissing(
  packRoot: string,
  relPath: string,
  explicitAssets: Record<string, string | Uint8Array>,
): void {
  if (relPath in explicitAssets || !isContainedIn(packRoot, relPath)) {
    return;
  }
  const dest = path.join(packRoot, relPath);
  mkdirSync(path.dirname(dest), { recursive: true });
  const ext = path.extname(relPath).toLowerCase();
  if (ext === ".wav" || ext === ".ogg" || ext === ".mp3") {
    writeFileSync(dest, MINIMAL_WAV);
  } else {
    writeFileSync(dest, MINIMAL_SVG, "utf8");
  }
}

export function createDoomedCardFixture(packId: string): FixtureCardSpec {
  const cardId = `${packId}:doomed-agent`;
  return {
    fileName: "doomed-agent.json",
    def: {
      id: cardId,
      name: "Lanetsiz Ajan",
      type: "unit",
      rarity: "common",
      tags: ["test", "doomed"],
      keywords: ["doomed"],
      basePower: 4,
      armor: 0,
      provision: 4,
      row: "melee",
      ability: {
        trigger: "deploy",
        name: "Laneti Yay",
        description: "Test için doomed statüsü uygular.",
        targeting: "none",
      },
      assets: {
        portrait: "assets/images/doomed-agent.svg",
      },
      script: "scripts/doomed-agent.lua",
    },
    lua: `local M = {}
function M.on_play(ctx, self, target)
  ctx:log("doomed-agent played")
end
return M
`,
  };
}

export function createLuaProbeCardFixtures(packId: string): FixtureCardSpec[] {
  return [
    {
      fileName: "sandbox-probe.json",
      def: {
        id: `${packId}:sandbox-probe`,
        name: "Sandbox Probe",
        type: "unit",
        rarity: "common",
        tags: ["test", "probe"],
        basePower: 3,
        armor: 0,
        provision: 4,
        row: "melee",
        ability: {
          trigger: "deploy",
          name: "Probe",
          description: "Probes stripped globals, meta KV, and aura_power guard.",
          targeting: "none",
        },
        assets: {
          portrait: "assets/images/sandbox-probe.svg",
        },
        script: "scripts/sandbox-probe.lua",
      },
      lua: `local M = {}
function M.on_play(ctx, self, target)
  local stripped = {
    os = tostring(os),
    io = tostring(io),
    package = tostring(package),
    debug = tostring(debug),
    load = tostring(load),
    loadfile = tostring(loadfile),
    dofile = tostring(dofile),
    require = tostring(require),
    collectgarbage = tostring(collectgarbage),
    coroutine = tostring(coroutine),
  }
  ctx:set_meta(self, "stripped", stripped)
  ctx:set_meta(self, "bool_false", false)
  ctx:set_meta(self, "num_zero", 0)
  ctx:set_meta(self, "empty_str", "")
  ctx:set_meta(self, "to_delete", "temp")
  ctx:set_meta(self, "to_delete", nil)
  ctx:aura_power(self, 99)
  ctx:log("sandbox-probe ok")
end
return M
`,
    },
  ];
}

export function createTempPacksDir(options?: {
  includeStarterChaos?: boolean;
}): PackFixtureBuilder {
  const dir = makeTempDir("opendeck-e2e-packs-");
  if (options?.includeStarterChaos) {
    cpSync(STARTER_PACK_DIR, path.join(dir, "starter-chaos"), {
      recursive: true,
    });
  }

  const builder: PackFixtureBuilder = {
    dir,

    addPack(spec: FixturePackSpec): string {
      const packRoot = path.join(dir, spec.dirName ?? spec.id);
      mkdirSync(packRoot, { recursive: true });

      const explicitAssets = spec.assets ?? {};
      for (const [relPath, content] of Object.entries(explicitAssets)) {
        const dest = path.join(packRoot, relPath);
        mkdirSync(path.dirname(dest), { recursive: true });
        writeFileSync(dest, content);
      }

      const emotes = spec.emotes ?? [];
      for (const emote of emotes) {
        writeAssetStubIfMissing(packRoot, emote.image, explicitAssets);
        if (emote.sfx) {
          writeAssetStubIfMissing(packRoot, emote.sfx, explicitAssets);
        }
      }

      const manifest = {
        id: spec.id,
        name: spec.name ?? `Fixture ${spec.id}`,
        version: spec.version ?? "1.0.0",
        author: spec.author ?? "E2E",
        description: spec.description ?? "Temporary E2E fixture pack",
        emotes,
      };
      writeFileSync(
        path.join(packRoot, "pack.json"),
        JSON.stringify(manifest, null, 2),
        "utf8",
      );

      if (spec.cards && spec.cards.length > 0) {
        const cardsDir = path.join(packRoot, "cards");
        mkdirSync(cardsDir, { recursive: true });
        for (let i = 0; i < spec.cards.length; i += 1) {
          const cardSpec = spec.cards[i]!;
          const rawId =
            typeof cardSpec.def.id === "string"
              ? cardSpec.def.id.split(":").pop() ?? `card-${i}`
              : `card-${i}`;
          const cardFile = cardSpec.fileName ?? `${rawId}.json`;
          writeFileSync(
            path.join(cardsDir, cardFile),
            JSON.stringify(cardSpec.def, null, 2),
            "utf8",
          );

          const assetsObj = cardSpec.def.assets as
            | Record<string, unknown>
            | undefined;
          if (assetsObj) {
            for (const key of ["portrait", "sfxPlay", "sfxActive", "sfxDestroy"]) {
              const val = assetsObj[key];
              if (typeof val === "string") {
                writeAssetStubIfMissing(packRoot, val, explicitAssets);
              }
            }
          }

          if (typeof cardSpec.def.script === "string" && cardSpec.lua !== undefined) {
            if (isContainedIn(packRoot, cardSpec.def.script)) {
              const scriptDest = path.join(packRoot, cardSpec.def.script);
              mkdirSync(path.dirname(scriptDest), { recursive: true });
              writeFileSync(scriptDest, cardSpec.lua, "utf8");
            }
          }
        }
      }

      if (spec.decks && spec.decks.length > 0) {
        const decksDir = path.join(packRoot, "decks");
        mkdirSync(decksDir, { recursive: true });
        for (let i = 0; i < spec.decks.length; i += 1) {
          const deckSpec = spec.decks[i]!;
          const rawId =
            typeof deckSpec.def.id === "string"
              ? deckSpec.def.id.split(":").pop() ?? `deck-${i}`
              : `deck-${i}`;
          const deckFile = deckSpec.fileName ?? `${rawId}.json`;
          writeFileSync(
            path.join(decksDir, deckFile),
            JSON.stringify(deckSpec.def, null, 2),
            "utf8",
          );
        }
      }

      return packRoot;
    },

    addBrokenLuaPack(
      id = "broken-lua",
      mode: BrokenLuaMode = "runtime_error",
    ): string {
      let lua = `local M = {}\nfunction M.on_play(ctx, self, target)\n  error("boom runtime")\nend\nreturn M\n`;
      if (mode === "syntax_error") {
        lua = `local M = {\nfunction M.on_play(ctx, self)\n  this is invalid lua ===\n`;
      } else if (mode === "infinite_loop") {
        lua = `local M = {}\nfunction M.on_play(ctx, self, target)\n  while true do end\nend\nreturn M\n`;
      }

      return builder.addPack({
        id,
        cards: [
          {
            fileName: "broken-card.json",
            def: {
              id: `${id}:broken-card`,
              name: "Broken Lua Card",
              type: "unit",
              rarity: "common",
              tags: ["test"],
              basePower: 3,
              armor: 0,
              provision: 4,
              row: "melee",
              ability: {
                trigger: "deploy",
                name: "Broken",
                description: "Triggers broken Lua script.",
                targeting: "none",
              },
              assets: {
                portrait: "assets/images/broken.svg",
              },
              script: "scripts/broken.lua",
            },
            lua,
          },
        ],
      });
    },

    addInvalidPack(
      id = "invalid-pack",
      mode: InvalidPackMode = "bad_json",
    ): string {
      const packRoot = path.join(dir, id);
      mkdirSync(packRoot, { recursive: true });

      if (mode === "missing_pack_json") {
        return packRoot;
      }

      if (mode === "bad_json") {
        writeFileSync(path.join(packRoot, "pack.json"), "{ invalid json", "utf8");
        return packRoot;
      }

      if (mode === "missing_script") {
        return builder.addPack({
          id,
          cards: [
            {
              fileName: "missing-script.json",
              def: {
                id: `${id}:missing-script`,
                name: "Missing Script",
                type: "unit",
                rarity: "common",
                tags: ["test"],
                basePower: 2,
                armor: 0,
                provision: 4,
                row: "melee",
                ability: {
                  trigger: "deploy",
                  name: "Missing",
                  description: "Points to non-existent Lua script.",
                  targeting: "none",
                },
                assets: {
                  portrait: "assets/images/missing-script.svg",
                },
                script: "scripts/does-not-exist.lua",
              },
            },
          ],
        });
      }

      // path_traversal
      return builder.addPack({
        id,
        cards: [
          {
            fileName: "traversal.json",
            def: {
              id: `${id}:traversal`,
              name: "Path Traversal",
              type: "unit",
              rarity: "common",
              tags: ["test"],
              basePower: 2,
              armor: 0,
              provision: 4,
              row: "melee",
              ability: {
                trigger: "deploy",
                name: "Escape",
                description: "Attempts path traversal.",
                targeting: "none",
              },
              assets: {
                portrait: "../../outside.svg",
              },
            },
          },
        ],
      });
    },

    corruptJson(relativePath: string, rawContent = "{ invalid json"): void {
      const target = path.join(dir, relativePath);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, rawContent, "utf8");
    },

    removeFile(relativePath: string): void {
      rmSync(path.join(dir, relativePath), { force: true, recursive: true });
    },

    cleanup(): void {
      removeTempDir(dir);
    },
  };

  return builder;
}
