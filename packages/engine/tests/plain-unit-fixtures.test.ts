import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  applyAction,
  createMatch,
  disposeMatch,
  getObservation,
  loadPacksFromDir,
  spawnCard,
  type MatchSession,
  type PackRegistry,
} from "../src/index.js";

const SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="#1e293b"/></svg>';

let root: string;
let packRoot: string;
let registry: PackRegistry;
const sessions: MatchSession[] = [];

function writeCard(slug: string, def: Record<string, unknown>): void {
  writeFileSync(
    path.join(packRoot, "cards", `${slug}.json`),
    JSON.stringify(def, null, 2),
    "utf8",
  );
}

function writeScript(slug: string, lua: string): void {
  writeFileSync(path.join(packRoot, "scripts", `${slug}.lua`), lua, "utf8");
}

function writeAsset(slug: string): void {
  writeFileSync(path.join(packRoot, "assets", "images", `${slug}.svg`), SVG, "utf8");
}

function unit(
  slug: string,
  overrides: Record<string, unknown>,
): Record<string, unknown> {
  return {
    id: `fixture-pack:${slug}`,
    name: slug,
    type: "unit",
    rarity: "common",
    tags: [],
    basePower: 4,
    armor: 0,
    provision: 4,
    row: "melee",
    ability: {
      trigger: "deploy",
      name: slug,
      description: `Fixture ${slug}`,
      targeting: "none",
    },
    assets: { portrait: `assets/images/${slug}.svg` },
    script: `scripts/${slug}.lua`,
    ...overrides,
  };
}

beforeAll(async () => {
  root = mkdtempSync(path.join(os.tmpdir(), "opendeck-plain-fixtures-"));
  packRoot = path.join(root, "fixture-pack");
  mkdirSync(path.join(packRoot, "cards"), { recursive: true });
  mkdirSync(path.join(packRoot, "scripts"), { recursive: true });
  mkdirSync(path.join(packRoot, "assets", "images"), { recursive: true });
  writeFileSync(
    path.join(packRoot, "pack.json"),
    JSON.stringify({
      id: "fixture-pack",
      name: "Plain-unit regression fixtures",
      version: "1.0.0",
      author: "OpenDeck tests",
      emotes: [],
    }),
    "utf8",
  );
  writeCard("leader", {
    id: "fixture-pack:leader",
    name: "Fixture Leader",
    type: "leader",
    rarity: "legendary",
    provisionBonus: 15,
    ability: {
      trigger: "none",
      name: "None",
      description: "",
      targeting: "none",
    },
    assets: { portrait: "assets/images/leader.svg" },
  });
  writeAsset("leader");

  writeCard(
    "tag-boost",
    unit("tag-boost", {
      tags: ["historical"],
      basePower: 5,
      armor: 1,
      provision: 4,
    }),
  );
  writeScript(
    "tag-boost",
    `function on_play(ctx, self, target)
  if ctx:count_units({ side = "ally", tag = "historical", exclude_self = true }) > 0 then
    ctx:boost(self, 2)
  end
end
`,
  );
  writeAsset("tag-boost");

  writeCard(
    "shield-ally",
    unit("shield-ally", {
      tags: ["fantasy"],
      basePower: 4,
      armor: 1,
      provision: 5,
      ability: {
        trigger: "deploy",
        name: "Shield Ally",
        description: "Grants shield and +2 power.",
        targeting: "ally_unit",
      },
    }),
  );
  writeScript(
    "shield-ally",
    `function on_play(ctx, self, target)
  if target then
    ctx:add_status(target, "shield", 1)
    ctx:boost(target, 2)
  end
end
`,
  );
  writeAsset("shield-ally");

  writeCard(
    "snipe",
    unit("snipe", {
      tags: ["historical"],
      basePower: 4,
      armor: 0,
      provision: 5,
      row: "ranged",
      ability: {
        trigger: "deploy",
        name: "Snipe",
        description: "Deals 2 damage.",
        targeting: "enemy_unit",
      },
    }),
  );
  writeScript(
    "snipe",
    `function on_play(ctx, self, target)
  if target then ctx:damage(target, 2) end
end
`,
  );
  writeAsset("snipe");

  writeCard(
    "burst",
    unit("burst", {
      tags: ["meme"],
      basePower: 4,
      armor: 0,
      provision: 4,
      row: "ranged",
      ability: {
        trigger: "deploy",
        name: "Burst",
        description: "Deals 1 or 3 damage with meme allies.",
        targeting: "enemy_unit",
      },
    }),
  );
  writeScript(
    "burst",
    `function on_play(ctx, self, target)
  if not target then return end
  local amount = 1
  if ctx:count_units({ side = "ally", tag = "meme" }) >= 2 then amount = 3 end
  ctx:damage(target, amount)
end
`,
  );
  writeAsset("burst");

  registry = await loadPacksFromDir(root, { strict: true });
});

