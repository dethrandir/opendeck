import { LuaMultiReturn } from "wasmoon";
import {
  StatusMapSchema,
  type BoardRow,
  type CardDefinition,
  type LeaderCardDefinition,
  type MatchEvent,
  type MatchEventType,
  type PlayerSide,
  type StatusMap,
  type StatusName,
} from "@opendeck/shared";
import type {
  CardInstance,
  LeaderInstance,
  MatchState,
} from "./types.js";

export function opponentSide(side: PlayerSide): PlayerSide {
  return side === "p1" ? "p2" : "p1";
}

export function createDefaultStatusMap(keywords: readonly string[] = []): StatusMap {
  const base = StatusMapSchema.parse({});
  for (const kw of keywords) {
    if (kw === "bleeding" || kw === "vitality") {
      base[kw] = 1;
    } else if (
      kw === "locked" ||
      kw === "shield" ||
      kw === "doomed" ||
      kw === "immune" ||
      kw === "spy" ||
      kw === "resilience"
    ) {
      base[kw] = true;
    }
  }
  return base;
}

export function emitEvent(
  state: MatchState,
  type: MatchEventType,
  actorSide: PlayerSide | null,
  payload: Record<string, unknown>,
): MatchEvent {
  const evt: MatchEvent = {
    seq: state.nextEventSeq++,
    round: state.round,
    turn: state.turn,
    actorSide,
    type,
    payload,
    timestamp: new Date().toISOString(),
  };
  state.events.push(evt);
  state.pendingEvents.push(evt);
  return evt;
}

export function rawPower(card: CardInstance): number {
  if (card.definition.type !== "unit") return 0;
  return card.basePower + card.boost - card.damage + card.auraModifier;
}

export function effectivePower(card: CardInstance): number {
  return Math.max(0, rawPower(card));
}

export function repositionRow(cards: CardInstance[]): void {
  for (let i = 0; i < cards.length; i++) {
    cards[i]!.position = i;
  }
}

export function findBoardCard(
  state: MatchState,
  instanceId: string,
): CardInstance | undefined {
  for (const side of ["p1", "p2"] as const) {
    for (const row of ["melee", "ranged"] as const) {
      const found = state.sides[side].rows[row].find(
        (c) => c.instanceId === instanceId,
      );
      if (found) return found;
    }
  }
  return undefined;
}

export function findEntityById(
  state: MatchState,
  instanceId: string,
): CardInstance | LeaderInstance | undefined {
  const board = findBoardCard(state, instanceId);
  if (board) return board;
  if (state.sides.p1.leader.instanceId === instanceId) return state.sides.p1.leader;
  if (state.sides.p2.leader.instanceId === instanceId) return state.sides.p2.leader;
  for (const side of ["p1", "p2"] as const) {
    const inHand = state.sides[side].hand.find((c) => c.instanceId === instanceId);
    if (inHand) return inHand;
    const inDeck = state.sides[side].deck.find((c) => c.instanceId === instanceId);
    if (inDeck) return inDeck;
    const inGy = state.sides[side].graveyard.find((c) => c.instanceId === instanceId);
    if (inGy) return inGy;
  }
  return undefined;
}

export function createCardSnapshot(card: CardInstance): Record<string, unknown> {
  const eff = effectivePower(card);
  return Object.freeze({
    instanceId: card.instanceId,
    cardId: card.definition.id,
    name: card.definition.name,
    type: card.definition.type,
    owner: card.owner,
    row: card.row ?? undefined,
    position: card.position + 1,
    basePower: card.basePower,
    boost: card.boost,
    damage: card.damage,
    power: eff,
    effectivePower: eff,
    auraModifier: card.auraModifier,
    armor: card.armor,
    tags: Object.freeze([...card.tags]),
    statuses: Object.freeze({ ...card.statuses }),
    charges: card.charges,
    cooldown: card.cooldown,
  });
}

