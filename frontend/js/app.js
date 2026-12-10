// Cyber Buddy dashboard: routing, live status and page rendering.
// Every robot value shown here comes from the server, which only knows what
// the ESP32 itself reported. Nothing is simulated as "online".

import { api } from "./api.js";
import { auth, setupLoginDialog } from "./auth.js";
import { unlock } from "./unlock.js";
import { LiveClient } from "./live.js";
import { ChatView } from "./chat.js";
import { mountOled, EXPRESSIONS, PERSONALITY_FACES } from "./oled.js";
import { PERSONALITY_IDS, PERSONALITY_FALLBACK, isSpecial, personalityFace } from "./personality.js";
import { AI_EMOTIONS, FACE_INFO, LAYER_TEXT, activeLayer, faceFor } from "./emotions.js";
import { el, setText, duration, ago, clockTime, title, signal, signalIcon } from "./format.js";

const $ = (id) => document.getElementById(id);

// ---------------- state ----------------

const state = {
  status: null,          // last status snapshot from the server
  receivedAt: 0,         // performance.now() when it arrived
  serverReachable: null, // null = not known yet
  liveConnected: false,
  liveOwner: false,      // the live socket accepted our token
  lastActivityKey: "",
  chatFaceUntil: 0,      // while > now, the chat face shows the last reply (robot offline)
  chatFaceEmotion: "IDLE",
  chatThinking: false,   // the AI is answering (from the live socket)
  personalities: { ...PERSONALITY_FALLBACK },   // replaced by GET /api/personalities
  switching: false,      // a mode switch request is in flight
  personaMood: "NARAZ",  // KELA's mood from the last reply (used while the robot is offline)
  // From GET /api/personalities: what this browser may see. Until it answers: the public ones.
  visibleIds: ["NORMAL", "ROAST", "CRAZY", "SHAYAR", "USTAD"],
  lockedCount: 3,
};

const oleds = {};
const login = setupLoginDialog();
const chat = new ChatView({ onLoginRequest: () => login.open() });

// ---------------- routing ----------------

const ROUTES = ["dashboard", "chat", "modes", "device", "emotions", "hardware", "about"];
const PAGE_TITLES = {
  dashboard: "Cyber Buddy",
  chat: "AI Chat · Cyber Buddy",
  modes: "Personality Modes · Cyber Buddy",
  device: "Device Status · Cyber Buddy",
  emotions: "Emotion Monitor · Cyber Buddy",
  hardware: "Hardware · Cyber Buddy",
  about: "About · Cyber Buddy",
};

function route() {
  const hash = window.location.hash;
  if (hash && !hash.startsWith("#/")) return;      // e.g. the skip link (#main)
  const name = ROUTES.includes(hash.slice(2)) ? hash.slice(2) : "dashboard";

  document.querySelectorAll(".page").forEach((page) => { page.hidden = page.dataset.page !== name; });
  document.querySelectorAll(".nav a").forEach((link) => {
    const active = link.dataset.route === name;
    link.classList.toggle("active", active);
    if (active) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  });
  document.title = PAGE_TITLES[name];
  closeNav();
  window.scrollTo({ top: 0 });
  if (name === "chat" && auth.isOwner) setTimeout(() => $("chat-input").focus(), 50);
}

function closeNav() {
  $("nav").classList.remove("open");
  $("nav-toggle").setAttribute("aria-expanded", "false");
}

$("nav-toggle").addEventListener("click", () => {
  const open = $("nav").classList.toggle("open");
  $("nav-toggle").setAttribute("aria-expanded", String(open));
});

window.addEventListener("hashchange", route);

// ---------------- owner login state ----------------

function applyOwner(owner) {
  $("auth-btn").textContent = owner ? "Log out" : "Owner login";
  document.querySelectorAll(".owner-only").forEach((node) => { node.hidden = !owner; });
  chat.setOwner(owner);
  setText("dev-owner-note", owner ? "owner view" : "Wi-Fi name, IP and memory are owner-only");
  renderModes();
}

$("auth-btn").addEventListener("click", () => {
  if (auth.isOwner) auth.logout();
  else login.open();
});

