import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  launchBrowser,
  type CdpBrowser,
  type CdpPage,
} from "../helpers/cdp-browser.js";
import { WEB_DIST_DIR } from "../helpers/env.js";

const WEB_DIR = path.resolve(WEB_DIST_DIR, "..");
const KITCHEN_SINK_PATH = "/dev/kitchen-sink";

let browser: CdpBrowser | null = null;
let devServer: ChildProcess | null = null;
let previewServer: ChildProcess | null = null;

afterEach(async () => {
  await browser?.close().catch(() => undefined);
  browser = null;
  await stopProcess(devServer);
  devServer = null;
  await stopProcess(previewServer);
  previewServer = null;
});

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function allocateFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close(() => reject(new Error("No ephemeral port")));
        return;
      }
      server.close((error) => (error ? reject(error) : resolve(address.port)));
    });
  });
}

async function stopProcess(proc: ChildProcess | null): Promise<void> {
  if (!proc || proc.exitCode !== null || proc.signalCode !== null) return;
  await new Promise<void>((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve();
    };
    proc.once("exit", finish);
    proc.kill("SIGTERM");
    const timer = setTimeout(() => {
      if (proc.exitCode === null && proc.signalCode === null) proc.kill("SIGKILL");
      finish();
    }, 4_000);
  });
}

async function waitForHttp(
  url: string,
  timeoutMs: number,
  getLogs: () => string,
  accept: (response: Response) => boolean = (response) => response.ok,
): Promise<Response> {
  const deadline = Date.now() + timeoutMs;
  let last = "not requested";
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (accept(response)) return response;
      last = `HTTP ${response.status}`;
    } catch (error) {
      last = error instanceof Error ? error.message : String(error);
    }
    await sleep(120);
  }
  throw new Error(
    `${url} did not become ready within ${timeoutMs}ms (${last})\n${getLogs()}`,
  );
}

