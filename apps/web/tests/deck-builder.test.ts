import { describe, expect, it } from "vitest";
import type {
  CardDefinition,
  LeaderCardDefinition,
  UnitCardDefinition,
} from "@opendeck/shared";
import {
  catalogTags,
  deckSummary,
  filterCatalog,
  maxCopiesFor,
  validateDeckDraft,
} from "../src/deck-builder.js";

function unit(
  id: string,
  overrides: Partial<UnitCardDefinition> = {},
): UnitCardDefinition {
  return {
    id: `test:${id}`,
    name: id,
    rarity: "common",
    tags: [],
    keywords: [],
    ability: {
      trigger: "none",
      name: "Plain",
      description: "",
      targeting: "none",
    },
    assets: { portrait: `${id}.png` },
    type: "unit",
    basePower: 4,
    armor: 0,
    provision: 5,
    row: "melee",
    ...overrides,
  };
}

function leader(
  id: string,
  overrides: Partial<LeaderCardDefinition> = {},
): LeaderCardDefinition {
  return {
    id: `test:${id}`,
    name: id,
    rarity: "legendary",
    tags: ["leader"],
    keywords: [],
    ability: {
      trigger: "order",
      name: "Command",
      description: "",
      targeting: "none",
    },
    assets: { portrait: `${id}.png` },
    type: "leader",
    provisionBonus: 15,
    ...overrides,
  };
}

const cards: Record<string, CardDefinition> = Object.fromEntries(
  [
    unit("red-guard", {
      name: "Red Guard",
      tags: ["historical", "soviet"],
      provision: 4,
    }),
    unit("trench-sniper", {
      name: "Trench Sniper",
      tags: ["historical"],
      rarity: "rare",
      provision: 5,
    }),
    unit("gandalf", {
      name: "Gandalf",
      tags: ["fantasy", "wizard"],
      rarity: "legendary",
      provision: 11,
    }),
    unit("gigachad", {
      name: "Gigachad",
      tags: ["meme"],
      rarity: "epic",
      provision: 9,
    }),
    unit("field-medic", {
      name: "Field Medic",
      tags: ["historical", "support"],
      provision: 3,
    }),
    unit("shield-knight", {
      name: "Shield Knight",
      tags: ["fantasy"],
      provision: 4,
    }),
    unit("keyboard-warrior", {
      name: "Keyboard Warrior",
      tags: ["meme"],
      provision: 4,
    }),
    unit("vampire-lord", {
      name: "Vampire Lord",
      tags: ["fantasy"],
      rarity: "rare",
      provision: 6,
    }),
    unit("coffee-buff", {
      name: "Coffee Buff",
      tags: ["meme"],
      provision: 2,
    }),
    leader("iron-marshal", { name: "Iron Marshal", tags: ["historical", "leader"] }),
    leader("archmage-troll", {
      name: "Archmage Troll",
      tags: ["fantasy", "meme", "leader"],
      provisionBonus: 20,
    }),
  ].map((card) => [card.id, card]),
);

const legalFifteen = [
  "test:red-guard",
  "test:red-guard",
  "test:trench-sniper",
  "test:trench-sniper",
  "test:gandalf",
  "test:gigachad",
  "test:field-medic",
  "test:field-medic",
  "test:shield-knight",
  "test:shield-knight",
  "test:keyboard-warrior",
  "test:keyboard-warrior",
  "test:vampire-lord",
  "test:vampire-lord",
  "test:coffee-buff",
];

describe("maxCopiesFor", () => {
  it("allows one copy of gold rarities and two of bronze rarities", () => {
    expect(maxCopiesFor("legendary")).toBe(1);
    expect(maxCopiesFor("epic")).toBe(1);
    expect(maxCopiesFor("rare")).toBe(2);
    expect(maxCopiesFor("common")).toBe(2);
  });
});

describe("catalogTags", () => {
  it("collects unique player-facing tags without leader-only tags", () => {
    expect(catalogTags(cards)).toEqual([
      "fantasy",
      "historical",
      "meme",
      "soviet",
      "support",
      "wizard",
    ]);
  });
});

