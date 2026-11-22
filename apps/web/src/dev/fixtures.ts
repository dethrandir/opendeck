import type {
  CardRarity,
  LegalAction,
  MatchEvent,
  MatchObservation,
  ObservedAbility,
  ObservedBoardCard,
  ObservedHandCard,
  ObservedLeader,
  StatusMap,
} from "@opendeck/shared";
import type { CardDefinitionIndex, Selection } from "../game.js";
import type { EmoteBubble, EmoteWithPack } from "../store.js";

const PORTRAIT_ROOT = "assets/images";
const EMOTE_ROOT = "assets/emotes";

function portrait(name: string): { portrait: string } {
  return { portrait: `${PORTRAIT_ROOT}/${name}.svg` };
}

function statuses(overrides: Partial<StatusMap> = {}): StatusMap {
  return {
    locked: false,
    shield: false,
    bleeding: 0,
    vitality: 0,
    doomed: false,
    immune: false,
    spy: false,
    resilience: false,
    ...overrides,
  };
}

/**
 * The identity, art, stats and ability text below are copied from the checked-in
 * starter pack. `tests/gallery-fixtures.test.ts` compares them to the pack JSON
 * so a content change cannot silently drift the bench.
 */
const FIXTURE_ABILITIES: Record<string, ObservedAbility> = {
  "starter-chaos:troll-spy": {
    trigger: "deploy",
    name: "İstihbarat Sızdır",
    description:
      "Casus (Spy): Rakibin sahasına 3 güçle iner; sen destenden 1 kart çekersin.",
    targeting: "none",
  },
  "starter-chaos:harry-potter": {
    trigger: "deploy",
    name: "Görünmezlik Pelerini",
    description:
      "Kendine Hedef Alınamaz (Immune) ve Kalkan (Shield) kazanır; rastgele bir rakip birime 2 hasar verir.",
    targeting: "none",
  },
  "starter-chaos:gandalf": {
    trigger: "deploy",
    name: "You Shall Not Pass!",
    description:
      "Rakibin Ön Hattındaki (Melee) en güçlü birime 3 hasar verir ve onu Kilitler (Lock).",
    targeting: "none",
  },
  "starter-chaos:julius-caesar": {
    trigger: "order",
    name: "Lejyon Düzeni",
    description:
      "Hedef müttefik birime +2 güç verir; hedef 'historical' ise +1 Zırh ekler. (Cooldown: 2)",
    targeting: "ally_unit",
    charges: 0,
    cooldown: 2,
    zeal: false,
  },
};

function ability(cardId: string): ObservedAbility | undefined {
  return FIXTURE_ABILITIES[cardId];
}

/** Public card definitions used by cue rarity lookup and the battle log. */
export const FIXTURE_CARDS: CardDefinitionIndex = {
  "starter-chaos:red-guard": {
    id: "starter-chaos:red-guard",
    name: "Kızıl Muhafız",
    type: "unit",
    rarity: "common",
    tags: ["historical", "soviet"],
    keywords: [],
    basePower: 6,
    armor: 1,
    provision: 6,
    row: "melee",
    assets: portrait("red-guard"),
  },
  "starter-chaos:julius-caesar": {
    id: "starter-chaos:julius-caesar",
    name: "Jül Sezar",
    type: "unit",
    rarity: "epic",
    tags: ["historical", "roman"],
    keywords: [],
    basePower: 5,
    armor: 1,
    provision: 8,
    row: "melee",
    ability: ability("starter-chaos:julius-caesar"),
    assets: portrait("julius-caesar"),
  },
  "starter-chaos:troll-spy": {
    id: "starter-chaos:troll-spy",
    name: "Köstebek Trol",
    type: "unit",
    rarity: "rare",
    tags: ["meme", "spy"],
    keywords: ["spy"],
    basePower: 3,
    armor: 0,
    provision: 7,
    row: "any",
    ability: ability("starter-chaos:troll-spy"),
    assets: portrait("troll-spy"),
  },
  "starter-chaos:harry-potter": {
    id: "starter-chaos:harry-potter",
    name: "Harry Potter",
    type: "unit",
    rarity: "epic",
    tags: ["fantasy", "wizard"],
    keywords: [],
    basePower: 4,
    armor: 0,
    provision: 8,
    row: "ranged",
    ability: ability("starter-chaos:harry-potter"),
    assets: portrait("harry-potter"),
  },
  "starter-chaos:gandalf": {
    id: "starter-chaos:gandalf",
    name: "Gri Gandalf",
    type: "unit",
    rarity: "legendary",
    tags: ["fantasy", "wizard"],
    keywords: [],
    basePower: 6,
    armor: 0,
    provision: 11,
    row: "ranged",
    ability: ability("starter-chaos:gandalf"),
    assets: portrait("gandalf"),
  },
};

