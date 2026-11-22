import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  openDatabase,
  runMigrations,
  withTransaction,
} from "../src/db/database.js";
import { UsersRepo } from "../src/db/repos/users-repo.js";
import { InvitesRepo } from "../src/db/repos/invites-repo.js";
import { MetaRepo } from "../src/db/repos/meta-repo.js";

const EXPECTED_TABLES = [
  "schema_migrations",
  "users",
  "sessions",
  "invite_codes",
  "api_keys",
  "decks",
  "matches",
  "match_players",
  "match_events",
  "user_stats",
  "user_card_stats",
  "user_currencies",
  "user_card_ownership",
  "user_cosmetics",
  "reward_ledger",
  "dataset_meta",
  "dataset_content_snapshots",
  "episodes",
  "episode_seats",
  "episode_steps",
  "episode_events",
];

describe("Feature #18: SQLite Database, Migrations & Repositories", () => {
  it("enables WAL mode for file-backed DBs, foreign keys, and creates all 14 tables idempotently", () => {
    const tmpBase = path.join(path.dirname(fileURLToPath(import.meta.url)), ".tmp-db");
    mkdirSync(tmpBase, { recursive: true });
    const tmpDir = mkdtempSync(path.join(tmpBase, "run-"));
    const dbPath = path.join(tmpDir, "nested", "test.db");

    try {
      const db = openDatabase(dbPath);
      const journalMode = db.prepare("PRAGMA journal_mode;").get() as Record<
        string,
        unknown
      >;
      expect(String(journalMode.journal_mode).toLowerCase()).toBe("wal");

      const fk = db.prepare("PRAGMA foreign_keys;").get() as Record<
        string,
        unknown
      >;
      expect(Number(fk.foreign_keys)).toBe(1);

      runMigrations(db);
      runMigrations(db); // idempotent second call

      const tables = db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'",
        )
        .all()
        .map((r) => String(r.name));

      for (const table of EXPECTED_TABLES) {
        expect(tables).toContain(table);
      }

      const migrations = db
        .prepare("SELECT version FROM schema_migrations ORDER BY version ASC")
        .all() as Array<{ version: number }>;
      expect(migrations.map((row) => Number(row.version))).toContain(3);

      const indexes = db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type='index' AND name IN ('idx_episodes_started', 'idx_episodes_status')",
        )
        .all()
        .map((row) => String((row as { name: string }).name));
      expect(indexes.sort()).toEqual(["idx_episodes_started", "idx_episodes_status"]);

      db.close();
    } finally {
      rmSync(tmpBase, { recursive: true, force: true });
    }
  });

  it("supports :memory: DB, enforces foreign keys, seeds bot_system, and rolls back failed transactions", () => {
    const db = openDatabase(":memory:");
    runMigrations(db);

    const usersRepo = new UsersRepo(db);
    usersRepo.seedBotSystem();
    const bot = usersRepo.findById("bot_system");
    expect(bot).toBeDefined();
    expect(bot?.role).toBe("bot");
    expect(bot?.status).toBe("active");

    // FK violation must throw
    expect(() => {
      db.prepare(
        "INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)",
      ).run("s1", "non-existent-user", "hash1", "2099-01-01T00:00:00Z", "2026-01-01T00:00:00Z");
    }).toThrow();

    // Transaction rollback
    expect(() =>
      withTransaction(db, () => {
        usersRepo.create({
          id: "u-tx-test",
          username: "txuser",
          displayName: "TX User",
          passwordHash: "hash",
          role: "user",
          status: "active",
        });
        throw new Error("Simulated failure");
      }),
    ).toThrow("Simulated failure");

    expect(usersRepo.findByUsername("txuser")).toBeNull();
    db.close();
  });

  it("atomically consumes invite codes without exceeding maxUses and supports meta-game repos", () => {
    const db = openDatabase(":memory:");
    runMigrations(db);
    const usersRepo = new UsersRepo(db);
    const invitesRepo = new InvitesRepo(db);
    const metaRepo = new MetaRepo(db);

    usersRepo.create({
      id: "admin-1",
      username: "admin",
      displayName: "Admin",
      passwordHash: "hash",
      role: "admin",
      status: "active",
    });

    const invite = invitesRepo.create({
      id: "inv-1",
      code: "INVITE1",
      createdBy: "admin-1",
      maxUses: 1,
      expiresAt: null,
    });

    expect(invitesRepo.consumeCodeAtomically(invite.code).ok).toBe(true);
    expect(invitesRepo.consumeCodeAtomically(invite.code).ok).toBe(false);

    // Meta-game repos smoke check
    metaRepo.setCurrency("admin-1", "gold", 500);
    expect(metaRepo.getCurrency("admin-1", "gold")?.balance).toBe(500);
    metaRepo.grantCardOwnership("admin-1", "starter-chaos:stalin", 1, 0);
    expect(metaRepo.listOwnedCardIds("admin-1")).toContain("starter-chaos:stalin");
    metaRepo.upsertCosmetic("admin-1", "board", "chaos-dark", true);
    expect(metaRepo.listCosmetics("admin-1").length).toBe(1);
    metaRepo.recordReward({
      id: "rew-1",
      userId: "admin-1",
      source: "admin_grant",
      payload: { gold: 500 },
    });
    expect(metaRepo.listRewards("admin-1").length).toBe(1);

    db.close();
  });
});
