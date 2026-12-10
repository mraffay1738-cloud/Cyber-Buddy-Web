// Hidden personalities: unlocked with a password that only the server knows
// (SECRET_MODES_PASSWORD). The server answers with a signed token, kept in this
// browser until it expires; API calls and the live socket send it along.

import { api, setUnlockProvider } from "./api.js";

const KEY = "cyberbuddy.unlock";
const listeners = new Set();

function load() {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || "null");
    if (saved?.token && Number(saved.expires_at) * 1000 > Date.now()) return saved;
  } catch { /* corrupted entry */ }
  localStorage.removeItem(KEY);
  return null;
}

let saved = load();
const valid = () => !!saved && Number(saved.expires_at) * 1000 > Date.now();
setUnlockProvider(() => (valid() ? saved.token : null));

export const unlock = {
  get token() { return valid() ? saved.token : null; },
  get isUnlocked() { return valid(); },

  onChange(fn) { listeners.add(fn); },

  async unlock(password) {
    const data = await api("/api/personalities/unlock", { method: "POST", body: { password } });
    saved = { token: data.token, expires_at: data.expires_at };
    localStorage.setItem(KEY, JSON.stringify(saved));
    listeners.forEach((fn) => fn(true));
  },

  lock() {
    saved = null;
    localStorage.removeItem(KEY);
    listeners.forEach((fn) => fn(false));
  },
};