auth.onChange((owner) => {
  applyOwner(owner);
  if (owner) {
    live.authenticate();
  } else {
    state.liveOwner = false;
    live.restart();         // the server must stop sending owner data to this page
  }
  refreshStatus();
});

// ---------------- live connection ----------------

const live = new LiveClient({
  getToken: () => auth.token,
  getUnlockToken: () => unlock.token,
  onConnection(connected) {
    state.liveConnected = connected;
    if (connected) {
      setServerReachable(true);
    } else {
      state.liveOwner = false;
      refreshStatus();        // checks over HTTP whether the server is there at all
    }
  },
  onMessage(message) {
    switch (message.type) {
      case "status":
        // An owner gets both the public and the owner copy; keep only the owner one.
        if (auth.isOwner && state.liveOwner && !message.status?.device?.errors) return;
        acceptStatus(message.status);
        break;
      case "auth_ok":
        state.liveOwner = true;
        break;
      case "auth_failed":
        auth.logout();
        break;
      case "unlock_failed":
        unlock.lock();
        break;
      case "history":
        chat.setHistory(message.entries || []);
        break;
      case "chat":
        chat.add(message.entry);
        break;
      case "thinking":
        chat.setThinking(!!message.on);
        state.chatThinking = !!message.on;
        renderFaces();
        break;
      case "personality":
        if (message.personality === "KELA") state.personaMood = "NARAZ";   // always starts out naraz
        if (message.personality === "USTAD") state.personaMood = "TEACHING";
        if (state.status) {
          state.status.personality = { ...(state.status.personality || {}), id: message.personality };
          render();
        }
        break;
      case "chat_error":
        if (message.source === "device") chat.showError(`Robot chat failed: ${message.error}`);
        break;
      case "history_cleared":
        chat.reset();
        break;
      default:
        break;
    }
  },
});

async function refreshStatus() {
  try {
    acceptStatus(await api("/api/status", { timeoutMs: 70000 }));   // a cold start can take ~1 min
    setServerReachable(true);
  } catch {
    if (!state.liveConnected) setServerReachable(false);
  }
}

// Without the live socket (e.g. a proxy that blocks WebSockets) keep polling.
setInterval(() => { if (!state.liveConnected) refreshStatus(); }, 10000);

function setServerReachable(reachable) {
  state.serverReachable = reachable;
  $("server-banner").hidden = reachable !== false;
  render();
}

function acceptStatus(status) {
  if (!status?.device) return;
  state.status = status;
  state.receivedAt = performance.now();
  document.querySelectorAll(".js-hb-interval").forEach((node) => { node.textContent = status.heartbeat_interval_s; });
  document.querySelectorAll(".js-offline-after").forEach((node) => { node.textContent = status.offline_after_s; });
  render();
}

// ---------------- derived values ----------------

function elapsed() {
  return state.status ? (performance.now() - state.receivedAt) / 1000 : 0;
}

/** "online" | "offline" | "never" | "unknown" (server unreachable). */
function deviceState() {
  if (state.serverReachable === false || !state.status) return "unknown";
  const device = state.status.device;
  if (device.online) return "online";
  return device.last_heartbeat ? "offline" : "never";
}

function report() {
  return deviceState() === "online" ? (state.status.device.report || {}) : null;
}

/** The active personality id (server's choice, public). */
function activePersonality() {
  const id = state.status?.personality?.id;
  return PERSONALITY_IDS.includes(id) ? id : "NORMAL";
}

function personalityInfo(id = activePersonality()) {
  return state.personalities[id] || PERSONALITY_FALLBACK[id] || PERSONALITY_FALLBACK.NORMAL;
}

/** idle / thinking / react for a personality face, from the robot's report. */
function reportVariant(r) {
  if (!r) return "idle";
  if (r.thinking) return "thinking";
  return r.reacting ? "react" : "idle";
}

function currentExpression() {
  const r = report();
  return r?.expression ? String(r.expression).toUpperCase() : null;
}

// ---------------- rendering ----------------

function render() {
  renderPersonalityTheme();
  renderModes();
  renderPills();
  renderFaces();
  renderStats();
  renderActivity();
  renderDevice();
  renderEmotionMonitor();
}

