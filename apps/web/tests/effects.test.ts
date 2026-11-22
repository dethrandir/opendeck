import { afterEach, describe, expect, it, vi } from "vitest";
import type { MatchEvent, MatchObservation } from "@opendeck/shared";
import {
  CueTimeline,
  deriveEffectCues,
  newestSeq,
} from "../src/effects/cues.js";
import {
  RARITY_ORDER,
  RARITY_PRESENTATION,
  rarityPresentation,
} from "../src/effects/rarity.js";
import {
  cardVoiceUrl,
  emoteSoundKey,
  synthPattern,
  vfxSoundKey,
} from "../src/effects/audio.js";
import {
  defaultPresentationSettings,
  getPresentationSettings,
  updatePresentationSettings,
} from "../src/effects/presentation.js";
import { parseTargetAttributes } from "../src/effects/useCardDrag.js";

function event(
  seq: number,
  type: MatchEvent["type"],
  payload: Record<string, unknown> = {},
  actorSide: "p1" | "p2" | null = "p1",
): MatchEvent {
  return { seq, round: 1, turn: 0, actorSide, type, payload };
}

function observation(patch: Partial<MatchObservation> = {}): MatchObservation {
  return {
    matchId: "m1",
    round: 1,
    turn: 0,
    phase: "playing",
    activeSide: "p1",
    viewerSide: "p1",
    turnActionTaken: false,
    cardPlayedThisTurn: false,
    rounds: [],
    p1: {
      displayName: "Mira",
      crowns: 0,
      totalPower: 4,
      rows: {
        melee: [
          {
            instanceId: "unit-1",
            cardId: "starter-chaos:gandalf",
            name: "Gandalf",
            type: "unit",
            rarity: "legendary",
            tags: [],
            owner: "p1",
            row: "melee",
            position: 0,
            basePower: 4,
            boost: 0,
            damage: 0,
            auraModifier: 0,
            effectivePower: 4,
            armor: 0,
            statuses: {},
            charges: 0,
            cooldown: 0,
            locked: false,
            zeal: false,
            canActivateOrder: false,
          },
        ],
        ranged: [],
      },
      rowPowers: { melee: 4, ranged: 0 },
      leader: {} as never,
      handCount: 0,
      deckCount: 0,
      graveyard: [],
      mulligansRemaining: 0,
      mulliganFinished: true,
    },
    p2: {
      displayName: "Kael",
      crowns: 0,
      totalPower: 0,
      rows: { melee: [], ranged: [] },
      rowPowers: { melee: 0, ranged: 0 },
      leader: {} as never,
      handCount: 0,
      deckCount: 0,
      graveyard: [],
      mulligansRemaining: 0,
      mulliganFinished: true,
    },
    legalActions: [],
    recentEvents: [],
    ...patch,
  } as unknown as MatchObservation;
}

describe("rarity presentation", () => {
  it("keeps four distinct static frame treatments with labels", () => {
    const frames = RARITY_ORDER.map((rarity) => RARITY_PRESENTATION[rarity]);
    expect(new Set(frames.map((entry) => entry.frame)).size).toBe(4);
    expect(new Set(frames.map((entry) => entry.label)).size).toBe(4);
    expect(new Set(frames.map((entry) => entry.mark)).size).toBe(4);
    expect(frames.map((entry) => entry.label)).toEqual([
      "Common",
      "Rare",
      "Epic",
      "Legendary",
    ]);
    expect(frames[0]!.glint).toBe("none");
    expect(frames[1]!.glint).toBe("short");
    expect(frames[2]!.glint).toBe("drift");
    expect(frames[3]!.glint).toBe("flourish");
  });

  it("falls back to the common treatment for unknown rarities", () => {
    expect(rarityPresentation("mythic").label).toBe("Common");
    expect(rarityPresentation(null).frame).toBe("matte");
  });
});

