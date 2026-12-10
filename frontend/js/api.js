// Talks to the Cyber Buddy server over HTTP.
// The server address comes from <meta name="cyberbuddy-api">; empty means
// "the same server that served this page".

const meta = document.querySelector('meta[name="cyberbuddy-api"]');
export const API_BASE = (meta?.content || "").trim().replace(/\/+$/, "");

/** ws:// or wss:// URL for a WebSocket path on the server. */
export function wsUrl(path) {
  const base = API_BASE ? new URL(API_BASE) : new URL(window.location.href);
  const scheme = base.protocol === "https:" ? "wss:" : "ws:";
  return `${scheme}//${base.host}${path}`;
}

export class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

let tokenProvider = () => null;
/** auth.js registers a function that returns the current session token. */
export function setTokenProvider(fn) { tokenProvider = fn; }

let unlockProvider = () => null;
/** unlock.js registers a function that returns the hidden-modes unlock token. */
export function setUnlockProvider(fn) { unlockProvider = fn; }

export async function api(path, { method = "GET", body, timeoutMs = 20000 } = {}) {
  const headers = { Accept: "application/json" };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const token = tokenProvider();
  if (token) headers.Authorization = `Bearer ${token}`;
  const unlockToken = unlockProvider();
  if (unlockToken) headers["X-Unlock-Token"] = unlockToken;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response;
  try {
    response = await fetch(API_BASE + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (error) {
    throw new ApiError(
      error.name === "AbortError"
        ? "The server took too long to answer."
        : "Can't reach the server. Check your connection.",
      0,
    );
  } finally {
    clearTimeout(timer);
  }

  let data = null;
  try { data = await response.json(); } catch { /* empty or non-JSON body */ }

  if (!response.ok) {
    let message = `Request failed (${response.status}).`;
    if (typeof data?.detail === "string") message = data.detail;
    else if (Array.isArray(data?.detail)) message = "Please check what you typed.";
    throw new ApiError(message, response.status);
  }
  return data;
}
