import { existsSync, createReadStream, realpathSync, statSync } from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import cookie from "@fastify/cookie";
import cors from "@fastify/cors";
import rateLimit from "@fastify/rate-limit";
import swagger from "@fastify/swagger";
import websocket from "@fastify/websocket";
import type { PackRegistry } from "@opendeck/engine";
import Fastify, {
  type FastifyInstance,
  type FastifyRequest,
  type FastifyServerOptions,
} from "fastify";
import { AuthService } from "./auth/auth-service.js";
import { loadConfig, type ServerConfig } from "./config.js";
import { openDatabase, runMigrations } from "./db/database.js";
import { ApiKeysRepo } from "./db/repos/api-keys-repo.js";
import { DecksRepo } from "./db/repos/decks-repo.js";
import { EpisodesRepo } from "./db/repos/episodes-repo.js";
import { InvitesRepo } from "./db/repos/invites-repo.js";
import { MatchesRepo } from "./db/repos/matches-repo.js";
import { MetaRepo } from "./db/repos/meta-repo.js";
import { SessionsRepo } from "./db/repos/sessions-repo.js";
import { StatsRepo } from "./db/repos/stats-repo.js";
import { UsersRepo } from "./db/repos/users-repo.js";
import { registerAdminRoutes } from "./routes/admin.routes.js";
import { registerApiKeysRoutes } from "./routes/api-keys.routes.js";
import { registerAuthRoutes } from "./routes/auth.routes.js";
import { registerDatasetsRoutes } from "./routes/datasets.routes.js";
import { registerDecksRoutes } from "./routes/decks.routes.js";
import { registerPacksRoutes } from "./routes/packs.routes.js";
import { registerRoomsAndMatchesRoutes } from "./routes/rooms-matches.routes.js";
import { registerSandboxRoutes } from "./routes/sandbox.routes.js";
import { registerSystemRoutes } from "./routes/system.routes.js";
import { registerWsRoute } from "./routes/ws.routes.js";
import { DeckService } from "./services/deck-service.js";
import { EpisodeRecorder } from "./services/episode-recorder.js";
import { MatchOrchestrator } from "./services/match-orchestrator.js";
import { PackService } from "./services/pack-service.js";
import { SandboxService } from "./services/sandbox-service.js";
import { SERVER_VERSION } from "./version.js";

const STATIC_MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".json": "application/json; charset=utf-8",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
  ".wav": "audio/wav",
};

export interface BuildAppOptions {
  config?: Partial<ServerConfig>;
  db?: DatabaseSync;
  registry?: PackRegistry;
  logger?: FastifyServerOptions["logger"];
}

function removeQuery(url: string): string {
  const queryStart = url.indexOf("?");
  return queryStart === -1 ? url : url.slice(0, queryStart);
}

const requestLogSerializers = {
  req(request: FastifyRequest) {
    return {
      method: request.method,
      // Query tokens are accepted by some asset/API paths. Never copy them
      // into request logs.
      url: removeQuery(request.url),
      version: Array.isArray(request.headers["accept-version"])
        ? request.headers["accept-version"][0]
        : request.headers["accept-version"],
      host: request.host,
      remoteAddress: request.ip,
      remotePort: request.socket?.remotePort,
    };
  },
  res(reply: { statusCode: number }) {
    return { statusCode: reply.statusCode };
  },
};

function loggerOptions(
  logger: BuildAppOptions["logger"],
): FastifyServerOptions["logger"] {
  if (!logger) return false;
  if (logger === true) {
    return { serializers: requestLogSerializers };
  }
  return {
    ...logger,
    serializers: {
      ...(logger as { serializers?: Record<string, unknown> }).serializers,
      ...requestLogSerializers,
    },
  } as FastifyServerOptions["logger"];
}

