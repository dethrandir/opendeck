import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { getEnvFlags, makeTempDir, removeTempDir } from "./env.js";

interface CdpTargetInfo {
  id: string;
  type: string;
  title: string;
  url: string;
  webSocketDebuggerUrl?: string;
}

interface CdpPending {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
}

class CdpConnection {
  private readonly ws: WebSocket;
  private nextId = 1;
  private readonly pending = new Map<number, CdpPending>();
  private readonly eventListeners = new Map<
    string,
    Set<(params: Record<string, unknown>) => void>
  >();
  private closed = false;

  private constructor(ws: WebSocket) {
    this.ws = ws;

    this.ws.addEventListener("message", (event) => {
      const raw =
        typeof event.data === "string"
          ? event.data
          : Buffer.isBuffer(event.data)
            ? event.data.toString("utf8")
            : String(event.data);

      let msg: {
        id?: number;
        method?: string;
        params?: Record<string, unknown>;
        result?: unknown;
        error?: { code: number; message: string; data?: unknown };
      };
      try {
        msg = JSON.parse(raw) as typeof msg;
      } catch {
        return;
      }

      if (typeof msg.id === "number") {
        const entry = this.pending.get(msg.id);
        if (entry) {
          this.pending.delete(msg.id);
          if (msg.error) {
            entry.reject(
              new Error(`CDP error ${msg.error.code}: ${msg.error.message}`),
            );
          } else {
            entry.resolve(msg.result);
          }
        }
        return;
      }

      if (msg.method) {
        const listeners = this.eventListeners.get(msg.method);
        if (listeners) {
          const params = msg.params ?? {};
          for (const listener of listeners) {
            listener(params);
          }
        }
      }
    });

    this.ws.addEventListener("close", () => {
      this.closed = true;
      for (const [, entry] of this.pending) {
        entry.reject(new Error("CDP WebSocket closed"));
      }
      this.pending.clear();
    });
  }

  static async connect(wsUrl: string, timeoutMs = 10_000): Promise<CdpConnection> {
    const ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`Timed out connecting to CDP WebSocket: ${wsUrl}`));
      }, timeoutMs);
      ws.addEventListener(
        "open",
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true },
      );
      ws.addEventListener(
        "error",
        () => {
          clearTimeout(timer);
          reject(new Error(`Failed to connect to CDP WebSocket: ${wsUrl}`));
        },
        { once: true },
      );
    });
    return new CdpConnection(ws);
  }

  send<T = Record<string, unknown>>(
    method: string,
    params?: Record<string, unknown>,
    timeoutMs = 15_000,
  ): Promise<T> {
    if (this.closed || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error(`CDP connection closed before ${method}`));
    }
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP command ${method} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (val) => {
          clearTimeout(timer);
          resolve(val as T);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      this.ws.send(JSON.stringify({ id, method, params: params ?? {} }));
    });
  }

  on(
    method: string,
    handler: (params: Record<string, unknown>) => void,
  ): () => void {
    let set = this.eventListeners.get(method);
    if (!set) {
      set = new Set();
      this.eventListeners.set(method, set);
    }
    set.add(handler);
    return () => {
      set?.delete(handler);
    };
  }

  close(): void {
    if (!this.closed && this.ws.readyState === WebSocket.OPEN) {
      this.ws.close(1000, "cdp_close");
    }
    this.closed = true;
  }
}

export function findChromeBinary(): string {
  const flags = getEnvFlags();
  if (flags.chromeBin) {
    if (!existsSync(flags.chromeBin)) {
      throw new Error(
        `OPENDECK_CHROME_BIN points to non-existent file: ${flags.chromeBin}`,
      );
    }
    return flags.chromeBin;
  }

  const staticCandidates = [
    "/usr/bin/chromium-browser",
    "/usr/bin/chromium",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
  ];
  for (const candidate of staticCandidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }

  const playwrightCache = path.join(os.homedir(), ".cache", "ms-playwright");
  if (existsSync(playwrightCache)) {
    const dirs = readdirSync(playwrightCache).sort().reverse();
    for (const dir of dirs) {
      if (dir.startsWith("chromium-")) {
        const bin = path.join(playwrightCache, dir, "chrome-linux64", "chrome");
        if (existsSync(bin)) return bin;
      }
      if (dir.startsWith("chromium_headless_shell-")) {
        const bin = path.join(
          playwrightCache,
          dir,
          "chrome-headless-shell-linux64",
          "chrome-headless-shell",
        );
        if (existsSync(bin)) return bin;
      }
    }
  }

  throw new Error(
    "No Chromium/Chrome binary found. Set OPENDECK_CHROME_BIN or install chromium-browser.",
  );
}

