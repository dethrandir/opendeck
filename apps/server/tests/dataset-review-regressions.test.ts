import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { verifyDataset, ReplayError } from "../src/dataset/replay.js";
import { EpisodesRepo } from "../src/db/repos/episodes-repo.js";
import {
  createInviteAndRegisterUser,
  loginAsAdmin,
} from "./helpers.js";
import {
  createDatasetApp,
  exportDataset,
  jsonl,
  playPvpMatch,
  type DatasetApp,
} from "./dataset-helpers.js";

interface ExportRecord {
  type: string;
  episodeId?: string;
  [key: string]: unknown;
}

function textOf(records: ExportRecord[]): string {
  return records.map((record) => JSON.stringify(record)).join("\n") + "\n";
}

function clone(records: ExportRecord[]): ExportRecord[] {
  return JSON.parse(JSON.stringify(records)) as ExportRecord[];
}

async function expectFailure(
  text: string,
  code: ReplayError["code"],
): Promise<void> {
  await expect(verifyDataset(text)).rejects.toMatchObject({ code });
}

describe("dataset review regressions", () => {
  let app: FastifyInstance;
  let db: DatasetApp["db"];
  let adminCookie: string;
  let p1: { userId: string; cookie: string };
  let p2: { userId: string; cookie: string };
  let pvpEpisodeId: string;
  let pvpRoomCode: string;
  let truthText: string;
  let truthRecords: ExportRecord[];

  beforeAll(async () => {
    ({ app, db } = await createDatasetApp());
    adminCookie = await loginAsAdmin(app);
    p1 = await createInviteAndRegisterUser(app, adminCookie, {
      username: "review_p1",
      displayName: "Review Player One",
      password: "review-password-123",
    });
    p2 = await createInviteAndRegisterUser(app, adminCookie, {
      username: "review_p2",
      displayName: "Review Player Two",
      password: "review-password-123",
    });
    const match = await playPvpMatch(app, p1.cookie, p2.cookie);
    pvpRoomCode = match.roomCode;
    const row = db
      .prepare("SELECT id FROM episodes WHERE match_id = ?")
      .get(match.matchId) as { id: string };
    pvpEpisodeId = row.id;
    const exported = await exportDataset(app, adminCookie, {
      episodeId: pvpEpisodeId,
      view: "truth",
    });
    expect(exported.statusCode, exported.text).toBe(200);
    truthText = exported.text;
    truthRecords = jsonl(exported.text) as ExportRecord[];
  }, 120_000);

  afterAll(async () => {
    if (app) await app.close();
    if (db) db.close();
  });

  it("exports only the seat's own accepted steps as decision/action pairs", async () => {
    for (const seat of ["p1", "p2"] as const) {
      const exported = await exportDataset(app, adminCookie, {
        episodeId: pvpEpisodeId,
        view: "seat",
        seat,
      });
      expect(exported.statusCode, exported.text).toBe(200);
      const records = jsonl(exported.text) as ExportRecord[];
      const steps = records.filter((record) => record.type === "step");
      expect(steps.length).toBeGreaterThan(0);
      expect(steps.every((step) => step.seat === seat)).toBe(true);
      expect(
        steps.every(
          (step) =>
            step.action &&
            typeof step.action === "object" &&
            typeof (step.action as { type?: unknown }).type === "string",
        ),
      ).toBe(true);
      expect(
        records.filter((record) => record.type === "observation").every(
          (record) => record.viewer === seat,
        ),
      ).toBe(true);
      expect(records.some((record) => record.type === "initial_state")).toBe(false);
      expect(records.some((record) => record.type === "content")).toBe(false);

      // The action refers to an instance in that same seat's pre-action hand.
      const play = steps.find(
        (step) =>
          (step.action as { type?: string }).type === "play_card" &&
          typeof (step.action as { cardInstanceId?: unknown }).cardInstanceId ===
            "string",
      );
      if (play) {
        const observations = records.filter(
          (record) =>
            record.type === "observation" && record.ordinal === play.ordinal,
        );
        const own = observations.find((record) => record.viewer === seat)!;
        const observation = own.observation as {
          [key: string]: { hand?: Array<{ instanceId: string }> };
        };
        const instanceId = (play.action as { cardInstanceId: string })
          .cardInstanceId;
        expect(
          observation[seat].hand?.some((card) => card.instanceId === instanceId),
        ).toBe(true);
        expect(observation[seat === "p1" ? "p2" : "p1"].hand).toBeUndefined();
      }
    }

    const spectator = await exportDataset(app, adminCookie, {
      episodeId: pvpEpisodeId,
      view: "seat",
      seat: "spectator",
    });
    expect(spectator.statusCode).toBe(200);
    const spectatorRecords = jsonl(spectator.text) as ExportRecord[];
    expect(spectatorRecords.some((record) => record.type === "step")).toBe(false);
    expect(spectatorRecords.some((record) => record.type === "initial_state")).toBe(
      false,
    );
  });

  it("redacts opponent mulligan and hand-spawn ids while keeping the viewer's own", async () => {
    const create = await app.inject({
      method: "POST",
      url: "/api/v1/sandbox/matches",
      headers: { cookie: p1.cookie },
      payload: { mode: "control_both", seed: "review-redaction", skipMulligan: false },
    });
    expect(create.statusCode, create.body).toBe(201);
    const first = create.json() as {
      matchId: string;
      observations: {
        p1: { hand: Array<{ instanceId: string; cardId: string }> };
        p2: { hand: Array<{ instanceId: string; cardId: string }> };
      };
    };
    const p1Mulligan = await app.inject({
      method: "POST",
      url: `/api/v1/sandbox/matches/${first.matchId}/action`,
      headers: { cookie: p1.cookie },
      payload: {
        side: "p1",
        action: {
          type: "mulligan",
          cardInstanceId: first.observations.p1.p1.hand[0]!.instanceId,
        },
      },
    });
    expect(p1Mulligan.statusCode, p1Mulligan.body).toBe(200);
    const p2Mulligan = await app.inject({
      method: "POST",
      url: `/api/v1/sandbox/matches/${first.matchId}/action`,
      headers: { cookie: p1.cookie },
      payload: {
        side: "p2",
        action: {
          type: "mulligan",
          cardInstanceId: first.observations.p2.p2.hand[0]!.instanceId,
        },
      },
    });
    expect(p2Mulligan.statusCode, p2Mulligan.body).toBe(200);
    const spawn = await app.inject({
      method: "POST",
      url: `/api/v1/sandbox/matches/${first.matchId}/spawn`,
      headers: { cookie: p1.cookie },
      payload: {
        side: "p2",
        cardId: first.observations.p2.p2.hand[0]!.cardId,
        zone: "hand",
      },
    });
    expect(spawn.statusCode, spawn.body).toBe(200);
    const dispose = await app.inject({
      method: "DELETE",
      url: `/api/v1/sandbox/matches/${first.matchId}`,
      headers: { cookie: p1.cookie },
    });
    expect(dispose.statusCode).toBe(200);

    const episode = db
      .prepare("SELECT id FROM episodes WHERE match_id = ?")
      .get(first.matchId) as { id: string };
    const truth = await exportDataset(app, adminCookie, {
      episodeId: episode.id,
      view: "truth",
    });
    const seat = await exportDataset(app, adminCookie, {
      episodeId: episode.id,
      view: "seat",
      seat: "p1",
    });
    const truthRecords = jsonl(truth.text) as ExportRecord[];
    const seatRecords = jsonl(seat.text) as ExportRecord[];

    const p2MulliganTruth = truthRecords.find(
      (record) =>
        record.type === "event" &&
        record.eventType === "mulligan_card" &&
        record.actorSide === "p2",
    );
    const p2MulliganSeat = seatRecords.find(
      (record) =>
        record.type === "event" &&
        record.eventType === "mulligan_card" &&
        record.actorSide === "p2",
    );
    const p1MulliganSeat = seatRecords.find(
      (record) =>
        record.type === "event" &&
        record.eventType === "mulligan_card" &&
        record.actorSide === "p1",
    );
    expect(
      (p2MulliganTruth!.payload as Record<string, unknown>).returnedInstanceId,
    ).toBeTruthy();
    expect(
      (p2MulliganSeat!.payload as Record<string, unknown>).returnedInstanceId,
    ).toBeUndefined();
    expect(
      (p2MulliganSeat!.payload as Record<string, unknown>).returnedCardId,
    ).toBeUndefined();
    expect(
      (p1MulliganSeat!.payload as Record<string, unknown>).returnedInstanceId,
    ).toBeTruthy();

    const handSpawnTruth = truthRecords.find(
      (record) =>
        record.type === "event" &&
        record.eventType === "card_spawned" &&
        (record.payload as Record<string, unknown>).zone === "hand",
    );
    const handSpawnSeat = seatRecords.find(
      (record) =>
        record.type === "event" &&
        record.eventType === "card_spawned" &&
        (record.payload as { zone?: unknown }).zone === "hand",
    );
    expect((handSpawnTruth!.payload as Record<string, unknown>).cardId).toBeTruthy();
    expect(
      (handSpawnSeat!.payload as Record<string, unknown>).cardId,
    ).toBeUndefined();

    const seatSteps = seatRecords.filter((record) => record.type === "step");
    expect(seatSteps.length).toBeGreaterThan(0);
    expect(seatSteps.every((step) => step.seat === "p1")).toBe(true);
  });

  it("keeps pseudonyms stable per human, different between humans, and omits raw ids", async () => {
    const pvpSeats = db
      .prepare(
        "SELECT seat, player_pseudonym FROM episode_seats WHERE episode_id = ? ORDER BY seat",
      )
      .all(pvpEpisodeId) as Array<{ seat: string; player_pseudonym: string }>;
    const p1Pseudonym = pvpSeats.find((seat) => seat.seat === "p1")!
      .player_pseudonym;
    const p2Pseudonym = pvpSeats.find((seat) => seat.seat === "p2")!
      .player_pseudonym;
    expect(p1Pseudonym).toMatch(/^pl_[0-9a-f]{24}$/);
    expect(p2Pseudonym).toMatch(/^pl_[0-9a-f]{24}$/);
    expect(p1Pseudonym).not.toBe(p2Pseudonym);

    // Two more episodes from the same owner must reuse the same pseudonym.
    for (let index = 0; index < 2; index++) {
      const create = await app.inject({
        method: "POST",
        url: "/api/v1/sandbox/matches",
        headers: { cookie: p1.cookie },
        payload: {
          mode: "control_both",
          seed: `pseudonym-${index}`,
          skipMulligan: true,
        },
      });
      expect(create.statusCode, create.body).toBe(201);
      const dispose = await app.inject({
        method: "DELETE",
        url: `/api/v1/sandbox/matches/${create.json().matchId}`,
        headers: { cookie: p1.cookie },
      });
      expect(dispose.statusCode).toBe(200);
    }
    const sandboxSeats = db
      .prepare(
        "SELECT es.seat, es.player_pseudonym FROM episode_seats es JOIN episodes e ON e.id = es.episode_id WHERE e.kind = 'sandbox'",
      )
      .all() as Array<{ seat: string; player_pseudonym: string }>;
    expect(sandboxSeats.length).toBeGreaterThanOrEqual(4);
    expect(
      sandboxSeats.every((seat) => seat.player_pseudonym === p1Pseudonym),
    ).toBe(true);

    for (const raw of [p1.userId, p2.userId, pvpRoomCode, "review_p1", "review_p2"]) {
      expect(truthText).not.toContain(raw);
    }
    const all = JSON.stringify(db.prepare("SELECT * FROM episode_seats").all());
    expect(all).not.toContain(p1.userId);
    expect(all).not.toContain(p2.userId);
    expect(all).not.toContain(pvpRoomCode);
  });

  it("verifies exported observation, initial and final hashes", async () => {
    const summary = await verifyDataset(truthText);
    expect(summary.completed).toBe(1);

    const stepTampered = clone(truthRecords);
    const observation = stepTampered.find((record) => record.type === "observation")!;
    (observation.observation as { p1: { handCount: number } }).p1.handCount = 99;
    await expectFailure(textOf(stepTampered), "OBSERVATION_MISMATCH");

    const initialObservationTampered = clone(truthRecords);
    const initialObservation = initialObservationTampered.find(
      (record) => record.type === "initial_observation" && record.viewer === "p1",
    )!;
    (initialObservation.observation as { round: number }).round = 3;
    await expectFailure(textOf(initialObservationTampered), "INITIAL_OBSERVATION_MISMATCH");

    const initialStateTampered = clone(truthRecords);
    const initial = initialStateTampered.find((record) => record.type === "initial_state")!;
    (initial.state as { seed: string }).seed = "tampered";
    await expectFailure(textOf(initialStateTampered), "INITIAL_STATE_MISMATCH");

    const finalObservationTampered = clone(truthRecords);
    const final = finalObservationTampered.find((record) => record.type === "final")!;
    (final.observations as { p1: { displayName: string } }).p1.displayName =
      "Tampered";
    await expectFailure(textOf(finalObservationTampered), "FINAL_OBSERVATION_MISMATCH");

    const finalStatusTampered = clone(truthRecords);
    const final2 = finalStatusTampered.find((record) => record.type === "final")!;
    final2.status = "partial";
    await expectFailure(textOf(finalStatusTampered), "MALFORMED_RECORD");

    const missingEpisode = clone(truthRecords).filter(
      (record) => record.type !== "episode",
    );
    await expectFailure(textOf(missingEpisode), "MALFORMED_RECORD");
  });

  it("rejects unsupported or inconsistent versions", async () => {
    const engine = clone(truthRecords);
    engine[0]!.engineVersion = "999.0.0-incompatible";
    await expectFailure(textOf(engine), "VERSION_UNSUPPORTED");

    const rules = clone(truthRecords);
    const episode = rules.find((record) => record.type === "episode")!;
    (episode.rules as { rulesVersion: number }).rulesVersion = 999;
    await expectFailure(textOf(rules), "VERSION_UNSUPPORTED");

    const dataset = clone(truthRecords);
    dataset[0]!.schemaVersion = 2;
    await expectFailure(textOf(dataset), "SCHEMA_UNSUPPORTED");

    const content = clone(truthRecords);
    const contentRecord = content.find((record) => record.type === "content")!;
    contentRecord.schemaVersion = 2;
    await expectFailure(textOf(content), "SCHEMA_UNSUPPORTED");

    const initial = clone(truthRecords);
    const init = initial.find((record) => record.type === "initial_state")!;
    (init.state as { schemaVersion: number }).schemaVersion = 2;
    await expectFailure(textOf(initial), "MALFORMED_RECORD");
  });

  it("rejects content, action, event, final-state and malformed corruption", async () => {
    const content = clone(truthRecords);
    const contentRecord = content.find((record) => record.type === "content")!;
    (contentRecord.cards as Array<{ name: string }>)[0]!.name = "tampered";
    await expectFailure(textOf(content), "CONTENT_MISMATCH");

    const missingContent = clone(truthRecords).filter(
      (record) => record.type !== "content",
    );
    await expectFailure(textOf(missingContent), "MISSING_CONTENT");

    const action = clone(truthRecords);
    const step = action.find((record) => record.type === "step")!;
    step.action = { type: "play_card", cardInstanceId: "not-a-card", row: "melee" };
    await expectFailure(textOf(action), "ACTION_REJECTED");

    const event = clone(truthRecords);
    const firstEvent = event.find((record) => record.type === "event")!;
    (firstEvent.payload as Record<string, unknown>).tampered = true;
    await expectFailure(textOf(event), "EVENT_MISMATCH");

    const final = clone(truthRecords);
    const finalRecord = final.find((record) => record.type === "final")!;
    finalRecord.finalStateSha256 = "sha256:0000";
    await expectFailure(textOf(final), "FINAL_STATE_MISMATCH");

    await expectFailure(`${truthText}{not json}\n`, "MALFORMED_RECORD");
  });

  it("fails closed on degraded episodes and exports the error", async () => {
    const repo = new EpisodesRepo(db);
    repo.markDegraded(pvpEpisodeId, "simulated review failure");
    try {
      const exported = await exportDataset(app, adminCookie, {
        episodeId: pvpEpisodeId,
        view: "truth",
      });
      expect(exported.statusCode).toBe(200);
      const records = jsonl(exported.text) as ExportRecord[];
      const episode = records.find((record) => record.type === "episode")!;
      expect(episode.recordingStatus).toBe("degraded");
      expect(episode.recordingError).toContain("simulated review failure");
      const final = records.find((record) => record.type === "final")!;
      expect(final.recordingStatus).toBe("degraded");
      await expectFailure(exported.text, "RECORDING_DEGRADED");
    } finally {
      db.prepare(
        "UPDATE episodes SET recording_status = 'ok', recording_error = NULL WHERE id = ?",
      ).run(pvpEpisodeId);
    }
  });

  it("paginates exactly at the 500 boundary for export and summaries", async () => {
    const repo = new EpisodesRepo(db);
    const contentSha = "sha256:page-fixture";
    repo.insertContentSnapshot({
      sha256: contentSha,
      schemaVersion: 1,
      snapshotJson: JSON.stringify({
        schemaVersion: 1,
        packs: [],
        cards: [],
        decks: [],
        scripts: {},
      }),
      createdAt: new Date().toISOString(),
    });
    for (let index = 0; index < 501; index++) {
      const id = `ep_page_${String(index).padStart(4, "0")}`;
      const startedAt = `2099-01-01T00:${String(Math.floor(index / 60)).padStart(
        2,
        "0",
      )}:${String(index % 60).padStart(2, "0")}.000Z`;
      repo.createEpisode({
        id,
        schemaVersion: 1,
        kind: "sandbox",
        matchId: `fixture_${index}`,
        parentEpisodeId: null,
        rankedEligible: false,
        seed: `seed-${index}`,
        contentSha256: contentSha,
        rulesJson: JSON.stringify({}),
        initialStateJson: "{}",
        initialStateSha256: "sha256:fixture",
        initialObservationsJson: JSON.stringify({
          p1: {},
          p2: {},
          spectator: {},
        }),
        startedAt,
        lastActivityAt: startedAt,
      });
      repo.interruptEpisode({
        id,
        reason: "fixture",
        finalObservationsJson: null,
        finalStateSha256: null,
        sandboxLogsJson: null,
        endedAt: startedAt,
      });
    }

    const first = await exportDataset(app, adminCookie, {
      view: "seat",
      seat: "p1",
      limit: 500,
    });
    expect(first.statusCode, first.text).toBe(200);
    const firstRecords = jsonl(first.text) as ExportRecord[];
    const firstEpisodes = firstRecords.filter((record) => record.type === "episode");
    expect(firstEpisodes).toHaveLength(500);
    const page = firstRecords.find((record) => record.type === "page");
    expect(page).toBeTruthy();
    const cursor = String(page!.nextCursor);
    expect(cursor.length).toBeGreaterThan(0);

    const second = await exportDataset(app, adminCookie, {
      view: "seat",
      seat: "p1",
      limit: 500,
      cursor,
    });
    const secondEpisodes = (jsonl(second.text) as ExportRecord[]).filter(
      (record) => record.type === "episode",
    );
    expect(secondEpisodes.length).toBeGreaterThan(0);
    expect(
      secondEpisodes.some((record) => record.episodeId === firstEpisodes[0]!.episodeId),
    ).toBe(false);
    expect(second.text).not.toContain('"type":"page"');

    const summaries = await app.inject({
      method: "GET",
      url: "/api/v1/admin/dataset/episodes?limit=500",
      headers: { cookie: adminCookie },
    });
    expect(summaries.statusCode, summaries.body).toBe(200);
    expect(String(summaries.headers["cache-control"])).toBe("no-store");
    expect(summaries.json().episodes).toHaveLength(500);
    expect(summaries.json().nextCursor).toBeTruthy();
  }, 60_000);
});