const RARITY_CARD: Record<
  CardRarity,
  {
    cardId: string;
    name: string;
    art: string;
    power: number;
    provision: number;
    armor: number;
  }
> = {
  common: {
    cardId: "starter-chaos:red-guard",
    name: "Kızıl Muhafız",
    art: "red-guard",
    power: 6,
    provision: 6,
    armor: 1,
  },
  rare: {
    cardId: "starter-chaos:troll-spy",
    name: "Köstebek Trol",
    art: "troll-spy",
    power: 3,
    provision: 7,
    armor: 0,
  },
  epic: {
    cardId: "starter-chaos:harry-potter",
    name: "Harry Potter",
    art: "harry-potter",
    power: 4,
    provision: 8,
    armor: 0,
  },
  legendary: {
    cardId: "starter-chaos:gandalf",
    name: "Gri Gandalf",
    art: "gandalf",
    power: 6,
    provision: 11,
    armor: 0,
  },
};

export const RARITY_FIXTURES: Array<{
  rarity: CardRarity;
  label: string;
  frame: string;
  card: ObservedBoardCard;
}> = (["common", "rare", "epic", "legendary"] as const).map((rarity) => {
  const entry = RARITY_CARD[rarity];
  const frames = {
    common: "matte",
    rare: "etched",
    epic: "layered",
    legendary: "ornate",
  } as const;
  return {
    rarity,
    label: entry.name,
    frame: frames[rarity],
    card: boardCard({
      instanceId: `preview-${rarity}`,
      cardId: entry.cardId,
      name: entry.name,
      rarity,
      row: rarity === "common" ? "melee" : "ranged",
      basePower: entry.power,
      owner: "p1",
      position: 0,
      art: entry.art,
      armor: entry.armor,
    }),
  };
});

export const RARITY_PREVIEW_CARDS = Object.fromEntries(
  RARITY_FIXTURES.map((entry) => [entry.rarity, entry.card]),
) as Record<CardRarity, ObservedBoardCard>;

interface BoardCardInput {
  instanceId: string;
  cardId: string;
  name: string;
  rarity: CardRarity;
  row: "melee" | "ranged";
  basePower: number;
  owner: "p1" | "p2";
  position: number;
  art: string;
  damage?: number;
  boost?: number;
  armor?: number;
  statuses?: Partial<StatusMap>;
  ability?: ObservedBoardCard["ability"];
}

function boardCard(input: BoardCardInput): ObservedBoardCard {
  const damage = input.damage ?? 0;
  const boost = input.boost ?? 0;
  return {
    instanceId: input.instanceId,
    cardId: input.cardId,
    name: input.name,
    type: "unit",
    rarity: input.rarity,
    tags: FIXTURE_CARDS[input.cardId]?.tags ?? [],
    owner: input.owner,
    row: input.row,
    position: input.position,
    basePower: input.basePower,
    boost,
    damage,
    auraModifier: 0,
    effectivePower: Math.max(0, input.basePower + boost - damage),
    armor: input.armor ?? 0,
    statuses: statuses(input.statuses),
    charges: 0,
    cooldown: 0,
    locked: false,
    zeal: false,
    canActivateOrder: false,
    ability: input.ability ?? ability(input.cardId),
    assets: portrait(input.art),
  };
}