export function createLeaderSnapshot(
  leader: LeaderInstance,
): Record<string, unknown> {
  return Object.freeze({
    instanceId: leader.instanceId,
    cardId: leader.definition.id,
    name: leader.definition.name,
    type: "leader",
    owner: leader.owner,
    row: undefined,
    position: 1,
    basePower: 0,
    boost: 0,
    damage: 0,
    power: 0,
    effectivePower: 0,
    auraModifier: 0,
    armor: 0,
    tags: Object.freeze([...leader.tags]),
    statuses: Object.freeze({ ...leader.statuses }),
    charges: leader.charges,
    cooldown: leader.cooldown,
  });
}

function getOrCreateCardTelemetry(
  state: MatchState,
  side: PlayerSide,
  cardId: string,
) {
  const map = state.telemetry[side].cardStats;
  let entry = map.get(cardId);
  if (!entry) {
    entry = { timesPlayed: 0, damageDealt: 0, boostGiven: 0 };
    map.set(cardId, entry);
  }
  return entry;
}

export function recordCardPlayedTelemetry(
  state: MatchState,
  side: PlayerSide,
  cardId: string,
): void {
  state.telemetry[side].cardsPlayed += 1;
  const entry = getOrCreateCardTelemetry(state, side, cardId);
  entry.timesPlayed += 1;
}

function recordDamageTelemetry(
  state: MatchState,
  actorSide: PlayerSide | null | undefined,
  sourceCardId: string | undefined,
  amount: number,
): void {
  if (!actorSide || amount <= 0) return;
  state.telemetry[actorSide].damageDealt += amount;
  if (sourceCardId) {
    const entry = getOrCreateCardTelemetry(state, actorSide, sourceCardId);
    entry.damageDealt += amount;
  }
}

function recordBoostTelemetry(
  state: MatchState,
  actorSide: PlayerSide | null | undefined,
  sourceCardId: string | undefined,
  amount: number,
): void {
  if (!actorSide || amount <= 0) return;
  state.telemetry[actorSide].boostGiven += amount;
  if (sourceCardId) {
    const entry = getOrCreateCardTelemetry(state, actorSide, sourceCardId);
    entry.boostGiven += amount;
  }
}

export function ensureCardScriptCompiled(state: MatchState, cardId: string): boolean {
  if (state.sandbox.hasCardScript(cardId)) return true;
  const src = state.registry.scripts.get(cardId);
  if (!src) return false;
  try {
    state.sandbox.compileCardScript(cardId, src);
    return true;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    state.sandbox.appendLog("error", msg, cardId, "compile");
    emitEvent(state, "lua_error", null, { cardId, hook: "compile", message: msg });
    return false;
  }
}

export function safeCallHook(
  state: MatchState,
  cardId: string,
  hookName: string,
  ctx: Record<string, unknown>,
  selfSnapshot: Record<string, unknown>,
  ...args: unknown[]
): unknown {
  if (!ensureCardScriptCompiled(state, cardId)) return undefined;
  if (!state.sandbox.hasHook(cardId, hookName)) return undefined;
  try {
    return state.sandbox.callHook(cardId, hookName, ctx, selfSnapshot, ...args);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    state.sandbox.appendLog("error", msg, cardId, hookName);
    emitEvent(state, "lua_error", null, { cardId, hook: hookName, message: msg });
    return undefined;
  }
}

function resolveInstanceId(target: unknown): string | undefined {
  if (typeof target === "string") return target;
  if (target && typeof target === "object" && "instanceId" in target) {
    const id = (target as { instanceId?: unknown }).instanceId;
    if (typeof id === "string") return id;
  }
  return undefined;
}

