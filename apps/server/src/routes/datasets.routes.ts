import { Readable } from "node:stream";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { redactEventForViewer } from "@opendeck/engine";
import type { AuthService } from "../auth/auth-service.js";
import type { EpisodesRepo, EpisodeRow } from "../db/repos/episodes-repo.js";
import { BUILD_ID } from "../version.js";
import {
  buildDatasetHeader,
  buildEpisodeRecord,
  buildEventRecord,
  buildFinalRecord,
  buildInitialObservationRecord,
  buildInitialStateRecord,
  buildObservationRecords,
  buildStepRecord,
  eventFromRow,
  labelStatus,
  type EpisodeView,
} from "../services/episode-serialization.js";

interface ExportQuery {
  episodeId?: string;
  view?: string;
  seat?: string;
  cursor?: string;
  limit?: string | number;
}

interface Cursor {
  startedAt: string;
  id: string;
}

function encodeCursor(row: EpisodeRow): string {
  return Buffer.from(
    JSON.stringify({ startedAt: row.startedAt, id: row.id }),
    "utf8",
  ).toString("base64url");
}

function decodeCursor(raw: string | undefined): Cursor | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(
      Buffer.from(raw, "base64url").toString("utf8"),
    ) as Partial<Cursor>;
    if (
      typeof parsed.startedAt === "string" &&
      typeof parsed.id === "string"
    ) {
      return { startedAt: parsed.startedAt, id: parsed.id };
    }
  } catch {
    // fall through to null
  }
  return null;
}

function parseLimit(raw: string | number | undefined): number {
  const n = typeof raw === "number" ? raw : Number.parseInt(raw ?? "", 10);
  if (!Number.isFinite(n) || n <= 0) return 50;
  return Math.min(500, Math.floor(n));
}

function parseView(
  query: ExportQuery,
): { view: EpisodeView } | { error: string } {
  const view = query.view ?? "truth";
  if (view === "truth") return { view: { view: "truth" } };
  if (view !== "seat") {
    return { error: "view must be truth or seat" };
  }
  const seat = query.seat;
  if (seat !== "p1" && seat !== "p2" && seat !== "spectator") {
    return { error: "seat must be p1, p2 or spectator when view=seat" };
  }
  return { view: { view: "seat", seat } };
}

export function registerDatasetsRoutes(
  app: FastifyInstance,
  deps: {
    authService: AuthService;
    episodesRepo: EpisodesRepo;
    buildId?: string;
  },
): void {
  const { authService, episodesRepo } = deps;
  const buildId = deps.buildId ?? BUILD_ID;
  const adminOnly = [authService.requireAdmin()];

  app.get<{ Querystring: ExportQuery }>(
    "/api/v1/admin/dataset/export",
    {
      preHandler: adminOnly,
      schema: {
        tags: ["Dataset"],
        summary: "Administrator-only versioned JSONL episode export",
        security: [{ cookieAuth: [] }, { bearerAuth: [] }],
        querystring: {
          type: "object",
          additionalProperties: false,
          properties: {
            episodeId: { type: "string" },
            view: { type: "string" },
            seat: { type: "string" },
            cursor: { type: "string" },
            limit: { type: "integer", minimum: 1, maximum: 500 },
          },
        },
      },
    },
    async (request, reply) => {
      const parsedView = parseView(request.query);
      if ("error" in parsedView) {
        return reply.code(400).send({
          code: "VALIDATION_ERROR",
          message: parsedView.error,
        });
      }
      const view = parsedView.view;
      const limit = parseLimit(request.query.limit);
      const episodeId = request.query.episodeId ?? null;
      if (episodeId && !episodeId.startsWith("ep_")) {
        return reply.code(400).send({
          code: "VALIDATION_ERROR",
          message: "episodeId must be an episode id",
        });
      }
      if (episodeId && !episodesRepo.findById(episodeId)) {
        return reply.code(404).send({
          code: "EPISODE_NOT_FOUND",
          message: "Episode not found",
        });
      }
      const cursor = decodeCursor(request.query.cursor);
      if (request.query.cursor && !cursor) {
        return reply.code(400).send({
          code: "VALIDATION_ERROR",
          message: "Invalid cursor",
        });
      }

      reply
        .code(200)
        .header("content-type", "application/x-ndjson; charset=utf-8")
        .header(
          "content-disposition",
          `attachment; filename="opendeck-episodes-${new Date()
            .toISOString()
            .replace(/[:.]/g, "-")}.jsonl"`,
        )
        .header("cache-control", "no-store")
        .header("x-content-type-options", "nosniff");

      return reply.send(
        Readable.from(
          generateExport({
            repo: episodesRepo,
            view,
            limit,
            episodeId,
            after: cursor,
            buildId,
          }),
          { objectMode: false },
        ),
      );
    },
  );

  app.get<{ Querystring: { limit?: string | number; cursor?: string } }>(
    "/api/v1/admin/dataset/episodes",
    {
      preHandler: adminOnly,
      schema: {
        tags: ["Dataset"],
        summary: "Administrator-only episode summaries",
        security: [{ cookieAuth: [] }, { bearerAuth: [] }],
        querystring: {
          type: "object",
          additionalProperties: false,
          properties: {
            limit: { type: "integer", minimum: 1, maximum: 500 },
            cursor: { type: "string" },
          },
        },
      },
    },
    async (request, reply) => {
      const limit = parseLimit(request.query.limit);
      const after = decodeCursor(request.query.cursor);
      if (request.query.cursor && !after) {
        return reply.code(400).send({
          code: "VALIDATION_ERROR",
          message: "Invalid cursor",
        });
      }
      reply.header("cache-control", "no-store");
      const rows = episodesRepo.listEpisodes({
        after,
        limit: limit + 1,
      });
      const hasMore = rows.length > limit;
      const page = hasMore ? rows.slice(0, limit) : rows;
      return reply.code(200).send({
        episodes: page.map((row) => ({
          episodeId: row.id,
          kind: row.kind,
          status: labelStatus(row),
          interruptionReason: row.interruptionReason,
          rankedEligible: row.rankedEligible,
          recordingStatus: row.recordingStatus,
          parentEpisodeId: row.parentEpisodeId,
          startedAt: row.startedAt,
          endedAt: row.endedAt,
          steps: episodesRepo.countSteps(row.id),
          events: episodesRepo.countEvents(row.id),
        })),
        nextCursor:
          hasMore && page.length > 0 ? encodeCursor(page[page.length - 1]!) : null,
      });
    },
  );
}

