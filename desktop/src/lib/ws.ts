import type { ClientWsEvent, ServerWsEvent } from "../types/api";
import { WS_BASE_URL } from "./api";

export type WsConnectionStatus = "disconnected" | "connecting" | "connected";

interface WsCallbacks {
  onStatusChange: (status: WsConnectionStatus) => void;
  onEvent: (event: ServerWsEvent) => void;
}

const CONNECT_TIMEOUT_MS = 12_000;
const STALE_CONNECTING_RESUME_MS = 3_000;

class ChatWsClient {
  private socket: WebSocket | null = null;
  private token: string | null = null;
  private shouldReconnect = false;
  private reconnectAttempts = 0;
  private reconnectTimer: number | null = null;
  private connectTimeoutTimer: number | null = null;
  private connectingStartedAt = 0;
  private callbacks: WsCallbacks | null = null;
  private listenersAttached = false;

  private readonly handleOnline = (): void => {
    if (!this.shouldReconnect || !this.token) return;
    if (this.socket && this.socket.readyState === WebSocket.OPEN) return;
    this.clearTimers();
    this.detachAndCloseSocket();
    this.reconnectAttempts = 0;
    this.openSocket();
  };

  private readonly handleOffline = (): void => {
    if (!this.shouldReconnect) return;
    this.clearTimers();
    if (this.socket) {
      this.detachAndCloseSocket();
      this.callbacks?.onStatusChange("disconnected");
    }
    if (this.token) {
      this.reconnectAttempts = 0;
      this.scheduleReconnect(2000);
    }
  };

  private readonly handleVisibilityChange = (): void => {
    if (
      typeof document === "undefined" ||
      document.visibilityState !== "visible" ||
      !this.shouldReconnect ||
      !this.token
    ) {
      return;
    }
    if (this.socket) {
      if (this.socket.readyState === WebSocket.OPEN) return;
      if (
        this.socket.readyState === WebSocket.CONNECTING &&
        Date.now() - this.connectingStartedAt < STALE_CONNECTING_RESUME_MS
      ) {
        return;
      }
      this.detachAndCloseSocket();
    }
    this.clearTimers();
    this.reconnectAttempts = 0;
    this.openSocket();
  };

  connect(token: string, callbacks: WsCallbacks): void {
    this.disconnect();
    this.token = token;
    this.callbacks = callbacks;
    this.shouldReconnect = true;
    this.reconnectAttempts = 0;
    this.attachEnvironmentListeners();
    this.openSocket();
  }

  disconnect(): void {
    this.shouldReconnect = false;
    this.token = null;
    this.detachEnvironmentListeners();
    this.clearTimers();
    this.detachAndCloseSocket();
    this.callbacks?.onStatusChange("disconnected");
  }

  send(event: ClientWsEvent): boolean {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
      return false;
    }
    this.socket.send(JSON.stringify(event));
    return true;
  }

  private attachEnvironmentListeners(): void {
    if (this.listenersAttached) return;
    if (typeof window !== "undefined") {
      window.addEventListener("online", this.handleOnline);
      window.addEventListener("offline", this.handleOffline);
    }
    if (typeof document !== "undefined") {
      document.addEventListener(
        "visibilitychange",
        this.handleVisibilityChange,
      );
    }
    this.listenersAttached = true;
  }

  private detachEnvironmentListeners(): void {
    if (!this.listenersAttached) return;
    if (typeof window !== "undefined") {
      window.removeEventListener("online", this.handleOnline);
      window.removeEventListener("offline", this.handleOffline);
    }
    if (typeof document !== "undefined") {
      document.removeEventListener(
        "visibilitychange",
        this.handleVisibilityChange,
      );
    }
    this.listenersAttached = false;
  }

  private clearConnectTimeout(): void {
    if (this.connectTimeoutTimer !== null) {
      window.clearTimeout(this.connectTimeoutTimer);
      this.connectTimeoutTimer = null;
    }
  }

  private clearTimers(): void {
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.clearConnectTimeout();
  }

  private detachAndCloseSocket(): void {
    if (!this.socket) return;
    const ws = this.socket;
    this.socket = null;
    ws.onopen = null;
    ws.onmessage = null;
    ws.onerror = null;
    ws.onclose = null;
    try {
      ws.close();
    } catch {
      // Ignore close errors on dead sockets
    }
  }

  private scheduleReconnect(overrideDelayMs?: number): void {
    if (!this.shouldReconnect || !this.token) return;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
    }
    const delayMs =
      overrideDelayMs ?? Math.min(1000 * 2 ** this.reconnectAttempts, 15000);
    if (overrideDelayMs === undefined) {
      this.reconnectAttempts += 1;
    }
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      this.openSocket();
    }, delayMs);
  }

  private openSocket(): void {
    if (!this.token || !this.shouldReconnect) return;

    this.clearTimers();
    this.detachAndCloseSocket();

    this.callbacks?.onStatusChange("connecting");
    const url = `${WS_BASE_URL}?token=${encodeURIComponent(this.token)}`;
    const ws = new WebSocket(url);
    this.socket = ws;
    this.connectingStartedAt = Date.now();

    this.connectTimeoutTimer = window.setTimeout(() => {
      this.connectTimeoutTimer = null;
      if (this.socket !== ws || ws.readyState !== WebSocket.CONNECTING) {
        return;
      }
      this.detachAndCloseSocket();
      this.callbacks?.onStatusChange("disconnected");
      this.scheduleReconnect();
    }, CONNECT_TIMEOUT_MS);

    ws.onopen = () => {
      if (this.socket !== ws) return;
      this.clearConnectTimeout();
      this.reconnectAttempts = 0;
      this.callbacks?.onStatusChange("connected");
    };

    ws.onmessage = (msgEvent) => {
      if (this.socket !== ws || typeof msgEvent.data !== "string") return;
      try {
        const parsed = JSON.parse(msgEvent.data) as ServerWsEvent;
        this.callbacks?.onEvent(parsed);
      } catch (err) {
        console.error("Failed to parse WebSocket message:", err);
      }
    };

    ws.onerror = () => {
      // onclose will handle reconnect scheduling
    };

    ws.onclose = () => {
      if (this.socket !== ws) return;
      this.clearConnectTimeout();
      this.socket = null;
      this.callbacks?.onStatusChange("disconnected");
      this.scheduleReconnect();
    };
  }
}

export const wsClient = new ChatWsClient();
