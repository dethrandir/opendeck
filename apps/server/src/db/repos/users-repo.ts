import type { DatabaseSync } from "node:sqlite";
import type { PublicUser, UserRole, UserStatus } from "@opendeck/shared";

export const BOT_SYSTEM_USER_ID = "bot_system";

export interface UserRow {
  id: string;
  username: string;
  displayName: string;
  passwordHash: string;
  role: UserRole;
  status: UserStatus;
  avatarUrl: string | null;
  createdAt: string;
  lastSeenAt: string | null;
}

function mapUserRow(row: Record<string, unknown>): UserRow {
  return {
    id: String(row.id),
    username: String(row.username),
    displayName: String(row.display_name),
    passwordHash: String(row.password_hash),
    role: String(row.role) as UserRole,
    status: String(row.status) as UserStatus,
    avatarUrl: row.avatar_url === null ? null : String(row.avatar_url),
    createdAt: String(row.created_at),
    lastSeenAt: row.last_seen_at === null ? null : String(row.last_seen_at),
  };
}

export function toPublicUser(user: UserRow): PublicUser {
  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    role: user.role,
    status: user.status,
    avatarUrl: user.avatarUrl,
    createdAt: user.createdAt,
    lastSeenAt: user.lastSeenAt,
  };
}

export class UsersRepo {
  constructor(private readonly db: DatabaseSync) {}

  findById(id: string): UserRow | null {
    const row = this.db
      .prepare("SELECT * FROM users WHERE id = ?")
      .get(id) as Record<string, unknown> | undefined;
    return row ? mapUserRow(row) : null;
  }

  findByUsername(username: string): UserRow | null {
    const row = this.db
      .prepare("SELECT * FROM users WHERE username = ?")
      .get(username) as Record<string, unknown> | undefined;
    return row ? mapUserRow(row) : null;
  }

  hasAnyAdmin(): boolean {
    const row = this.db
      .prepare("SELECT 1 AS found FROM users WHERE role = 'admin' LIMIT 1")
      .get() as Record<string, unknown> | undefined;
    return Boolean(row);
  }

  listAll(): UserRow[] {
    const rows = this.db
      .prepare("SELECT * FROM users WHERE role != 'bot' ORDER BY created_at ASC")
      .all() as Array<Record<string, unknown>>;
    return rows.map(mapUserRow);
  }

  create(input: {
    id: string;
    username: string;
    displayName: string;
    passwordHash: string;
    role: UserRole;
    status: UserStatus;
    avatarUrl?: string | null;
    createdAt?: string;
  }): UserRow {
    const createdAt = input.createdAt ?? new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO users (id, username, display_name, password_hash, role, status, avatar_url, created_at, last_seen_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
      )
      .run(
        input.id,
        input.username,
        input.displayName,
        input.passwordHash,
        input.role,
        input.status,
        input.avatarUrl ?? null,
        createdAt,
      );
    const created = this.findById(input.id);
    if (!created) throw new Error("Failed to read created user");
    return created;
  }

  seedBotSystem(): UserRow {
    const existing = this.findById(BOT_SYSTEM_USER_ID);
    if (existing) return existing;
    return this.create({
      id: BOT_SYSTEM_USER_ID,
      username: "bot_system",
      displayName: "OpenDeck Bot",
      passwordHash: "!bot-login-disabled!",
      role: "bot",
      status: "active",
    });
  }

  updateStatus(id: string, status: UserStatus): UserRow | null {
    this.db
      .prepare("UPDATE users SET status = ? WHERE id = ?")
      .run(status, id);
    return this.findById(id);
  }

  touchLastSeen(id: string, isoTimestamp = new Date().toISOString()): void {
    this.db
      .prepare("UPDATE users SET last_seen_at = ? WHERE id = ?")
      .run(isoTimestamp, id);
  }

  deleteById(id: string): boolean {
    const res = this.db.prepare("DELETE FROM users WHERE id = ?").run(id);
    return res.changes > 0;
  }
}
