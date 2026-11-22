import type { FastifyInstance } from "fastify";
import type {
  LegalAction,
  MatchObservation,
  WsServerFrame,
} from "@opendeck/shared";
import { openDatabase } from "../src/db/database.js";
import { createTestApp } from "./helpers.js";

export interface DatasetApp {
  app: FastifyInstance;
  db: ReturnType<typeof openDatabase>;
}

export async function createDatasetApp(): Promise<DatasetApp> {
  const db = openDatabase(":memory:");
  const app = await createTestApp({ options: { db } });
  return { app, db };
}

export function pickSafeBotLikeAction(obs: MatchObservation) {
  const legal = obs.legalActions;
  const finishMulligan = legal.find((a) => a.type === "finish_mulligan");
  if (finishMulligan) return { type: "finish_mulligan" as const };

  const endTurn = legal.find((a) => a.type === "end_turn");
  if (endTurn) return { type: "end_turn" as const };

  const playCard = legal.find(
    (a): a is Extract<LegalAction, { type: "play_card" }> =>
      a.type === "play_card" && !a.requiresTarget,
  );
  if (playCard) {
    return {
      type: "play_card" as const,
      cardInstanceId: playCard.cardInstanceId,
      row: playCard.validRows[0],
    };
  }

  const anyPlay = legal.find(
    (a): a is Extract<LegalAction, { type: "play_card" }> =>
      a.type === "play_card",
  );
  if (anyPlay) {
    const firstTarget = anyPlay.validTargets?.[0];
    return {
      type: "play_card" as const,
      cardInstanceId: anyPlay.cardInstanceId,
      row: anyPlay.validRows[0],
      target:
        firstTarget?.kind === "unit"
          ? { kind: "unit" as const, instanceId: firstTarget.instanceId }
          : firstTarget?.kind === "row"
            ? { kind: "row" as const, side: firstTarget.side, row: firstTarget.row }
            : undefined,
    };
  }

  return { type: "pass" as const };
}

export async function waitForFrame<T extends WsServerFrame["type"]>(
  messages: WsServerFrame[],
  predicate: (frame: WsServerFrame) => frame is Extract<WsServerFrame, { type: T }>,
  timeoutMs = 5000,
): Promise<Extract<WsServerFrame, { type: T }>> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const index = messages.findIndex(predicate);
    if (index !== -1) {
      const [found] = messages.splice(index, 1);
      return found as Extract<WsServerFrame, { type: T }>;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(
    `Timed out waiting for ${String(
      messages.map((message) => message.type),
    )}`,
  );
}

export async function presetDeckIds(
  app: FastifyInstance,
  cookie: string,
): Promise<{ p1: string; p2: string }> {
  const res = await app.inject({
    method: "GET",
    url: "/api/v1/decks",
    headers: { cookie },
  });
  if (res.statusCode !== 200) {
    throw new Error(`decks failed: ${res.statusCode} ${res.body}`);
  }
  const presets = (res.json().decks as Array<{ id: string; isPreset: boolean }>)
    .filter((deck) => deck.isPreset)
    .map((deck) => deck.id);
  if (presets.length < 2) throw new Error("expected two preset decks");
  return { p1: presets[0]!, p2: presets[1]! };
}

async function stateFor(
  app: FastifyInstance,
  cookie: string,
  matchId: string,
): Promise<MatchObservation> {
  const res = await app.inject({
    method: "GET",
    url: `/api/v1/matches/${matchId}/state`,
    headers: { cookie },
  });
  if (res.statusCode !== 200) {
    throw new Error(`state failed: ${res.statusCode} ${res.body}`);
  }
  return res.json().observation as MatchObservation;
}

async function waitForMatchId(
  app: FastifyInstance,
  cookie: string,
  roomCode: string,
  timeoutMs = 5000,
): Promise<string> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const rooms = await app.inject({
      method: "GET",
      url: "/api/v1/rooms",
      headers: { cookie },
    });
    if (rooms.statusCode === 200) {
      const room = (
        rooms.json().rooms as Array<{ code: string; matchId?: string | null }>
      ).find((candidate) => candidate.code === roomCode);
      if (room?.matchId) return room.matchId;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("match did not start");
}