export function filterBoardUnits(
  state: MatchState,
  selfOwner: PlayerSide,
  selfInstanceId: string,
  filter?: Record<string, unknown>,
): CardInstance[] {
  const sideFilter = filter?.side as string | undefined;
  const rowFilter = filter?.row as BoardRow | undefined;
  const tagFilter = filter?.tag as string | undefined;
  const excludeSelf = Boolean(filter?.exclude_self);
  const onlyTargetable = Boolean(filter?.only_targetable);

  const sides: PlayerSide[] =
    sideFilter === "ally"
      ? [selfOwner]
      : sideFilter === "enemy"
        ? [opponentSide(selfOwner)]
        : sideFilter === "p1"
          ? ["p1"]
          : sideFilter === "p2"
            ? ["p2"]
            : ["p1", "p2"];

  const rows: BoardRow[] =
    rowFilter === "melee" || rowFilter === "ranged" ? [rowFilter] : ["melee", "ranged"];

  const result: CardInstance[] = [];
  for (const s of sides) {
    for (const r of rows) {
      for (const unit of state.sides[s].rows[r]) {
        if (unit.definition.type !== "unit") continue;
        if (excludeSelf && unit.instanceId === selfInstanceId) continue;
        if (tagFilter && !unit.tags.includes(tagFilter)) continue;
        if (onlyTargetable && unit.statuses.immune) continue;
        result.push(unit);
      }
    }
  }
  return result;
}

export function drawCards(
  state: MatchState,
  side: PlayerSide,
  count: number,
  options?: { convertExcessToMulligan?: boolean },
): number {
  const s = state.sides[side];
  let drawn = 0;
  for (let i = 0; i < count; i++) {
    if (s.deck.length === 0) break;
    if (s.hand.length >= 10) {
      if (options?.convertExcessToMulligan) {
        s.mulligansRemaining += 1;
      }
      continue;
    }
    const top = s.deck.shift()!;
    top.zone = "hand";
    s.hand.push(top);
    drawn += 1;
    emitEvent(state, "card_drawn", side, {
      instanceId: top.instanceId,
      cardId: top.definition.id,
      side,
    });
  }
  return drawn;
}

export function instantiateCard(
  state: MatchState,
  def: Exclude<CardDefinition, LeaderCardDefinition>,
  owner: PlayerSide,
  zone: CardInstance["zone"],
): CardInstance {
  const id = `c_${state.nextInstanceNum++}`;
  const isOrder = def.ability?.trigger === "order";
  const initialCharges = isOrder ? (def.ability?.charges ?? 1) : 0;
  return {
    instanceId: id,
    definition: def,
    owner,
    zone,
    row: null,
    position: 0,
    basePower: def.type === "unit" ? def.basePower : 0,
    boost: 0,
    damage: 0,
    auraModifier: 0,
    armor: def.type === "unit" ? def.armor : 0,
    statuses: createDefaultStatusMap(def.keywords),
    tags: [...def.tags],
    charges: initialCharges,
    cooldown: 0,
    playedThisTurn: false,
    meta: {},
  };
}

export function destroyEntity(
  state: MatchState,
  targetId: string,
  actorSide: PlayerSide | null = null,
): boolean {
  const card = findBoardCard(state, targetId);
  if (!card || !card.row) return false;

  const ownerState = state.sides[card.owner];
  const arr = ownerState.rows[card.row];
  const idx = arr.indexOf(card);
  if (idx === -1) return false;

  if (!card.statuses.locked) {
    const ctx = buildLuaCtx(state, {
      owner: card.owner,
      actorSide: actorSide ?? card.owner,
      selfInstanceId: card.instanceId,
      sourceCardId: card.definition.id,
      mode: "normal",
    });
    safeCallHook(
      state,
      card.definition.id,
      "on_destroy",
      ctx,
      createCardSnapshot(card),
    );
  }

  // Re-locate after on_destroy in case it moved
  const currentIdx = ownerState.rows[card.row]?.indexOf(card) ?? -1;
  if (currentIdx !== -1 && card.row) {
    ownerState.rows[card.row].splice(currentIdx, 1);
    repositionRow(ownerState.rows[card.row]);
  }

  card.row = null;
  card.position = 0;
  card.auraModifier = 0;

  if (card.statuses.doomed) {
    card.zone = "banished";
    ownerState.banished.push(card);
    emitEvent(state, "card_banished", actorSide, {
      instanceId: card.instanceId,
      cardId: card.definition.id,
      owner: card.owner,
    });
  } else {
    card.zone = "graveyard";
    ownerState.graveyard.push(card);
    emitEvent(state, "card_destroyed", actorSide, {
      instanceId: card.instanceId,
      cardId: card.definition.id,
      owner: card.owner,
    });
  }
  return true;
}

