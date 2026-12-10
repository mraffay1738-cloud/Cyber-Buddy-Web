// Live connection to the server (/ws/live): status, chat and activity updates.
// Reconnects by itself with growing waits, so a sleeping free server that wakes
// up later is picked up without reloading the page.

import { wsUrl } from "./api.js";

export class LiveClient {
  constructor({ getToken, getUnlockToken = () => null, onMessage, onConnection }) {
    this.getToken = getToken;
    this.getUnlockToken = getUnlockToken;
    this.onMessage = onMessage;
    this.onConnection = onConnection;   // (connected: boolean) => void
    this.ws = null;
    this.retryMs = 1000;
    this.connected = false;
    this.pingTimer = null;
    this.retryTimer = null;
  }

  start() {
    this._connect();
    // When the tab comes back to the front, reconnect right away instead of waiting.
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden && !this.connected) this._reconnectNow();
    });
    window.addEventListener("online", () => this._reconnectNow());
  }

  /** Sends the owner token, e.g. right after logging in. */
  authenticate() {
    const token = this.getToken();
    if (token && this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: "auth", token }));
    }
  }

  /** Sends the hidden-modes unlock token, e.g. right after unlocking. */
  sendUnlock() {
    const token = this.getUnlockToken();
    if (token && this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: "unlock", token }));
    }
  }

  /** After logging out the server must forget we were the owner: start a fresh socket. */
  restart() {
    this._reconnectNow();
  }

  _reconnectNow() {
    clearTimeout(this.retryTimer);
    this.retryMs = 1000;
    if (this.ws) {
      this.ws.onclose = null;
      try { this.ws.close(); } catch { /* already closed */ }
    }
    this._setConnected(false);
    this._connect();
  }

  _connect() {
    let ws;
    try {
      ws = new WebSocket(wsUrl("/ws/live"));
    } catch {
      this._scheduleRetry();
      return;
    }
    this.ws = ws;

    ws.onopen = () => {
      this.retryMs = 1000;
      this._setConnected(true);
      this.sendUnlock();
      this.authenticate();
      clearInterval(this.pingTimer);
      // Keeps proxies (Render, nginx) from closing an idle socket.
      this.pingTimer = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) ws.send('{"type":"ping"}');
      }, 25000);
    };

    ws.onmessage = (event) => {
      let message;
      try { message = JSON.parse(event.data); } catch { return; }
      this.onMessage(message);
    };

    ws.onclose = () => {
      clearInterval(this.pingTimer);
      this._setConnected(false);
      this._scheduleRetry();
    };

    ws.onerror = () => { /* onclose follows and handles the retry */ };
  }

  _scheduleRetry() {
    clearTimeout(this.retryTimer);
    const wait = this.retryMs * (0.8 + Math.random() * 0.4);   // jitter
    this.retryMs = Math.min(this.retryMs * 2, 30000);
    this.retryTimer = setTimeout(() => this._connect(), wait);
  }

  _setConnected(value) {
    if (this.connected === value) return;
    this.connected = value;
    this.onConnection(value);
  }
}
