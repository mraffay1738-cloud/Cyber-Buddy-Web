// Owner login. The session token is kept in this browser only, until it expires.
// Nothing secret lives in this file: the server checks the password and signs the token.

import { api, setTokenProvider } from "./api.js";

const KEY = "cyberbuddy.session";
const listeners = new Set();

function load() {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || "null");
    if (saved?.token && Number(saved.expires_at) * 1000 > Date.now()) return saved;
  } catch { /* corrupted entry */ }
  localStorage.removeItem(KEY);
  return null;
}

let session = load();
setTokenProvider(() => (session && Number(session.expires_at) * 1000 > Date.now() ? session.token : null));

export const auth = {
  get token() { return session?.token || null; },
  get isOwner() { return !!session && Number(session.expires_at) * 1000 > Date.now(); },

  onChange(fn) { listeners.add(fn); },

  async login(password) {
    const data = await api("/api/auth/login", { method: "POST", body: { password } });
    session = { token: data.token, expires_at: data.expires_at };
    localStorage.setItem(KEY, JSON.stringify(session));
    listeners.forEach((fn) => fn(true));
  },

  logout() {
    session = null;
    localStorage.removeItem(KEY);
    listeners.forEach((fn) => fn(false));
  },

  /** Asks the server whether the saved token is still valid (e.g. after a secret change). */
  async verify() {
    if (!session) return false;
    try {
      const { owner } = await api("/api/auth/session");
      if (!owner) this.logout();
      return owner;
    } catch {
      return this.isOwner; // server unreachable: keep the session for now
    }
  },
};

// ---------------- login dialog ----------------

export function setupLoginDialog() {
  const dialog = document.getElementById("login-dialog");
  const form = document.getElementById("login-form");
  const input = document.getElementById("login-password");
  const error = document.getElementById("login-error");
  const submit = document.getElementById("login-submit");

  document.getElementById("login-cancel").addEventListener("click", () => dialog.close());

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    error.hidden = true;
    submit.disabled = true;
    submit.textContent = "Checking…";
    try {
      await auth.login(input.value);
      input.value = "";
      dialog.close();
    } catch (e) {
      error.textContent = e.message;
      error.hidden = false;
      input.select();
    } finally {
      submit.disabled = false;
      submit.textContent = "Log in";
    }
  });

  return {
    open() {
      error.hidden = true;
      input.value = "";
      if (typeof dialog.showModal === "function") dialog.showModal();
      else dialog.setAttribute("open", "");
      input.focus();
    },
  };
}
