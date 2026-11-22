import type { DatabaseSync } from "node:sqlite";
import type { DeckDefinition } from "@opendeck/shared";

function mapDeckRow(row: Record<string, unknown>): DeckDefinition {
  return {
    id: String(row.id),
    userId: String(row.user_id),
    name: String(row.name),
    description: row.description === null ? undefined : String(row.description),
    leaderCardId: String(row.leader_card_id),
    cardIds: JSON.parse(String(row.card_ids_json)) as string[],
    isPreset: Boolean(row.is_preset),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export class DecksRepo {
  constructor(private readonly db: DatabaseSync) {}

  findById(id: string): DeckDefinition | null {
    const row = this.db
      .prepare("SELECT * FROM decks WHERE id = ?")
      .get(id) as Record<string, unknown> | undefined;
    return row ? mapDeckRow(row) : null;
  }

  listByUser(userId: string): DeckDefinition[] {
    const rows = this.db
      .prepare("SELECT * FROM decks WHERE user_id = ? ORDER BY updated_at DESC")
      .all(userId) as Array<Record<string, unknown>>;
    return rows.map(mapDeckRow);
  }

  create(input: {
    id: string;
    userId: string;
    name: string;
    description?: string;
    leaderCardId: string;
    cardIds: string[];
    isPreset?: boolean;
  }): DeckDefinition {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO decks (id, user_id, name, description, leader_card_id, card_ids_json, is_preset, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.id,
        input.userId,
        input.name,
        input.description ?? null,
        input.leaderCardId,
        JSON.stringify(input.cardIds),
        input.isPreset ? 1 : 0,
        now,
        now,
      );
    const created = this.findById(input.id);
    if (!created) throw new Error("Failed to read created deck");
    return created;
  }

  update(
    id: string,
    patch: {
      name?: string;
      description?: string;
      leaderCardId?: string;
      cardIds?: string[];
    },
  ): DeckDefinition | null {
    const existing = this.findById(id);
    if (!existing) return null;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE decks
         SET name = ?, description = ?, leader_card_id = ?, card_ids_json = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.name ?? existing.name,
        patch.description !== undefined ? patch.description : (existing.description ?? null),
        patch.leaderCardId ?? existing.leaderCardId,
        JSON.stringify(patch.cardIds ?? existing.cardIds),
        now,
        id,
      );
    return this.findById(id);
  }

  deleteById(id: string): boolean {
    const res = this.db.prepare("DELETE FROM decks WHERE id = ?").run(id);
    return res.changes > 0;
  }
}