const DEVICE_WORDS = {
  online: "Robot online",
  offline: "Robot offline",
  never: "Robot not connected yet",
  unknown: "Robot: unknown",
};

function renderPills() {
  const ds = deviceState();
  for (const id of ["device-pill", "chat-device-pill"]) {
    const pill = $(id);
    pill.classList.toggle("is-online", ds === "online");
    pill.classList.toggle("is-offline", ds !== "online");
    pill.querySelector(".pill-text").textContent = DEVICE_WORDS[ds];
  }
}

function renderFaces() {
  const ds = deviceState();
  const expression = currentExpression();
  const online = ds === "online" && !!expression;
  const variant = reportVariant(report());
  const robotMood = report()?.persona_mood || "";

  for (const key of ["hero", "device", "emo"]) {
    oleds[key].setExpression(online ? expression : "IDLE");
    oleds[key].setVariant(online ? variant : "idle");
    oleds[key].setMood(online ? robotMood : "");
    oleds[key].setOffline(!online);
    oleds[key].canvas.classList.toggle("offline", !online);
  }

  const label = online ? faceLabel(expression) : DEVICE_WORDS[ds];
  setText("hero-state", online ? `Live · ${faceLabel(expression)}` : DEVICE_WORDS[ds]);
  setText("hero-expression", online ? LAYER_TEXT[activeLayer(report())] : offlineHint(ds));
  setText("emo-current", label);

  // Chat page face: the real robot when it's online. Otherwise a personality shows
  // its own face (thinking / reacting with the chat), and Normal shows the last
  // reply's emotion for a few seconds, clearly labelled as shown on this page only.
  const personality = activePersonality();
  const modeFace = personalityFace(personality);
  let chatFace, chatVariant = "idle", lit, note;
  if (online) {
    chatFace = expression; chatVariant = variant; lit = true;
    note = "This is the robot's real face, live.";
  } else if (modeFace) {
    chatFace = modeFace; lit = true;
    chatVariant = state.chatThinking ? "thinking" : performance.now() < state.chatFaceUntil ? "react" : "idle";
    note = "The robot is offline, so its face is shown here only.";
  } else {
    const showReply = performance.now() < state.chatFaceUntil;
    chatFace = showReply ? state.chatFaceEmotion : "IDLE"; lit = showReply;
    note = showReply
      ? "The robot is offline, so this reply's emotion is shown here only."
      : "Replies still work while the robot is offline; they just won't reach its screen.";
  }
  oleds.chat.setExpression(chatFace);
  oleds.chat.setVariant(chatVariant);
  oleds.chat.setMood(online ? robotMood : state.personaMood);
  oleds.chat.setOffline(!lit);
  oleds.chat.canvas.classList.toggle("offline", !lit);
  setText("chat-face-label", lit ? faceLabel(chatFace) : DEVICE_WORDS[ds]);
  setText("chat-face-note", note);

  // Modes page: the active personality's face (live from the robot when it agrees).
  const robotShowsMode = online && (modeFace ? expression === modeFace : !PERSONALITY_FACES.includes(expression));
  oleds.mode.setExpression(robotShowsMode ? expression : modeFace || "IDLE");
  oleds.mode.setVariant(robotShowsMode ? variant : "idle");
  oleds.mode.setMood(robotShowsMode ? robotMood : state.personaMood);
  oleds.mode.setOffline(false);
}

/** "Mehbooba Mode ❤️" for a personality face, "Happy" for an emotion. */
function faceLabel(expression) {
  return PERSONALITY_FACES.includes(expression) ? personalityInfo(expression).name : title(expression);
}

function offlineHint(ds) {
  if (ds === "never") return "Power it on: it connects by itself.";
  if (ds === "unknown") return "Waiting for the server…";
  return "Showing the face greyed out until it reconnects.";
}