export function applyDamage(
  state: MatchState,
  targetId: string,
  amount: number,
  actorSide: PlayerSide | null,
  sourceCardId?: string,
  damageDepth = 0,
): boolean {
  if (amount <= 0) return false;
  const card = findBoardCard(state, targetId);
  if (!card || card.definition.type !== "unit") return false;

  if (card.statuses.shield) {
    card.statuses.shield = false;
    emitEvent(state, "status_removed", actorSide, {
      instanceId: card.instanceId,
      status: "shield",
      reason: "blocked_damage",
    });
    emitEvent(state, "vfx_emitted", actorSide, {
      vfxType: "shield_pop",
      targetId: card.instanceId,
    });
    return false;
  }

  const absorbed = Math.min(card.armor, amount);
  card.armor -= absorbed;
  const hpDamage = amount - absorbed;
  card.damage += hpDamage;

  recordDamageTelemetry(state, actorSide, sourceCardId, hpDamage);

  emitEvent(state, "card_damaged", actorSide, {
    instanceId: card.instanceId,
    amount,
    absorbedByArmor: absorbed,
    hpDamage,
    effectivePower: effectivePower(card),
  });

  if (hpDamage > 0 && !card.statuses.locked && damageDepth < 4) {
    const ctx = buildLuaCtx(state, {
      owner: card.owner,
      actorSide: actorSide ?? card.owner,
      selfInstanceId: card.instanceId,
      sourceCardId: card.definition.id,
      mode: "normal",
      damageDepth: damageDepth + 1,
    });
    safeCallHook(
      state,
      card.definition.id,
      "on_damaged",
      ctx,
      createCardSnapshot(card),
      hpDamage,
      sourceCardId,
    );
  }

  recomputeAuras(state);

  // If destroyed during on_damaged or recomputeAuras, or now <= 0, return true
  const stillOnBoard = findBoardCard(state, targetId);
  if (!stillOnBoard) {
    return true;
  }
  if (rawPower(stillOnBoard) <= 0) {
    const destroyed = destroyEntity(state, targetId, actorSide);
    recomputeAuras(state);
    return destroyed;
  }

  return false;
}

export function applyBoost(
  state: MatchState,
  targetId: string,
  amount: number,
  actorSide: PlayerSide | null,
  sourceCardId?: string,
): void {
  if (amount <= 0) return;
  const card = findBoardCard(state, targetId);
  if (!card || card.definition.type !== "unit") return;
  card.boost += amount;
  recordBoostTelemetry(state, actorSide, sourceCardId, amount);
  emitEvent(state, "card_boosted", actorSide, {
    instanceId: card.instanceId,
    amount,
    effectivePower: effectivePower(card),
  });
}

export function applyHeal(
  state: MatchState,
  targetId: string,
  amount: number,
  actorSide: PlayerSide | null,
): void {
  if (amount <= 0) return;
  const card = findBoardCard(state, targetId);
  if (!card || card.definition.type !== "unit") return;
  const healed = Math.min(card.damage, amount);
  card.damage -= healed;
  if (healed > 0) {
    emitEvent(state, "card_healed", actorSide, {
      instanceId: card.instanceId,
      amount: healed,
      effectivePower: effectivePower(card),
    });
  }
}

export function applyHealFull(
  state: MatchState,
  targetId: string,
  actorSide: PlayerSide | null,
): void {
  const card = findBoardCard(state, targetId);
  if (!card || card.definition.type !== "unit") return;
  if (card.damage > 0) {
    const healed = card.damage;
    card.damage = 0;
    emitEvent(state, "card_healed", actorSide, {
      instanceId: card.instanceId,
      amount: healed,
      effectivePower: effectivePower(card),
    });
  }
}

export function applyStrengthen(
  state: MatchState,
  targetId: string,
  amount: number,
  actorSide: PlayerSide | null,
): void {
  if (amount <= 0) return;
  const card = findBoardCard(state, targetId);
  if (!card || card.definition.type !== "unit") return;
  card.basePower += amount;
  emitEvent(state, "card_strengthened", actorSide, {
    instanceId: card.instanceId,
    amount,
    effectivePower: effectivePower(card),
  });
}

