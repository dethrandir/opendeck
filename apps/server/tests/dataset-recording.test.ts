import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { verifyDataset } from "../src/dataset/replay.js";
import { labelStatus } from "../src/services/episode-serialization.js";
import type { EpisodeRow } from "../src/db/repos/episodes-repo.js";
import {
  createInviteAndRegisterUser,
  loginAsAdmin,
} from "./helpers.js";
import {
  createDatasetApp,
  exerciseBotSandbox,
  exerciseSandbox,
  exportDataset,
  jsonl,
  playBotMatch,
  playPvpMatch,
  type DatasetApp,
} from "./dataset-helpers.js";

const TEST_PASSWORD = "dataset-password-123";

describe("dataset recording across PvP, bot and sandbox", () => {
  let app: FastifyInstance;
  let db: DatasetApp["db"];
  let adminCookie: string;
  let p1: { userId: string; cookie: string };
  let p2: { userId: string; cookie: string };
  let pvpMatchId: string;
  let rematchId: string;
  let pvpRoomCode: string;
  let botMatchId: string;
  let sandboxMatchId: string;
  let botSandboxMatchId: string;

  beforeAll(async () => {
    ({ app, db } = await createDatasetApp());
    adminCookie = await loginAsAdmin(app);
    p1 = await createInviteAndRegisterUser(app, adminCookie, {
      username: "dataset_p1",
      displayName: "Dataset Player One",
      password: TEST_PASSWORD,
    });
    p2 = await createInviteAndRegisterUser(app, adminCookie, {
      username: "dataset_p2",
      displayName: "Dataset Player Two",
      password: TEST_PASSWORD,
    });
    const firstPvp = await playPvpMatch(app, p1.cookie, p2.cookie);
    pvpMatchId = firstPvp.matchId;
    pvpRoomCode = firstPvp.roomCode;
    const rematch = await app.inject({
      method: "POST",
      url: `/api/v1/rooms/${pvpRoomCode}/rematch`,
      headers: { cookie: p1.cookie },
    });
    expect(rematch.statusCode, rematch.body).toBe(200);
    rematchId = (
      await playPvpMatch(app, p1.cookie, p2.cookie, { roomCode: pvpRoomCode })
    ).matchId;
    expect(rematchId).not.toBe(pvpMatchId);
    botMatchId = (await playBotMatch(app, p1.cookie)).matchId;
    sandboxMatchId = (await exerciseSandbox(app, p1.cookie)).matchId;
    botSandboxMatchId = (await exerciseBotSandbox(app, p1.cookie)).matchId;
  }, 180_000);

  afterAll(async () => {
    if (app) await app.close();
    if (db) db.close();
  });

  function episodes(): EpisodeRow[] {
    return (
      db
        .prepare("SELECT * FROM episodes ORDER BY started_at ASC, id ASC")
        .all() as Array<Record<string, unknown>>
    ).map((row) => ({
      id: String(row.id),
      schemaVersion: Number(row.schema_version),
      kind: String(row.kind) as EpisodeRow["kind"],
      matchId: String(row.match_id),
      parentEpisodeId:
        row.parent_episode_id === null ? null : String(row.parent_episode_id),
      status: String(row.status) as EpisodeRow["status"],
      interruptionReason:
        row.interruption_reason === null ? null : String(row.interruption_reason),
      rankedEligible: Number(row.ranked_eligible) === 1,
      seed: String(row.seed),
      contentSha256: String(row.content_sha256),
      rulesJson: String(row.rules_json),
      initialStateJson: String(row.initial_state_json),
      initialStateSha256: String(row.initial_state_sha256),
      initialObservationsJson: String(row.initial_observations_json),
      outcomeJson: row.outcome_json === null ? null : String(row.outcome_json),
      finalObservationsJson:
        row.final_observations_json === null
          ? null
          : String(row.final_observations_json),
      finalStateSha256:
        row.final_state_sha256 === null ? null : String(row.final_state_sha256),
      sandboxLogsJson:
        row.sandbox_logs_json === null ? null : String(row.sandbox_logs_json),
      recordingStatus: String(row.recording_status) as EpisodeRow["recordingStatus"],
      recordingError:
        row.recording_error === null ? null : String(row.recording_error),
      startedAt: String(row.started_at),
      endedAt: row.ended_at === null ? null : String(row.ended_at),
      lastActivityAt: String(row.last_activity_at),
    }));
  }

  it("persists distinct PvP, bot and sandbox episodes with decisions, events and snapshots", () => {
    const all = episodes();
    const pvp = all.find((e) => e.matchId === pvpMatchId);
    const bot = all.find((e) => e.matchId === botMatchId);
    const sandbox = all.filter(
      (e) => e.kind === "sandbox" && e.matchId === sandboxMatchId,
    );

    expect(pvp?.kind).toBe("pvp");
    expect(pvp?.status).toBe("completed");
    expect(pvp?.rankedEligible).toBe(true);
    expect(pvp?.recordingStatus).toBe("ok");
    expect(pvp?.outcomeJson).toBeTruthy();
    expect(pvp?.finalStateSha256).toMatch(/^sha256:/);

    const rematch = all.find((e) => e.matchId === rematchId);
    expect(rematch?.kind).toBe("pvp");
    expect(rematch?.status).toBe("completed");
    expect(rematch?.parentEpisodeId).toBe(pvp?.id);
    expect(rematch?.id).not.toBe(pvp?.id);

    expect(bot?.kind).toBe("bot");
    expect(bot?.status).toBe("completed");
    expect(bot?.rankedEligible).toBe(true);
    const botSteps = db
      .prepare(
        "SELECT actor_kind, COUNT(*) AS n FROM episode_steps WHERE episode_id = ? GROUP BY actor_kind",
      )
      .all(bot!.id) as Array<{ actor_kind: string; n: number }>;
    expect(botSteps.find((s) => s.actor_kind === "bot")?.n).toBeGreaterThan(0);
    const botSeat = db
      .prepare(
        "SELECT role, bot_policy, player_pseudonym FROM episode_seats WHERE episode_id = ? AND seat = 'p2'",
      )
      .get(bot!.id) as Record<string, unknown>;
    expect(botSeat.role).toBe("bot");
    expect(botSeat.bot_policy).toBe("strategic");
    expect(botSeat.player_pseudonym).toBeNull();

    // control_both: both seats are human, share the owner pseudonym, and the
    // reset creates a new episode with a parent link while keeping the public id.
    expect(sandbox).toHaveLength(2);
    expect(sandbox[0]?.status).toBe("completed");
    expect(sandbox[1]?.status).toBe("interrupted");
    expect(sandbox[1]?.interruptionReason).toBe("sandbox_disposed");
    expect(sandbox.every((e) => e.matchId === sandboxMatchId)).toBe(true);
    expect(sandbox[1]?.parentEpisodeId).toBe(sandbox[0]?.id);
    expect(sandbox.every((e) => e.rankedEligible === false)).toBe(true);
    expect(sandbox[1]?.sandboxLogsJson).toBeTruthy();

    const botSandbox = all.find((e) => e.matchId === botSandboxMatchId);
    expect(botSandbox?.kind).toBe("sandbox");
    expect(botSandbox?.status).toBe("interrupted");
    expect(botSandbox?.rankedEligible).toBe(false);
    const botSandboxSeat = db
      .prepare(
        "SELECT role, bot_policy FROM episode_seats WHERE episode_id = ? AND seat = 'p2'",
      )
      .get(botSandbox!.id) as Record<string, unknown>;
    expect(botSandboxSeat.role).toBe("bot");
    expect(botSandboxSeat.bot_policy).toBe("strategic");
    const botSandboxSteps = db
      .prepare(
        "SELECT actor_kind, COUNT(*) AS n FROM episode_steps WHERE episode_id = ? GROUP BY actor_kind",
      )
      .all(botSandbox!.id) as Array<{ actor_kind: string; n: number }>;
    expect(
      botSandboxSteps.find((step) => step.actor_kind === "bot")?.n ?? 0,
    ).toBeGreaterThan(0);

    for (const episode of all) {
      expect(episode.schemaVersion).toBe(1);
      expect(episode.contentSha256).toMatch(/^sha256:/);
      expect(episode.initialStateJson).toContain('"firstPlayer"');
      expect(episode.initialObservationsJson).toContain('"p1"');
      const steps = db
        .prepare("SELECT * FROM episode_steps WHERE episode_id = ? ORDER BY ordinal")
        .all(episode.id) as Array<Record<string, unknown>>;
      // A reset followed immediately by disposal has no accepted decision yet.
      if (episode.status === "completed") {
        expect(steps.length).toBeGreaterThan(0);
      }
      for (const step of steps) {
        expect(JSON.parse(String(step.observations_json))).toHaveProperty("p1");
        expect(JSON.parse(String(step.observations_json))).toHaveProperty("p2");
        expect(String(step.observations_sha256)).toMatch(/^sha256:/);
      }
      const events = db
        .prepare("SELECT COUNT(*) AS n FROM episode_events WHERE episode_id = ?")
        .get(episode.id) as { n: number };
      expect(Number(events.n)).toBeGreaterThan(0);
    }

    // Sandbox fixtures must be visible as steps, including the spawn.
    const sandboxSteps = db
      .prepare(
        "SELECT step_kind, action_json FROM episode_steps WHERE episode_id = ? ORDER BY ordinal",
      )
      .all(sandbox[0]!.id) as Array<Record<string, unknown>>;
    expect(sandboxSteps.some((s) => s.step_kind === "spawn")).toBe(true);
  });

  it("sneaks no usernames, display names or credentials into dataset tables", () => {
    const dump = JSON.stringify({
      episodes: episodes(),
      seats: db.prepare("SELECT * FROM episode_seats").all(),
      steps: db.prepare("SELECT * FROM episode_steps").all(),
      events: db.prepare("SELECT * FROM episode_events").all(),
      snapshots: db.prepare("SELECT * FROM dataset_content_snapshots").all(),
      meta: db.prepare("SELECT * FROM dataset_meta").all(),
    });
    for (const forbidden of [
      "dataset_p1",
      "dataset_p2",
      "Dataset Player One",
      "Dataset Player Two",
      TEST_PASSWORD,
      "opendeck_session",
      "password_hash",
      "room_code",
      "token_hash",
      "Bearer ",
      "odk_",
    ]) {
      expect(dump).not.toContain(forbidden);
    }
    const salt = db
      .prepare("SELECT value FROM dataset_meta WHERE key = 'pseudonym_salt'")
      .get() as { value: string };
    expect(salt.value).toMatch(/^[0-9a-f]{64}$/);
    // The salt itself must never appear in exported records (checked below).
  });

  it("keeps sandbox experiments out of ranked matches and user stats", () => {
    const matches = db
      .prepare("SELECT id FROM matches WHERE id LIKE 'sandbox_%'")
      .all() as Array<{ id: string }>;
    expect(matches).toHaveLength(0);
    const stats = db.prepare("SELECT * FROM user_stats").all();
    // Exactly the PvP + bot match rows can contribute; sandbox must not add.
    const pvpAndBot = db
      .prepare("SELECT COUNT(*) AS n FROM matches WHERE id IN (?, ?, ?)")
      .get(pvpMatchId, rematchId, botMatchId) as { n: number };
    expect(Number(pvpAndBot.n)).toBe(3);
    expect(stats.length).toBeGreaterThan(0);
  });

  it("exports admin-only truth and seat views, and hidden information stays hidden", async () => {
    const anonymous = await app.inject({
      method: "GET",
      url: "/api/v1/admin/dataset/export",
    });
    expect(anonymous.statusCode).toBe(401);

    const asPlayer = await app.inject({
      method: "GET",
      url: "/api/v1/admin/dataset/export",
      headers: { cookie: p1.cookie },
    });
    expect(asPlayer.statusCode).toBe(403);

    const rows = episodes();
    const pvp = rows.find((e) => e.matchId === pvpMatchId)!;
    const truthOne = await exportDataset(app, adminCookie, {
      episodeId: pvp.id,
      view: "truth",
    });
    expect(truthOne.statusCode).toBe(200);
    expect(String(truthOne.headers["content-type"])).toContain("application/x-ndjson");
    expect(String(truthOne.headers["cache-control"])).toBe("no-store");
    expect(String(truthOne.headers["content-disposition"])).toContain("attachment");
    const truthRecords = jsonl(truthOne.text);
    expect(truthRecords[0]?.type).toBe("dataset");
    expect(truthRecords.some((r) => r.type === "content")).toBe(true);
    expect(truthRecords.some((r) => r.type === "initial_state")).toBe(true);
    expect(truthRecords.some((r) => r.type === "step")).toBe(true);
    expect(truthRecords.some((r) => r.type === "event")).toBe(true);
    expect(truthRecords.some((r) => r.type === "final")).toBe(true);
    const truthDump = truthOne.text;
    const saltRow = db
      .prepare("SELECT value FROM dataset_meta WHERE key = 'pseudonym_salt'")
      .get() as { value: string };
    expect(truthDump).not.toContain(saltRow.value);
    for (const forbidden of [
      "dataset_p1",
      "dataset_p2",
      "Dataset Player One",
      "Dataset Player Two",
      TEST_PASSWORD,
      "opendeck_session",
      "Bearer ",
      "odk_",
      "pseudonym_salt",
    ]) {
      expect(truthDump).not.toContain(forbidden);
    }

    const seat1 = await exportDataset(app, adminCookie, {
      episodeId: pvp.id,
      view: "seat",
      seat: "p1",
    });
    expect(seat1.statusCode).toBe(200);
    const seatRecords = jsonl(seat1.text);
    expect(seatRecords[0]).toMatchObject({ type: "dataset", view: "seat", seat: "p1" });
    expect(seatRecords.some((r) => r.type === "content")).toBe(false);
    expect(seatRecords.some((r) => r.type === "initial_state")).toBe(false);
    const seatSteps = seatRecords.filter((r) => r.type === "step");
    expect(seatSteps.length).toBeGreaterThan(0);
    expect(seatSteps.every((r) => r.seat === "p1")).toBe(true);
    expect(seatSteps.every((r) => r.action && typeof r.action === "object")).toBe(
      true,
    );
    expect(seatRecords.some((r) => r.type === "initial_observation")).toBe(true);
    const seatObservations = seatRecords.filter((r) => r.type === "observation");
    expect(seatObservations.length).toBeGreaterThan(0);
    expect(seatObservations.every((r) => r.viewer === "p1")).toBe(true);

    const seatEpisodes = seatRecords.filter((r) => r.type === "episode");
    expect(seatEpisodes).toHaveLength(1);
    expect(seatEpisodes[0]!.seed).toBeUndefined();
    expect(seatEpisodes[0]!.rules).toBeUndefined();
    const seats = seatEpisodes[0]!.seats as Array<Record<string, unknown>>;
    for (const seat of seats) {
      expect(seat.cardIds).toBeUndefined();
      expect(seat.deckId).toBeUndefined();
      expect(seat.playerPseudonym).toBeUndefined();
    }

    // A private opponent draw must not expose card or instance ids to p1.
    const p2PrivateDraw = truthRecords.find(
      (r) =>
        r.type === "event" &&
        r.eventType === "card_drawn" &&
        r.actorSide === "p2",
    );
    expect(p2PrivateDraw).toBeTruthy();
    const seatPrivateDraw = seatRecords.find(
      (r) =>
        r.type === "event" &&
        r.eventType === "card_drawn" &&
        r.actorSide === "p2",
    );
    expect(seatPrivateDraw).toBeTruthy();
    const privatePayload = p2PrivateDraw!.payload as Record<string, unknown>;
    const seatPayload = seatPrivateDraw!.payload as Record<string, unknown>;
    expect(privatePayload.cardId).toBeTruthy();
    expect(seatPayload.cardId).toBeUndefined();
    expect(seatPayload.instanceId).toBeUndefined();
  });

  it("replays a completed PvP episode deterministically from the stored snapshot", async () => {
    const rows = episodes();
    const pvp = rows.find((e) => e.matchId === pvpMatchId)!;
    const truth = await exportDataset(app, adminCookie, {
      episodeId: pvp.id,
      view: "truth",
    });
    const summary = await verifyDataset(truth.text);
    expect(summary.episodes).toBe(1);
    expect(summary.completed).toBe(1);
    expect(summary.steps).toBeGreaterThan(0);
    expect(summary.events).toBeGreaterThan(0);

    // Same bytes and same snapshot replay again.
    const again = await verifyDataset(truth.text);
    expect(again).toEqual(summary);
  }, 30_000);

  it("replays bot and sandbox episodes, including partial/interrupted labels", async () => {
    const truth = await exportDataset(app, adminCookie, {
      view: "truth",
      limit: 50,
    });
    const summary = await verifyDataset(truth.text);
    expect(summary.episodes).toBeGreaterThanOrEqual(6);
    expect(summary.completed).toBeGreaterThanOrEqual(4);
    expect(summary.interrupted).toBeGreaterThanOrEqual(1);

    const records = jsonl(truth.text);
    const sandboxEpisode = records.find(
      (r) => r.type === "episode" && r.kind === "sandbox" && r.status === "interrupted",
    );
    expect(sandboxEpisode).toBeTruthy();
    expect(sandboxEpisode!.interruptionReason).toBe("sandbox_disposed");
  }, 30_000);

  it("labels a live unfinished episode as partial, not complete", async () => {
    const create = await app.inject({
      method: "POST",
      url: "/api/v1/sandbox/matches",
      headers: { cookie: p1.cookie },
      payload: { mode: "control_both", seed: "partial-live", skipMulligan: true },
    });
    expect(create.statusCode).toBe(201);
    const matchId = create.json().matchId as string;
    const active = episodes().find((episode) => episode.matchId === matchId)!;
    const truth = await exportDataset(app, adminCookie, {
      episodeId: active.id,
      view: "truth",
    });
    const records = jsonl(truth.text);
    const episodeRecord = records.find((record) => record.type === "episode");
    expect(episodeRecord?.status).toBe("partial");
    const summary = await verifyDataset(truth.text);
    expect(summary.partial).toBe(1);
    expect(summary.completed).toBe(0);

    const dispose = await app.inject({
      method: "DELETE",
      url: `/api/v1/sandbox/matches/${matchId}`,
      headers: { cookie: p1.cookie },
    });
    expect(dispose.statusCode).toBe(200);
    const afterDispose = await exportDataset(app, adminCookie, {
      episodeId: active.id,
      view: "truth",
    });
    const afterRecord = jsonl(afterDispose.text).find(
      (record) => record.type === "episode",
    );
    expect(afterRecord?.status).toBe("interrupted");
    expect(afterRecord?.interruptionReason).toBe("sandbox_disposed");
  }, 30_000);

  it("paginates with an opaque cursor and never exceeds the requested limit", async () => {
    const first = await exportDataset(app, adminCookie, { limit: 2 });
    const firstRecords = jsonl(first.text);
    const pageRecord = firstRecords.find((r) => r.type === "page");
    expect(pageRecord).toBeTruthy();
    const cursor = String(pageRecord!.nextCursor);
    expect(cursor.length).toBeGreaterThan(0);

    const second = await exportDataset(app, adminCookie, {
      limit: 2,
      cursor,
    });
    const secondRecords = jsonl(second.text);
    const firstEpisodeIds = firstRecords
      .filter((r) => r.type === "episode")
      .map((r) => r.episodeId);
    const secondEpisodeIds = secondRecords
      .filter((r) => r.type === "episode")
      .map((r) => r.episodeId);
    expect(firstEpisodeIds).toHaveLength(2);
    expect(secondEpisodeIds.length).toBeGreaterThan(0);
    expect(secondEpisodeIds.some((id) => firstEpisodeIds.includes(id))).toBe(false);

    const summaries = await app.inject({
      method: "GET",
      url: "/api/v1/admin/dataset/episodes?limit=2",
      headers: { cookie: adminCookie },
    });
    expect(summaries.statusCode).toBe(200);
    expect(summaries.json().episodes).toHaveLength(2);
    expect(summaries.json().nextCursor).toBeTruthy();
  });

  it("labels episodes honestly when a process leaves active rows behind", () => {
    const rows = episodes();
    const sandbox = rows.find(
      (e) => e.kind === "sandbox" && e.status === "interrupted",
    )!;
    const active = db
      .prepare("SELECT COUNT(*) AS n FROM episodes WHERE status = 'active'")
      .get() as { n: number };
    expect(Number(active.n)).toBe(0);
    expect(labelStatus(sandbox)).toBe("interrupted");
  });
});