function renderStats() {
  const ds = deviceState();
  const status = state.status;
  const r = report();
  const t = elapsed();
  const device = status?.device;

  setText("stat-device", { online: "Online", offline: "Offline", never: "Not yet", unknown: "Unknown" }[ds]);
  if (ds === "online" && device.connected_since) {
    setText("stat-device-sub", `connected at ${clockTime(device.connected_since)}`);
  } else if (ds === "offline") {
    setText("stat-device-sub", `last seen ${ago(device.last_heartbeat_age_s + t)}`);
  } else if (ds === "never") {
    setText("stat-device-sub", "waiting for the first connection");
  } else {
    setText("stat-device-sub", "server unreachable");
  }

  setText("stat-heartbeat", device?.last_heartbeat_age_s != null && ds !== "unknown"
    ? ago(device.last_heartbeat_age_s + t) : "—");

  const expression = currentExpression();
  setText("stat-expression", expression ? title(expression) : "—");
  setText("stat-expression-sub", r ? LAYER_TEXT[activeLayer(r)] : "");
  setText("stat-mode", personalityInfo().name);
  setText("stat-mode-sub", isSpecial(activePersonality())
    ? "touch pads & emotions off"
    : `touch mood: ${r?.mood ? title(r.mood) : "—"}`);

  if (r && Number.isFinite(r.rssi)) {
    const s = signal(r.rssi);
    setText("stat-signal", `${r.rssi} dBm`);
    setText("stat-signal-sub", s.word);
  } else {
    setText("stat-signal", "—");
    setText("stat-signal-sub", "");
  }

  setText("stat-uptime", r && Number.isFinite(r.uptime_s) ? duration(r.uptime_s + t) : "—");
  setText("stat-interaction", r && Number.isFinite(r.last_interaction_s) ? ago(r.last_interaction_s + t) : "—");

  if (state.serverReachable === false) {
    setText("stat-server", "Unreachable");
    setText("stat-server-sub", "retrying…");
  } else if (status) {
    setText("stat-server", "Online");
    setText("stat-server-sub", `up ${duration(status.server.uptime_s + t)}${state.liveConnected ? " · live" : " · polling"}`);
  }
}

function renderActivity() {
  const items = state.status?.activity || [];
  const key = items.map((a) => a.time + a.text).join("|");
  if (key === state.lastActivityKey) return;
  const previous = new Set(state.lastActivityKey.split("|"));
  const firstRender = state.lastActivityKey === "";
  state.lastActivityKey = key;

  const list = $("activity-list");
  list.replaceChildren();
  if (!items.length) {
    list.append(el("li", { class: "muted" }, "No activity yet."));
    return;
  }
  for (const item of items) {
    const isNew = !firstRender && !previous.has(item.time + item.text);
    list.append(el("li", { class: isNew ? "new" : "" },
      el("time", { datetime: item.time }, clockTime(item.time)), el("span", {}, item.text)));
  }
}

function renderDevice() {
  const ds = deviceState();
  const device = state.status?.device;
  const r = report();
  const t = elapsed();

  $("dev-dot").classList.toggle("is-online", ds === "online");
  setText("dev-state", { online: "Online", offline: "Offline", never: "Never connected", unknown: "Unknown" }[ds]);
  setText("dev-state-sub", {
    online: device?.connected_since ? `Connected since ${clockTime(device.connected_since)}` : "Connected",
    offline: device ? `Last heartbeat ${ago(device.last_heartbeat_age_s + t)}` : "",
    never: "The robot hasn't connected to this server since it started.",
    unknown: "Can't reach the server right now.",
  }[ds]);

  const rows = [];
  const add = (label, value) => rows.push(el("dt", {}, label), el("dd", {}, value ?? "—"));
  add("Device ID", device?.id);
  add("Firmware", device?.firmware);
  add("Last heartbeat", device?.last_heartbeat ? `${clockTime(device.last_heartbeat)} (${ago(device.last_heartbeat_age_s + t)})` : null);
  add("Uptime", r && Number.isFinite(r.uptime_s) ? duration(r.uptime_s + t) : null);
  if (r && Number.isFinite(r.rssi)) {
    const s = signal(r.rssi);
    add("Wi-Fi signal", [signalIcon(s.bars), `${r.rssi} dBm · ${s.word}`]);
  } else {
    add("Wi-Fi signal", null);
  }
  add("Touch mood", r?.mood ? title(r.mood) : null);
  add("Face on screen", r?.expression ? title(r.expression) : null);
  add("AI emotion", r?.chat_emotion ? title(r.chat_emotion) : null);
  add("Personality", r?.personality ? personalityInfo(r.personality).name : null);
  if (auth.isOwner && device?.errors) {
    add("Wi-Fi network", r?.ssid);
    add("Local IP", r?.ip);
    add("Free memory", r && Number.isFinite(r.free_heap) ? `${Math.round(r.free_heap / 1024)} KB` : null);
    add("Wi-Fi reconnects", r?.wifi_reconnects);
    add("Server reconnects", r?.server_reconnects);
    add("Connections (this server run)", device.connections);
  }
  $("dev-details").replaceChildren(...rows);

  // Owner-only extras
  if (auth.isOwner) {
    const locked = isSpecial(activePersonality());
    document.querySelectorAll("#remote-emotions button").forEach((b) => { b.disabled = ds !== "online" || locked; });
    $("remote-locked").hidden = !locked;
    setText("remote-locked", locked ? `Locked while ${personalityInfo().name} is on. Switch back to Normal on the Modes page.` : "");
    const errors = device?.errors || [];
    const list = $("dev-errors");
    list.replaceChildren(...(errors.length
      ? [...errors].reverse().map((e) => el("li", {}, el("time", { datetime: e.time }, clockTime(e.time)), el("span", {}, e.message)))
      : [el("li", { class: "muted" }, "No errors reported.")]));
  }
}

