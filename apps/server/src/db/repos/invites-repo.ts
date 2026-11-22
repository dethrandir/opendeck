import type { DatabaseSync } from "node:sqlite";
import type { InviteCode } from "@opendeck/shared";
import { withTransaction } from "../database.js";

function mapInviteRow(row: Record<string, unknown>): InviteCode {
  return {
    id: String(row.id),
    code: String(row.code),
    createdBy: String(row.created_by),
    maxUses: Number(row.max_uses),
    usedCount: Number(row.used_count),
    expiresAt: row.expires_at === null ? null : String(row.expires_at),
    createdAt: String(row.created_at),
  };
}

export type ConsumeInviteResult =
  | { ok: true; invite: InviteCode }
  | { ok: false; reason: "NOT_FOUND" | "EXPIRED" | "EXHAUSTED" };

export class InvitesRepo {
  constructor(private readonly db: DatabaseSync) {}

  create(input: {
    id: string;
    code: string;
    createdBy: string;
    maxUses: number;
    expiresAt: string | null;
    createdAt?: string;
  }): InviteCode {
    const createdAt = input.createdAt ?? new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO invite_codes (id, code, created_by, max_uses, used_count, expires_at, created_at)
         VALUES (?, ?, ?, ?, 0, ?, ?)`,
      )
      .run(input.id, input.code, input.createdBy, input.maxUses, input.expiresAt, createdAt);
    const created = this.findById(input.id);
    if (!created) throw new Error("Failed to read created invite");
    return created;
  }

  findById(id: string): InviteCode | null {
    const row = this.db
      .prepare("SELECT * FROM invite_codes WHERE id = ?")
      .get(id) as Record<string, unknown> | undefined;
    return row ? mapInviteRow(row) : null;
  }

  findByCode(code: string): InviteCode | null {
    const row = this.db
      .prepare("SELECT * FROM invite_codes WHERE code = ?")
      .get(code) as Record<string, unknown> | undefined;
    return row ? mapInviteRow(row) : null;
  }

  listAll(): InviteCode[] {
    const rows = this.db
      .prepare("SELECT * FROM invite_codes ORDER BY created_at DESC")
      .all() as Array<Record<string, unknown>>;
    return rows.map(mapInviteRow);
  }

  deleteById(id: string): boolean {
    const res = this.db.prepare("DELETE FROM invite_codes WHERE id = ?").run(id);
    return res.changes > 0;
  }

  consumeCodeAtomically(
    code: string,
    nowIso = new Date().toISOString(),
  ): ConsumeInviteResult {
    return withTransaction(this.db, () => {
      const existing = this.findByCode(code);
      if (!existing) {
        return { ok: false, reason: "NOT_FOUND" };
      }
      if (existing.expiresAt && existing.expiresAt <= nowIso) {
        return { ok: false, reason: "EXPIRED" };
      }
      if (existing.usedCount >= existing.maxUses) {
        return { ok: false, reason: "EXHAUSTED" };
      }

      const updated = this.db
        .prepare(
          `UPDATE invite_codes
           SET used_count = used_count + 1
           WHERE id = ? AND used_count < max_uses AND (expires_at IS NULL OR expires_at > ?)`,
        )
        .run(existing.id, nowIso);

      if (updated.changes === 0) {
        return { ok: false, reason: "EXHAUSTED" };
      }

      const after = this.findById(existing.id);
      if (!after) {
        return { ok: false, reason: "NOT_FOUND" };
      }
      return { ok: true, invite: after };
    });
  }
}