async function startVite(mode: "dev" | "preview"): Promise<{
  url: string;
  proc: ChildProcess;
  logs: () => string;
}> {
  const port = await allocateFreePort();
  const args =
    mode === "dev"
      ? [
          "exec",
          "vite",
          "--host",
          "127.0.0.1",
          "--port",
          String(port),
          "--strictPort",
        ]
      : [
          "exec",
          "vite",
          "preview",
          "--host",
          "127.0.0.1",
          "--port",
          String(port),
          "--strictPort",
        ];
  const proc = spawn("pnpm", args, {
    cwd: WEB_DIR,
    env: {
      ...process.env,
      OPENDECK_SERVER_URL: "http://127.0.0.1:1",
      BROWSER: "none",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let logs = "";
  proc.stdout?.on("data", (chunk: Buffer) => {
    logs += chunk.toString("utf8");
  });
  proc.stderr?.on("data", (chunk: Buffer) => {
    logs += chunk.toString("utf8");
  });
  return {
    url: `http://127.0.0.1:${port}`,
    proc,
    logs: () => logs,
  };
}

async function waitFor<T>(
  read: () => Promise<T | null | undefined | false>,
  timeoutMs = 6_000,
  label = "condition",
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await read();
    if (value) return value;
    await sleep(60);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function exists(page: CdpPage, selector: string): Promise<boolean> {
  return page.evaluate<boolean>(
    `Boolean(document.querySelector(${JSON.stringify(selector)}))`,
  );
}

async function textOf(page: CdpPage, selector: string): Promise<string> {
  return page.evaluate<string>(
    `document.querySelector(${JSON.stringify(selector)})?.textContent?.trim() ?? ""`,
  );
}

async function waitForImage(
  page: CdpPage,
  selector: string,
  timeoutMs = 6_000,
): Promise<void> {
  await waitFor(
    async () =>
      page.evaluate<boolean>(
        `(() => {
          const img = document.querySelector(${JSON.stringify(selector)});
          return Boolean(img && img.complete && img.naturalWidth > 0 && img.naturalHeight > 0);
        })()`,
      ),
    timeoutMs,
    `loaded image ${selector}`,
  );
}

async function cueState(
  page: CdpPage,
): Promise<{ last: string | null; count: number }> {
  return page.evaluate<{ last: string | null; count: number }>(`(() => {
    const fx = document.querySelector('[data-testid="table-fx"]');
    return {
      last: fx?.getAttribute('data-last-cue') ?? null,
      count: Number(fx?.getAttribute('data-cue-count') ?? 0),
    };
  })()`);
}

async function openSettings(page: CdpPage): Promise<void> {
  if (!(await exists(page, '[data-testid="table-settings-panel"]'))) {
    await page.clickSelector('[data-testid="table-settings"]');
  }
  await page.waitForSelector('[data-testid="table-settings-panel"]', 5_000);
}

async function closeSettings(page: CdpPage): Promise<void> {
  if (await exists(page, '[data-testid="table-settings-panel"]')) {
    await page.clickSelector('[data-testid="table-settings"]');
  }
}

describe("Tier 4 — development kitchen sink", () => {
  it(
    "runs real components and effects from fixtures with no sign-in or game backend",
    async () => {
      const vite = await startVite("dev");
      devServer = vite.proc;
      await waitForHttp(`${vite.url}${KITCHEN_SINK_PATH}`, 25_000, vite.logs);

      // The proxied game backend is deliberately a dead port. The gallery
      // must still load and every control must keep working.
      const health = await fetch(`${vite.url}/health`).catch(() => null);
      expect(health?.ok ?? false, "the game backend should be unreachable").toBe(
        false,
      );

      // The dev server must not shadow the authenticated asset API or serve
      // pack scripts/decks. With the backend dead, these requests cannot 200.
      const portraitProbe = await fetch(
        `${vite.url}/api/v1/assets/starter-chaos/assets/images/red-guard.svg`,
      ).catch(() => null);
      expect(portraitProbe?.ok ?? false).toBe(false);
      if (portraitProbe) {
        expect(await portraitProbe.text()).not.toContain("<svg");
      }
      const scriptProbe = await fetch(
        `${vite.url}/api/v1/assets/starter-chaos/scripts/gandalf.lua`,
      ).catch(() => null);
      expect(scriptProbe?.ok ?? false).toBe(false);
      if (scriptProbe) {
        expect(await scriptProbe.text()).not.toContain("function");
      }

      browser = await launchBrowser({
        viewport: { width: 1440, height: 1000 },
        chromeArgs: ["--autoplay-policy=no-user-gesture-required"],
      });
      const page = browser;
      await page.goto(`${vite.url}${KITCHEN_SINK_PATH}`, {
        waitUntilSelector: '[data-testid="kitchen-sink"]',
        timeoutMs: 25_000,
      });

      expect(await exists(page, "#auth-username")).toBe(false);
      expect(await exists(page, "input[type=\"password\"]")).toBe(false);

      const rarities = await page.evaluate<
        Array<{ rarity: string; frame: string; label: string }>
      >(`Array.from(document.querySelectorAll('[data-testid="rarity-preview"]')).map((el) => ({
        rarity: el.getAttribute('data-rarity'),
        frame: el.querySelector('[data-testid="board-card"]')?.getAttribute('data-rarity-frame'),
        label: (el.querySelector('[data-testid="card-rarity"]')?.textContent ?? '').trim(),
      }))`);
      expect(rarities).toEqual([
        { rarity: "common", frame: "matte", label: "Common" },
        { rarity: "rare", frame: "etched", label: "Rare" },
        { rarity: "epic", frame: "layered", label: "Epic" },
        { rarity: "legendary", frame: "ornate", label: "Legendary" },
      ]);

      // Offline art is an explicit checked-in import, not an API shadow. Both
      // a portrait and the seeded opponent emote must decode in the browser.
      await waitForImage(
        page,
        '[data-testid="rarity-preview"][data-rarity="common"] img',
      );
      await waitForImage(page, '[data-testid="emote-bubble"] img');
      const imageSources = await page.evaluate<string[]>(
        `Array.from(document.querySelectorAll('img')).map((img) => img.currentSrc || img.src)`,
      );
      expect(imageSources.length).toBeGreaterThan(0);
      expect(
        imageSources.every(
          (src) =>
            src.startsWith("data:image/svg+xml") ||
            src.includes("/@fs/") ||
            src.startsWith("/src/"),
        ),
        "gallery art is served by the explicit Vite import path",
      ).toBe(true);
      expect(
        imageSources.some((src) => src.includes("/api/v1/assets/")),
        "gallery art never requests the production asset endpoint",
      ).toBe(false);

      // Targeting is the real board control, not a drawn mock.
      await page.clickSelector('[data-testid="target-mode-card"]');
      await page.waitForSelector(
        '[data-testid="board-stage"] [data-testid="target"][data-target-key="unit:p2-ranged-legendary"]',
        5_000,
      );
      await page.clickSelector(
        '[data-testid="board-stage"] [data-testid="target"][data-target-key="unit:p2-ranged-legendary"]',
      );
      await waitFor(
        async () =>
          (await textOf(page, '[data-testid="target-feedback"]')).includes(
            "Gri Gandalf",
          ),
        4_000,
        "target feedback",
      );

      // A legal row is also a real control on the shared board.
      await page.clickSelector(
        '[data-testid="board-stage"] [data-testid="row"][data-side="p1"][data-row="ranged"]',
      );
      await waitFor(
        async () =>
          (await textOf(page, '[data-testid="target-feedback"]')).includes(
            "p1 ranged row",
          ),
        4_000,
        "row target feedback",
      );
      await waitFor(
        async () => (await cueState(page)).last === "sfx:card:play",
        4_000,
        "row cue",
      );

      // Card flight uses the shared hook and the shared flight layer.
      await page.clickSelector('[data-testid="fly-card"]');
      await page.waitForSelector('[data-testid="card-flight"]', 6_000);
      expect(
        await page.evaluate<boolean>(
          `Boolean(document.querySelector('[data-testid="card-flight"] img'))`,
        ),
      ).toBe(true);
      await page.clickSelector('[data-testid="reset-flight"]');
      await page.waitForSelector('[data-testid="hand-card"][data-instance-id="flight-card"]', 5_000);

      // Damage and shield update a real card and travel through the cue layer.
      await page.clickSelector('[data-testid="combat-damage"]');
      await waitFor(
        async () =>
          (await textOf(page, '[data-testid="combat-preview"] .board-damage')) ===
          "-3",
        4_000,
        "damage badge",
      );
      expect(
        await textOf(page, '[data-testid="combat-preview"] .board-power'),
      ).toBe("3");
      await waitFor(
        async () => (await cueState(page)).last === "damage:card:damage",
        4_000,
        "damage cue",
      );

      await page.clickSelector('[data-testid="combat-shield"]');
      await page.waitForSelector(
        '[data-testid="combat-preview"] .status-chip[title="Shield"]',
        4_000,
      );
      await waitFor(
        async () => (await cueState(page)).last === "status:vfx:shield_pop",
        4_000,
        "shield cue",
      );

      // Emote drawer and bubbles are the real match presentation.
      await page.clickSelector(".ks-emote-stage .emote-toggle");
      await page.waitForSelector('[data-testid="emote-button"]', 5_000);
      await waitForImage(page, '[data-testid="emote-button"] img');
      await page.clickSelector('[data-testid="emote-button"]');
      await waitFor(
        async () =>
          (await page.evaluate<number>(
            `document.querySelectorAll('[data-testid="emote-bubble"]').length`,
          )) >= 2,
        4_000,
        "emote bubble",
      );

      // The synth soundboard reports the real engine result. The helper's
      // programmatic clicks are not browser gestures, so prime the audio bus
      // with one real pointer drag first (exactly as a designer would tap).
      await page.dragSelector(
        '[data-testid="kitchen-sink-badge"]',
        '[data-testid="kitchen-sink-badge"]',
      );
      await waitFor(
        async () =>
          (await page.evaluate<string | undefined>(
            "document.documentElement.dataset.audio",
          )) === "ready",
        5_000,
        "audio readiness",
      );
      await page.clickSelector('[data-testid="sound-card-play"]');
      await waitFor(
        async () =>
          (await textOf(page, '[data-testid="sound-status"]')).startsWith(
            "Played",
          ),
        5_000,
        "sound status",
      );
      expect(
        await page.evaluate<string | undefined>(
          "document.documentElement.dataset.audio",
        ),
      ).toBe("ready");

      // Replay the legendary entrance twice and prove the card remounted and
      // two new cues reached the production effect layer.
      await page.evaluate(`(() => {
        const root = document.querySelector('[data-testid="rarity-preview"][data-rarity="legendary"]');
        window.__ksLegendaryMounts = 0;
        window.__ksObserver?.disconnect();
        window.__ksObserver = new MutationObserver((records) => {
          for (const record of records) {
            for (const node of record.addedNodes) {
              if (!(node instanceof Element)) continue;
              if (node.matches('[data-testid="board-card"]') || node.querySelector('[data-testid="board-card"]')) {
                window.__ksLegendaryMounts += 1;
              }
            }
          }
        });
        window.__ksObserver.observe(root, { childList: true, subtree: true });
      })()`);
      const beforeReplay = await cueState(page);
      await page.clickSelector('[data-testid="replay-legendary"]');
      await waitFor(
        async () =>
          (await page.evaluate<number>("window.__ksLegendaryMounts")) >= 1,
        4_000,
        "first legendary remount",
      );
      await page.clickSelector('[data-testid="replay-legendary"]');
      await waitFor(
        async () =>
          (await page.evaluate<number>("window.__ksLegendaryMounts")) >= 2,
        4_000,
        "second legendary remount",
      );
      await waitFor(
        async () => (await cueState(page)).count >= beforeReplay.count + 2,
        4_000,
        "two legendary cues",
      );
      const afterReplay = await cueState(page);
      expect(afterReplay.last).toBe("play:card:play");

      // Reduced-motion preview is a live preview of the OS preference.
      await page.clickSelector('[data-testid="reduced-motion-preview"]');
      await waitFor(
        async () =>
          (await page.evaluate<string | undefined>(
            "document.documentElement.dataset.motion",
          )) === "reduced",
        4_000,
        "reduced motion document state",
      );
      expect(
        await page.evaluate<string | null>(
          `document.querySelector('[data-testid="table-fx"]')?.getAttribute('data-webgl')`,
        ),
      ).toBe("disabled");
      await page.clickSelector('[data-testid="reduced-motion-preview"]');
      await waitFor(
        async () =>
          (await page.evaluate<string | undefined>(
            "document.documentElement.dataset.motion",
          )) === "full",
        4_000,
        "restored motion",
      );

      // Settings mute sound and emote art independently.
      await openSettings(page);
      await page.clickSelector('[data-testid="setting-sound"]');
      await page.clickSelector('[data-testid="setting-emotes"]');
      await closeSettings(page);
      expect(
        await page.evaluate<{
          sound: string | undefined;
          emotes: string | undefined;
        }>(`({
          sound: document.documentElement.dataset.soundMuted,
          emotes: document.documentElement.dataset.emotesMuted,
        })`),
      ).toEqual({ sound: "true", emotes: "true" });
      await page.clickSelector('[data-testid="sound-card-play"]');
      await waitFor(
        async () =>
          (await textOf(page, '[data-testid="sound-status"]')).startsWith(
            "Muted",
          ),
        4_000,
        "muted sound status",
      );

      // Low effects: the static frame silhouettes and labels stay distinct.
      await openSettings(page);
      const effectsChecked = await page.evaluate<boolean>(
        `document.querySelector('[data-testid="setting-effects"]').getAttribute('aria-checked') === 'true'`,
      );
      if (effectsChecked) {
        await page.clickSelector('[data-testid="setting-effects"]');
      }
      await closeSettings(page);
      await waitFor(
        async () =>
          (await page.evaluate<string | undefined>(
            "document.documentElement.dataset.effects",
          )) === "low",
        4_000,
        "low effects",
      );
      const staticFrames = await page.evaluate<
        Array<{ rarity: string; frame: string; border: string; label: string }>
      >(`Array.from(document.querySelectorAll('[data-testid="rarity-preview"]')).map((el) => ({
        rarity: el.getAttribute('data-rarity'),
        frame: el.querySelector('[data-testid="board-card"]')?.getAttribute('data-rarity-frame'),
        border: getComputedStyle(el.querySelector('.rarity-frame')).borderColor,
        label: (el.querySelector('[data-testid="card-rarity"]')?.textContent ?? '').trim(),
      }))`);
      expect(staticFrames.map((entry) => entry.rarity)).toEqual([
        "common",
        "rare",
        "epic",
        "legendary",
      ]);
      expect(new Set(staticFrames.map((entry) => entry.frame)).size).toBe(4);
      expect(new Set(staticFrames.map((entry) => entry.border)).size).toBe(4);
      expect(staticFrames[3]).toMatchObject({
        frame: "ornate",
        label: "Legendary",
      });
      expect(
        await page.evaluate<{
          mode: string | null;
          canvases: number;
          motion: string | undefined;
        }>(`({
          mode: document.querySelector('[data-testid="table-fx"]')?.getAttribute('data-mode'),
          canvases: document.querySelectorAll('.table-fx-canvas').length,
          motion: document.documentElement.dataset.motion,
        })`),
      ).toEqual({ mode: "low", canvases: 0, motion: "low" });

      // Repeating controls after all of the above still works with no backend.
      await page.clickSelector('[data-testid="replay-legendary"]');
      await page.clickSelector('[data-testid="combat-reset"]');
      await page.clickSelector('[data-testid="target-mode-order"]');
      await page.waitForSelector(
        '[data-testid="board-stage"] [data-testid="target"][data-target-key="unit:p2-ranged-legendary"]',
        4_000,
      );

      expect(page.getPageErrors()).toEqual([]);
      expect(page.getConsoleErrors()).toEqual([]);
    },
    180_000,
  );

  it("keeps the kitchen sink out of the production bundle and preview route", async () => {
    expect(
      existsSync(WEB_DIST_DIR),
      `Build the web app first (${WEB_DIST_DIR} missing)`,
    ).toBe(true);

    const files = walkFiles(WEB_DIST_DIR);
    expect(
      files.some((file) => path.basename(file).includes("kitchen-sink")),
      "a kitchen-sink chunk was emitted",
    ).toBe(false);
    for (const file of files) {
      if (!/\.(js|html|css|map)$/.test(file)) continue;
      const text = readFileSync(file, "utf8");
      expect(text, `${file} references the gallery`).not.toContain(
        "kitchen-sink",
      );
      expect(text, `${file} contains the gallery title`).not.toContain(
        "Kitchen sink",
      );
    }

    const preview = await startVite("preview");
    previewServer = preview.proc;
    const response = await waitForHttp(
      `${preview.url}${KITCHEN_SINK_PATH}`,
      20_000,
      preview.logs,
      () => true,
    );
    expect(response.status).toBe(404);
    expect(await response.text()).not.toContain("kitchen-sink");
  }, 60_000);
});

function walkFiles(directory: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(directory)) {
    const full = path.join(directory, entry);
    if (statSync(full).isDirectory()) {
      found.push(...walkFiles(full));
    } else {
      found.push(full);
    }
  }
  return found;
}