describe("synthesized table audio", () => {
  it("uses layered locally generated voices and never queues", () => {
    expect(synthPattern("card:play").length).toBeGreaterThanOrEqual(2);
    expect(synthPattern("leader:activate").length).toBeGreaterThanOrEqual(3);
    expect(synthPattern("emote:hype").length).toBeGreaterThanOrEqual(3);
    expect(synthPattern("card:play")[0]!.wave).toBe("sine");
  });

  it("falls back for unknown script sound keys", () => {
    expect(synthPattern("custom:nope")).toEqual(synthPattern("card:play"));
    expect(vfxSoundKey("meteor")).toBe("vfx:meteor");
    expect(vfxSoundKey("custom-burst")).toBe("card:play");
    expect(emoteSoundKey("taunt")).toBe("emote:taunt");
    expect(emoteSoundKey("unknown")).toBe("emote:react");
  });

  it("builds optional card voice URLs from public assets", () => {
    expect(
      cardVoiceUrl(
        "starter-chaos:gandalf",
        { assets: { sfxPlay: "assets/audio/gandalf play.mp3" } },
        "play",
      ),
    ).toBe("/api/v1/assets/starter-chaos/assets/audio/gandalf%20play.mp3");
    expect(
      cardVoiceUrl("starter-chaos:gandalf", { assets: {} }, "destroy"),
    ).toBeNull();
    expect(cardVoiceUrl("starter-chaos:gandalf", undefined, "active")).toBeNull();
  });
});

describe("presentation settings", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("defaults to low effects under reduced motion and full otherwise", () => {
    expect(defaultPresentationSettings(true)).toEqual({
      soundMuted: false,
      emotesMuted: false,
      effects: "low",
    });
    expect(defaultPresentationSettings(false)).toEqual({
      soundMuted: false,
      emotesMuted: false,
      effects: "full",
    });
  });

  it("keeps sound and emote art as independent toggles", () => {
    updatePresentationSettings({
      soundMuted: true,
      emotesMuted: false,
      effects: "low",
    });
    expect(getPresentationSettings()).toEqual({
      soundMuted: true,
      emotesMuted: false,
      effects: "low",
    });
    updatePresentationSettings({ emotesMuted: true });
    expect(getPresentationSettings()).toEqual({
      soundMuted: true,
      emotesMuted: true,
      effects: "low",
    });
    updatePresentationSettings({ soundMuted: false });
    expect(getPresentationSettings()).toEqual({
      soundMuted: false,
      emotesMuted: true,
      effects: "low",
    });
    updatePresentationSettings({ effects: "full" });
    expect(getPresentationSettings()).toEqual({
      soundMuted: false,
      emotesMuted: true,
      effects: "full",
    });
    updatePresentationSettings({ emotesMuted: false });
  });

  it("writes explicit choices to localStorage", () => {
    const memory = new Map<string, string>();
    const storage = {
      get length() {
        return memory.size;
      },
      clear: () => memory.clear(),
      getItem: (key: string) => memory.get(key) ?? null,
      key: (index: number) => [...memory.keys()][index] ?? null,
      removeItem: (key: string) => void memory.delete(key),
      setItem: (key: string, value: string) => void memory.set(key, value),
    } satisfies Storage;
    vi.stubGlobal("window", { localStorage: storage });
    updatePresentationSettings({
      soundMuted: true,
      emotesMuted: true,
      effects: "low",
    });
    expect(memory.get("opendeck.presentation.v1")).toBe(
      JSON.stringify({ soundMuted: true, emotesMuted: true, effects: "low" }),
    );
    updatePresentationSettings({ soundMuted: false, emotesMuted: false });
  });
});

