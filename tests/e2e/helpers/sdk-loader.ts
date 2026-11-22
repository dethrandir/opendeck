import { existsSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { SDK_DIST_ENTRY, SDK_SRC_ENTRY } from "./env.js";

export interface LoadedSdk {
  SDK_VERSION: string;
  entryPath: string;
  exports: Record<string, unknown>;
}

export interface LoadSdkOptions {
  requireDist?: boolean;
}

const BOT_CLIENT_EXPORT_CANDIDATES = [
  "OpenDeckBotClient",
  "BotClient",
  "OpenDeckClient",
  "createBotClient",
] as const;

export async function loadSdk(options: LoadSdkOptions = {}): Promise<LoadedSdk> {
  const hasDist = existsSync(SDK_DIST_ENTRY);
  const hasSrc = existsSync(SDK_SRC_ENTRY);

  if (options.requireDist && !hasDist) {
    throw new Error(
      `Built @opendeck/sdk entrypoint not found at ${SDK_DIST_ENTRY}. Run "pnpm --filter @opendeck/sdk build" first.`,
    );
  }

  const entryPath = hasDist ? SDK_DIST_ENTRY : hasSrc ? SDK_SRC_ENTRY : null;
  if (!entryPath) {
    throw new Error(
      `Unable to locate @opendeck/sdk at ${SDK_DIST_ENTRY} or ${SDK_SRC_ENTRY}.`,
    );
  }

  const runtimeUrl = pathToFileURL(entryPath).href;
  const mod = (await import(runtimeUrl)) as Record<string, unknown>;

  if (typeof mod.SDK_VERSION !== "string" || mod.SDK_VERSION.length === 0) {
    throw new Error(
      `Invalid @opendeck/sdk module at ${entryPath}: missing string export "SDK_VERSION".`,
    );
  }

  const hasBotClient = BOT_CLIENT_EXPORT_CANDIDATES.some(
    (name) => typeof mod[name] === "function",
  );
  if (!hasBotClient) {
    const exportedKeys = Object.keys(mod).sort().join(", ");
    throw new Error(
      `@opendeck/sdk at ${entryPath} does not export a Phase 4 Bot Client (expected one of: ${BOT_CLIENT_EXPORT_CANDIDATES.join(", ")}; found: [${exportedKeys}]). Phase 4 SDK implementation is required.`,
    );
  }

  return {
    SDK_VERSION: mod.SDK_VERSION,
    entryPath,
    exports: mod,
  };
}