export interface CdpLaunchOptions {
  viewport?: { width: number; height: number; mobile?: boolean };
  headless?: boolean;
  timeoutMs?: number;
  /** Extra flags appended after the harness defaults (e.g. --disable-webgl). */
  chromeArgs?: string[];
}

export interface CdpPage {
  goto(
    url: string,
    opts?: { waitUntilSelector?: string; timeoutMs?: number },
  ): Promise<void>;
  setViewport(width: number, height: number, mobile?: boolean): Promise<void>;
  setEmulatedMedia(features: Array<{ name: string; value: string }>): Promise<void>;
  evaluate<T = unknown>(
    expressionOrFn: string | ((...args: any[]) => T),
    ...args: unknown[]
  ): Promise<T>;
  waitForText(text: string, timeoutMs?: number): Promise<void>;
  waitForSelector(selector: string, timeoutMs?: number): Promise<void>;
  clickByText(
    text: string,
    opts?: { exact?: boolean; role?: string },
  ): Promise<void>;
  clickSelector(selector: string): Promise<void>;
  dragSelector(fromSelector: string, toSelector: string): Promise<void>;
  fillByLabel(label: string, value: string): Promise<void>;
  fillSelector(selector: string, value: string): Promise<void>;
  selectByLabel(label: string, optionValueOrText: string): Promise<void>;
  getTextContent(selector?: string): Promise<string>;
  getConsoleErrors(): string[];
  getPageErrors(): string[];
  clearErrors(): void;
  close(): Promise<void>;
}

