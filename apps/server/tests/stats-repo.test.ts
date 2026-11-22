import { describe, expect, it } from "vitest";
import { openDatabase, runMigrations } from "../src/db/database.js";
import { StatsRepo } from "../src/db/repos/stats-repo.js";
import { UsersRepo } from "../src/db/repos/users-repo.js";
import { PackService } from "../src/services/pack-service.js";
import { PACKS_DIR } from "./helpers.js";

describe("StatsRepo win-rate semantics", () => {
  it("uses wins / matches (draws included) for overall, card and leader win rates", async () => {
    const db = openDatabase(":memory:");
    runMigrations(db);
    try {
      const users = new UsersRepo(db);
      users.seedBotSystem();
      const alice = users.create({
        id: "user-alice-stats",
        username: "alice_stats",
        displayName: "Alice Stats",
        passwordHash: "hash",
        role: "user",
        status: "active",
      });
      const bob = users.create({
        id: "user-bob-stats",
        username: "bob_stats",
        displayName: "Bob Stats",
        passwordHash: "hash",
        role: "user",
        status: "active",
      });

      db.prepare(
        `INSERT INTO user_stats
         (user_id, matches_played, wins, losses, draws, rounds_won, rounds_lost,
          current_win_streak, best_win_streak, highest_round_power,
          total_damage_dealt, total_boost_given, total_cards_played,
          total_emotes_sent, updated_at)
         VALUES (?, 4, 2, 1, 1, 5, 3, 1, 2, 22, 8, 9, 12, 2, ?)`,
      ).run(alice.id, "2026-01-01T00:00:00.000Z");

      db.prepare(
        `INSERT INTO user_card_stats
         (user_id, card_id, times_played, wins, losses, draws, total_damage, total_boost)
         VALUES (?, ?, 4, 2, 1, 1, 3, 2), (?, ?, 1, 0, 0, 1, 0, 0)`,
      ).run(
        alice.id,
        "starter-chaos:red-guard",
        alice.id,
        "starter-chaos:field-medic",
      );

      const insertMatch = db.prepare(
        `INSERT INTO matches
         (id, room_code, mode, status, winner_user_id, rounds_json, seed, started_at, finished_at)
         VALUES (?, NULL, 'pvp', 'finished', ?, '[]', NULL, ?, ?)`,
      );
      const insertPlayer = db.prepare(
        `INSERT INTO match_players
         (id, match_id, user_id, side, deck_id, leader_card_id, rounds_won,
          highest_round_power, damage_dealt, boost_given, cards_played, emotes_sent, result)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 0, ?)`,
      );
      const started = "2026-01-01T10:00:00.000Z";
      for (const [index, result] of ["win", "draw"].entries()) {
        const matchId = `match-stats-${index}`;
        insertMatch.run(
          matchId,
          result === "win" ? alice.id : null,
          started,
          "2026-01-01T10:05:00.000Z",
        );
        insertPlayer.run(
          `${matchId}:p1`,
          matchId,
          alice.id,
          "p1",
          "starter-chaos:deck-historical",
          "starter-chaos:iron-marshal",
          result === "win" ? 2 : 1,
          18,
          result,
        );
        insertPlayer.run(
          `${matchId}:p2`,
          matchId,
          bob.id,
          "p2",
          "starter-chaos:deck-meme-wizards",
          "starter-chaos:archmage-troll",
          result === "win" ? 0 : 1,
          12,
          result === "win" ? "loss" : "draw",
        );
      }

      const packService = await PackService.create(PACKS_DIR);
      const stats = new StatsRepo(db).getUserStatsResponse(
        alice.id,
        packService.getRegistry(),
      );

      expect(stats.stats.winRate).toBe(0.5);

      const guard = stats.topCards.find(
        (entry) => entry.cardId === "starter-chaos:red-guard",
      );
      expect(guard).toMatchObject({
        wins: 2,
        losses: 1,
        draws: 1,
        winRate: 0.5,
      });

      const drawOnly = stats.topCards.find(
        (entry) => entry.cardId === "starter-chaos:field-medic",
      );
      expect(drawOnly).toMatchObject({
        wins: 0,
        losses: 0,
        draws: 1,
        winRate: 0,
      });

      expect(stats.leaderStats).toHaveLength(1);
      expect(stats.leaderStats[0]).toMatchObject({
        leaderCardId: "starter-chaos:iron-marshal",
        matchesPlayed: 2,
        wins: 1,
        losses: 0,
        draws: 1,
        winRate: 0.5,
      });
      expect(stats.rivalries[0]).toMatchObject({
        matchesPlayed: 2,
        wins: 1,
        losses: 0,
        draws: 1,
      });
    } finally {
      db.close();
    }
  });
});
