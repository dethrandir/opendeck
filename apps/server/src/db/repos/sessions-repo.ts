import type { DatabaseSync } from "node:sqlite";

export interface SessionRow {
  id: string;
  userId: string;
  tokenHash: string;
  expiresAt: string;
  createdAt: string;
}

function mapSessionRow(row: Record<string, unknown>): SessionRow {
  return {
    id: String(row.id),
    userId: String(row.user_id),
    tokenHash: String(row.token_hash),
    expiresAt: String(row.expires_at),
    createdAt: String(row.created_at),
  };
}

export class SessionsRepo {
  constructor(private readonly db: DatabaseSync) {}

  create(input: {
    id: string;
    userId: string;
    tokenHash: string;
    expiresAt: string;
    createdAt?: string;
  }): SessionRow {
    const createdAt = input.createdAt ?? new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(input.id, input.userId, input.tokenHash, input.expiresAt, createdAt);
    return {
      id: input.id,
      userId: input.userId,
      tokenHash: input.tokenHash,
      expiresAt: input.expiresAt,
      createdAt,
    };
  }

  findValidByTokenHash(tokenHash: string, nowIso = new Date().toISOString()): SessionRow | null {
    const row = this.db
      .prepare("SELECT * FROM sessions WHERE token_hash = ? AND expires_at > ?")
      .get(tokenHash, nowIso) as Record<string, unknown> | undefined;
    return row ? mapSessionRow(row) : null;
  }

  deleteByTokenHash(tokenHash: string): boolean {
    const res = this.db
      .prepare("DELETE FROM sessions WHERE token_hash = ?")
      .run(tokenHash);
    return res.changes > 0;
  }

  deleteAllForUser(userId: string): number {
    const res = this.db
      .prepare("DELETE FROM sessions WHERE user_id = ?")
      .run(userId);
    return Number(res.changes);
  }
}