function renderEmotionMonitor() {
  const r = report();
  const layer = activeLayer(r);
  setText("emo-current-sub", r ? LAYER_TEXT[layer] : offlineHint(deviceState()));
  document.querySelectorAll("#emo-priority li").forEach((li) => {
    li.classList.toggle("active", !!r && li.dataset.layer === layer);
  });

  const expression = currentExpression();
  document.querySelectorAll(".emo-card").forEach((card) => {
    card.classList.toggle("active", card.dataset.face === expression);
  });

  const special = isSpecial(activePersonality());
  $("chat-legend").hidden = special;
  $("chat-legend-title").hidden = special;
  $("chat-legend-off").hidden = !special;

  const chatEmotion = r ? String(r.chat_emotion || "NEUTRAL").toUpperCase() : null;
  document.querySelectorAll("#chat-legend .chip").forEach((chip) => {
    chip.classList.toggle("active", chip.dataset.emotion === chatEmotion && chatEmotion !== "NEUTRAL");
  });
}

// ---------------- personality modes ----------------

let lastTheme = "";
function renderPersonalityTheme() {
  const id = activePersonality();
  if (id === lastTheme) return;
  lastTheme = id;
  document.body.dataset.personality = id;
  const info = personalityInfo(id);
  $("chat-mode-banner").hidden = !isSpecial(id);
  setText("chat-mode-name", info.name);
  setText("chat-mode-tagline", info.tagline);
  chat.setPlaceholder(info.placeholder || PERSONALITY_FALLBACK.NORMAL.placeholder);
}

