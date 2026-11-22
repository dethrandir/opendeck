import type { DatabaseSync } from "node:sqlite";
import type { ApiKeyMetadata } from "@opendeck/shared";

export interface ApiKeyRow {
  id: string;
  userId: string;
  name: string;
  keyPrefix: string;
  keyHash: string;
  scopes: string[];
  lastUsedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

function mapApiKeyRow(row: Record<string, unknown>): ApiKeyRow {
  return {
    id: String(row.id),
    userId: String(row.user_id),
    name: String(row.name),
    keyPrefix: String(row.key_prefix),
    keyHash: String(row.key_hash),
    scopes: JSON.parse(String(row.scopes_json)) as string[],
    lastUsedAt: row.last_used_at === null ? null : String(row.last_used_at),
    revokedAt: row.revoked_at === null ? null : String(row.revoked_at),
    createdAt: String(row.created_at),
  };
}

export function toApiKeyMetadata(row: ApiKeyRow): ApiKeyMetadata {
  return {
    id: row.id,
    name: row.name,
    keyPrefix: row.keyPrefix,
    scopes: row.scopes,
    lastUsedAt: row.lastUsedAt,
    revokedAt: row.revokedAt,
    createdAt: row.createdAt,
  };
}

export class ApiKeysRepo {
  constructor(private readonly db: DatabaseSync) {}

  create(input: {
    id: string;
    userId: string;
    name: string;
    keyPrefix: string;
    keyHash: string;
    scopes: string[];
    createdAt?: string;
  }): ApiKeyRow {
    const createdAt = input.createdAt ?? new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO api_keys (id, user_id, name, key_prefix, key_hash, scopes_json, last_used_at, revoked_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, ?)`,
      )
      .run(
        input.id,
        input.userId,
        input.name,
        input.keyPrefix,
        input.keyHash,
        JSON.stringify(input.scopes),
        createdAt,
      );
    const created = this.findById(input.id);
    if (!created) throw new Error("Failed to read created API key");
    return created;
  }

  findById(id: string): ApiKeyRow | null {
    const row = this.db
      .prepare("SELECT * FROM api_keys WHERE id = ?")
      .get(id) as Record<string, unknown> | undefined;
    return row ? mapApiKeyRow(row) : null;
  }

  findActiveByHash(keyHash: string): ApiKeyRow | null {
    const row = this.db
      .prepare("SELECT * FROM api_keys WHERE key_hash = ? AND revoked_at IS NULL")
      .get(keyHash) as Record<string, unknown> | undefined;
    return row ? mapApiKeyRow(row) : null;
  }

  listByUser(userId: string): ApiKeyRow[] {
    const rows = this.db
      .prepare("SELECT * FROM api_keys WHERE user_id = ? ORDER BY created_at DESC")
      .all(userId) as Array<Record<string, unknown>>;
    return rows.map(mapApiKeyRow);
  }

  touchLastUsed(id: string, isoTimestamp = new Date().toISOString()): void {
    this.db
      .prepare("UPDATE api_keys SET last_used_at = ? WHERE id = ?")
      .run(isoTimestamp, id);
  }

  revoke(id: string, revokedAt = new Date().toISOString()): boolean {
    const res = this.db
      .prepare("UPDATE api_keys SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL")
      .run(revokedAt, id);
    return res.changes > 0;
  }

  revokeAllForUser(
    userId: string,
    revokedAt = new Date().toISOString(),
  ): number {
    const res = this.db
      .prepare(
        "UPDATE api_keys SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL",
      )
      .run(revokedAt, userId);
    return Number(res.changes);
  }
}