function handCard(
  instanceId: string,
  rarity: CardRarity,
  row: "melee" | "ranged" | "any",
): ObservedHandCard {
  const entry = RARITY_CARD[rarity];
  return {
    instanceId,
    cardId: entry.cardId,
    name: entry.name,
    type: "unit",
    rarity,
    tags: FIXTURE_CARDS[entry.cardId]?.tags ?? [],
    keywords: FIXTURE_CARDS[entry.cardId]?.keywords ?? [],
    basePower: entry.power,
    armor: entry.armor,
    provision: entry.provision,
    row,
    ability: ability(entry.cardId),
    assets: portrait(entry.art),
  };
}

function leader(
  instanceId: string,
  cardId: string,
  name: string,
  art: string,
  tags: string[],
  abilityName: string,
  abilityDescription: string,
  targeting: "ally_unit" | "enemy_unit",
  charges: number,
): ObservedLeader {
  return {
    instanceId,
    cardId,
    name,
    rarity: "legendary",
    tags,
    provisionBonus: 15,
    ability: {
      trigger: "order",
      name: abilityName,
      description: abilityDescription,
      targeting,
      charges,
      zeal: true,
    },
    charges,
    cooldown: 0,
    available: true,
    assets: portrait(art),
  };
}

export const TARGET_UNIT = {
  kind: "unit" as const,
  instanceId: "p2-ranged-legendary",
  side: "p2" as const,
  row: "ranged" as const,
  cardName: "Gri Gandalf",
};

export const TARGET_ROW = {
  kind: "row" as const,
  side: "p2" as const,
  row: "melee" as const,
};

export const FIXTURE_ACTIONS: LegalAction[] = [
  {
    type: "play_card",
    cardInstanceId: "p1-hand-legendary",
    cardName: "Gri Gandalf",
    cardType: "unit",
    validRows: ["ranged"],
    requiresTarget: true,
    validTargets: [TARGET_UNIT, TARGET_ROW],
  },
  {
    type: "use_order",
    sourceInstanceId: "p1-melee-caesar",
    cardName: "Jül Sezar",
    requiresTarget: true,
    validTargets: [TARGET_UNIT],
  },
  {
    type: "use_leader",
    cardName: "Demir Mareşal",
    requiresTarget: true,
    validTargets: [TARGET_ROW],
  },
  { type: "pass" },
  { type: "end_turn" },
];

