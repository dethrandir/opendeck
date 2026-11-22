import crypto from "node:crypto";
import {
  applyAction,
  createMatch,
  disposeMatch,
  EngineError,
  getLogs,
  getObservation,
  spawnCard,
  type MatchSession,
} from "@opendeck/engine";
import type {
  BoardRow,
  BotDifficulty,
  MatchActionInput,
  PlayerSide,
  SandboxLogEntry,
  SandboxMode,
  SandboxStateResponse,
} from "@opendeck/shared";
import { chooseBotAction } from "./bot-ai.js";
import type { DeckService } from "./deck-service.js";
import { OrchestratorError } from "./match-orchestrator.js";
import type { PackService } from "./pack-service.js";

interface SandboxEntry {
  matchId: string;
  ownerUserId: string;
  mode: SandboxMode;
  botStrategy: BotDifficulty;
  p1DeckId: string;
  p2DeckId: string;
  session: MatchSession;
}

export class SandboxService {
  private readonly sessions = new Map<string, SandboxEntry>();

  constructor(
    private readonly packService: PackService,
    private readonly deckService: DeckService,
  ) {}

  async create(
    ownerUserId: string,
    input: {
      mode: SandboxMode;
      p1DeckId?: string;
      p2DeckId?: string;
      seed?: string;
      skipMulligan: boolean;
      botStrategy?: BotDifficulty;
    },
  ): Promise<SandboxStateResponse> {
    const matchId = `sandbox_${crypto.randomUUID()}`;
    const p1DeckId = input.p1DeckId ?? this.pickDefaultDeckId(0);
    const p2DeckId = input.p2DeckId ?? this.pickDefaultDeckId(1);

    const session = await this.buildSession(
      matchId,
      ownerUserId,
      p1DeckId,
      p2DeckId,
      input.seed,
      input.skipMulligan,
    );

    const entry: SandboxEntry = {
      matchId,
      ownerUserId,
      mode: input.mode,
      botStrategy: input.botStrategy ?? "heuristic",
      p1DeckId,
      p2DeckId,
      session,
    };
    this.sessions.set(matchId, entry);

    if (input.mode === "vs_bot") {
      this.runBotIfNeeded(entry);
    }

    return this.buildStateResponse(entry);
  }

  getState(matchId: string, ownerUserId: string): SandboxStateResponse {
    const entry = this.requireOwned(matchId, ownerUserId);
    return this.buildStateResponse(entry);
  }

  submitAction(
    matchId: string,
    ownerUserId: string,
    side: PlayerSide,
    action: MatchActionInput,
  ): SandboxStateResponse {
    const entry = this.requireOwned(matchId, ownerUserId);
    if (entry.mode === "vs_bot" && side === "p2") {
      throw new OrchestratorError(
        400,
        "BOT_CONTROLLED_SIDE",
        "In vs_bot sandbox mode, p2 is controlled by the bot",
      );
    }

    try {
      applyAction(entry.session, side, action);
    } catch (err) {
      if (err instanceof EngineError) {
        throw new OrchestratorError(400, err.code, err.message);
      }
      throw err;
    }

    if (entry.mode === "vs_bot" && entry.session.phase !== "finished") {
      this.runBotIfNeeded(entry);
    }

    return this.buildStateResponse(entry);
  }

  spawn(
    matchId: string,
    ownerUserId: string,
    input: {
      side: PlayerSide;
      cardId: string;
      zone: "board" | "hand";
      row?: BoardRow;
    },
  ): SandboxStateResponse {
    const entry = this.requireOwned(matchId, ownerUserId);
    const cardDef = this.packService.getRegistry().cards.get(input.cardId);
    if (!cardDef) {
      throw new OrchestratorError(
        404,
        "UNKNOWN_CARD",
        `Unknown card: ${input.cardId}`,
      );
    }

    let resolvedRow = input.row;
    if (input.zone === "board" && !resolvedRow) {
      if ("row" in cardDef && (cardDef.row === "melee" || cardDef.row === "ranged")) {
        resolvedRow = cardDef.row;
      } else {
        resolvedRow = "melee";
      }
    }

    try {
      spawnCard(entry.session, {
        side: input.side,
        cardId: input.cardId,
        zone: input.zone,
        row: resolvedRow,
        triggerOnPlay: true,
      });
    } catch (err) {
      if (err instanceof EngineError) {
        throw new OrchestratorError(400, err.code, err.message);
      }
      throw err;
    }

    return this.buildStateResponse(entry);
  }