export interface CdpBrowser extends CdpPage {
  newIncognitoPage(): Promise<CdpPage>;
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function pollPageTarget(
  httpEndpoint: string,
  targetId?: string,
  timeoutMs = 10_000,
): Promise<CdpTargetInfo> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${httpEndpoint}/json/list`);
      if (res.ok) {
        const list = (await res.json()) as CdpTargetInfo[];
        const found = list.find(
          (t) =>
            t.type === "page" &&
            Boolean(t.webSocketDebuggerUrl) &&
            (targetId ? t.id === targetId : true),
        );
        if (found) {
          return found;
        }
      }
    } catch {
      // Retry until timeout
    }
    await sleep(50);
  }
  throw new Error(
    `Timed out waiting for CDP page target at ${httpEndpoint}/json/list`,
  );
}

async function createPageWrapper(
  wsUrl: string,
  onClosePage: () => Promise<void>,
): Promise<CdpPage> {
  const conn = await CdpConnection.connect(wsUrl);
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];

  conn.on("Runtime.consoleAPICalled", (params) => {
    if (params.type === "error") {
      const args = Array.isArray(params.args)
        ? (params.args as Array<{ value?: unknown; description?: string }>)
        : [];
      const msg = args
        .map((a) =>
          a.value !== undefined ? String(a.value) : (a.description ?? "[object]"),
        )
        .join(" ");
      consoleErrors.push(msg || "console.error");
    }
  });

  conn.on("Runtime.exceptionThrown", (params) => {
    const details = params.exceptionDetails as
      | {
          text?: string;
          exception?: { description?: string };
        }
      | undefined;
    const msg =
      details?.exception?.description ?? details?.text ?? "Uncaught page exception";
    pageErrors.push(msg);
  });

  await conn.send("Page.enable");
  await conn.send("Runtime.enable");
  await conn.send("DOM.enable");

  const evaluate = async <T = unknown>(
    expressionOrFn: string | ((...args: any[]) => T),
    ...args: unknown[]
  ): Promise<T> => {
    const expression =
      typeof expressionOrFn === "string"
        ? expressionOrFn
        : `(${expressionOrFn.toString()})(${args.map((a) => JSON.stringify(a)).join(", ")})`;

    const res = await conn.send<{
      result?: { type?: string; value?: T; description?: string };
      exceptionDetails?: {
        text?: string;
        exception?: { description?: string };
      };
    }>("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });

    if (res.exceptionDetails) {
      const msg =
        res.exceptionDetails.exception?.description ??
        res.exceptionDetails.text ??
        "Runtime.evaluate failed";
      throw new Error(`Browser evaluation error: ${msg}`);
    }

    return res.result?.value as T;
  };

  const evalScript = async <T = unknown>(
    fnBody: string,
    ...args: unknown[]
  ): Promise<T> => {
    const serializedArgs = args.map((a) => JSON.stringify(a)).join(", ");
    return evaluate<T>(`(${fnBody})(${serializedArgs})`);
  };

  const waitForCondition = async (
    checkFn: () => Promise<boolean>,
    description: string,
    timeoutMs = 10_000,
  ) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await checkFn()) {
        return;
      }
      await sleep(75);
    }
    const bodyPreview = await evalScript<string>(
      `() => document.body?.innerText?.slice(0, 400) ?? ""`,
    ).catch(() => "");
    throw new Error(
      `Timed out after ${timeoutMs}ms waiting for ${description}. Visible text: ${JSON.stringify(bodyPreview)}`,
    );
  };

  const waitForSelector = async (selector: string, timeoutMs = 10_000) => {
    await waitForCondition(
      () =>
        evalScript<boolean>(
          `(sel) => Boolean(document.querySelector(sel))`,
          selector,
        ),
      `selector ${JSON.stringify(selector)}`,
      timeoutMs,
    );
  };

  const waitForText = async (text: string, timeoutMs = 10_000) => {
    await waitForCondition(
      () =>
        evalScript<boolean>(
          `(needle) => (document.body?.innerText ?? "").includes(needle)`,
          text,
        ),
      `text ${JSON.stringify(text)}`,
      timeoutMs,
    );
  };

  return {
    async goto(url, opts) {
      const timeoutMs = opts?.timeoutMs ?? 15_000;
      let loaded = false;
      const off = conn.on("Page.loadEventFired", () => {
        loaded = true;
      });
      await conn.send("Page.navigate", { url });
      const deadline = Date.now() + timeoutMs;
      while (!loaded && Date.now() < deadline) {
        const readyState = await evalScript<string>(
          `() => document.readyState`,
        ).catch(() => "loading");
        if (readyState === "complete") {
          break;
        }
        await sleep(50);
      }
      off();
      if (opts?.waitUntilSelector) {
        await waitForSelector(opts.waitUntilSelector, timeoutMs);
      }
    },

    async setViewport(width, height, mobile = false) {
      await conn.send("Emulation.setDeviceMetricsOverride", {
        width,
        height,
        deviceScaleFactor: 1,
        mobile,
      });
    },

    async setEmulatedMedia(features) {
      await conn.send("Emulation.setEmulatedMedia", { features });
    },

    evaluate,
    waitForText,
    waitForSelector,

    async clickByText(text, opts) {
      const clicked = await evalScript<{ ok: boolean; reason?: string }>(
        `(needle, exact, role) => {
          const isVisible = (el) => {
            const rect = el.getBoundingClientRect();
            const style = window.getComputedStyle(el);
            return (
              style.display !== "none" &&
              style.visibility !== "hidden" &&
              (rect.width > 0 || rect.height > 0)
            );
          };
          const matches = (el) => {
            const raw = (el.textContent ?? "").replace(/\\s+/g, " ").trim();
            if (raw.length === 0) return false;
            return exact ? raw === needle : raw.includes(needle);
          };

          const selector = role
            ? '[role="' + role + '"]'
            : 'button, a, [role="button"], [role="tab"], [role="menuitem"], summary, label, input[type="button"], input[type="submit"]';

          const preferred = Array.from(document.querySelectorAll(selector)).filter(
            (el) => isVisible(el) && matches(el),
          );
          if (preferred.length > 0) {
            const target = preferred[preferred.length - 1];
            target.scrollIntoView({ block: "center" });
            target.click();
            return { ok: true };
          }

          const all = Array.from(document.querySelectorAll("*")).filter(
            (el) => isVisible(el) && matches(el),
          );
          if (all.length > 0) {
            const target = all[all.length - 1];
            target.scrollIntoView({ block: "center" });
            target.click();
            return { ok: true };
          }
          return { ok: false, reason: 'No visible element matching text "' + needle + '"' };
        }`,
        text,
        opts?.exact ?? false,
        opts?.role ?? null,
      );

      if (!clicked.ok) {
        throw new Error(clicked.reason ?? `clickByText("${text}") failed`);
      }
    },

    async clickSelector(selector) {
      const clicked = await evalScript<boolean>(
        `(sel) => {
          const el = document.querySelector(sel);
          if (!el) return false;
          el.scrollIntoView({ block: "center" });
          el.click();
          return true;
        }`,
        selector,
      );

      if (!clicked) {
        throw new Error(`clickSelector: element not found for ${selector}`);
      }
    },

    async dragSelector(fromSelector, toSelector) {
      const resolvePoints = () =>
        evalScript<{
          ok: boolean;
          reason?: string;
          from?: { x: number; y: number };
          to?: { x: number; y: number };
        }>(
          `(fromSel, toSel) => {
            const center = (selector) => {
              const el = document.querySelector(selector);
              if (!el) return null;
              el.scrollIntoView({ block: "center" });
              const rect = el.getBoundingClientRect();
              if (rect.width === 0 || rect.height === 0) return null;
              return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
            };
            const from = center(fromSel);
            const to = center(toSel);
            if (!from) return { ok: false, reason: "drag source missing: " + fromSel };
            return { ok: true, from, to: to ?? undefined };
          }`,
          fromSelector,
          toSelector,
        );
      const initial = await resolvePoints();
      if (!initial.ok || !initial.from) {
        throw new Error(initial.reason ?? "dragSelector failed");
      }
      const from = initial.from;
      let to = initial.to;
      await conn.send("Input.dispatchMouseEvent", {
        type: "mouseMoved",
        x: from.x,
        y: from.y,
        button: "none",
        buttons: 0,
      });
      await conn.send("Input.dispatchMouseEvent", {
        type: "mousePressed",
        x: from.x,
        y: from.y,
        button: "left",
        buttons: 1,
        clickCount: 1,
      });
      // Cross the drag threshold first. Selecting a card can reveal row
      // placement controls, move the rows slightly and even produce a target
      // that only exists while a card is selected. Measure it after React has
      // committed that state.
      await conn.send("Input.dispatchMouseEvent", {
        type: "mouseMoved",
        x: from.x + (to ? Math.max(12, Math.min(24, (to.x - from.x) * 0.1)) : 0),
        y: from.y + (to ? Math.max(12, Math.min(24, (to.y - from.y) * 0.1)) : -24),
        button: "left",
        buttons: 1,
      });
      await sleep(160);
      const adjusted = await resolvePoints();
      if (adjusted.ok && adjusted.to) {
        to = adjusted.to;
      }
      if (!to) {
        throw new Error(adjusted.reason ?? "dragSelector: drop target missing after selection");
      }
      const steps = 8;
      for (let step = 1; step <= steps; step++) {
        await sleep(24);
        await conn.send("Input.dispatchMouseEvent", {
          type: "mouseMoved",
          x: from.x + ((to.x - from.x) * step) / steps,
          y: from.y + ((to.y - from.y) * step) / steps,
          button: "left",
          buttons: 1,
        });
      }
      await sleep(60);
      await conn.send("Input.dispatchMouseEvent", {
        type: "mouseReleased",
        x: to.x,
        y: to.y,
        button: "left",
        buttons: 0,
        clickCount: 1,
      });
    },

    async fillSelector(selector, value) {
      const result = await evalScript<{ ok: boolean; error?: string }>(
        `(sel, val) => {
          const el = document.querySelector(sel);
          if (!el) {
            return { ok: false, error: "Element not found: " + sel };
          }
          if (el instanceof HTMLInputElement) {
            const setter = Object.getOwnPropertyDescriptor(
              HTMLInputElement.prototype,
              "value",
            )?.set;
            el.focus();
            setter?.call(el, val);
            el.dispatchEvent(new Event("input", { bubbles: true }));
            el.dispatchEvent(new Event("change", { bubbles: true }));
            return { ok: true };
          }
          if (el instanceof HTMLTextAreaElement) {
            const setter = Object.getOwnPropertyDescriptor(
              HTMLTextAreaElement.prototype,
              "value",
            )?.set;
            el.focus();
            setter?.call(el, val);
            el.dispatchEvent(new Event("input", { bubbles: true }));
            el.dispatchEvent(new Event("change", { bubbles: true }));
            return { ok: true };
          }
          return { ok: false, error: "Element " + sel + " is not an input or textarea" };
        }`,
        selector,
        value,
      );

      if (!result.ok) {
        throw new Error(result.error ?? `fillSelector(${selector}) failed`);
      }
    },

    async fillByLabel(label, value) {
      const result = await evalScript<{ ok: boolean; error?: string }>(
        `(lbl, val) => {
          const norm = (s) => s.replace(/\\s+/g, " ").trim().toLowerCase();
          const target = norm(lbl);

          let field = null;
          const labels = Array.from(document.querySelectorAll("label"));
          for (const labelEl of labels) {
            const text = norm(labelEl.textContent ?? "");
            if (text === target || text.includes(target)) {
              const forId = labelEl.getAttribute("for");
              if (forId) {
                const candidate = document.getElementById(forId);
                if (
                  candidate instanceof HTMLInputElement ||
                  candidate instanceof HTMLTextAreaElement
                ) {
                  field = candidate;
                  break;
                }
              }
              const nested = labelEl.querySelector("input, textarea");
              if (
                nested instanceof HTMLInputElement ||
                nested instanceof HTMLTextAreaElement
              ) {
                field = nested;
                break;
              }
            }
          }

          if (!field) {
            const inputs = Array.from(document.querySelectorAll("input, textarea"));
            for (const input of inputs) {
              const aria = norm(input.getAttribute("aria-label") ?? "");
              const ph = norm(input.getAttribute("placeholder") ?? "");
              const name = norm(input.getAttribute("name") ?? "");
              if (
                aria.includes(target) ||
                ph.includes(target) ||
                name === target
              ) {
                field = input;
                break;
              }
            }
          }

          if (!field) {
            return { ok: false, error: 'No input/textarea found for label "' + lbl + '"' };
          }

          const proto =
            field instanceof HTMLTextAreaElement
              ? HTMLTextAreaElement.prototype
              : HTMLInputElement.prototype;
          const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
          field.focus();
          setter?.call(field, val);
          field.dispatchEvent(new Event("input", { bubbles: true }));
          field.dispatchEvent(new Event("change", { bubbles: true }));
          return { ok: true };
        }`,
        label,
        value,
      );

      if (!result.ok) {
        throw new Error(result.error ?? `fillByLabel("${label}") failed`);
      }
    },

    async selectByLabel(label, optionValueOrText) {
      const result = await evalScript<{ ok: boolean; error?: string }>(
        `(lbl, opt) => {
          const norm = (s) => s.replace(/\\s+/g, " ").trim().toLowerCase();
          const target = norm(lbl);

          let selectEl = null;
          for (const labelEl of Array.from(document.querySelectorAll("label"))) {
            const text = norm(labelEl.textContent ?? "");
            if (text === target || text.includes(target)) {
              const forId = labelEl.getAttribute("for");
              if (forId) {
                const candidate = document.getElementById(forId);
                if (candidate instanceof HTMLSelectElement) {
                  selectEl = candidate;
                  break;
                }
              }
              const nested = labelEl.querySelector("select");
              if (nested instanceof HTMLSelectElement) {
                selectEl = nested;
                break;
              }
            }
          }

          if (!selectEl) {
            for (const sel of Array.from(document.querySelectorAll("select"))) {
              const aria = norm(sel.getAttribute("aria-label") ?? "");
              const name = norm(sel.getAttribute("name") ?? "");
              if (aria.includes(target) || name === target) {
                selectEl = sel;
                break;
              }
            }
          }

          if (!selectEl) {
            return { ok: false, error: 'No <select> found for label "' + lbl + '"' };
          }

          const matchingOption = Array.from(selectEl.options).find(
            (o) => o.value === opt || (o.textContent ?? "").trim() === opt,
          );
          if (!matchingOption) {
            return {
              ok: false,
              error: 'Option "' + opt + '" not found in <select> for "' + lbl + '"',
            };
          }

          const setter = Object.getOwnPropertyDescriptor(
            HTMLSelectElement.prototype,
            "value",
          )?.set;
          setter?.call(selectEl, matchingOption.value);
          selectEl.dispatchEvent(new Event("input", { bubbles: true }));
          selectEl.dispatchEvent(new Event("change", { bubbles: true }));
          return { ok: true };
        }`,
        label,
        optionValueOrText,
      );

      if (!result.ok) {
        throw new Error(result.error ?? `selectByLabel("${label}") failed`);
      }
    },

    async getTextContent(selector) {
      return evalScript<string>(
        `(sel) => {
          if (!sel) return document.body?.innerText ?? "";
          const el = document.querySelector(sel);
          return el?.textContent ?? "";
        }`,
        selector ?? null,
      );
    },

    getConsoleErrors() {
      return [...consoleErrors];
    },

    getPageErrors() {
      return [...pageErrors];
    },

    clearErrors() {
      consoleErrors.length = 0;
      pageErrors.length = 0;
    },

    async close() {
      conn.close();
      await onClosePage();
    },
  };
}

export async function launchBrowser(
  options: CdpLaunchOptions = {},
): Promise<CdpBrowser> {
  const chromeBin = findChromeBinary();
  const timeoutMs = options.timeoutMs ?? 15_000;
  const headless = options.headless ?? true;
  const userDataDir = makeTempDir("opendeck-cdp-profile-");

  const args = [
    ...(headless ? ["--headless=new"] : []),
    "--no-sandbox",
    "--disable-gpu",
    "--disable-dev-shm-usage",
    "--disable-extensions",
    "--disable-component-extensions-with-background-pages",
    "--no-first-run",
    "--no-default-browser-check",
    "--remote-debugging-port=0",
    `--user-data-dir=${userDataDir}`,
    ...(options.chromeArgs ?? []),
    "about:blank",
  ];

  const proc: ChildProcess = spawn(chromeBin, args, {
    stdio: ["ignore", "pipe", "pipe"],
  });

  let stderrBuf = "";
  let browserWsUrl: string | null = null;

  const waitForBrowserWs = async (): Promise<string> => {
    const deadline = Date.now() + timeoutMs;
    return new Promise<string>((resolve, reject) => {
      const checkExit = (code: number | null, signal: string | null) => {
        cleanup();
        reject(
          new Error(
            `Chromium exited prematurely (code=${code}, signal=${signal}).\nSTDERR:\n${stderrBuf}`,
          ),
        );
      };
      const onData = (chunk: Buffer) => {
        stderrBuf += chunk.toString("utf8");
        const match = stderrBuf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
        if (match?.[1]) {
          cleanup();
          resolve(match[1]);
        }
      };
      const timer = setInterval(() => {
        if (Date.now() > deadline) {
          cleanup();
          reject(
            new Error(
              `Timed out waiting for Chromium DevTools URL.\nSTDERR:\n${stderrBuf}`,
            ),
          );
        }
      }, 100);
      const cleanup = () => {
        clearInterval(timer);
        proc.stderr?.off("data", onData);
        proc.off("exit", checkExit);
      };
      proc.stderr?.on("data", onData);
      proc.once("exit", checkExit);
    });
  };

  let browserConn: CdpConnection | null = null;
  let primaryPage: CdpPage | null = null;
  let closed = false;

  const cleanupBrowserProcess = async () => {
    if (closed) return;
    closed = true;
    try {
      await browserConn?.send("Browser.close").catch(() => undefined);
    } finally {
      browserConn?.close();
    }

    if (proc.exitCode === null && proc.signalCode === null) {
      await new Promise<void>((resolve) => {
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          clearTimeout(killTimer);
          resolve();
        };
        proc.once("exit", finish);
        const killTimer = setTimeout(() => {
          if (proc.exitCode === null && proc.signalCode === null) {
            proc.kill("SIGKILL");
          }
          finish();
        }, 3_000);
      });
    }
    removeTempDir(userDataDir);
  };

  try {
    browserWsUrl = await waitForBrowserWs();
    const parsed = new URL(browserWsUrl);
    const httpEndpoint = `http://${parsed.host}`;

