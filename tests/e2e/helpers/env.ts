import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const E2E_ROOT = path.resolve(__dirname, "..");
export const REPO_ROOT = path.resolve(E2E_ROOT, "../..");
export const PACKS_DIR = path.join(REPO_ROOT, "packs");
export const STARTER_PACK_DIR = path.join(PACKS_DIR, "starter-chaos");
export const SERVER_ENTRY = path.join(REPO_ROOT, "apps/server/dist/index.js");
export const WEB_DIST_DIR = path.join(REPO_ROOT, "apps/web/dist");
export const SDK_DIST_ENTRY = path.join(REPO_ROOT, "packages/sdk/dist/index.js");
export const SDK_SRC_ENTRY = path.join(REPO_ROOT, "packages/sdk/src/index.ts");
export const PYTHON_BOTS_DIR = path.join(REPO_ROOT, "examples/bots");

export interface EnvFlags {
  e2eUrl?: string;
  webUrl?: string;
  liveVpsUrl?: string;
  runDockerE2E: boolean;
  chromeBin?: string;
}

function cleanEnvValue(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : undefined;
}

export function getEnvFlags(): EnvFlags {
  const dockerRaw = cleanEnvValue(process.env.OPENDECK_RUN_DOCKER_E2E)?.toLowerCase();
  return {
    e2eUrl: cleanEnvValue(process.env.OPENDECK_E2E_URL),
    webUrl: cleanEnvValue(process.env.OPENDECK_WEB_URL),
    liveVpsUrl: cleanEnvValue(process.env.OPENDECK_LIVE_VPS_URL),
    runDockerE2E: dockerRaw === "1" || dockerRaw === "true" || dockerRaw === "yes",
    chromeBin: cleanEnvValue(process.env.OPENDECK_CHROME_BIN),
  };
}

export function toWsUrl(httpUrl: string, pathAndQuery = "/ws"): string {
  const base = new URL(httpUrl);
  base.protocol = base.protocol === "https:" ? "wss:" : "ws:";
  if (pathAndQuery.length === 0) {
    return base.toString();
  }
  const target = new URL(pathAndQuery, base);
  target.protocol = base.protocol;
  return target.toString();
}

export function makeTempDir(prefix = "opendeck-e2e-"): string {
  return mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function removeTempDir(dir: string): void {
  if (!dir) return;
  rmSync(dir, { recursive: true, force: true });
}
