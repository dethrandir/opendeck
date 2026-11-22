import type { WsClientFrame, WsServerFrame } from "@opendeck/shared";

export interface WsConnectOptions {
  cookieHeader?: string;
  bearerToken?: string;
  queryToken?: string;
  authFrameToken?: string;
  timeoutMs?: number;
}

interface PendingWaiter {
  predicate: (frame: WsServerFrame) => boolean;
  resolve: (frame: WsServerFrame) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class WsClient {
  private readonly ws: WebSocket;
  private readonly queue: WsServerFrame[] = [];
  private readonly waiters: PendingWaiter[] = [];
  private closedInfo: { code: number; reason: string } | null = null;
  private closeWaiters: Array<(info: { code: number; reason: string }) => void> = [];

  private constructor(ws: WebSocket) {
    this.ws = ws;

    this.ws.addEventListener("message", (event) => {
      const raw =
        typeof event.data === "string"
          ? event.data
          : Buffer.isBuffer(event.data)
            ? event.data.toString("utf8")
            : String(event.data);
      let frame: WsServerFrame;
      try {
        frame = JSON.parse(raw) as WsServerFrame;
      } catch (err) {
        this.rejectAllWaiters(
          new Error(`Received non-JSON WS message: ${raw} (${String(err)})`),
        );
        return;
      }

      const idx = this.waiters.findIndex((w) => {
        try {
          return w.predicate(frame);
        } catch {
          return false;
        }
      });
      if (idx !== -1) {
        const [waiter] = this.waiters.splice(idx, 1);
        if (waiter) {
          clearTimeout(waiter.timer);
          waiter.resolve(frame);
          return;
        }
      }
      this.queue.push(frame);
    });

    this.ws.addEventListener("close", (event) => {
      const info = { code: event.code, reason: event.reason };
      this.closedInfo = info;
      this.rejectAllWaiters(
        new Error(`WebSocket closed (code=${info.code}, reason=${info.reason})`),
      );
      for (const resolve of this.closeWaiters.splice(0)) {
        resolve(info);
      }
    });
  }

  private rejectAllWaiters(err: Error): void {
    for (const waiter of this.waiters.splice(0)) {
      clearTimeout(waiter.timer);
      waiter.reject(err);
    }
  }

  static async connect(
    url: string,
    opts?: WsConnectOptions,
  ): Promise<WsClient> {
    const timeoutMs = opts?.timeoutMs ?? 10_000;
    const targetUrl = new URL(url);
    if (opts?.queryToken) {
      targetUrl.searchParams.set("token", opts.queryToken);
    }

    const headers: Record<string, string> = {};
    if (opts?.cookieHeader) {
      headers.Cookie = opts.cookieHeader;
    }
    if (opts?.bearerToken) {
      headers.Authorization = `Bearer ${opts.bearerToken}`;
    }

    const ws =
      Object.keys(headers).length > 0
        ? new WebSocket(targetUrl.toString(), { headers })
        : new WebSocket(targetUrl.toString());

    const client = new WsClient(ws);

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`WebSocket connect timeout after ${timeoutMs}ms: ${targetUrl}`));
      }, timeoutMs);

      const onOpen = () => {
        clearTimeout(timer);
        ws.removeEventListener("error", onError);
        ws.removeEventListener("close", onCloseEarly);
        resolve();
      };
      const onError = () => {
        clearTimeout(timer);
        ws.removeEventListener("open", onOpen);
        ws.removeEventListener("close", onCloseEarly);
        reject(new Error(`WebSocket failed to connect to ${targetUrl}`));
      };
      const onCloseEarly = (ev: { code: number; reason: string }) => {
        clearTimeout(timer);
        ws.removeEventListener("open", onOpen);
        ws.removeEventListener("error", onError);
        reject(
          new Error(
            `WebSocket closed during connect (code=${ev.code}, reason=${ev.reason})`,
          ),
        );
      };

      ws.addEventListener("open", onOpen, { once: true });
      ws.addEventListener("error", onError, { once: true });
      ws.addEventListener("close", onCloseEarly, { once: true });
    });

    if (opts?.authFrameToken) {
      client.send({ type: "auth", token: opts.authFrameToken });
      await client.waitForFrame("auth:ok", undefined, timeoutMs);
    }

    return client;
  }

  send(frame: WsClientFrame | Record<string, unknown>): void {
    if (this.ws.readyState !== WebSocket.OPEN) {
      throw new Error(`Cannot send WS frame: socket state is ${this.ws.readyState}`);
    }
    this.ws.send(JSON.stringify(frame));
  }

  waitForAnyFrame(
    predicate: (frame: WsServerFrame) => boolean,
    timeoutMs = 10_000,
  ): Promise<WsServerFrame> {
    const queuedIdx = this.queue.findIndex(predicate);
    if (queuedIdx !== -1) {
      const [found] = this.queue.splice(queuedIdx, 1);
      return Promise.resolve(found!);
    }

    if (this.closedInfo) {
      return Promise.reject(
        new Error(
          `WebSocket already closed (code=${this.closedInfo.code}, reason=${this.closedInfo.reason})`,
        ),
      );
    }

    return new Promise<WsServerFrame>((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.waiters.indexOf(waiter);
        if (idx !== -1) this.waiters.splice(idx, 1);
        reject(new Error(`Timed out after ${timeoutMs}ms waiting for WS frame`));
      }, timeoutMs);

      const waiter: PendingWaiter = {
        predicate,
        resolve,
        reject,
        timer,
      };
      this.waiters.push(waiter);
    });
  }

  waitForFrame<T extends WsServerFrame["type"]>(
    type: T,
    predicate?: (frame: Extract<WsServerFrame, { type: T }>) => boolean,
    timeoutMs = 10_000,
  ): Promise<Extract<WsServerFrame, { type: T }>> {
    return this.waitForAnyFrame((frame): frame is Extract<WsServerFrame, { type: T }> => {
      if (frame.type !== type) return false;
      return predicate ? predicate(frame as Extract<WsServerFrame, { type: T }>) : true;
    }, timeoutMs) as Promise<Extract<WsServerFrame, { type: T }>>;
  }

  drainFrames(): WsServerFrame[] {
    return this.queue.splice(0);
  }

  waitForClose(timeoutMs = 5_000): Promise<{ code: number; reason: string }> {
    if (this.closedInfo) {
      return Promise.resolve(this.closedInfo);
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.closeWaiters.indexOf(onClose);
        if (idx !== -1) this.closeWaiters.splice(idx, 1);
        reject(new Error(`Timed out after ${timeoutMs}ms waiting for WS close`));
      }, timeoutMs);

      const onClose = (info: { code: number; reason: string }) => {
        clearTimeout(timer);
        resolve(info);
      };
      this.closeWaiters.push(onClose);
    });
  }

  async close(): Promise<void> {
    if (this.closedInfo || this.ws.readyState === WebSocket.CLOSED) {
      return;
    }
    this.ws.close(1000, "client_close");
    try {
      await this.waitForClose(2_000);
    } catch {
      // Ignore close timeout if remote dropped silently
    }
  }
}
