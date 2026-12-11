import type { ClientWsEvent, ServerWsEvent } from "../types/api";
import { WS_BASE_URL } from "./api";

export type WsConnectionStatus = "disconnected" | "connecting" | "connected";

interface WsCallbacks {
  onStatusChange: (status: WsConnectionStatus) => void;
  onEvent: (event: ServerWsEvent) => void;
}

class ChatWsClient {
  private socket: WebSocket | null = null;
  private token: string | null = null;
  private shouldReconnect = false;
  private reconnectAttempts = 0;
  private reconnectTimer: number | null = null;
  private callbacks: WsCallbacks | null = null;

  connect(token: string, callbacks: WsCallbacks): void {
    this.disconnect();
    this.token = token;
    this.callbacks = callbacks;
    this.shouldReconnect = true;
    this.reconnectAttempts = 0;
    this.openSocket();
  }

  disconnect(): void {
    this.shouldReconnect = false;
    this.token = null;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.socket) {
      this.socket.onopen = null;
      this.socket.onmessage = null;
      this.socket.onerror = null;
      this.socket.onclose = null;
      this.socket.close();
      this.socket = null;
    }
    this.callbacks?.onStatusChange("disconnected");
  }

  send(event: ClientWsEvent): boolean {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
      return false;
    }
    this.socket.send(JSON.stringify(event));
    return true;
  }

  private openSocket(): void {
    if (!this.token || !this.shouldReconnect) return;

    this.callbacks?.onStatusChange("connecting");
    const url = `${WS_BASE_URL}?token=${encodeURIComponent(this.token)}`;
    const ws = new WebSocket(url);
    this.socket = ws;

    ws.onopen = () => {
      if (this.socket !== ws) return;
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
      this.socket = null;
      this.callbacks?.onStatusChange("disconnected");
      if (this.shouldReconnect && this.token) {
        const delayMs = Math.min(1000 * 2 ** this.reconnectAttempts, 15000);
        this.reconnectAttempts += 1;
        this.reconnectTimer = window.setTimeout(() => {
          this.openSocket();
        }, delayMs);
      }
    };
  }
}

export const wsClient = new ChatWsClient();
