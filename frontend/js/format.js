// Small display helpers.

/** Builds an element: el("p", { class: "x" }, "text", child). Text is never parsed as HTML. */
export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "class") node.className = value;
    else if (key === "dataset") Object.assign(node.dataset, value);
    else node.setAttribute(key, value === true ? "" : value);
  }
  for (const child of children.flat()) {
    if (child === undefined || child === null || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

export function setText(id, text) {
  const node = document.getElementById(id);
  if (node) node.textContent = text ?? "";
}

export function duration(seconds) {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return "—";
  const s = Math.max(0, Math.floor(seconds));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${m % 60}m`;
  const d = Math.floor(h / 24);
  return `${d}d ${h % 24}h`;
}

export function ago(seconds) {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return "never";
  if (seconds < 3) return "just now";
  return `${duration(seconds)} ago`;
}

export function clockTime(iso) {
  const date = iso ? new Date(iso) : null;
  if (!date || Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export function title(name) {
  if (!name) return "—";
  const s = String(name).toLowerCase();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Wi-Fi signal strength: dBm → 0-4 bars and a word. */
export function signal(rssi) {
  if (!Number.isFinite(rssi)) return { bars: 0, word: "—" };
  if (rssi >= -55) return { bars: 4, word: "Excellent" };
  if (rssi >= -65) return { bars: 3, word: "Good" };
  if (rssi >= -75) return { bars: 2, word: "Fair" };
  if (rssi >= -85) return { bars: 1, word: "Weak" };
  return { bars: 0, word: "Very weak" };
}

export function signalIcon(bars) {
  return el("span", { class: "signal", "aria-hidden": "true" },
    [1, 2, 3, 4].map((i) => el("i", { class: i <= bars ? "on" : "" })));
}