export interface PvpResult {
  matchId: string;
  roomCode: string;
  p1Final: MatchObservation;
  p2Final: MatchObservation;
}

export async function playPvpMatch(
  app: FastifyInstance,
  p1Cookie: string,
  p2Cookie: string,
  options: { roomCode?: string } = {},
): Promise<PvpResult> {
  let roomCode = options.roomCode;
  if (!roomCode) {
    const decks = await presetDeckIds(app, p1Cookie);
    const create = await app.inject({
      method: "POST",
      url: "/api/v1/rooms",
      headers: { cookie: p1Cookie },
      payload: { mode: "pvp", deckId: decks.p1 },
    });
    if (create.statusCode !== 201) {
      throw new Error(`create room failed: ${create.body}`);
    }
    roomCode = create.json().room.code as string;

    const join = await app.inject({
      method: "POST",
      url: `/api/v1/rooms/${roomCode}/join`,
      headers: { cookie: p2Cookie },
      payload: { deckId: decks.p2 },
    });
    if (join.statusCode !== 200) throw new Error(`join failed: ${join.body}`);
  }

  const p1Frames: WsServerFrame[] = [];
  const p2Frames: WsServerFrame[] = [];
  const p1Ws = await app.injectWS("/ws", { headers: { cookie: p1Cookie } });
  const p2Ws = await app.injectWS("/ws", { headers: { cookie: p2Cookie } });
  p1Ws.on("message", (data: Buffer) =>
    p1Frames.push(JSON.parse(data.toString("utf8")) as WsServerFrame),
  );
  p2Ws.on("message", (data: Buffer) =>
    p2Frames.push(JSON.parse(data.toString("utf8")) as WsServerFrame),
  );

  try {
    p1Ws.send(JSON.stringify({ type: "room:join", roomCode, role: "player" }));
    p2Ws.send(JSON.stringify({ type: "room:join", roomCode, role: "player" }));
    await waitForFrame(
      p1Frames,
      (f): f is Extract<WsServerFrame, { type: "room:update" }> =>
        f.type === "room:update",
    );
    await waitForFrame(
      p2Frames,
      (f): f is Extract<WsServerFrame, { type: "room:update" }> =>
        f.type === "room:update",
    );
    p1Ws.send(JSON.stringify({ type: "room:ready", roomCode, ready: true }));
    p2Ws.send(JSON.stringify({ type: "room:ready", roomCode, ready: true }));

    const matchId = await waitForMatchId(app, p1Cookie, roomCode);
    let p1 = await stateFor(app, p1Cookie, matchId);
    let p2 = await stateFor(app, p2Cookie, matchId);

    for (let step = 0; step < 400 && p1.phase !== "finished"; step++) {
      if (p1.phase === "mulligan") {
        if (!p1.p1.mulliganFinished) {
          const res = await app.inject({
            method: "POST",
            url: `/api/v1/matches/${matchId}/action`,
            headers: { cookie: p1Cookie },
            payload: { action: { type: "finish_mulligan" } },
          });
          if (res.statusCode !== 200) throw new Error(res.body);
          p1 = res.json().observation as MatchObservation;
        }
        if (!p2.p2.mulliganFinished) {
          const res = await app.inject({
            method: "POST",
            url: `/api/v1/matches/${matchId}/action`,
            headers: { cookie: p2Cookie },
            payload: { action: { type: "finish_mulligan" } },
          });
          if (res.statusCode !== 200) throw new Error(res.body);
          p2 = res.json().observation as MatchObservation;
        }
        p1 = await stateFor(app, p1Cookie, matchId);
        p2 = await stateFor(app, p2Cookie, matchId);
        continue;
      }

      const actor = p1.activeSide;
      if (actor === "p1") {
        const res = await app.inject({
          method: "POST",
          url: `/api/v1/matches/${matchId}/action`,
          headers: { cookie: p1Cookie },
          payload: { action: pickSafeBotLikeAction(p1) },
        });
        if (res.statusCode !== 200) throw new Error(res.body);
        p1 = res.json().observation as MatchObservation;
        p2 = await stateFor(app, p2Cookie, matchId);
      } else if (actor === "p2") {
        const res = await app.inject({
          method: "POST",
          url: `/api/v1/matches/${matchId}/action`,
          headers: { cookie: p2Cookie },
          payload: { action: pickSafeBotLikeAction(p2) },
        });
        if (res.statusCode !== 200) throw new Error(res.body);
        p2 = res.json().observation as MatchObservation;
        p1 = await stateFor(app, p1Cookie, matchId);
      } else {
        p1 = await stateFor(app, p1Cookie, matchId);
        p2 = await stateFor(app, p2Cookie, matchId);
      }
    }

    if (p1.phase !== "finished") throw new Error("PvP match did not finish");
    return { matchId, roomCode, p1Final: p1, p2Final: p2 };
  } finally {
    p1Ws.close();
    p2Ws.close();
  }
}