export const FIXTURE_OBSERVATION: MatchObservation = {
  matchId: "kitchen-sink-fixture",
  round: 1,
  turn: 3,
  phase: "playing",
  activeSide: "p1",
  viewerSide: "p1",
  turnActionTaken: false,
  cardPlayedThisTurn: false,
  rounds: [{ round: 1, p1Power: 9, p2Power: 9, winnerSide: "tie" }],
  p1: {
    side: "p1",
    displayName: "You",
    crowns: 1,
    passed: false,
    totalPower: 15,
    rowPowers: { melee: 11, ranged: 4 },
    rows: {
      melee: [
        boardCard({
          instanceId: "p1-melee-common",
          cardId: "starter-chaos:red-guard",
          name: "Kızıl Muhafız",
          rarity: "common",
          row: "melee",
          basePower: 6,
          owner: "p1",
          position: 0,
          art: "red-guard",
          armor: 1,
        }),
        boardCard({
          instanceId: "p1-melee-caesar",
          cardId: "starter-chaos:julius-caesar",
          name: "Jül Sezar",
          rarity: "epic",
          row: "melee",
          basePower: 5,
          owner: "p1",
          position: 1,
          art: "julius-caesar",
          armor: 1,
        }),
      ],
      ranged: [
        boardCard({
          instanceId: "p1-ranged-epic",
          cardId: "starter-chaos:harry-potter",
          name: "Harry Potter",
          rarity: "epic",
          row: "ranged",
          basePower: 4,
          owner: "p1",
          position: 0,
          art: "harry-potter",
          statuses: { shield: true },
        }),
      ],
    },
    leader: leader(
      "leader-p1",
      "starter-chaos:iron-marshal",
      "Demir Mareşal",
      "iron-marshal",
      ["historical", "leader"],
      "Demir Takviye",
      "Hedef müttefik birime +3 güç ve 2 Zırh verir. (2 Şarj)",
      "ally_unit",
      2,
    ),
    handCount: 4,
    hand: [
      handCard("p1-hand-common", "common", "melee"),
      handCard("p1-hand-rare", "rare", "any"),
      handCard("p1-hand-epic", "epic", "ranged"),
      handCard("p1-hand-legendary", "legendary", "ranged"),
    ],
    deckCount: 17,
    graveyard: [],
    mulligansRemaining: 0,
    mulliganFinished: true,
  },
  p2: {
    side: "p2",
    displayName: "Rival",
    crowns: 0,
    passed: false,
    totalPower: 9,
    rowPowers: { melee: 3, ranged: 6 },
    rows: {
      melee: [
        boardCard({
          instanceId: "p2-melee-rare",
          cardId: "starter-chaos:troll-spy",
          name: "Köstebek Trol",
          rarity: "rare",
          row: "melee",
          basePower: 3,
          owner: "p2",
          position: 0,
          art: "troll-spy",
          statuses: { spy: true },
        }),
      ],
      ranged: [
        boardCard({
          instanceId: "p2-ranged-legendary",
          cardId: "starter-chaos:gandalf",
          name: "Gri Gandalf",
          rarity: "legendary",
          row: "ranged",
          basePower: 6,
          owner: "p2",
          position: 0,
          art: "gandalf",
        }),
      ],
    },
    leader: leader(
      "leader-p2",
      "starter-chaos:archmage-troll",
      "Kaos Büyücüsü",
      "archmage-troll",
      ["fantasy", "meme", "wizard", "leader"],
      "Kaos Kıvılcımı",
      "Hedef rakip birime 3 hasar verir. Hedef yok olursa 1 kart çekersin. (1 Şarj)",
      "enemy_unit",
      1,
    ),
    handCount: 6,
    deckCount: 15,
    graveyard: [],
    mulligansRemaining: 0,
    mulliganFinished: true,
  },
  legalActions: FIXTURE_ACTIONS,
  recentEvents: [],
};

export function selectionFor(mode: "card" | "order" | "leader"): Selection | null {
  if (mode === "card") {
    const action = FIXTURE_ACTIONS.find(
      (entry): entry is Extract<LegalAction, { type: "play_card" }> =>
        entry.type === "play_card",
    );
    return action ? { kind: "play", action } : null;
  }
  if (mode === "order") {
    const action = FIXTURE_ACTIONS.find(
      (entry): entry is Extract<LegalAction, { type: "use_order" }> =>
        entry.type === "use_order",
    );
    return action ? { kind: "order", action } : null;
  }
  const action = FIXTURE_ACTIONS.find(
    (entry): entry is Extract<LegalAction, { type: "use_leader" }> =>
      entry.type === "use_leader",
  );
  return action ? { kind: "leader", action } : null;
}

export const FIXTURE_EVENTS: MatchEvent[] = [
  {
    seq: 0,
    round: 1,
    turn: 0,
    actorSide: null,
    type: "match_started",
    payload: {},
  },
  {
    seq: 1,
    round: 1,
    turn: 0,
    actorSide: null,
    type: "round_started",
    payload: {},
  },
  {
    seq: 2,
    round: 1,
    turn: 1,
    actorSide: "p1",
    type: "card_played",
    payload: {
      cardId: "starter-chaos:red-guard",
      instanceId: "p1-melee-common",
      row: "melee",
    },
  },
  {
    seq: 3,
    round: 1,
    turn: 1,
    actorSide: "p2",
    type: "card_played",
    payload: {
      cardId: "starter-chaos:troll-spy",
      instanceId: "p2-melee-rare",
      row: "melee",
    },
  },
  {
    seq: 4,
    round: 1,
    turn: 2,
    actorSide: "p1",
    type: "card_played",
    payload: {
      cardId: "starter-chaos:harry-potter",
      instanceId: "p1-ranged-epic",
      row: "ranged",
    },
  },
  {
    seq: 5,
    round: 1,
    turn: 2,
    actorSide: "p2",
    type: "card_played",
    payload: {
      cardId: "starter-chaos:gandalf",
      instanceId: "p2-ranged-legendary",
      row: "ranged",
    },
  },
];