export async function buildApp(
  options: BuildAppOptions = {},
): Promise<FastifyInstance> {
  const config = loadConfig(options.config);
  const ownsDb = !options.db;
  const db = options.db ?? openDatabase(config.databasePath);
  runMigrations(db);

  const usersRepo = new UsersRepo(db);
  const sessionsRepo = new SessionsRepo(db);
  const invitesRepo = new InvitesRepo(db);
  const apiKeysRepo = new ApiKeysRepo(db);
  const decksRepo = new DecksRepo(db);
  const matchesRepo = new MatchesRepo(db);
  const statsRepo = new StatsRepo(db);
  const metaRepo = new MetaRepo(db);
  const episodesRepo = new EpisodesRepo(db);

  const authService = new AuthService(
    config,
    usersRepo,
    sessionsRepo,
    apiKeysRepo,
  );
  await authService.ensureSeedUsers();

  const packService = await PackService.create(config.packsDir, options.registry);
  const deckService = new DeckService(config, packService, decksRepo, metaRepo);
  const recorder = new EpisodeRecorder(episodesRepo);
  // A previous process cannot still own an active episode. Label the left-over
  // rows before serving so operators and exports never see a phantom live game.
  episodesRepo.reconcileActive("server_restart");
  matchesRepo.abortActiveMatches();
  const orchestrator = new MatchOrchestrator(
    packService,
    deckService,
    matchesRepo,
    { recorder },
  );
  const sandboxService = new SandboxService(packService, deckService, {
    recorder,
  });

  const app = Fastify({
    logger: loggerOptions(options.logger),
    trustProxy: config.trustProxy,
  });

  // Global private-by-default header on EVERY HTTP response
  app.addHook("onSend", async (_request, reply, payload) => {
    reply.header("X-Robots-Tag", "noindex, nofollow, noarchive");
    return payload;
  });

  const allowedOrigins = config.appOrigin
    .split(",")
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);
  const corsOrigin: boolean | string[] =
    allowedOrigins.length > 0
      ? allowedOrigins
      : config.nodeEnv === "production"
        ? false
        : true;

  await app.register(cors, {
    origin: corsOrigin,
    credentials: true,
    methods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
  });

  await app.register(cookie, {
    secret: config.sessionSecret,
  });

  // Guard all /api/v1/assets/ traversal attempts AFTER cookie parsing
  app.addHook("onRequest", async (request, reply) => {
    const rawPath = (request.raw.url ?? "").split("?")[0] ?? "";
    if (rawPath.startsWith("/api/v1/assets/")) {
      const hasTraversal =
        rawPath.includes("..") ||
        rawPath.toLowerCase().includes("%2e%2e") ||
        rawPath.includes("\\") ||
        rawPath.toLowerCase().includes("%5c") ||
        rawPath.includes("\0");
      if (hasTraversal) {
        const user = authService.authenticateRequest(request, {
          allowQueryToken: true,
        });
        if (!user) {
          return reply.code(401).send({
            code: "UNAUTHORIZED",
            message: "Authentication required",
          });
        }
        return reply.code(403).send({
          code: "FORBIDDEN_ASSET_PATH",
          message: "Asset path traversal is forbidden",
        });
      }
    }
  });

  await app.register(rateLimit, {
    global: false,
    max: config.rateLimitMax,
    timeWindow: config.rateLimitTimeWindowMs,
  });

  await app.register(swagger, {
    openapi: {
      openapi: "3.1.0",
      info: {
        title: "OpenDeck API",
        description:
          "Private-by-default Gwent-inspired card game REST & Bot/LLM API",
        version: SERVER_VERSION,
      },
      components: {
        securitySchemes: {
          cookieAuth: {
            type: "apiKey",
            in: "cookie",
            name: "opendeck_session",
          },
          bearerAuth: {
            type: "http",
            scheme: "bearer",
            bearerFormat: "odk_<token>",
          },
        },
      },
    },
  });

  await app.register(websocket);

  registerSystemRoutes(app, packService);
  registerAuthRoutes(app, {
    config,
    db,
    authService,
    usersRepo,
    sessionsRepo,
    invitesRepo,
  });
  registerAdminRoutes(app, {
    authService,
    usersRepo,
    sessionsRepo,
    invitesRepo,
    apiKeysRepo,
    packService,
    orchestrator,
  });
  registerApiKeysRoutes(app, { authService, apiKeysRepo, orchestrator });
  registerPacksRoutes(app, { config, authService, packService });
  registerDecksRoutes(app, { authService, deckService });
  registerDatasetsRoutes(app, { authService, episodesRepo });
  registerRoomsAndMatchesRoutes(app, {
    authService,
    orchestrator,
    statsRepo,
    packService,
  });
  registerSandboxRoutes(app, { authService, sandboxService });
  registerWsRoute(app, { authService, orchestrator });

  // Optional static SPA fallback when WEB_DIST_DIR is configured & contains index.html
  if (config.webDistDir) {
    const resolvedWebDir = path.resolve(config.webDistDir);
    const indexHtmlPath = path.join(resolvedWebDir, "index.html");
    if (existsSync(indexHtmlPath)) {
      const realWebDir = realpathSync(resolvedWebDir);
      app.setNotFoundHandler(async (request, reply) => {
        const reqPath = (request.raw.url ?? "/").split("?")[0] ?? "/";
        if (
          request.method !== "GET" ||
          reqPath.startsWith("/api/") ||
          reqPath === "/api" ||
          reqPath.startsWith("/ws") ||
          reqPath === "/health" ||
          reqPath === "/robots.txt"
        ) {
          return reply.code(404).send({
            code: "NOT_FOUND",
            message: `Route ${request.method}:${reqPath} not found`,
          });
        }

        const cleanRel = reqPath.replace(/^\/+/, "");
        if (cleanRel) {
          const candidate = path.resolve(realWebDir, cleanRel);
          const rel = path.relative(realWebDir, candidate);
          if (
            rel &&
            !rel.startsWith("..") &&
            !path.isAbsolute(rel) &&
            existsSync(candidate)
          ) {
            const realTarget = realpathSync(candidate);
            const realRel = path.relative(realWebDir, realTarget);
            if (
              realRel &&
              !realRel.startsWith("..") &&
              !path.isAbsolute(realRel) &&
              statSync(realTarget).isFile()
            ) {
              const ext = path.extname(realTarget).toLowerCase();
              const mime = STATIC_MIME[ext] ?? "application/octet-stream";
              return reply
                .code(200)
                .header("content-type", mime)
                .send(createReadStream(realTarget));
            }
          }
        }

        return reply
          .code(200)
          .header("content-type", "text/html; charset=utf-8")
          .send(createReadStream(indexHtmlPath));
      });
    }
  }

  app.addHook("onClose", async () => {
    orchestrator.disposeAll();
    sandboxService.disposeAll();
    if (ownsDb) {
      db.close();
    }
  });

  return app;
}