export function applyWeaken(
  state: MatchState,
  targetId: string,
  amount: number,
  actorSide: PlayerSide | null,
): boolean {
  if (amount <= 0) return false;
  const card = findBoardCard(state, targetId);
  if (!card || card.definition.type !== "unit") return false;
  card.basePower = Math.max(0, card.basePower - amount);
  emitEvent(state, "card_weakened", actorSide, {
    instanceId: card.instanceId,
    amount,
    effectivePower: effectivePower(card),
  });
  recomputeAuras(state);
  const still = findBoardCard(state, targetId);
  if (!still) {
    return true;
  }
  if (still.basePower <= 0 || rawPower(still) <= 0) {
    const destroyed = destroyEntity(state, targetId, actorSide);
    recomputeAuras(state);
    return destroyed;
  }
  return false;
}

export function applyGiveArmor(
  state: MatchState,
  targetId: string,
  amount: number,
  actorSide: PlayerSide | null,
): void {
  if (amount <= 0) return;
  const card = findBoardCard(state, targetId);
  if (!card || card.definition.type !== "unit") return;
  card.armor += amount;
  emitEvent(state, "armor_gained", actorSide, {
    instanceId: card.instanceId,
    amount,
    armor: card.armor,
  });
}

export function applyAddStatus(
  state: MatchState,
  targetId: string,
  status: StatusName,
  stacks: number,
  actorSide: PlayerSide | null,
): void {
  const card = findBoardCard(state, targetId);
  if (!card) return;

  if (status === "bleeding" || status === "vitality") {
    const delta = Math.max(1, Math.trunc(stacks));
    card.statuses[status] += delta;
    emitEvent(state, "status_applied", actorSide, {
      instanceId: card.instanceId,
      status,
      stacks: card.statuses[status],
    });
  } else if (stacks >= 1) {
    card.statuses[status] = true;
    emitEvent(state, "status_applied", actorSide, {
      instanceId: card.instanceId,
      status,
      stacks: 1,
    });
  }
}

export function applyRemoveStatus(
  state: MatchState,
  targetId: string,
  status: StatusName,
  actorSide: PlayerSide | null,
): void {
  const card = findBoardCard(state, targetId);
  if (!card) return;

  if (status === "bleeding" || status === "vitality") {
    if (card.statuses[status] > 0) {
      card.statuses[status] = 0;
      emitEvent(state, "status_removed", actorSide, {
        instanceId: card.instanceId,
        status,
      });
    }
  } else if (card.statuses[status]) {
    card.statuses[status] = false;
    emitEvent(state, "status_removed", actorSide, {
      instanceId: card.instanceId,
      status,
    });
  }
}

export function clearNegativeStatuses(
  state: MatchState,
  targetId: string,
  actorSide: PlayerSide | null,
): void {
  applyRemoveStatus(state, targetId, "locked", actorSide);
  applyRemoveStatus(state, targetId, "bleeding", actorSide);
}

export function spawnUnitToBoard(
  state: MatchState,
  owner: PlayerSide,
  cardId: string,
  row: BoardRow,
  position?: number,
): CardInstance | undefined {
  const def = state.registry.cards.get(cardId);
  if (!def || def.type === "leader" || def.type === "special") return undefined;
  const arr = state.sides[owner].rows[row];
  if (arr.length >= 9) return undefined;

  const inst = instantiateCard(state, def, owner, "board");
  inst.row = row;
  const idx =
    position !== undefined
      ? Math.max(0, Math.min(arr.length, Math.trunc(position)))
      : arr.length;
  arr.splice(idx, 0, inst);
  repositionRow(arr);
  emitEvent(state, "card_spawned", owner, {
    instanceId: inst.instanceId,
    cardId: def.id,
    side: owner,
    row,
    position: inst.position,
  });
  return inst;
}

