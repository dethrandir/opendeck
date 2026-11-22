import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export interface Migration {
  version: number;
  name: string;
  sql: string;
}

const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: "001_initial_schema",
    sql: `
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        username TEXT NOT NULL UNIQUE,
        display_name TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL CHECK(role IN ('admin', 'user', 'bot')),
        status TEXT NOT NULL CHECK(status IN ('active', 'pending', 'banned')),
        avatar_url TEXT,
        created_at TEXT NOT NULL,
        last_seen_at TEXT
      );

      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        token_hash TEXT NOT NULL UNIQUE,
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS invite_codes (
        id TEXT PRIMARY KEY,
        code TEXT NOT NULL UNIQUE,
        created_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        max_uses INTEGER NOT NULL DEFAULT 1,
        used_count INTEGER NOT NULL DEFAULT 0,
        expires_at TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS api_keys (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        key_prefix TEXT NOT NULL,
        key_hash TEXT NOT NULL UNIQUE,
        scopes_json TEXT NOT NULL,
        last_used_at TEXT,
        revoked_at TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS decks (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        description TEXT,
        leader_card_id TEXT NOT NULL,
        card_ids_json TEXT NOT NULL,
        is_preset INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS matches (
        id TEXT PRIMARY KEY,
        room_code TEXT,
        mode TEXT NOT NULL CHECK(mode IN ('pvp', 'bot', 'sandbox')),
        status TEXT NOT NULL CHECK(status IN ('active', 'finished', 'aborted')),
        winner_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
        rounds_json TEXT NOT NULL DEFAULT '[]',
        seed TEXT,
        started_at TEXT NOT NULL,
        finished_at TEXT
      );

      CREATE TABLE IF NOT EXISTS match_players (
        id TEXT PRIMARY KEY,
        match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        side TEXT NOT NULL CHECK(side IN ('p1', 'p2')),
        deck_id TEXT,
        leader_card_id TEXT NOT NULL,
        rounds_won INTEGER NOT NULL DEFAULT 0,
        highest_round_power INTEGER NOT NULL DEFAULT 0,
        damage_dealt INTEGER NOT NULL DEFAULT 0,
        boost_given INTEGER NOT NULL DEFAULT 0,
        cards_played INTEGER NOT NULL DEFAULT 0,
        emotes_sent INTEGER NOT NULL DEFAULT 0,
        result TEXT CHECK(result IN ('win', 'loss', 'draw')),
        UNIQUE(match_id, side)
      );

      CREATE TABLE IF NOT EXISTS match_events (
        id TEXT PRIMARY KEY,
        match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
        seq INTEGER NOT NULL,
        turn INTEGER NOT NULL,
        round INTEGER NOT NULL,
        actor_side TEXT,
        event_type TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS user_stats (
        user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        matches_played INTEGER NOT NULL DEFAULT 0,
        wins INTEGER NOT NULL DEFAULT 0,
        losses INTEGER NOT NULL DEFAULT 0,
        draws INTEGER NOT NULL DEFAULT 0,
        rounds_won INTEGER NOT NULL DEFAULT 0,
        rounds_lost INTEGER NOT NULL DEFAULT 0,
        current_win_streak INTEGER NOT NULL DEFAULT 0,
        best_win_streak INTEGER NOT NULL DEFAULT 0,
        highest_round_power INTEGER NOT NULL DEFAULT 0,
        total_damage_dealt INTEGER NOT NULL DEFAULT 0,
        total_boost_given INTEGER NOT NULL DEFAULT 0,
        total_cards_played INTEGER NOT NULL DEFAULT 0,
        total_emotes_sent INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS user_card_stats (
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        card_id TEXT NOT NULL,
        times_played INTEGER NOT NULL DEFAULT 0,
        wins INTEGER NOT NULL DEFAULT 0,
        losses INTEGER NOT NULL DEFAULT 0,
        total_damage INTEGER NOT NULL DEFAULT 0,
        total_boost INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (user_id, card_id)
      );

      CREATE TABLE IF NOT EXISTS user_currencies (
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        currency_code TEXT NOT NULL,
        balance INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (user_id, currency_code)
      );

      CREATE TABLE IF NOT EXISTS user_card_ownership (
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        card_id TEXT NOT NULL,
        quantity INTEGER NOT NULL DEFAULT 0,
        foil_quantity INTEGER NOT NULL DEFAULT 0,
        acquired_at TEXT NOT NULL,
        PRIMARY KEY (user_id, card_id)
      );

      CREATE TABLE IF NOT EXISTS user_cosmetics (
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        cosmetic_type TEXT NOT NULL,
        cosmetic_id TEXT NOT NULL,
        equipped INTEGER NOT NULL DEFAULT 0,
        acquired_at TEXT NOT NULL,
        PRIMARY KEY (user_id, cosmetic_type, cosmetic_id)
      );

      CREATE TABLE IF NOT EXISTS reward_ledger (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        source TEXT NOT NULL CHECK(source IN ('match_win', 'crate_open', 'admin_grant')),
        payload_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_sessions_token_hash ON sessions(token_hash);
      CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);
      CREATE INDEX IF NOT EXISTS idx_api_keys_key_hash ON api_keys(key_hash);
      CREATE INDEX IF NOT EXISTS idx_api_keys_user_id ON api_keys(user_id);
      CREATE INDEX IF NOT EXISTS idx_decks_user_id ON decks(user_id);
      CREATE INDEX IF NOT EXISTS idx_matches_started_at ON matches(started_at);
      CREATE INDEX IF NOT EXISTS idx_match_players_user_id ON match_players(user_id);
      CREATE INDEX IF NOT EXISTS idx_match_players_match_id ON match_players(match_id);
      CREATE INDEX IF NOT EXISTS idx_match_events_match_seq ON match_events(match_id, seq);
    `,
  },
  {
    version: 2,
    name: "002_user_card_stats_draws",
    sql: `
      ALTER TABLE user_card_stats ADD COLUMN draws INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    version: 3,
    name: "003_episode_dataset",
    sql: `
      CREATE TABLE IF NOT EXISTS dataset_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS dataset_content_snapshots (
        sha256 TEXT PRIMARY KEY,
        schema_version INTEGER NOT NULL,
        snapshot_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS episodes (
        id TEXT PRIMARY KEY,
        schema_version INTEGER NOT NULL,
        kind TEXT NOT NULL CHECK(kind IN ('pvp','bot','sandbox')),
        match_id TEXT NOT NULL,
        parent_episode_id TEXT REFERENCES episodes(id) ON DELETE SET NULL,
        status TEXT NOT NULL CHECK(status IN ('active','completed','interrupted')),
        interruption_reason TEXT,
        ranked_eligible INTEGER NOT NULL CHECK(ranked_eligible IN (0,1)),
        seed TEXT NOT NULL,
        content_sha256 TEXT NOT NULL REFERENCES dataset_content_snapshots(sha256),
        rules_json TEXT NOT NULL,
        initial_state_json TEXT NOT NULL,
        initial_state_sha256 TEXT NOT NULL,
        initial_observations_json TEXT NOT NULL,
        outcome_json TEXT,
        final_observations_json TEXT,
        final_state_sha256 TEXT,
        sandbox_logs_json TEXT,
        recording_status TEXT NOT NULL DEFAULT 'ok' CHECK(recording_status IN ('ok','degraded')),
        recording_error TEXT,
        started_at TEXT NOT NULL,
        ended_at TEXT,
        last_activity_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_episodes_started ON episodes(started_at, id);
      CREATE INDEX IF NOT EXISTS idx_episodes_status ON episodes(status);

      CREATE TABLE IF NOT EXISTS episode_seats (
        episode_id TEXT NOT NULL REFERENCES episodes(id) ON DELETE CASCADE,
        seat TEXT NOT NULL CHECK(seat IN ('p1','p2')),
        role TEXT NOT NULL CHECK(role IN ('human','bot')),
        player_pseudonym TEXT,
        deck_id TEXT,
        leader_card_id TEXT NOT NULL,
        card_ids_json TEXT NOT NULL,
        bot_policy TEXT,
        bot_policy_version INTEGER,
        bot_difficulty TEXT,
        PRIMARY KEY(episode_id, seat)
      );

      CREATE TABLE IF NOT EXISTS episode_steps (
        episode_id TEXT NOT NULL REFERENCES episodes(id) ON DELETE CASCADE,
        ordinal INTEGER NOT NULL,
        actor_seat TEXT NOT NULL CHECK(actor_seat IN ('p1','p2')),
        actor_kind TEXT NOT NULL CHECK(actor_kind IN ('human','bot','sandbox_human')),
        step_kind TEXT NOT NULL CHECK(step_kind IN ('action','spawn')),
        action_json TEXT NOT NULL,
        observations_json TEXT NOT NULL,
        observations_sha256 TEXT NOT NULL,
        event_seq_first INTEGER,
        event_seq_last INTEGER,
        accepted_at TEXT NOT NULL,
        PRIMARY KEY(episode_id, ordinal)
      );

      CREATE TABLE IF NOT EXISTS episode_events (
        episode_id TEXT NOT NULL REFERENCES episodes(id) ON DELETE CASCADE,
        seq INTEGER NOT NULL,
        round INTEGER NOT NULL,
        turn INTEGER NOT NULL,
        actor_side TEXT,
        event_type TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY(episode_id, seq)
      );
    `,
  },
];

export function openDatabase(databasePath: string): DatabaseSync {
  const isMemory = databasePath === ":memory:";
  if (!isMemory) {
    mkdirSync(path.dirname(path.resolve(databasePath)), { recursive: true });
  }

  const db = new DatabaseSync(databasePath, {
    enableForeignKeyConstraints: true,
    timeout: 5000,
  });

  db.exec("PRAGMA foreign_keys = ON;");
  db.exec("PRAGMA busy_timeout = 5000;");
  if (!isMemory) {
    db.exec("PRAGMA journal_mode = WAL;");
    db.exec("PRAGMA synchronous = NORMAL;");
  }

  return db;
}

export function withTransaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec("BEGIN IMMEDIATE;");
  try {
    const result = fn();
    db.exec("COMMIT;");
    return result;
  } catch (err) {
    if (db.isTransaction) {
      db.exec("ROLLBACK;");
    }
    throw err;
  }
}

export function runMigrations(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);

  const appliedRows = db
    .prepare("SELECT version FROM schema_migrations")
    .all() as Array<{ version: number }>;
  const applied = new Set(appliedRows.map((r) => Number(r.version)));

  for (const migration of MIGRATIONS) {
    if (applied.has(migration.version)) continue;
    withTransaction(db, () => {
      db.exec(migration.sql);
      db.prepare(
        "INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)",
      ).run(migration.version, migration.name, new Date().toISOString());
    });
  }
}