    browserConn = await CdpConnection.connect(browserWsUrl, timeoutMs);
    const pageTarget = await pollPageTarget(httpEndpoint, undefined, timeoutMs);
    if (!pageTarget.webSocketDebuggerUrl) {
      throw new Error("Page target missing webSocketDebuggerUrl");
    }

    primaryPage = await createPageWrapper(
      pageTarget.webSocketDebuggerUrl,
      async () => {
        // Primary page lifecycle is tied to browser.close()
      },
    );

    if (options.viewport) {
      await primaryPage.setViewport(
        options.viewport.width,
        options.viewport.height,
        options.viewport.mobile ?? false,
      );
    }

    const newIncognitoPage = async (): Promise<CdpPage> => {
      if (!browserConn) {
        throw new Error("Browser connection is closed");
      }
      const { browserContextId } = await browserConn.send<{
        browserContextId: string;
      }>("Target.createBrowserContext", {});
      const { targetId } = await browserConn.send<{ targetId: string }>(
        "Target.createTarget",
        {
          url: "about:blank",
          browserContextId,
        },
      );

      const targetInfo = await pollPageTarget(httpEndpoint, targetId, timeoutMs);
      if (!targetInfo.webSocketDebuggerUrl) {
        throw new Error(`Incognito target ${targetId} missing webSocketDebuggerUrl`);
      }

      const page = await createPageWrapper(
        targetInfo.webSocketDebuggerUrl,
        async () => {
          await browserConn
            ?.send("Target.closeTarget", { targetId })
            .catch(() => undefined);
          await browserConn
            ?.send("Target.disposeBrowserContext", { browserContextId })
            .catch(() => undefined);
        },
      );

      if (options.viewport) {
        await page.setViewport(
          options.viewport.width,
          options.viewport.height,
          options.viewport.mobile ?? false,
        );
      }

      return page;
    };

    return {
      goto: primaryPage.goto,
      setViewport: primaryPage.setViewport,
      setEmulatedMedia: primaryPage.setEmulatedMedia,
      evaluate: primaryPage.evaluate,
      waitForText: primaryPage.waitForText,
      waitForSelector: primaryPage.waitForSelector,
      clickByText: primaryPage.clickByText,
      clickSelector: primaryPage.clickSelector,
      dragSelector: primaryPage.dragSelector,
      fillByLabel: primaryPage.fillByLabel,
      fillSelector: primaryPage.fillSelector,
      selectByLabel: primaryPage.selectByLabel,
      getTextContent: primaryPage.getTextContent,
      getConsoleErrors: primaryPage.getConsoleErrors,
      getPageErrors: primaryPage.getPageErrors,
      clearErrors: primaryPage.clearErrors,
      newIncognitoPage,
      close: async () => {
        await primaryPage?.close().catch(() => undefined);
        await cleanupBrowserProcess();
      },
    };
  } catch (err) {
    await cleanupBrowserProcess();
    throw err;
  }
}
