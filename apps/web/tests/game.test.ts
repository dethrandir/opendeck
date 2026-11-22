import { describe, expect, it } from "vitest";
import type {
  LegalAction,
  MatchEvent,
  MatchObservation,
  TargetSpec,
} from "@opendeck/shared";
import {
  assetUrl,
  describeEvent,
  findSelection,
  matchResultLabel,
  selectionTargets,
  selectionValidRows,
  targetKey,
  type Selection,
} from "../src/game.js";

function observation(
  patch: Partial<MatchObservation> = {},
): MatchObservation {
  return {
    matchId: "match-1",
    round: 1,
    turn: 0,
    phase: "playing",
    activeSide: "p1",
    viewerSide: "p1",
    winnerSide: null,
    turnActionTaken: false,
    cardPlayedThisTurn: false,
    rounds: [],
    p1: { displayName: "Mira", crowns: 0, hand: [] },
    p2: { displayName: "Kael", crowns: 0 },
    legalActions: [],
    recentEvents: [],
    ...patch,
  } as unknown as MatchObservation;
}

const playAction: Extract<LegalAction, { type: "play_card" }> = {
  type: "play_card",
  cardInstanceId: "card-1",
  cardName: "Trench Sniper",
  cardType: "unit",
  validRows: ["ranged"],
  requiresTarget: true,
  validTargets: [
    { kind: "unit", instanceId: "enemy-1", side: "p2", row: "melee" },
  ],
};

describe("web game helpers", () => {
  it("builds protected asset URLs and stable target keys", () => {
    expect(assetUrl("starter-chaos", "assets/images/gandalf.svg")).toBe(
      "/api/v1/assets/starter-chaos/assets/images/gandalf.svg",
    );
    const unit: TargetSpec = {
      kind: "unit",
      instanceId: "enemy-1",
      side: "p2",
      row: "melee",
    };
    const row: TargetSpec = { kind: "row", side: "p1", row: "ranged" };
    expect(targetKey(unit)).toBe("unit:enemy-1");
    expect(targetKey(row)).toBe("row:p1:ranged");
  });

  it("drops a selection once the server no longer offers that action", () => {
    const selection: Selection = {
      kind: "play",
      action: playAction,
      row: "ranged",
    };
    const live = observation({ legalActions: [playAction] });
    expect(findSelection(live, selection)?.kind).toBe("play");
    expect(
      findSelection(observation({ legalActions: [] }), selection),
    ).toBeNull();
    expect(selectionTargets(selection)).toHaveLength(1);
    expect(selectionValidRows(selection)).toEqual(["ranged"]);
  });

  it("labels results relative to the viewer, including spectator wins", () => {
    expect(matchResultLabel(observation({ winnerSide: "p1" }), "p1").title).toBe(
      "Victory",
    );
    expect(matchResultLabel(observation({ winnerSide: "p1" }), "p2").title).toBe(
      "Defeat",
    );
    expect(matchResultLabel(observation({ winnerSide: "draw" }), "p1").title).toBe(
      "A draw",
    );
    expect(
      matchResultLabel(observation({ winnerSide: "p2" }), "spectator").title,
    ).toBe("Kael wins");
  });

  it("keeps private draws out of the log and conjugates leader actions", () => {
    const cards = {
      "starter-chaos:iron-marshal": {
        id: "starter-chaos:iron-marshal",
        name: "Demir Mareşal",
      },
    } as never;
    const base: MatchEvent = {
      seq: 1,
      round: 1,
      turn: 1,
      actorSide: "p1",
      type: "leader_activated",
      payload: { cardId: "starter-chaos:iron-marshal" },
    };
    expect(
      describeEvent(base, observation(), "p1", cards),
    ).toBe("You call Demir Mareşal's leader ability.");
    expect(
      describeEvent(
        { ...base, type: "card_drawn" },
        observation(),
        "p1",
        cards,
      ),
    ).toBeNull();
  });
});