function* generateExport(input: {
  repo: EpisodesRepo;
  view: EpisodeView;
  limit: number;
  episodeId: string | null;
  after: Cursor | null;
  buildId: string;
}): Generator<string> {
  const { repo, view, limit, episodeId } = input;
  yield JSON.stringify(buildDatasetHeader(view, input.buildId)) + "\n";

  const emittedContent = new Set<string>();
  let emitted = 0;
  let after = input.after;
  let hasMore = false;

  while (emitted < limit) {
    const remaining = limit - emitted;
    const rows = repo.listEpisodes({
      after,
      limit: episodeId ? 1 : remaining + 1,
      episodeId,
    });
    if (rows.length === 0) break;
    hasMore = !episodeId && rows.length > remaining;
    const page = hasMore ? rows.slice(0, remaining) : rows;

    for (const row of page) {
      const seats = repo.listSeats(row.id);

      if (view.view === "truth" && !emittedContent.has(row.contentSha256)) {
        const content = repo.getContentSnapshot(row.contentSha256);
        if (!content) {
          throw new Error(
            `MISSING_CONTENT: episode ${row.id} has no stored content snapshot`,
          );
        }
        emittedContent.add(row.contentSha256);
        yield (
          JSON.stringify({
            type: "content",
            schemaVersion: content.schemaVersion,
            sha256: content.sha256,
            ...(JSON.parse(content.snapshotJson) as Record<string, unknown>),
          }) + "\n"
        );
      }

      yield JSON.stringify(buildEpisodeRecord(row, seats, view)) + "\n";

      if (view.view === "truth") {
        yield JSON.stringify(buildInitialStateRecord(row)) + "\n";
        for (const viewer of ["p1", "p2", "spectator"] as const) {
          yield (
            JSON.stringify(buildInitialObservationRecord(row, viewer)) + "\n"
          );
        }
      } else if (
        view.seat === "p1" ||
        view.seat === "p2" ||
        view.seat === "spectator"
      ) {
        yield (
          JSON.stringify(buildInitialObservationRecord(row, view.seat)) + "\n"
        );
      }

      const events = repo.listEvents(row.id);
      for (const eventRow of events) {
        const record = buildEventRecord(
          row.id,
          eventFromRow(eventRow),
          eventRow.createdAt,
          view,
          redactEventForViewer,
          row.schemaVersion,
        );
        yield JSON.stringify(record) + "\n";
      }

      const steps = repo.listSteps(row.id);
      for (const step of steps) {
        const stepRecord = buildStepRecord(step, view, row.schemaVersion);
        if (stepRecord) yield JSON.stringify(stepRecord) + "\n";
        for (const observation of buildObservationRecords(
          step,
          view,
          row.schemaVersion,
        )) {
          yield JSON.stringify(observation) + "\n";
        }
      }

      yield JSON.stringify(buildFinalRecord(row, view)) + "\n";
      emitted += 1;
      after = { startedAt: row.startedAt, id: row.id };
      if (episodeId) break;
    }
    if (episodeId || !hasMore) break;
  }

  if (hasMore && after) {
    yield (
      JSON.stringify({
        type: "page",
        nextCursor: Buffer.from(JSON.stringify(after), "utf8").toString(
          "base64url",
        ),
      }) + "\n"
    );
  }
}

export type DatasetExportRequest = FastifyRequest<{ Querystring: ExportQuery }>;
export type DatasetExportReply = FastifyReply;
