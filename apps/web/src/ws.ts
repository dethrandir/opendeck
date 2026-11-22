import { WsServerFrameSchema } from "@opendeck/shared";
import type { WsClientFrame, WsServerFrame } from "@opendeck/shared";

export type ConnectionStatus = "connecting" | "online" | "offline" | "stopped";

export interface MatchSocketHandlers {
  onFrame(frame: WsServerFrame): void;
  onStatus(status: ConnectionStatus): void;
  onOpen(): void;
  onFatal(code: number, reason: string): void;
}

function socketUrl(): string {
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${protocol}//${window.location.host}/ws`;
}

/**
 * Same-origin cookie-authenticated WebSocket. Reconnects with capped backoff,
 * and stops permanently when the server closes with an auth-related code.
 */
export class MatchSocket {
  private socket: WebSocket | null = null;
  private reconnectTimer: number | null = null;
  private attempts = 0;
  private stopped = false;
  private status: ConnectionStatus = "stopped";

  constructor(private readonly handlers: MatchSocketHandlers) {}

  connect(): void {
    this.stopped = false;
    this.open();
  }

  getStatus(): ConnectionStatus {
    return this.status;
  }

  private setStatus(status: ConnectionStatus): void {
    this.status = status;
    this.handlers.onStatus(status);
  }

  private open(): void {
    if (this.stopped) return;
    this.setStatus("connecting");
    let socket: WebSocket;
    try {
      socket = new WebSocket(socketUrl());
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.socket = socket;

    socket.addEventListener("open", () => {
      this.attempts = 0;
      this.setStatus("online");
      this.handlers.onOpen();
    });

    socket.addEventListener("message", (event) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(String(event.data));
      } catch {
        return;
      }
      const frame = WsServerFrameSchema.safeParse(parsed);
      if (frame.success) {
        this.handlers.onFrame(frame.data);
      }
    });

    socket.addEventListener("close", (event) => {
      if (this.socket === socket) this.socket = null;
      if (this.stopped) return;
      if (event.code === 4001 || event.code === 4003) {
        this.stop();
        this.handlers.onFatal(event.code, event.reason || "Connection closed");
        return;
      }
      this.setStatus("offline");
      this.scheduleReconnect();
    });

    socket.addEventListener("error", () => {
      // The close event owns retry/backoff behaviour.
    });
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer !== null) return;
    const delay = Math.min(10_000, 800 * 2 ** this.attempts);
    this.attempts += 1;
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      this.open();
    }, delay);
  }

  send(frame: WsClientFrame): boolean {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
      return false;
    }
    this.socket.send(JSON.stringify(frame));
    return true;
  }

  stop(): void {
    this.stopped = true;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.socket) {
      const socket = this.socket;
      this.socket = null;
      try {
        socket.close(1000, "Client stopped");
      } catch {
        // ignore
      }
    }
    this.setStatus("stopped");
  }
}
