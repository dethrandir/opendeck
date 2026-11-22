import type { DatabaseSync } from "node:sqlite";
import type {
  RewardLedgerEntry,
  UserCardOwnership,
  UserCosmetic,
  UserCurrency,
} from "@opendeck/shared";

export class MetaRepo {
  constructor(private readonly db: DatabaseSync) {}

  getCurrency(userId: string, currencyCode: string): UserCurrency | null {
    const row = this.db
      .prepare(
        "SELECT * FROM user_currencies WHERE user_id = ? AND currency_code = ?",
      )
      .get(userId, currencyCode) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      userId: String(row.user_id),
      currencyCode: String(row.currency_code),
      balance: Number(row.balance),
    };
  }

  setCurrency(userId: string, currencyCode: string, balance: number): UserCurrency {
    this.db
      .prepare(
        `INSERT INTO user_currencies (user_id, currency_code, balance)
         VALUES (?, ?, ?)
         ON CONFLICT(user_id, currency_code) DO UPDATE SET balance = excluded.balance`,
      )
      .run(userId, currencyCode, balance);
    return { userId, currencyCode, balance };
  }

  grantCardOwnership(
    userId: string,
    cardId: string,
    quantity = 1,
    foilQuantity = 0,
  ): UserCardOwnership {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO user_card_ownership (user_id, card_id, quantity, foil_quantity, acquired_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(user_id, card_id) DO UPDATE SET
           quantity = user_card_ownership.quantity + excluded.quantity,
           foil_quantity = user_card_ownership.foil_quantity + excluded.foil_quantity`,
      )
      .run(userId, cardId, quantity, foilQuantity, now);
    const row = this.db
      .prepare(
        "SELECT * FROM user_card_ownership WHERE user_id = ? AND card_id = ?",
      )
      .get(userId, cardId) as Record<string, unknown>;
    return {
      userId: String(row.user_id),
      cardId: String(row.card_id),
      quantity: Number(row.quantity),
      foilQuantity: Number(row.foil_quantity),
      acquiredAt: String(row.acquired_at),
    };
  }

  listOwnedCardIds(userId: string): string[] {
    const rows = this.db
      .prepare(
        "SELECT card_id FROM user_card_ownership WHERE user_id = ? AND (quantity > 0 OR foil_quantity > 0)",
      )
      .all(userId) as Array<Record<string, unknown>>;
    return rows.map((r) => String(r.card_id));
  }

  getOwnedCardQuantities(userId: string): Map<string, number> {
    const rows = this.db
      .prepare(
        "SELECT card_id, quantity, foil_quantity FROM user_card_ownership WHERE user_id = ? AND (quantity > 0 OR foil_quantity > 0)",
      )
      .all(userId) as Array<Record<string, unknown>>;
    const map = new Map<string, number>();
    for (const r of rows) {
      map.set(String(r.card_id), Number(r.quantity) + Number(r.foil_quantity));
    }
    return map;
  }

  upsertCosmetic(
    userId: string,
    cosmeticType: string,
    cosmeticId: string,
    equipped: boolean,
  ): UserCosmetic {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO user_cosmetics (user_id, cosmetic_type, cosmetic_id, equipped, acquired_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(user_id, cosmetic_type, cosmetic_id) DO UPDATE SET
           equipped = excluded.equipped`,
      )
      .run(userId, cosmeticType, cosmeticId, equipped ? 1 : 0, now);
    return {
      userId,
      cosmeticType,
      cosmeticId,
      equipped,
      acquiredAt: now,
    };
  }

  listCosmetics(userId: string): UserCosmetic[] {
    const rows = this.db
      .prepare("SELECT * FROM user_cosmetics WHERE user_id = ?")
      .all(userId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      userId: String(r.user_id),
      cosmeticType: String(r.cosmetic_type),
      cosmeticId: String(r.cosmetic_id),
      equipped: Boolean(r.equipped),
      acquiredAt: String(r.acquired_at),
    }));
  }

  recordReward(input: {
    id: string;
    userId: string;
    source: RewardLedgerEntry["source"];
    payload: Record<string, unknown>;
  }): RewardLedgerEntry {
    const createdAt = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO reward_ledger (id, user_id, source, payload_json, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(
        input.id,
        input.userId,
        input.source,
        JSON.stringify(input.payload),
        createdAt,
      );
    return {
      id: input.id,
      userId: input.userId,
      source: input.source,
      payload: input.payload,
      createdAt,
    };
  }

  listRewards(userId: string): RewardLedgerEntry[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM reward_ledger WHERE user_id = ? ORDER BY created_at DESC",
      )
      .all(userId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      userId: String(r.user_id),
      source: String(r.source) as RewardLedgerEntry["source"],
      payload: JSON.parse(String(r.payload_json)) as Record<string, unknown>,
      createdAt: String(r.created_at),
    }));
  }
}