function renderModes() {
  if (!$("mode-grid").childElementCount) return;     // built once the list arrives
  const id = activePersonality();
  const info = personalityInfo(id);
  const special = isSpecial(id);
  const ds = deviceState();
  const robotMode = report()?.personality;

  setText("mode-active-name", info.name);
  setText("mode-active-tagline", info.tagline);
  $("mode-lock").hidden = state.lockedCount === 0;
  $("mode-unlocked").hidden = state.lockedCount !== 0 || !unlock.isUnlocked;
  setText("mode-lock-count", `${state.lockedCount} hidden mode${state.lockedCount === 1 ? "" : "s"}`);
  const rules = id === "SECRET"
    ? [["Mode", "A hidden personality is on. Unlock the hidden modes below to see which one."],
       ["Touch pads", "off"], ["Emotion faces & remote emotions", "locked"]]
    : special
    ? [["Voice", info.description], ["Face", info.face], ["Head", info.head],
       ["Touch pads", "off"], ["Emotion faces & remote emotions", "locked"], ["Sleep", "off"]]
    : [["Voice", info.description], ["Touch pads", "on: Happy · Sad · Angry"], ["Sleep", "after 60 s alone"],
       ["Faces", "all 11 emotion faces"]];
  $("mode-rules").replaceChildren(...rules.filter(([, v]) => v).map(([k, v]) =>
    el("li", {}, el("strong", {}, k), el("span", {}, v))));

  let robotText;
  if (ds === "online") {
    robotText = robotMode === id ? "✓ The robot is in this mode right now." : "Switching the robot…";
  } else {
    robotText = "The robot is offline: it switches to this mode as soon as it reconnects.";
  }
  setText("mode-robot-state", robotText);

  setText("mode-owner-hint", auth.isOwner
    ? "Turn a mode on and it stays on until you turn it off. Chats on the website and in the Serial Monitor both use it."
    : "Anyone can see the active mode. Log in as the owner to switch it.");

  document.querySelectorAll(".mode-card").forEach((card) => {
    const active = card.dataset.mode === id;
    card.classList.toggle("active", active);
    const button = card.querySelector("button");
    button.disabled = state.switching;
    if (!auth.isOwner) {
      button.textContent = active ? "Active" : "Owner only";
      button.disabled = true;
    } else if (card.dataset.mode === "NORMAL") {
      button.textContent = active ? "Active" : "Back to normal";
    } else {
      button.textContent = active ? "Turn off" : "Turn on";
    }
    button.classList.toggle("btn-primary", !active && auth.isOwner);
    button.classList.toggle("btn-ghost", active || !auth.isOwner);
  });
}

function buildModeCards() {
  const grid = $("mode-grid");
  grid.replaceChildren();
  for (const id of state.visibleIds) {
    const info = personalityInfo(id);
    const canvas = el("canvas", { class: "oled", "aria-hidden": "true" });
    const button = el("button", { class: "btn btn-primary", type: "button" }, "Turn on");
    button.addEventListener("click", () => {
      const turningOff = activePersonality() === id && id !== "NORMAL";
      switchPersonality(turningOff ? "NORMAL" : id);
    });
    grid.append(el("article", { class: "mode-card", dataset: { mode: id } },
      el("div", { class: "device-bezel device-bezel-sm" }, canvas),
      el("div", { class: "mode-card-body" },
        info.hidden ? el("span", { class: "tag tag-secret" }, "🔓 unlocked") : null,
        el("h3", {}, info.name),
        el("p", { class: "mode-tagline" }, info.tagline),
        el("p", { class: "muted small" }, info.description || ""),
        info.face && id !== "NORMAL" ? el("p", { class: "small" }, el("strong", {}, "Face: "), info.face) : null,
        info.head && id !== "NORMAL" ? el("p", { class: "small" }, el("strong", {}, "Head: "), info.head) : null),
      button));
    // Normal previews the idle face; the others loop idle -> thinking -> reaction.
    // Modes with moods (Kela, Ustad) show a different mood on every loop.
    mountOled(canvas, id === "NORMAL" ? { expression: "IDLE" }
      : { expression: id, cycle: true, cycleMoods: personalityInfo(id).moods || null });
  }
  renderModes();
}

async function loadPersonalities() {
  try {
    const data = await api("/api/personalities", { timeoutMs: 70000 });
    for (const info of data.personalities || []) state.personalities[info.id] = info;
    state.visibleIds = (data.personalities || []).map((p) => p.id);
    state.lockedCount = data.locked || 0;
    if (state.status) state.status.personality = { ...(state.status.personality || {}), id: data.active };
  } catch { /* fallbacks stay */ }
  lastTheme = "";
  buildModeCards();
  render();
}

async function switchPersonality(id) {
  const result = $("mode-result");
  state.switching = true;
  renderModes();
  try {
    const answer = await api("/api/personality", { method: "POST", body: { personality: id } });
    if (answer.personality === "KELA" && activePersonality() !== "KELA") state.personaMood = "NARAZ";
    if (answer.personality === "USTAD" && activePersonality() !== "USTAD") state.personaMood = "TEACHING";
    if (state.status) state.status.personality = { ...(state.status.personality || {}), id: answer.personality };
    result.className = "small";
    result.textContent = `${personalityInfo(id).name} is on.` +
      (answer.delivered_to_device ? " The robot switched." : " The robot will switch when it's online.");
  } catch (error) {
    result.className = "small error-text";
    result.textContent = error.status === 401 ? "Your login expired. Please log in again." : error.message;
  } finally {
    state.switching = false;
    render();
  }
}

