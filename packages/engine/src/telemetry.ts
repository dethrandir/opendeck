import type {
  CardTelemetry,
  MatchResult,
  MatchTelemetrySummary,
  PlayerSide,
  PlayerTelemetry,
} from "@opendeck/shared";
import type { MatchState } from "./types.js";

function sideResult(
  winnerSide: MatchState["winnerSide"],
  side: PlayerSide,
): MatchResult {
  if (winnerSide === "draw" || winnerSide === null) return "draw";
  return winnerSide === side ? "win" : "loss";
}

function buildPlayerTelemetry(
  state: MatchState,
  side: PlayerSide,
): PlayerTelemetry {
  const tel = state.telemetry[side];
  const cardStats: CardTelemetry[] = [];
  for (const [cardId, stat] of tel.cardStats) {
    cardStats.push({
      cardId,
      timesPlayed: stat.timesPlayed,
      damageDealt: stat.damageDealt,
      boostGiven: stat.boostGiven,
    });
  }

  return {
    side,
    deckId: state.sides[side].deckId,
    leaderCardId: state.sides[side].leader.definition.id,
    roundsWon: Math.min(2, tel.roundsWon) as 0 | 1 | 2,
    roundsLost: Math.min(2, tel.roundsLost) as 0 | 1 | 2,
    highestRoundPower: tel.highestRoundPower,
    damageDealt: tel.damageDealt,
    boostGiven: tel.boostGiven,
    cardsPlayed: tel.cardsPlayed,
    emotesSent: tel.emotesSent,
    result: sideResult(state.winnerSide, side),
    cardStats,
  };
}

export function extractMatchTelemetry(state: MatchState): MatchTelemetrySummary {
  return {
    matchId: state.matchId,
    mode: state.mode,
    status: state.phase === "finished" ? "finished" : "active",
    winnerSide: state.winnerSide,
    rounds: state.rounds.map((r) => ({ ...r })),
    players: {
      p1: buildPlayerTelemetry(state, "p1"),
      p2: buildPlayerTelemetry(state, "p2"),
    },
    events: [...state.events],
    startedAt: state.startedAt,
    finishedAt: state.finishedAt,
  };
}
