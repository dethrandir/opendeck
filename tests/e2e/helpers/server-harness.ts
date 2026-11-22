import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import {
  PACKS_DIR,
  SERVER_ENTRY,
  getEnvFlags,
  makeTempDir,
  removeTempDir,
  toWsUrl,
} from "./env.js";
import { HttpClient } from "./http-client.js";
import { WsClient, type WsConnectOptions } from "./ws-client.js";

export interface ServerHarnessOptions {
  packsDir?: string;
  unlockAllCards?: boolean;
  adminUsername?: string;
  adminPassword?: string;
  adminDisplayName?: string;
  sessionSecret?: string;
  env?: Record<string, string>;
  forceSpawn?: boolean;
  timeoutMs?: number;
}

export interface ServerHandle {
  baseUrl: string;
  wsUrl: string;
  isExternal: boolean;
  dbPath?: string;
  packsDir: string;
  adminCredentials: {
    username: string;
    password: string;
  };
  createClient(bearerToken?: string): HttpClient;
  loginAs(username: string, password: string): Promise<HttpClient>;
  loginAdmin(): Promise<HttpClient>;
  connectWs(opts?: WsConnectOptions): Promise<WsClient>;
  restart(envOverrides?: Record<string, string>): Promise<void>;
  getLogs(): { stdout: string; stderr: string };
  stop(): Promise<void>;
}

async function allocateFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (!addr || typeof addr === "string") {
        srv.close(() => reject(new Error("Failed to allocate ephemeral TCP port")));
        return;
      }
      const { port } = addr;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForHealth(
  baseUrl: string,
  timeoutMs: number,
  getEarlyExitError?: () => Error | null,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError = "unknown";

  while (Date.now() < deadline) {
    const earlyErr = getEarlyExitError?.();
    if (earlyErr) {
      throw earlyErr;
    }

    try {
      const res = await fetch(`${baseUrl}/health`);
      if (res.ok) {
        return;
      }
      lastError = `HTTP ${res.status}`;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
    await sleep(100);
  }

  throw new Error(
    `OpenDeck server at ${baseUrl} did not become healthy within ${timeoutMs}ms (last error: ${lastError})`,
  );
}

async function terminateProcess(proc: ChildProcess): Promise<void> {
  if (proc.exitCode !== null || proc.signalCode !== null) {
    return;
  }
  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(killTimer);
      resolve();
    };
    proc.once("exit", finish);
    proc.kill("SIGTERM");
    const killTimer = setTimeout(() => {
      if (proc.exitCode === null && proc.signalCode === null) {
        proc.kill("SIGKILL");
      }
      finish();
    }, 5_000);
  });
}