// ---------------- hidden personalities ----------------

$("unlock-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const input = $("unlock-password");
  const result = $("unlock-result");
  const button = event.submitter || $("unlock-form").querySelector("button");
  button.disabled = true;
  try {
    await unlock.unlock(input.value);
    input.value = "";
    result.className = "small";
    result.textContent = "Unlocked on this device.";
  } catch (error) {
    result.className = "small error-text";
    result.textContent = error.status === 401 ? "Wrong password." : error.message;
  } finally {
    button.disabled = false;
  }
});

$("relock").addEventListener("click", () => {
  setText("unlock-result", "");
  unlock.lock();
});

unlock.onChange((isUnlocked) => {
  if (isUnlocked) live.sendUnlock();
  else live.restart();          // the server must stop sending this page the hidden names
  loadPersonalities();
  refreshStatus();
});

// ---------------- one-time page setup ----------------

function buildStaticParts() {
  oleds.hero = mountOled($("hero-oled"));
  oleds.chat = mountOled($("chat-oled"));
  oleds.device = mountOled($("device-oled"));
  oleds.emo = mountOled($("emo-oled"));
  oleds.mode = mountOled($("mode-oled"));

  $("chat-legend").replaceChildren(...AI_EMOTIONS.map((name) =>
    el("li", { class: "chip", dataset: { emotion: name } }, title(name))));

  const gallery = $("emo-gallery");
  for (const face of EXPRESSIONS) {
    const canvas = el("canvas", { "aria-hidden": "true" });
    const info = FACE_INFO[face] || { text: "", from: "" };
    gallery.append(el("article", { class: "emo-card", dataset: { face } },
      canvas, el("h3", {}, face), el("p", {}, info.text), el("span", { class: "tag" }, info.from)));
    mountOled(canvas, { expression: face });
  }

  const buttons = $("remote-emotions");
  for (const name of AI_EMOTIONS) {
    const button = el("button", { class: "btn btn-ghost", type: "button", disabled: true }, name);
    button.addEventListener("click", () => sendEmotion(name, button));
    buttons.append(button);
  }

  chat.onReply = (entry) => {
    if (entry.mood) state.personaMood = entry.mood;      // KELA: naraz / maan gaya
    if (deviceState() !== "online") {
      state.chatFaceEmotion = isSpecial(entry.personality) ? entry.personality : faceFor(entry.emotion);
      // same as CHAT_EMOTION_DURATION_MS, or the personality's reaction (PERSONALITY_REACT_MS)
      state.chatFaceUntil = performance.now() + (isSpecial(entry.personality) ? 3500 : 8000);
      renderFaces();
    }
  };
}

async function sendEmotion(name, button) {
  const result = $("remote-result");
  button.disabled = true;
  try {
    await api("/api/device/command", { method: "POST", body: { command: "set_emotion", emotion: name } });
    result.className = "small";
    result.textContent = `Sent ${title(name)} to the robot.`;
  } catch (error) {
    result.className = "small error-text";
    result.textContent = error.status === 401 ? "Your login expired. Please log in again." : error.message;
  } finally {
    button.disabled = deviceState() !== "online";
  }
}

async function showVersion() {
  try {
    const health = await api("/api/health", { timeoutMs: 70000 });
    setText("footer-version", `server v${health.version}`);
  } catch { /* shown once the server answers via another request */ }
}

// ---------------- start ----------------

buildStaticParts();
applyOwner(auth.isOwner);
route();
render();
live.start();
refreshStatus();
loadPersonalities();
showVersion();
auth.verify();

// Relative times ("12s ago") and the chat face timeout need a steady tick.
setInterval(() => {
  renderStats();
  if (state.chatFaceUntil && performance.now() > state.chatFaceUntil) {
    state.chatFaceUntil = 0;
    renderFaces();
  }
  if (document.querySelector('[data-page="device"]:not([hidden])')) renderDevice();
}, 1000);
