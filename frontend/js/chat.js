// AI Chat page.

import { api } from "./api.js";
import { el, clockTime, title } from "./format.js";
import { staticFace } from "./oled.js";
import { faceFor } from "./emotions.js";
import { PERSONALITY_FALLBACK, isSpecial } from "./personality.js";

const MAX_LEN = 500;

// How a personality's mood is shown under a reply.
const MOOD_LABELS = {
  NARAZ: "naraz", MAAN_GAYA: "maan gaya",
  TEACHING: "teaching", CORRECT: "✓ sahi jawab", WRONG: "✗ ghalat",
};

export class ChatView {
  constructor({ onLoginRequest }) {
    this.log = document.getElementById("chat-log");
    this.empty = document.getElementById("chat-empty");
    this.typing = document.getElementById("chat-typing");
    this.error = document.getElementById("chat-error");
    this.form = document.getElementById("chat-form");
    this.input = document.getElementById("chat-input");
    this.counter = document.getElementById("chat-counter");
    this.send = document.getElementById("chat-send");
    this.locked = document.getElementById("chat-locked");
    this.clearBtn = document.getElementById("chat-clear");

    this.seen = new Set();      // entry ids already drawn (live + HTTP both deliver them)
    this.busy = false;
    this.owner = false;
    this.onReply = () => {};    // app.js: shows the reply's emotion on the chat page face

    this.locked.querySelector('[data-action="login"]').addEventListener("click", onLoginRequest);

    this.input.addEventListener("input", () => this._resize());
    this.input.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        this.form.requestSubmit();
      }
    });
    this.form.addEventListener("submit", (event) => {
      event.preventDefault();
      this._sendMessage();
    });
    this.clearBtn.addEventListener("click", () => this._clear());
    this._resize();
    this.setOwner(false);
  }

  setOwner(owner) {
    this.owner = owner;
    this.locked.hidden = owner;
    this.clearBtn.hidden = !owner;
    this.input.disabled = !owner;
    this.send.disabled = !owner || this.busy;
    if (!owner) this.reset();
  }

  /** Full history from the server (sent after the live socket authenticates). */
  setHistory(entries) {
    this.reset();
    entries.forEach((entry) => this.add(entry, { scroll: false }));
    this._scroll();
  }

  reset() {
    this.seen.clear();
    this.log.querySelectorAll(".msg").forEach((node) => node.remove());
    this.empty.hidden = false;
  }

  add(entry, { scroll = true } = {}) {
    if (!entry || this.seen.has(entry.id)) return;
    this.seen.add(entry.id);
    this.empty.hidden = true;

    const isAi = entry.role === "ai";
    const mode = isSpecial(entry.personality) ? entry.personality : null;
    const modeName = mode ? PERSONALITY_FALLBACK[mode].name : "";
    const meta = el("div", { class: "msg-meta" },
      el("time", { datetime: entry.time }, clockTime(entry.time)),
      entry.source === "device" ? el("span", {}, "· from the robot's Serial Monitor") : null,
      isAi && mode ? el("span", { class: "msg-mode" }, `· ${modeName}`) : null,
      isAi && entry.mood ? el("span", { class: "msg-mood", dataset: { mood: entry.mood } },
        `· ${MOOD_LABELS[entry.mood] || entry.mood.toLowerCase()}`) : null,
      isAi && !mode && entry.emotion ? el("span", { class: "msg-emotion" }, `· ${title(entry.emotion)}`) : null,
    );

    let face = null;
    if (isAi) {
      const canvas = el("canvas", { "aria-hidden": "true" });
      face = el("div", { class: "msg-face", title: mode ? modeName : title(entry.emotion) }, canvas);
      staticFace(canvas, mode || faceFor(entry.emotion), entry.mood || "");
    }

    const node = el("div", { class: `msg ${isAi ? "msg-ai" : "msg-user"}`, dataset: mode ? { mode } : {} },
      face,
      el("div", {}, el("div", { class: "msg-bubble" }, entry.text), meta),
    );
    this.log.append(node);
    if (isAi) this.onReply(entry);
    if (scroll) this._scroll();
  }

  setPlaceholder(text) {
    this.input.placeholder = text;
  }

  setThinking(on) {
    this.typing.hidden = !on;
    if (on) this._scroll();
  }

  showError(message) {
    this.error.textContent = message;
    this.error.hidden = !message;
  }

  async _sendMessage() {
    const message = this.input.value.trim();
    if (!message || this.busy || !this.owner) return;
    if (message.length > MAX_LEN) {
      this.showError(`Messages can be up to ${MAX_LEN} characters.`);
      return;
    }

    this.busy = true;
    this.send.disabled = true;
    this.showError("");
    this.setThinking(true);
    const previous = this.input.value;
    this.input.value = "";
    this._resize();

    try {
      const result = await api("/api/chat", { method: "POST", body: { message }, timeoutMs: 45000 });
      this.add(result.user);
      this.add(result.ai);
    } catch (error) {
      if (error.status === 401) this.showError("Your login expired. Please log in again.");
      else this.showError(error.message);
      if (!this.input.value) { this.input.value = previous; this._resize(); }
    } finally {
      this.busy = false;
      this.send.disabled = !this.owner;
      this.setThinking(false);
      this.input.focus();
    }
  }

  async _clear() {
    if (!window.confirm("Clear the whole conversation?")) return;
    try {
      await api("/api/history", { method: "DELETE" });
      this.reset();
      this.showError("");
    } catch (error) {
      this.showError(error.message);
    }
  }

  _resize() {
    this.input.style.height = "auto";
    // While the chat page is hidden scrollHeight is 0: keep the natural one-row height then,
    // or the box collapses to a thin strip that clips its text.
    if (this.input.scrollHeight > 0) {
      const border = this.input.offsetHeight - this.input.clientHeight;   // box-sizing: border-box
      this.input.style.height = `${Math.min(this.input.scrollHeight + border, 160)}px`;
    }
    const length = this.input.value.length;
    this.counter.textContent = `${length} / ${MAX_LEN}`;
  }

  _scroll() {
    this.log.scrollTop = this.log.scrollHeight;
  }
}