  async reset(
    matchId: string,
    ownerUserId: string,
    input: {
      p1DeckId?: string;
      p2DeckId?: string;
      seed?: string;
      skipMulligan: boolean;
      botStrategy?: BotDifficulty;
    },
  ): Promise<SandboxStateResponse> {
    const entry = this.requireOwned(matchId, ownerUserId);
    const p1DeckId = input.p1DeckId ?? entry.p1DeckId;
    const p2DeckId = input.p2DeckId ?? entry.p2DeckId;

    disposeMatch(entry.session);
    entry.p1DeckId = p1DeckId;
    entry.p2DeckId = p2DeckId;
    entry.botStrategy = input.botStrategy ?? entry.botStrategy;
    entry.session = await this.buildSession(
      matchId,
      ownerUserId,
      p1DeckId,
      p2DeckId,
      input.seed,
      input.skipMulligan,
    );

    if (entry.mode === "vs_bot") {
      this.runBotIfNeeded(entry);
    }

    return this.buildStateResponse(entry);
  }

  getLogs(matchId: string, ownerUserId: string): SandboxLogEntry[] {
    const entry = this.requireOwned(matchId, ownerUserId);
    return getLogs(entry.session);
  }

  disposeAll(): void {
    for (const entry of this.sessions.values()) {
      disposeMatch(entry.session);
    }
    this.sessions.clear();
  }

  private async buildSession(
    matchId: string,
    ownerUserId: string,
    p1DeckId: string,
    p2DeckId: string,
    seed: string | undefined,
    skipMulligan: boolean,
  ): Promise<MatchSession> {
    const p1Deck = this.deckService.findUsableDeck(p1DeckId, ownerUserId);
    const p2Deck = this.deckService.findUsableDeck(p2DeckId, ownerUserId);
    if (!p1Deck || !p2Deck) {
      throw new OrchestratorError(404, "DECK_NOT_FOUND", "Sandbox deck not found");
    }

    return createMatch({
      matchId,
      mode: "sandbox",
      seed: seed ?? crypto.randomBytes(8).toString("hex"),
      firstPlayer: "p1",
      skipMulligan,
      registry: this.packService.getRegistry(),
      p1: {
        deckId: p1Deck.id,
        displayName: "Sandbox P1",
        leaderCardId: p1Deck.leaderCardId,
        cardIds: p1Deck.cardIds,
      },
      p2: {
        deckId: p2Deck.id,
        displayName: "Sandbox P2",
        leaderCardId: p2Deck.leaderCardId,
        cardIds: p2Deck.cardIds,
      },
    });
  }

  private runBotIfNeeded(entry: SandboxEntry): void {
    for (let i = 0; i < 100; i++) {
      if (entry.session.phase === "finished") break;
      const canMulligan =
        entry.session.phase === "mulligan" &&
        !entry.session.sides.p2.mulliganFinished;
      const canPlay =
        entry.session.phase === "playing" &&
        entry.session.activeSide === "p2" &&
        !entry.session.sides.p2.passed;
      if (!canMulligan && !canPlay) break;

      const act = chooseBotAction(
        getObservation(entry.session, "p2"),
        "p2",
        entry.botStrategy,
      );
      if (!act) break;
      applyAction(entry.session, "p2", act);
    }
  }

  private buildStateResponse(entry: SandboxEntry): SandboxStateResponse {
    return {
      matchId: entry.matchId,
      mode: entry.mode,
      botStrategy: entry.botStrategy,
      observations: {
        p1: getObservation(entry.session, "p1"),
        p2: getObservation(entry.session, "p2"),
        spectator: getObservation(entry.session, "spectator"),
      },
      logs: getLogs(entry.session),
    };
  }

  private requireOwned(matchId: string, ownerUserId: string): SandboxEntry {
    const entry = this.sessions.get(matchId);
    if (!entry) {
      throw new OrchestratorError(
        404,
        "SANDBOX_NOT_FOUND",
        `Sandbox match not found: ${matchId}`,
      );
    }
    if (entry.ownerUserId !== ownerUserId) {
      throw new OrchestratorError(
        403,
        "FORBIDDEN",
        "You do not own this sandbox session",
      );
    }
    return entry;
  }

  private pickDefaultDeckId(index: number): string {
    const decks = Array.from(this.packService.getRegistry().decks.keys());
    const chosen = decks[index] ?? decks[0];
    if (!chosen) {
      throw new OrchestratorError(
        500,
        "NO_PRESET_DECK",
        "No preset decks loaded",
      );
    }
    return chosen;
  }
}