export function moveUnitRow(
  state: MatchState,
  targetId: string,
  targetRow: BoardRow,
  actorSide: PlayerSide | null,
): boolean {
  const card = findBoardCard(state, targetId);
  if (!card || !card.row || card.row === targetRow) return false;

  const dest = state.sides[card.owner].rows[targetRow];
  if (dest.length >= 9) return false;

  const src = state.sides[card.owner].rows[card.row];
  const idx = src.indexOf(card);
  if (idx === -1) return false;

  src.splice(idx, 1);
  repositionRow(src);

  const fromRow = card.row;
  card.row = targetRow;
  dest.push(card);
  repositionRow(dest);

  emitEvent(state, "card_moved", actorSide, {
    instanceId: card.instanceId,
    fromRow,
    toRow: targetRow,
    position: card.position,
  });
  recomputeAuras(state);
  return true;
}

const MAX_AURA_ITERATIONS = 40;

function runAuraPassivePass(state: MatchState): CardInstance[] {
  const allUnits: CardInstance[] = [];
  for (const side of ["p1", "p2"] as const) {
    for (const row of ["melee", "ranged"] as const) {
      for (const card of state.sides[side].rows[row]) {
        card.auraModifier = 0;
        allUnits.push(card);
      }
    }
  }

  const passiveEntities: Array<{
    cardId: string;
    owner: PlayerSide;
    instanceId: string;
    snapshot: Record<string, unknown>;
  }> = [];

  for (const card of allUnits) {
    if (!card.statuses.locked) {
      passiveEntities.push({
        cardId: card.definition.id,
        owner: card.owner,
        instanceId: card.instanceId,
        snapshot: createCardSnapshot(card),
      });
    }
  }
  for (const side of ["p1", "p2"] as const) {
    const leader = state.sides[side].leader;
    if (!leader.statuses.locked) {
      passiveEntities.push({
        cardId: leader.definition.id,
        owner: leader.owner,
        instanceId: leader.instanceId,
        snapshot: createLeaderSnapshot(leader),
      });
    }
  }

  for (const ent of passiveEntities) {
    const ctx = buildLuaCtx(state, {
      owner: ent.owner,
      actorSide: ent.owner,
      selfInstanceId: ent.instanceId,
      sourceCardId: ent.cardId,
      mode: "passive",
    });
    safeCallHook(state, ent.cardId, "on_passive", ctx, ent.snapshot);
  }

  return allUnits;
}

export function recomputeAuras(state: MatchState): void {
  if (state.auraRecomputing) return;
  state.auraRecomputing = true;
  try {
    let exhaustedWithDestructions = false;
    for (let iter = 0; iter < MAX_AURA_ITERATIONS; iter++) {
      const allUnits = runAuraPassivePass(state);

      const toDestroy: CardInstance[] = [];
      for (const card of allUnits) {
        if (card.definition.type === "unit" && rawPower(card) <= 0) {
          toDestroy.push(card);
        }
      }

      if (toDestroy.length === 0) {
        exhaustedWithDestructions = false;
        break;
      }
      for (const dead of toDestroy) {
        destroyEntity(state, dead.instanceId, null);
      }
      if (iter === MAX_AURA_ITERATIONS - 1) {
        exhaustedWithDestructions = true;
      }
    }

    if (exhaustedWithDestructions) {
      runAuraPassivePass(state);
    }
  } finally {
    state.auraRecomputing = false;
  }
}

export interface LuaCtxOptions {
  owner: PlayerSide;
  actorSide: PlayerSide;
  selfInstanceId: string;
  sourceCardId: string;
  mode: "normal" | "passive";
  damageDepth?: number;
}