export async function ensureTestServer(
  options: ServerHarnessOptions = {},
): Promise<ServerHandle> {
  const flags = getEnvFlags();
  const timeoutMs = options.timeoutMs ?? 15_000;
  const adminUsername = options.adminUsername ?? "admin";
  const adminPassword = options.adminPassword ?? "OpenDeckAdmin123!";
  const adminDisplayName = options.adminDisplayName ?? "OpenDeck Admin";
  const packsDir = path.resolve(options.packsDir ?? PACKS_DIR);

  if (flags.e2eUrl && !options.forceSpawn) {
    const baseUrl = flags.e2eUrl.replace(/\/+$/, "");
    await waitForHealth(baseUrl, timeoutMs);
    const wsUrl = toWsUrl(baseUrl, "/ws");

    const createClient = (bearerToken?: string) =>
      new HttpClient(baseUrl, { bearerToken });

    const loginAs = async (username: string, password: string) => {
      const client = createClient();
      const res = await client.post("/api/v1/auth/login", { username, password });
      if (!res.ok) {
        throw new Error(
          `Failed to login as "${username}" at ${baseUrl}: HTTP ${res.status} ${res.text}`,
        );
      }
      return client;
    };

    return {
      baseUrl,
      wsUrl,
      isExternal: true,
      packsDir,
      adminCredentials: { username: adminUsername, password: adminPassword },
      createClient,
      loginAs,
      loginAdmin: () => loginAs(adminUsername, adminPassword),
      connectWs: (wsOpts) => WsClient.connect(wsUrl, wsOpts),
      async restart() {
        throw new Error(
          `Cannot restart external OPENDECK_E2E_URL server (${baseUrl})`,
        );
      },
      getLogs() {
        return { stdout: "", stderr: "" };
      },
      async stop() {
        // External server lifecycle is managed by caller
      },
    };
  }

  if (!existsSync(SERVER_ENTRY)) {
    throw new Error(
      `Cannot start OpenDeck server: built entrypoint not found at ${SERVER_ENTRY}. Run "pnpm --filter @opendeck/server build" first or set OPENDECK_E2E_URL.`,
    );
  }

  const tempDir = makeTempDir("opendeck-e2e-server-");
  const dbPath = path.join(tempDir, "opendeck-e2e.sqlite");
  let port = await allocateFreePort();
  let baseUrl = `http://127.0.0.1:${port}`;
  let wsUrl = toWsUrl(baseUrl, "/ws");
  let proc: ChildProcess | null = null;
  let stdout = "";
  let stderr = "";
  let stopped = false;

  const spawnInstance = async (envOverrides?: Record<string, string>) => {
    port = await allocateFreePort();
    baseUrl = `http://127.0.0.1:${port}`;
    wsUrl = toWsUrl(baseUrl, "/ws");

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PORT: String(port),
      HOST: "127.0.0.1",
      NODE_ENV: "test",
      APP_ORIGIN: baseUrl,
      DATABASE_PATH: dbPath,
      PACKS_DIR: packsDir,
      SESSION_SECRET:
        options.sessionSecret ?? "opendeck-e2e-deterministic-session-secret-012345",
      COOKIE_SECURE: "false",
      ADMIN_USERNAME: adminUsername,
      ADMIN_PASSWORD: adminPassword,
      ADMIN_DISPLAY_NAME: adminDisplayName,
      UNLOCK_ALL_CARDS: String(options.unlockAllCards ?? true),
      ...(options.env ?? {}),
      ...(envOverrides ?? {}),
    };

    const child = spawn(process.execPath, [SERVER_ENTRY], {
      cwd: path.dirname(SERVER_ENTRY),
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    proc = child;

    let exitedMsg: string | null = null;
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.once("exit", (code, signal) => {
      exitedMsg = `Server process exited prematurely (code=${code}, signal=${signal}).\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`;
    });

    try {
      await waitForHealth(baseUrl, timeoutMs, () =>
        exitedMsg ? new Error(exitedMsg) : null,
      );
    } catch (err) {
      await terminateProcess(child);
      throw err;
    }
  };

  try {
    await spawnInstance();
  } catch (err) {
    removeTempDir(tempDir);
    throw err;
  }

  const createClient = (bearerToken?: string) =>
    new HttpClient(baseUrl, { bearerToken });

  const loginAs = async (username: string, password: string) => {
    const client = createClient();
    const res = await client.post("/api/v1/auth/login", { username, password });
    if (!res.ok) {
      throw new Error(
        `Failed to login as "${username}" at ${baseUrl}: HTTP ${res.status} ${res.text}`,
      );
    }
    return client;
  };

  return {
    get baseUrl() {
      return baseUrl;
    },
    get wsUrl() {
      return wsUrl;
    },
    isExternal: false,
    dbPath,
    packsDir,
    adminCredentials: { username: adminUsername, password: adminPassword },
    createClient,
    loginAs,
    loginAdmin: () => loginAs(adminUsername, adminPassword),
    connectWs: (wsOpts) => WsClient.connect(wsUrl, wsOpts),
    async restart(envOverrides?: Record<string, string>) {
      if (stopped) {
        throw new Error("Cannot restart stopped test server");
      }
      if (proc) {
        await terminateProcess(proc);
        proc = null;
      }
      await spawnInstance(envOverrides);
    },
    getLogs() {
      return { stdout, stderr };
    },
    async stop() {
      if (stopped) return;
      stopped = true;
      if (proc) {
        await terminateProcess(proc);
        proc = null;
      }
      removeTempDir(tempDir);
    },
  };
}

export const startServer = ensureTestServer;