afterEach(() => {
  while (sessions.length > 0) {
    const session = sessions.pop();
    if (session) disposeMatch(session);
  }
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

async function createFixtureMatch(): Promise<MatchSession> {
  const session = await createMatch({
    registry,
    seed: "plain-unit-fixture",
    mode: "sandbox",
    firstPlayer: "p1",
    skipMulligan: true,
    p1: {
      leaderCardId: "fixture-pack:leader",
      cardIds: ["fixture-pack:tag-boost", "fixture-pack:shield-ally"],
    },
    p2: {
      leaderCardId: "fixture-pack:leader",
      cardIds: ["fixture-pack:snipe", "fixture-pack:burst"],
    },
  });
  sessions.push(session);
  return session;
}

describe("dedicated scripted-card fixtures for mechanics removed from plain starter units", () => {
  it("tag-conditional self boost still works through Lua", async () => {
    const m = await createFixtureMatch();
    spawnCard(m, { side: "p1", cardId: "fixture-pack:snipe", row: "ranged" });
    const card = spawnCard(m, {
      side: "p1",
      cardId: "fixture-pack:tag-boost",
      zone: "hand",
    });
    applyAction(m, "p1", {
      type: "play_card",
      cardInstanceId: card.instanceId,
      row: "melee",
    });
    expect(getObservation(m, "p1").p1.rows.melee[0]?.effectivePower).toBe(7);
  });

  it("ally shield plus power grant still works through Lua", async () => {
    const m = await createFixtureMatch();
    const ally = spawnCard(m, {
      side: "p1",
      cardId: "fixture-pack:snipe",
      row: "ranged",
    });
    const card = spawnCard(m, {
      side: "p1",
      cardId: "fixture-pack:shield-ally",
      zone: "hand",
    });
    applyAction(m, "p1", {
      type: "play_card",
      cardInstanceId: card.instanceId,
      row: "melee",
      target: { kind: "unit", instanceId: ally.instanceId },
    });
    const allyBoard = getObservation(m, "p1").p1.rows.ranged[0]!;
    expect(allyBoard.statuses.shield).toBe(true);
    expect(allyBoard.effectivePower).toBe(6);
  });

  it("targeted enemy damage still works through Lua", async () => {
    const m = await createFixtureMatch();
    const enemy = spawnCard(m, {
      side: "p2",
      cardId: "fixture-pack:burst",
      row: "melee",
    });
    const card = spawnCard(m, {
      side: "p1",
      cardId: "fixture-pack:snipe",
      zone: "hand",
    });
    applyAction(m, "p1", {
      type: "play_card",
      cardInstanceId: card.instanceId,
      row: "ranged",
      target: { kind: "unit", instanceId: enemy.instanceId },
    });
    expect(
      getObservation(m, "p1").p2.rows.melee.find(
        (unitCard) => unitCard.instanceId === enemy.instanceId,
      )?.effectivePower,
    ).toBe(2);
  });

  it("tag-scaled burst damage still works through Lua", async () => {
    const m = await createFixtureMatch();
    const enemy = spawnCard(m, {
      side: "p2",
      cardId: "fixture-pack:burst",
      row: "melee",
    });
    spawnCard(m, { side: "p1", cardId: "fixture-pack:burst", row: "ranged" });
    const card = spawnCard(m, {
      side: "p1",
      cardId: "fixture-pack:burst",
      zone: "hand",
    });
    applyAction(m, "p1", {
      type: "play_card",
      cardInstanceId: card.instanceId,
      row: "ranged",
      target: { kind: "unit", instanceId: enemy.instanceId },
    });
    expect(
      getObservation(m, "p1").p2.rows.melee.find(
        (unitCard) => unitCard.instanceId === enemy.instanceId,
      )?.effectivePower,
    ).toBe(1);
  });
});