describe("effect cue derivation", () => {
  const cards = {
    "starter-chaos:gandalf": {
      rarity: "legendary",
      assets: { portrait: "assets/images/gandalf.svg" },
    },
  } as never;

  it("maps public plays and reads rarity from the visible board", () => {
    const cues = deriveEffectCues(
      [event(1, "card_played", { instanceId: "unit-1", cardId: "starter-chaos:gandalf" })],
      observation(),
      cards,
    );
    expect(cues).toHaveLength(1);
    expect(cues[0]).toMatchObject({
      kind: "play",
      targetId: "unit-1",
      side: "p1",
      soundKey: "card:play",
      voiceTrigger: "play",
      rarity: { rarity: "legendary" },
    });
  });

  it("ignores hidden-information events", () => {
    const cues = deriveEffectCues(
      [
        event(1, "card_drawn", { cardId: "starter-chaos:gandalf" }, "p2"),
        event(2, "mulligan_card", { cardId: "starter-chaos:gandalf" }, "p2"),
        event(3, "card_spawned", { cardId: "starter-chaos:gandalf", zone: "hand" }, "p2"),
        event(4, "aura_updated", {}),
        event(5, "lua_log", { message: "secret" }),
        event(6, "lua_error", { message: "secret" }),
      ],
      observation(),
      cards,
    );
    expect(cues).toEqual([]);
  });

  it("maps script VFX and SFX, including unknown keys with fallback", () => {
    const cues = deriveEffectCues(
      [
        event(3, "vfx_emitted", {
          vfxType: "lightning",
          targetId: "unit-1",
        }),
        event(4, "sfx_played", { soundKey: "pack:custom-bell" }, "p2"),
        event(5, "round_ended", { winnerSide: "p1" }),
        event(6, "match_finished", {}),
      ],
      observation(),
      cards,
    );
    expect(cues.map((cue) => cue.kind)).toEqual(["vfx", "sfx", "round", "match"]);
    expect(cues[0]!.soundKey).toBe("vfx:lightning");
    expect(cues[0]!.intensity).toBe(1);
    expect(cues[1]!.soundKey).toBe("pack:custom-bell");
    expect(cues[2]!.intensity).toBe(1);
    expect(newestSeq([event(2, "round_started"), event(9, "turn_ended")])).toBe(9);
  });

  it("keeps a public play cue even before the board frame renders", () => {
    const cues = deriveEffectCues(
      [event(7, "card_played", { instanceId: "hidden", cardId: "starter-chaos:gandalf" }, "p2")],
      observation(),
      cards,
    );
    expect(cues[0]!.targetId).toBe("hidden");
    expect(cues[0]!.rarity.rarity).toBe("legendary");
  });
});


describe("cue timeline history suppression", () => {
  const cards = {} as never;
  const played = (seq: number): MatchEvent =>
    event(seq, "card_played", { instanceId: "unit-1", cardId: "starter-chaos:gandalf" });

  it("treats the first batch and a new match as history", () => {
    const timeline = new CueTimeline();
    const first = observation();
    expect(timeline.take(first, [played(1)], cards)).toEqual([]);
    expect(timeline.take(first, [played(1), played(2)], cards)).toHaveLength(1);

    const nextMatch = observation({ matchId: "m2" });
    expect(
      timeline.take(nextMatch, [played(3), played(4)], cards),
    ).toEqual([]);
    expect(
      timeline.take(nextMatch, [played(3), played(4), played(5)], cards),
    ).toHaveLength(1);
  });

  it("does not emit a cue for repeated observation broadcasts", () => {
    const timeline = new CueTimeline();
    const obs = observation();
    timeline.take(obs, [played(1)], cards);
    expect(timeline.take(obs, [played(1)], cards)).toEqual([]);
    timeline.reset();
    expect(timeline.take(obs, [played(1)], cards)).toEqual([]);
  });
});

describe("drop target attribute decoding", () => {
  it("requires full unit coordinates and accepts row keys", () => {
    expect(parseTargetAttributes("unit:u1", "p2", "ranged")).toEqual({
      kind: "unit",
      instanceId: "u1",
      side: "p2",
      row: "ranged",
    });
    expect(parseTargetAttributes("unit:u1", null, "ranged")).toBeNull();
    expect(parseTargetAttributes("unit:u1", "p2", "deck")).toBeNull();
    expect(parseTargetAttributes("row:p1:melee")).toEqual({
      kind: "row",
      side: "p1",
      row: "melee",
    });
    expect(parseTargetAttributes("row:p1:deck")).toBeNull();
    expect(parseTargetAttributes(null)).toBeNull();
  });
});