export async function playBotMatch(
  app: FastifyInstance,
  playerCookie: string,
): Promise<{ matchId: string; final: MatchObservation }> {
  const decks = await presetDeckIds(app, playerCookie);
  const create = await app.inject({
    method: "POST",
    url: "/api/v1/rooms",
    headers: { cookie: playerCookie },
    payload: { mode: "pvp", deckId: decks.p1 },
  });
  if (create.statusCode !== 201) throw new Error(create.body);
  const roomCode = create.json().room.code as string;

  const addBot = await app.inject({
    method: "POST",
    url: `/api/v1/rooms/${roomCode}/bot`,
    headers: { cookie: playerCookie },
    payload: { deckId: decks.p2, difficulty: "strategic" },
  });
  if (addBot.statusCode !== 200) throw new Error(addBot.body);

  const frames: WsServerFrame[] = [];
  const ws = await app.injectWS("/ws", { headers: { cookie: playerCookie } });
  ws.on("message", (data: Buffer) =>
    frames.push(JSON.parse(data.toString("utf8")) as WsServerFrame),
  );
  try {
    ws.send(JSON.stringify({ type: "room:join", roomCode, role: "player" }));
    await waitForFrame(
      frames,
      (f): f is Extract<WsServerFrame, { type: "room:update" }> =>
        f.type === "room:update",
    );
    ws.send(JSON.stringify({ type: "room:ready", roomCode, ready: true }));
    const matchId = await waitForMatchId(app, playerCookie, roomCode);
    let obs = await stateFor(app, playerCookie, matchId);

    for (let step = 0; step < 500 && obs.phase !== "finished"; step++) {
      if (obs.phase === "mulligan" && !obs.p1.mulliganFinished) {
        const res = await app.inject({
          method: "POST",
          url: `/api/v1/matches/${matchId}/action`,
          headers: { cookie: playerCookie },
          payload: { action: { type: "finish_mulligan" } },
        });
        if (res.statusCode !== 200) throw new Error(res.body);
        obs = res.json().observation as MatchObservation;
      } else if (obs.phase === "playing" && obs.activeSide === "p1") {
        const res = await app.inject({
          method: "POST",
          url: `/api/v1/matches/${matchId}/action`,
          headers: { cookie: playerCookie },
          payload: { action: pickSafeBotLikeAction(obs) },
        });
        if (res.statusCode !== 200) throw new Error(res.body);
        obs = res.json().observation as MatchObservation;
      } else {
        await new Promise((resolve) => setTimeout(resolve, 10));
        obs = await stateFor(app, playerCookie, matchId);
      }
    }
    if (obs.phase !== "finished") throw new Error("bot match did not finish");
    return { matchId, final: obs };
  } finally {
    ws.close();
  }
}

export interface SandboxResult {
  matchId: string;
  beforeReset: Record<string, unknown>;
  afterReset: Record<string, unknown>;
}