describe("filterCatalog", () => {
  it("searches names and tags case-insensitively and excludes leaders", () => {
    const byName = filterCatalog(cards, { query: "GANDALF" });
    expect(byName.map((card) => card.id)).toEqual(["test:gandalf"]);

    const byTag = filterCatalog(cards, { query: "soviet" });
    expect(byTag.map((card) => card.id)).toEqual(["test:red-guard"]);
  });

  it("filters by rarity and tag together", () => {
    const result = filterCatalog(cards, {
      rarity: "legendary",
      tag: "fantasy",
    });
    expect(result.map((card) => card.id)).toEqual(["test:gandalf"]);
  });

  it("returns every non-leader card for an empty filter", () => {
    expect(filterCatalog(cards, {}).map((card) => card.id)).toEqual([
      "test:red-guard",
      "test:trench-sniper",
      "test:gandalf",
      "test:gigachad",
      "test:field-medic",
      "test:shield-knight",
      "test:keyboard-warrior",
      "test:vampire-lord",
      "test:coffee-buff",
    ]);
  });
});

describe("deckSummary", () => {
  it("reports card count, provisions and the leader's bonus budget", () => {
    const summary = deckSummary(
      {
        leaderCardId: "test:archmage-troll",
        cardIds: ["test:red-guard", "test:red-guard", "test:gandalf"],
      },
      cards,
    );
    expect(summary.totalCards).toBe(3);
    expect(summary.totalProvision).toBe(19);
    expect(summary.provisionBudget).toBe(170);
    expect(summary.remainingProvision).toBe(151);
    expect(summary.leader?.id).toBe("test:archmage-troll");
  });

  it("ignores unknown cards and reports them as unknown", () => {
    const summary = deckSummary(
      { leaderCardId: "test:iron-marshal", cardIds: ["test:missing"] },
      cards,
    );
    expect(summary.totalCards).toBe(1);
    expect(summary.totalProvision).toBe(0);
    expect(summary.unknownCardIds).toEqual(["test:missing"]);
  });
});

describe("validateDeckDraft", () => {
  it("accepts a legal fifteen-card deck", () => {
    const result = validateDeckDraft(
      { leaderCardId: "test:iron-marshal", cardIds: legalFifteen },
      cards,
    );
    expect(result.errors).toEqual([]);
  });

  it("reports a missing leader, too few cards and excess provision together", () => {
    const expensiveCards: Record<string, CardDefinition> = {
      ...cards,
      "test:leviathan": unit("leviathan", {
        provision: 151,
        rarity: "legendary",
      }),
    };
    const result = validateDeckDraft(
      {
        leaderCardId: "",
        cardIds: ["test:leviathan"],
      },
      expensiveCards,
    );
    expect(result.errors.map((error) => error.code)).toEqual(
      expect.arrayContaining([
        "UNKNOWN_LEADER",
        "MIN_CARDS",
        "PROVISION_EXCEEDED",
      ]),
    );
  });

  it("rejects a leader placed in the card list", () => {
    const result = validateDeckDraft(
      {
        leaderCardId: "test:iron-marshal",
        cardIds: ["test:archmage-troll"],
      },
      cards,
    );
    expect(result.errors.map((error) => error.code)).toContain("LEADER_IN_DECK");
  });

  it("rejects too many copies of the same card", () => {
    const result = validateDeckDraft(
      {
        leaderCardId: "test:iron-marshal",
        cardIds: [...legalFifteen, "test:red-guard"],
      },
      cards,
    );
    expect(result.errors.map((error) => error.code)).toContain(
      "COPY_LIMIT_EXCEEDED",
    );
  });

  it("rejects unknown cards", () => {
    const result = validateDeckDraft(
      {
        leaderCardId: "test:iron-marshal",
        cardIds: [...legalFifteen.slice(0, 14), "test:missing"],
      },
      cards,
    );
    expect(result.errors.map((error) => error.code)).toContain("UNKNOWN_CARD");
  });
});