export function buildLuaCtx(
  state: MatchState,
  opts: LuaCtxOptions,
): Record<string, unknown> {
  const isPassive = opts.mode === "passive";

  const ctx = {
    units: (filter?: Record<string, unknown>) => {
      const units = filterBoardUnits(state, opts.owner, opts.selfInstanceId, filter);
      return Object.freeze(units.map(createCardSnapshot));
    },

    count_units: (filter?: Record<string, unknown>) => {
      return filterBoardUnits(state, opts.owner, opts.selfInstanceId, filter).length;
    },

    neighbors: (cardArg: unknown) => {
      const id = resolveInstanceId(cardArg) ?? opts.selfInstanceId;
      const card = findBoardCard(state, id);
      if (!card || !card.row) return Object.freeze([]);
      const arr = state.sides[card.owner].rows[card.row];
      const idx = arr.indexOf(card);
      if (idx === -1) return Object.freeze([]);
      const res: Record<string, unknown>[] = [];
      const left = idx > 0 ? arr[idx - 1] : undefined;
      if (left && left.definition.type === "unit") {
        res.push(createCardSnapshot(left));
      }
      const right = idx < arr.length - 1 ? arr[idx + 1] : undefined;
      if (right && right.definition.type === "unit") {
        res.push(createCardSnapshot(right));
      }
      return Object.freeze(res);
    },

    highest_units: (filter?: Record<string, unknown>) => {
      const units = filterBoardUnits(state, opts.owner, opts.selfInstanceId, filter);
      if (units.length === 0) return Object.freeze([]);
      let max = -Infinity;
      for (const u of units) {
        const p = effectivePower(u);
        if (p > max) max = p;
      }
      return Object.freeze(
        units.filter((u) => effectivePower(u) === max).map(createCardSnapshot),
      );
    },

    lowest_units: (filter?: Record<string, unknown>) => {
      const units = filterBoardUnits(state, opts.owner, opts.selfInstanceId, filter);
      if (units.length === 0) return Object.freeze([]);
      let min = Infinity;
      for (const u of units) {
        const p = effectivePower(u);
        if (p < min) min = p;
      }
      return Object.freeze(
        units.filter((u) => effectivePower(u) === min).map(createCardSnapshot),
      );
    },

    random_unit: (filter?: Record<string, unknown>) => {
      const units = filterBoardUnits(state, opts.owner, opts.selfInstanceId, filter);
      if (units.length === 0) return undefined;
      const picked = units[state.prng.nextInt(0, units.length - 1)]!;
      return createCardSnapshot(picked);
    },

    has_tag: (cardArg: unknown, tag: string) => {
      const id = resolveInstanceId(cardArg);
      if (!id) return false;
      const ent = findEntityById(state, id);
      return ent ? ent.tags.includes(tag) : false;
    },

    add_tag: (cardArg: unknown, tag: string) => {
      if (isPassive) return;
      const id = resolveInstanceId(cardArg);
      if (!id) return;
      const ent = findEntityById(state, id);
      if (ent && !ent.tags.includes(tag)) {
        ent.tags.push(tag);
      }
    },

    get_unit: (instanceId: string) => {
      const card = findBoardCard(state, instanceId);
      return card ? createCardSnapshot(card) : undefined;
    },

    opponent: (owner: PlayerSide) => opponentSide(owner),

    actor: () => opts.actorSide,

    damage: (cardArg: unknown, amount: number) => {
      if (isPassive) return false;
      const id = resolveInstanceId(cardArg);
      if (!id) return false;
      return applyDamage(
        state,
        id,
        amount,
        opts.actorSide,
        opts.sourceCardId,
        opts.damageDepth ?? 0,
      );
    },

    boost: (cardArg: unknown, amount: number) => {
      if (isPassive) return;
      const id = resolveInstanceId(cardArg);
      if (!id) return;
      applyBoost(state, id, amount, opts.actorSide, opts.sourceCardId);
    },

    heal: (cardArg: unknown, amount: number) => {
      if (isPassive) return;
      const id = resolveInstanceId(cardArg);
      if (!id) return;
      applyHeal(state, id, amount, opts.actorSide);
    },

    heal_full: (cardArg: unknown) => {
      if (isPassive) return;
      const id = resolveInstanceId(cardArg);
      if (!id) return;
      applyHealFull(state, id, opts.actorSide);
    },

    strengthen: (cardArg: unknown, amount: number) => {
      if (isPassive) return;
      const id = resolveInstanceId(cardArg);
      if (!id) return;
      applyStrengthen(state, id, amount, opts.actorSide);
    },

    weaken: (cardArg: unknown, amount: number) => {
      if (isPassive) return false;
      const id = resolveInstanceId(cardArg);
      if (!id) return false;
      return applyWeaken(state, id, amount, opts.actorSide);
    },

    give_armor: (cardArg: unknown, amount: number) => {
      if (isPassive) return;
      const id = resolveInstanceId(cardArg);
      if (!id) return;
      applyGiveArmor(state, id, amount, opts.actorSide);
    },

    aura_power: (cardArg: unknown, delta: number) => {
      if (!isPassive) return;
      const id = resolveInstanceId(cardArg);
      if (!id) return;
      const card = findBoardCard(state, id);
      if (card && card.definition.type === "unit") {
        card.auraModifier += Math.trunc(delta);
      }
    },

    add_status: (cardArg: unknown, status: StatusName, stacks = 1) => {
      if (isPassive) return;
      const id = resolveInstanceId(cardArg);
      if (!id) return;
      applyAddStatus(state, id, status, stacks, opts.actorSide);
    },

    remove_status: (cardArg: unknown, status: StatusName) => {
      if (isPassive) return;
      const id = resolveInstanceId(cardArg);
      if (!id) return;
      applyRemoveStatus(state, id, status, opts.actorSide);
    },

    clear_negative_statuses: (cardArg: unknown) => {
      if (isPassive) return;
      const id = resolveInstanceId(cardArg);
      if (!id) return;
      clearNegativeStatuses(state, id, opts.actorSide);
    },

    destroy: (cardArg: unknown) => {
      if (isPassive) return false;
      const id = resolveInstanceId(cardArg);
      if (!id) return false;
      const res = destroyEntity(state, id, opts.actorSide);
      recomputeAuras(state);
      return res;
    },

    draw: (owner: PlayerSide, count: number) => {
      if (isPassive) return 0;
      return drawCards(state, owner, count);
    },

    spawn: (owner: PlayerSide, cardId: string, row: BoardRow = "melee") => {
      if (isPassive) return undefined;
      const spawned = spawnUnitToBoard(state, owner, cardId, row);
      if (!spawned) return undefined;
      recomputeAuras(state);
      return createCardSnapshot(spawned);
    },

    move: (cardArg: unknown, targetRow: BoardRow) => {
      if (isPassive) return false;
      const id = resolveInstanceId(cardArg);
      if (!id) return false;
      return moveUnitRow(state, id, targetRow, opts.actorSide);
    },

    set_meta: (cardArg: unknown, key: string, value: unknown) => {
      if (isPassive) return;
      const id = resolveInstanceId(cardArg) ?? opts.selfInstanceId;
      const ent = findEntityById(state, id);
      if (ent) {
        if (value === null || value === undefined) {
          delete ent.meta[key];
        } else {
          ent.meta[key] = value;
        }
      }
    },

    get_meta: (cardArg: unknown, key: string) => {
      const id = resolveInstanceId(cardArg) ?? opts.selfInstanceId;
      const ent = findEntityById(state, id);
      const val = ent?.meta[key];
      // A JS `undefined` is converted by wasmoon into zero Lua return values,
      // not nil. That shifts surrounding call arguments (e.g. in
      // `string.format("%s", ctx:get_meta(...))`). Return exactly one nil so
      // absent/deleted keys behave like a real Lua nil, while false, 0 and ""
      // are still returned unchanged.
      if (val === null || val === undefined) {
        return LuaMultiReturn.of(undefined);
      }
      return val;
    },

    emit_vfx: (vfxType: string, payload?: Record<string, unknown>) => {
      if (isPassive) return;
      emitEvent(state, "vfx_emitted", opts.actorSide, {
        vfxType,
        ...(payload ?? {}),
      });
    },

    play_sfx: (soundKey: string) => {
      if (isPassive) return;
      emitEvent(state, "sfx_played", opts.actorSide, { soundKey });
    },

    log: (message: unknown) => {
      const text = String(message);
      state.sandbox.appendLog("log", text, opts.sourceCardId);
      if (!isPassive) {
        emitEvent(state, "lua_log", opts.actorSide, {
          cardId: opts.sourceCardId,
          message: text,
        });
      }
    },

    random: (min: number, max: number) => {
      return state.prng.nextInt(min, max);
    },
  };

  return Object.freeze(ctx);
}