export async function exerciseSandbox(
  app: FastifyInstance,
  cookie: string,
): Promise<SandboxResult> {
  const decks = await presetDeckIds(app, cookie);
  const create = await app.inject({
    method: "POST",
    url: "/api/v1/sandbox/matches",
    headers: { cookie },
    payload: {
      mode: "control_both",
      p1DeckId: decks.p1,
      p2DeckId: decks.p2,
      seed: "dataset-sandbox-seed",
      skipMulligan: true,
    },
  });
  if (create.statusCode !== 201) throw new Error(create.body);
  const first = create.json() as {
    matchId: string;
    spawnableCardIds: string[];
    observations: {
      p1: MatchObservation;
      p2: MatchObservation;
    };
  };

  const unit = first.observations.p1.hand?.find((card) => card.type === "unit");
  const spawn = await app.inject({
    method: "POST",
    url: `/api/v1/sandbox/matches/${first.matchId}/spawn`,
    headers: { cookie },
    payload: unit
      ? {
          side: "p2",
          cardId: unit.cardId,
          zone: "board",
          row: unit.row ?? "ranged",
        }
      : {
          side: "p2",
          cardId: first.spawnableCardIds[0],
          zone: "hand",
        },
  });
  if (spawn.statusCode !== 200) throw new Error(spawn.body);

  let obs = first.observations.p1;
  for (let step = 0; step < 80 && obs.phase !== "finished"; step++) {
    if (obs.phase === "mulligan") {
      for (const side of ["p1", "p2"] as const) {
        if (!obs[side].mulliganFinished) {
          const action = await app.inject({
            method: "POST",
            url: `/api/v1/sandbox/matches/${first.matchId}/action`,
            headers: { cookie },
            payload: { side, action: { type: "finish_mulligan" } },
          });
          if (action.statusCode !== 200) throw new Error(action.body);
          obs = action.json().observations.p1 as MatchObservation;
        }
      }
      continue;
    }
    const side = obs.activeSide;
    if (side !== "p1" && side !== "p2") break;
    const action = await app.inject({
      method: "POST",
      url: `/api/v1/sandbox/matches/${first.matchId}/action`,
      headers: { cookie },
      payload: { side, action: { type: "pass" } },
    });
    if (action.statusCode !== 200) throw new Error(action.body);
    obs = action.json().observations.p1 as MatchObservation;
  }

  const reset = await app.inject({
    method: "POST",
    url: `/api/v1/sandbox/matches/${first.matchId}/reset`,
    headers: { cookie },
    payload: { seed: "dataset-sandbox-reset-seed", skipMulligan: true },
  });
  if (reset.statusCode !== 200) throw new Error(reset.body);
  const afterReset = reset.json() as Record<string, unknown>;

  const dispose = await app.inject({
    method: "DELETE",
    url: `/api/v1/sandbox/matches/${first.matchId}`,
    headers: { cookie },
  });
  if (dispose.statusCode !== 200) throw new Error(dispose.body);

  return {
    matchId: first.matchId,
    beforeReset: first as unknown as Record<string, unknown>,
    afterReset,
  };
}

export async function exerciseBotSandbox(
  app: FastifyInstance,
  cookie: string,
): Promise<{ matchId: string }> {
  const decks = await presetDeckIds(app, cookie);
  const create = await app.inject({
    method: "POST",
    url: "/api/v1/sandbox/matches",
    headers: { cookie },
    payload: {
      mode: "vs_bot",
      p1DeckId: decks.p1,
      p2DeckId: decks.p2,
      seed: "dataset-bot-sandbox-seed",
      skipMulligan: true,
      botStrategy: "strategic",
    },
  });
  if (create.statusCode !== 201) throw new Error(create.body);
  const matchId = create.json().matchId as string;
  const action = await app.inject({
    method: "POST",
    url: `/api/v1/sandbox/matches/${matchId}/action`,
    headers: { cookie },
    payload: { side: "p1", action: { type: "pass" } },
  });
  if (action.statusCode !== 200) throw new Error(action.body);
  const dispose = await app.inject({
    method: "DELETE",
    url: `/api/v1/sandbox/matches/${matchId}`,
    headers: { cookie },
  });
  if (dispose.statusCode !== 200) throw new Error(dispose.body);
  return { matchId };
}

export async function exportDataset(
  app: FastifyInstance,
  adminCookie: string,
  query: Record<string, string | number> = {},
): Promise<{ statusCode: number; text: string; headers: Record<string, unknown> }> {
  const params = new URLSearchParams(
    Object.entries(query).map(([key, value]) => [key, String(value)]),
  );
  const res = await app.inject({
    method: "GET",
    url: `/api/v1/admin/dataset/export${params.size > 0 ? `?${params}` : ""}`,
    headers: { cookie: adminCookie },
  });
  return {
    statusCode: res.statusCode,
    text: res.body,
    headers: res.headers as Record<string, unknown>,
  };
}

export function jsonl(text: string): Array<Record<string, unknown>> {
  return text
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}
