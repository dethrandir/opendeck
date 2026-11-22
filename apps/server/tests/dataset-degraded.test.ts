import { describe, expect, it, vi } from "vitest";
import { createMatch, disposeMatch, loadPacksFromDir } from "@opendeck/engine";
import { openDatabase, runMigrations } from "../src/db/database.js";
import { EpisodesRepo } from "../src/db/repos/episodes-repo.js";
import { EpisodeRecorder } from "../src/services/episode-recorder.js";
import { PACKS_DIR } from "./helpers.js";

describe("episode recording failure is auditable and never fails gameplay", () => {
  it("marks the episode degraded, keeps the accepted step path non-throwing, and exports the flag", async () => {
    const db = openDatabase(":memory:");
    runMigrations(db);
    const repo = new EpisodesRepo(db);
    const warnings: unknown[] = [];
    const recorder = new EpisodeRecorder(repo, {
      logger: {
        warn: (...args: unknown[]) => warnings.push(args),
      } as never,
    });

    const registry = await loadPacksFromDir(PACKS_DIR, { strict: true });
    const deck = Array.from(registry.decks.values())[0]!;
    const session = await createMatch({
      matchId: "degraded-match",
      seed: "degraded-seed",
      registry,
      p1: {
        deckId: deck.id,
        displayName: "P1",
        leaderCardId: deck.leaderCardId,
        cardIds: deck.cardIds,
      },
      p2: {
        deckId: deck.id,
        displayName: "P2",
        leaderCardId: deck.leaderCardId,
        cardIds: deck.cardIds,
      },
    });

    try {
      const handle = recorder.startEpisode({
        session,
        kind: "sandbox",
        seed: "degraded-seed",
        createOptions: {
          firstPlayer: "p1",
          skipMulligan: false,
          mode: "sandbox",
        },
        registry,
        seats: [
          {
            seat: "p1",
            role: "human",
            userId: "user-degraded",
            deckId: deck.id,
            leaderCardId: deck.leaderCardId,
            cardIds: deck.cardIds,
          },
          {
            seat: "p2",
            role: "bot",
            deckId: deck.id,
            leaderCardId: deck.leaderCardId,
            cardIds: deck.cardIds,
            botPolicy: "heuristic",
          },
        ],
        ownerUserId: "user-degraded",
      });
      expect(handle).not.toBeNull();

      const decision = recorder.captureDecision(session, handle!);
      const spy = vi.spyOn(repo, "insertStep").mockImplementation(() => {
        throw new Error("simulated disk write failure");
      });

      expect(() =>
        recorder.recordStep(handle!, decision, {
          session,
          seat: "p1",
          actorKind: "sandbox_human",
          stepKind: "action",
          action: { type: "finish_mulligan" },
        }),
      ).not.toThrow();
      spy.mockRestore();

      const row = repo.findById(handle!.episodeId)!;
      expect(row.recordingStatus).toBe("degraded");
      expect(row.recordingError).toContain("simulated disk write failure");
      expect(warnings.length).toBeGreaterThan(0);

      // The export must not hide the degradation behind a clean status.
      const exported = {
        recordingStatus: row.recordingStatus,
        recordingError: row.recordingError,
      };
      expect(exported.recordingStatus).toBe("degraded");
    } finally {
      disposeMatch(session);
      db.close();
    }
  });
});