export const FIRST_FIXTURE_SEQ = FIXTURE_EVENTS.length;

export const COMBAT_CARD: ObservedBoardCard = boardCard({
  instanceId: "combat-card",
  cardId: "starter-chaos:harry-potter",
  name: "Harry Potter",
  rarity: "epic",
  row: "ranged",
  basePower: 6,
  owner: "p1",
  position: 0,
  art: "harry-potter",
});

export const FLIGHT_CARD: ObservedHandCard = handCard(
  "flight-card",
  "epic",
  "ranged",
);

export const FLIGHT_FROM: MatchObservation = {
  ...FIXTURE_OBSERVATION,
  matchId: "kitchen-sink-flight",
  p1: {
    ...FIXTURE_OBSERVATION.p1,
    handCount: 1,
    hand: [FLIGHT_CARD],
    rows: {
      melee: [],
      ranged: [],
    },
    rowPowers: { melee: 0, ranged: 0 },
    totalPower: 0,
  },
};

export const FLIGHT_TO: MatchObservation = {
  ...FLIGHT_FROM,
  p1: {
    ...FLIGHT_FROM.p1,
    handCount: 0,
    hand: [],
    rows: {
      melee: [],
      ranged: [
        boardCard({
          instanceId: "flight-card",
          cardId: "starter-chaos:harry-potter",
          name: "Harry Potter",
          rarity: "epic",
          row: "ranged",
          basePower: 4,
          owner: "p1",
          position: 0,
          art: "harry-potter",
        }),
      ],
    },
    rowPowers: { melee: 0, ranged: 4 },
    totalPower: 4,
  },
};

export const FIXTURE_EMOTES: EmoteWithPack[] = [
  {
    id: "starter-chaos:heheheha",
    packId: "starter-chaos",
    name: "HEHEHEHA",
    image: `${EMOTE_ROOT}/heheheha.svg`,
    text: "HEHEHEHA!",
    tone: "taunt",
  },
  {
    id: "starter-chaos:cry",
    packId: "starter-chaos",
    name: "Ağlama",
    image: `${EMOTE_ROOT}/cry.svg`,
    text: "Ühü ühü...",
    tone: "taunt",
  },
  {
    id: "starter-chaos:sus",
    packId: "starter-chaos",
    name: "Şüpheli",
    image: `${EMOTE_ROOT}/sus.svg`,
    text: "Hmm... şüpheli.",
    tone: "react",
  },
  {
    id: "starter-chaos:gigabrain",
    packId: "starter-chaos",
    name: "200 IQ",
    image: `${EMOTE_ROOT}/gigabrain.svg`,
    text: "200 IQ Hamle!",
    tone: "hype",
  },
  {
    id: "starter-chaos:gg",
    packId: "starter-chaos",
    name: "GG WP",
    image: `${EMOTE_ROOT}/gg.svg`,
    text: "GG WP!",
    tone: "friendly",
  },
];

export const INITIAL_EMOTE_BUBBLES: EmoteBubble[] = [
  {
    id: "fixture-emote-opponent",
    side: "p2",
    senderName: "Rival",
    emoteId: "starter-chaos:heheheha",
    createdAt: 0,
  },
];

export function fixtureEvent(
  seq: number,
  type: MatchEvent["type"],
  payload: Record<string, unknown> = {},
  actorSide: "p1" | "p2" | null = "p1",
): MatchEvent {
  return {
    seq,
    round: 1,
    turn: 3,
    actorSide,
    type,
    payload,
  };
}
