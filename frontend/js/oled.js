// Virtual OLED: redraws Cyber Buddy's faces exactly like the firmware.
//
// The faces below are ports of src/face.cpp (firmware repo). They draw into a
// real 128x64 one-bit pixel buffer with the same primitives as Adafruit_GFX,
// so the website shows the same pixels the SSD1306 shows.
//
// Note: animation timing (blinks, look-around, tears, Zs) runs in the browser.
// Which face is shown comes from the real device status.

export const W = 128;
export const H = 64;

// Geometry from the firmware's app_state.cpp
const LEFT_EYE_X = 10, RIGHT_EYE_X = 80, EYE_Y = 10;
const EYE_W = 40, EYE_H = 35, EYE_R = 5;

const GLYPHS = {
  Z: [0x61, 0x51, 0x49, 0x45, 0x43],
  H: [0x7F, 0x08, 0x08, 0x08, 0x7F],
  A: [0x7C, 0x12, 0x11, 0x12, 0x7C],
  Q: [0x02, 0x01, 0x59, 0x09, 0x06],     // ?
  EXCL: [0x00, 0x00, 0x5F, 0x00, 0x00],  // !
  M: [0x7F, 0x02, 0x0C, 0x02, 0x7F],
  P: [0x7F, 0x09, 0x09, 0x09, 0x06],
  O: [0x3E, 0x41, 0x41, 0x41, 0x3E],
  Y: [0x07, 0x08, 0x70, 0x08, 0x07],
  E: [0x7F, 0x49, 0x49, 0x49, 0x41],
  W: [0x3F, 0x40, 0x38, 0x40, 0x3F],
};

// Personality modes (firmware personality.h)
// SECRET is website-only: shown instead of a hidden mode's face until it is unlocked.
export const PERSONALITY_FACES = ["GF", "ROAST", "CRAZY", "KELA", "AMMI", "SHAYAR", "USTAD", "SECRET"];
// Kela Kha Gya's sulking loop (KELA_CYCLE_MS / KELA_PEEK_AT / KELA_HMPH_AT)
const KELA_CYCLE_MS = 6000, KELA_PEEK_AT = 3500, KELA_HMPH_AT = 4300;
export const REACT_MS = 3500;            // PERSONALITY_REACT_MS
const INTRO_MS = 900;                    // PERSONALITY_INTRO_MS

// ---------------- 1-bit frame buffer with Adafruit_GFX-style primitives ----------------

class Frame {
  constructor() { this.px = new Uint8Array(W * H); }
  clear() { this.px.fill(0); }

  pixel(x, y, c) {
    x |= 0; y |= 0;
    if (x < 0 || y < 0 || x >= W || y >= H) return;
    this.px[y * W + x] = c;
  }

  hline(x0, x1, y, c) {
    if (x1 < x0) [x0, x1] = [x1, x0];
    for (let x = x0; x <= x1; x++) this.pixel(x, y, c);
  }

  fillRect(x, y, w, h, c) {
    for (let j = 0; j < h; j++) this.hline(x, x + w - 1, y + j, c);
  }

  line(x0, y0, x1, y1, c) {            // Bresenham, like drawLine()
    x0 |= 0; y0 |= 0; x1 |= 0; y1 |= 0;
    const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0);
    const sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
    let err = dx + dy;
    for (;;) {
      this.pixel(x0, y0, c);
      if (x0 === x1 && y0 === y1) break;
      const e2 = 2 * err;
      if (e2 >= dy) { err += dy; x0 += sx; }
      if (e2 <= dx) { err += dx; y0 += sy; }
    }
  }

  fillCircle(cx, cy, r, c) {
    for (let dy = -r; dy <= r; dy++) {
      const dx = Math.floor(Math.sqrt(r * r - dy * dy) + 0.5);
      this.hline(cx - dx, cx + dx, cy + dy, c);
    }
  }

  circle(cx, cy, r, c) {               // midpoint circle, like drawCircle()
    let x = r, y = 0, err = 1 - r;
    while (x >= y) {
      for (const [a, b] of [[x, y], [y, x], [-y, x], [-x, y], [-x, -y], [-y, -x], [y, -x], [x, -y]]) {
        this.pixel(cx + a, cy + b, c);
      }
      y++;
      if (err < 0) err += 2 * y + 1;
      else { x--; err += 2 * (y - x) + 1; }
    }
  }

  fillRoundRect(x, y, w, h, r, c) {
    r = Math.min(r, Math.floor(Math.min(w, h) / 2));
    for (let j = 0; j < h; j++) {
      let d = 0;
      if (j < r) d = r - j;
      else if (j >= h - r) d = j - (h - r - 1);
      const inset = d > 0 ? r - Math.floor(Math.sqrt(Math.max(0, r * r - d * d)) + 0.5) : 0;
      this.hline(x + inset, x + w - 1 - inset, y + j, c);
    }
  }

  fillTriangle(x0, y0, x1, y1, x2, y2, c) {
    const minY = Math.min(y0, y1, y2) | 0, maxY = Math.max(y0, y1, y2) | 0;
    const edges = [[x0, y0, x1, y1], [x1, y1, x2, y2], [x2, y2, x0, y0]];
    for (let y = minY; y <= maxY; y++) {
      const xs = [];
      for (const [ax, ay, bx, by] of edges) {
        if (ay === by) { if (y === ay) xs.push(ax, bx); continue; }
        if ((y >= Math.min(ay, by)) && (y <= Math.max(ay, by))) {
          xs.push(ax + (y - ay) * (bx - ax) / (by - ay));
        }
      }
      if (xs.length) this.hline(Math.round(Math.min(...xs)), Math.round(Math.max(...xs)), y, c);
    }
  }

  // Classic 5x7 Adafruit font, only the glyphs the faces need.
  glyph(cols, x, y, size = 1) {
    cols.forEach((bits, i) => {
      for (let r = 0; r < 8; r++) {
        if ((bits >> r) & 1) this.fillRect(x + i * size, y + r * size, size, size, 1);
      }
    });
  }

  charZ(x, y, size) { this.glyph(GLYPHS.Z, x, y, size); }
}

// ---------------- helpers ported from face.cpp ----------------

const WHITE = 1, BLACK = 0;

function makeHelpers(f, s) {
  const faceCX = (left) => (left ? LEFT_EYE_X : RIGHT_EYE_X) + s.eyeOffsetX + EYE_W / 2;
  const faceCY = () => EYE_Y + s.eyeOffsetY + Math.floor(EYE_H / 2);
  const mouthY = () => Math.min(EYE_Y + EYE_H + 4, 56);

  const curve = (cx, y0, halfW, depth, thick) => {
    if (halfW < 1) return;
    for (let dx = -halfW; dx <= halfW; dx++) {
      const t = Math.floor((dx * dx * 1000) / (halfW * halfW));
      const y = y0 + Math.trunc((depth * (1000 - t)) / 1000);
      f.fillRect(cx + dx, y, 1, thick, WHITE);
    }
  };
  const brow = (x1, y1, x2, y2) => { f.line(x1, y1, x2, y2, WHITE); f.line(x1, y1 + 1, x2, y2 + 1, WHITE); };
  const glossyEye = (cx, cy, w, h, r, px, py, pr) => {
    f.fillRoundRect(cx - Math.floor(w / 2), cy - Math.floor(h / 2), w, h, r, WHITE);
    f.fillCircle(cx + px, cy + py, pr, BLACK);
    const hr = Math.max(1, Math.floor(pr / 3));
    f.fillCircle(cx + px - Math.floor(pr / 3), cy + py - Math.floor(pr / 3), hr, WHITE);
  };
  const sparkle = (x, y, r) => { f.line(x - r, y, x + r, y, WHITE); f.line(x, y - r, x, y + r, WHITE); };
  const heart = (cx, cy, r) => {
    f.fillCircle(cx - r, cy, r, WHITE);
    f.fillCircle(cx + r, cy, r, WHITE);
    f.fillTriangle(cx - 2 * r, cy + 1, cx + 2 * r, cy + 1, cx, cy + 3 * r, WHITE);
  };
  const eyes = (width, height) => {
    const drawY = EYE_Y + s.eyeOffsetY + Math.floor((EYE_H - height) / 2);
    f.fillRoundRect(LEFT_EYE_X + s.eyeOffsetX, drawY, width, height, EYE_R, WHITE);
    f.fillRoundRect(RIGHT_EYE_X + s.eyeOffsetX, drawY, width, height, EYE_R, WHITE);
  };
  return { f, faceCX, faceCY, mouthY, curve, brow, glossyEye, sparkle, heart, eyes };
}

// ---------------- the faces (same order and shapes as face.cpp) ----------------

const FACES = {
  IDLE(f, s, h) {
    h.eyes(EYE_W, s.eyeHeight);
    h.curve(64, h.mouthY(), 7, 3, 2);
  },

  HAPPY(f, s, h, t) {
    const bob = Math.trunc(1.5 * Math.sin(t / 280));
    const cxL = h.faceCX(true), cxR = h.faceCX(false), cy = h.faceCY() + bob;
    const r = Math.floor(EYE_W * 38 / 100);
    for (const cx of [cxL, cxR]) {
      f.fillCircle(cx, cy, r, WHITE);
      f.fillCircle(cx, cy + 9, r, BLACK);
    }
    for (let i = 0; i < 3; i++) {
      f.line(cxL - 12 + i * 4, cy + 16, cxL - 10 + i * 4, cy + 13, WHITE);
      f.line(cxR - 2 + i * 4, cy + 16, cxR + i * 4, cy + 13, WHITE);
    }
    h.curve(64, cy + 14, 13, 7, 3);
  },

  SAD(f, s, h, t) {
    const eh = s.eyeHeight;
    const drawY = EYE_Y + s.eyeOffsetY + Math.floor((EYE_H - eh) / 2);
    const lx = LEFT_EYE_X + s.eyeOffsetX, rx = RIGHT_EYE_X + s.eyeOffsetX;
    const drop = Math.floor(eh * 55 / 100);
    f.fillRoundRect(lx, drawY, EYE_W, eh, EYE_R, WHITE);
    f.fillRoundRect(rx, drawY, EYE_W, eh, EYE_R, WHITE);
    f.fillTriangle(lx, drawY, lx + EYE_W, drawY, lx, drawY + drop, BLACK);
    f.fillTriangle(rx, drawY, rx + EYE_W, drawY, rx + EYE_W, drawY + drop, BLACK);
    const tx = lx + 9, ty = drawY + eh + Math.floor(t / 90) % 14;
    if (ty < 61) {
      f.fillCircle(tx, ty, 2, WHITE);
      f.fillTriangle(tx - 2, ty, tx + 2, ty, tx, ty - 5, WHITE);
    }
    h.curve(64, h.mouthY() + 4, 10, -4, 2);
  },

  ANGRY(f, s, h) {
    const eh = s.eyeHeight;
    const drawY = EYE_Y + s.eyeOffsetY + Math.floor((EYE_H - eh) / 2);
    const lx = LEFT_EYE_X + s.eyeOffsetX, rx = RIGHT_EYE_X + s.eyeOffsetX;
    const drop = Math.floor(eh * 60 / 100);
    f.fillRoundRect(lx, drawY, EYE_W, eh, EYE_R, WHITE);
    f.fillRoundRect(rx, drawY, EYE_W, eh, EYE_R, WHITE);
    f.fillTriangle(lx, drawY, lx + EYE_W, drawY, lx + EYE_W, drawY + drop, BLACK);
    f.fillTriangle(rx, drawY, rx + EYE_W, drawY, rx, drawY + drop, BLACK);
    const my = h.mouthY();
    for (let i = 0; i < 6; i++) {
      const y1 = my + (i % 2 ? 0 : 4), y2 = my + (i % 2 ? 4 : 0);
      f.line(46 + i * 6, y1, 52 + i * 6, y2, WHITE);
      f.line(46 + i * 6, y1 + 1, 52 + i * 6, y2 + 1, WHITE);
    }
  },

  SLEEPING(f, s, h, t) {
    const cxL = h.faceCX(true), cxR = h.faceCX(false), cy = h.faceCY();
    const hw = EYE_W / 2 - 4;
    h.curve(cxL, cy, hw, 6, 3);
    h.curve(cxR, cy, hw, 6, 3);
    const br = 3 + Math.round(Math.sin(t / 700));
    f.circle(64, h.mouthY() + 3, br, WHITE);
    for (const z of s.zs) if (z.active) f.charZ(z.x, z.y, z.size);
  },

  CURIOUS(f, s, h, t) {
    const cxL = h.faceCX(true), cxR = h.faceCX(false), cy = h.faceCY();
    const look = Math.trunc(3 * Math.sin(t / 600));
    h.glossyEye(cxL, cy + 4, 36, 26, 10, look, -2, 6);
    h.glossyEye(cxR, cy - 6, 40, 34, 12, look, -2, 8);
    const by = cy - 6 - 17 - 5;
    h.brow(cxR - 13, by, cxR + 13, by - 3);
    h.brow(56, 55, 72, 52);
  },

  SURPRISED(f, s, h, t) {
    const cxL = h.faceCX(true), cxR = h.faceCX(false), cy = h.faceCY() - 1;
    f.fillRoundRect(cxL - 18, cy - 20, 36, 40, 18, WHITE);
    f.fillRoundRect(cxR - 18, cy - 20, 36, 40, 18, WHITE);
    f.fillCircle(cxL, cy + 1, 4, BLACK);
    f.fillCircle(cxR, cy + 1, 4, BLACK);
    f.pixel(cxL - 1, cy, WHITE);
    f.pixel(cxR - 1, cy, WHITE);
    h.curve(cxL, cy - 24, 13, -3, 2);
    h.curve(cxR, cy - 24, 13, -3, 2);
    const mr = 5 + Math.round(Math.sin(t / 120));
    f.fillCircle(64, 55, mr, WHITE);
    f.fillCircle(64, 55, mr - 2, BLACK);
  },

  CONFUSED(f, s, h, t) {
    const cxL = h.faceCX(true), cxR = h.faceCX(false), cy = h.faceCY();
    const px = Math.trunc(4 * Math.sin(t / 400));
    h.glossyEye(cxL, cy - 2, 38, 30, 9, px, 0, 7);
    h.glossyEye(cxR, cy + 4, 30, 20, 7, px, 0, 5);
    h.curve(cxL, cy - 2 - 15 - 5, 13, -3, 2);
    const topR = cy + 4 - 10 - 4;
    h.brow(cxR - 12, topR + 1, cxR + 12, topR - 3);
    for (let dx = -14; dx <= 14; dx++) {
      const y = 55 + Math.trunc(2.5 * Math.sin(dx * 0.45 + t / 160));
      f.fillRect(64 + dx, y, 1, 2, WHITE);
    }
  },

  EXCITED(f, s, h, t) {
    const dy = Math.trunc(2.5 * Math.sin(t / 90));
    const sr = 2 + Math.floor(t / 150) % 3;
    const cxL = h.faceCX(true), cxR = h.faceCX(false), ey = h.faceCY() - 10 + dy;
    for (const cx of [cxL, cxR]) {
      f.fillRoundRect(cx - 18, ey - 16, 36, 32, 14, WHITE);
      f.fillCircle(cx, ey + 1, 9, BLACK);
      f.fillCircle(cx - 4, ey - 5, 4, WHITE);
      f.fillCircle(cx + 4, ey + 5, 2, WHITE);
    }
    f.fillCircle(64, ey + 22, 13, WHITE);
    f.fillRect(51, ey + 9, 27, 13, BLACK);
    h.sparkle(5, 8, sr); h.sparkle(123, 8, sr);
    h.sparkle(8, 46, 6 - sr); h.sparkle(120, 46, 6 - sr);
  },

  EMPATHETIC(f, s, h, t) {
    const cxL = h.faceCX(true), cxR = h.faceCX(false), cy = h.faceCY();
    h.glossyEye(cxL, cy + 1, 40, 26, 12, 0, 3, 8);
    h.glossyEye(cxR, cy + 1, 40, 26, 12, 0, 3, 8);
    const top = cy + 1 - 13;
    f.fillTriangle(cxL - 20, top, cxL, top, cxL - 20, top + 6, BLACK);
    f.fillTriangle(cxR + 20, top, cxR, top, cxR + 20, top + 6, BLACK);
    h.brow(cxL - 16, top - 2, cxL + 14, top - 7);
    h.brow(cxR - 14, top - 7, cxR + 16, top - 2);
    h.curve(64, cy + 17, 9, 4, 2);
    h.heart(64, 20, 2 + (Math.sin(t / 250) > 0.4 ? 1 : 0));
  },

  THINKING(f, s, h, t) {
    const cxL = h.faceCX(true), cxR = h.faceCX(false), cy = h.faceCY() + 2;
    const px = Math.round(4 * Math.sin(t / 700));
    h.glossyEye(cxL, cy, 36, 26, 10, px, -5, 6);
    h.glossyEye(cxR, cy, 36, 26, 10, px, -5, 6);
    h.brow(cxL - 12, cy - 18, cxL + 12, cy - 18);
    h.brow(cxR - 12, cy - 18, cxR + 12, cy - 23);
    const active = Math.floor(t / 250) % 3;
    for (let i = 0; i < 3; i++) {
      const x = 56 + i * 8;
      if (i === active) f.fillCircle(x, 53, 2, WHITE);
      else f.circle(x, 55, 2, WHITE);
    }
  },

  // ---------- personality faces: ports of gfFace / roastFace / crazyFace ----------
  // s.variant is "idle", "thinking" or "react"; s.reactAge is ms since the reaction began.

  GF(f, s, h, t) {
    const T = Math.floor(t), cxL = h.faceCX(true), cxR = h.faceCX(false), cy = 27;
    floatingHearts(f, h, T, s.variant === "react" ? 2 : 3);   // the kiss uses the middle lane
    const blush = () => {
      for (let i = 0; i < 3; i++) {
        f.line(cxL - 14 + i * 4, 47, cxL - 12 + i * 4, 44, WHITE);
        f.line(cxR + 2 + i * 4, 47, cxR + 4 + i * 4, 44, WHITE);
      }
    };
    const heartEye = (cx, r) => h.heart(cx, cy - r, r);

    if (s.variant === "thinking") {
      h.curve(cxL, cy + 2, 13, -6, 3);
      h.curve(cxR, cy + 2, 13, -6, 3);
      blush();
      const active = Math.floor(T / 250) % 3;
      for (let i = 0; i < 3; i++) h.heart(56 + i * 8, 51, i === active ? 2 : 1);
      return;
    }
    if (s.variant === "react") {
      const react = s.reactAge;
      heartEye(cxL, 9 + Math.floor(T / 150) % 2);
      h.curve(cxR, cy + 2, 13, -6, 3);
      blush();
      f.circle(64, 51, 3, WHITE);
      f.circle(64, 51, 2, WHITE);
      if (react < 1800) {
        h.heart(64 + Math.round(3 * Math.sin(react / 120)), 44 - Math.floor(react * 40 / 1800), 1 + Math.floor(react * 3 / 1800));
      }
      return;
    }
    const beat = T % 1200;
    const r = 7 + (beat < 120 ? 2 : (beat >= 240 && beat < 360) ? 1 : 0);
    heartEye(cxL, r);
    heartEye(cxR, r);
    blush();
    h.curve(60, 49, 4, 3, 2);
    h.curve(68, 49, 4, 3, 2);
  },

  ROAST(f, s, h, t) {
    const T = Math.floor(t), cxL = h.faceCX(true), cxR = h.faceCX(false), cy = 27;
    const boredEye = (cx, px, py) => {
      f.fillRoundRect(cx - 19, cy - 11, 38, 22, 8, WHITE);
      f.fillCircle(cx + px, cy + py, 5, BLACK);
      f.fillRect(cx - 20, cy - 12, 40, 10, BLACK);
      f.line(cx - 19, cy - 2, cx + 19, cy - 2, WHITE);
    };

    if (s.variant === "thinking") {
      const px = Math.round(10 * Math.cos(T / 260));
      boredEye(cxL, px, 0);
      boredEye(cxR, px, 0);
      h.brow(cxL - 16, 12, cxL + 15, 12);
      h.brow(cxR - 15, 12, cxR + 16, 12);
      f.fillRect(55, 50, 18, 2, WHITE);
      const active = Math.floor(T / 250) % 3;
      for (let i = 0; i < 3; i++) {
        if (i === active) f.fillCircle(56 + i * 8, 57, 1, WHITE);
        else f.pixel(56 + i * 8, 57, WHITE);
      }
      flames(f, T, -3);
      return;
    }
    if (s.variant === "react") {
      const react = s.reactAge;
      const gy = react < 600 ? -12 + Math.floor(react * 41 / 600) : 29;
      boredEye(cxL, 0, 4);
      boredEye(cxR, 0, 4);
      for (const cx of [cxL, cxR]) {
        f.fillRoundRect(cx - 19, gy - 10, 38, 20, 5, WHITE);
        f.line(cx - 12, gy - 6, cx - 5, gy + 5, BLACK);
        f.line(cx - 9, gy - 6, cx - 2, gy + 5, BLACK);
      }
      f.fillRect(cxL + 19, gy - 8, cxR - cxL - 38, 3, WHITE);
      f.line(cxL - 19, gy - 7, 1, gy - 11, WHITE);
      f.line(cxR + 19, gy - 7, 126, gy - 11, WHITE);
      h.curve(64, 48, 12, 5, 3);
      flames(f, T, 6);
      return;
    }
    const side = Math.sin(T / 1800) > 0 ? 10 : -10;
    boredEye(cxL, side, 4);
    boredEye(cxR, side, 4);
    h.brow(cxL - 16, 12, cxL + 15, 15);
    h.curve(cxR, 11, 15, -4, 2);
    f.fillRect(52, 51, 13, 2, WHITE);
    h.brow(64, 51, 74, 46);
    f.pixel(76, 45, WHITE);
    flames(f, T, 0);
  },

  CRAZY(f, s, h, t) {
    const T = Math.floor(t), cxL = h.faceCX(true), cxR = h.faceCX(false), cy = 27;
    const glitch = (T % 1700) < 140;
    let ox = glitch ? (Math.floor(T / 30) % 2 ? 3 : -3) : 0;

    if (s.variant === "react") {
      ox = Math.floor(T / 60) % 2 ? 2 : -2;
      for (let d = 0; d < 3; d++) {
        f.line(cxL - 10 + d + ox, cy - 9, cxL + 8 + d + ox, cy, WHITE);
        f.line(cxL + 8 + d + ox, cy, cxL - 10 + d + ox, cy + 9, WHITE);
        f.line(cxR + 10 - d + ox, cy - 9, cxR - 8 - d + ox, cy, WHITE);
        f.line(cxR - 8 - d + ox, cy, cxR + 10 - d + ox, cy + 9, WHITE);
      }
      f.fillCircle(64 + ox, 44, 15, WHITE);
      f.fillRect(48 + ox, 28, 33, 16, BLACK);
      f.fillCircle(64 + ox, 44, 12, BLACK);
      f.fillRect(51 + ox, 44, 27, 3, WHITE);
      f.fillCircle(64 + ox, 56, 5, WHITE);
      [[3, 14], [113, 14], [3, 40], [113, 40]].forEach(([x, y], i) => {
        if ((Math.floor(T / 250) + i) % 2 === 0) { f.glyph(GLYPHS.H, x, y); f.glyph(GLYPHS.A, x + 6, y); }
      });
      if (glitch) glitchLines(f, 3);
      return;
    }

    const thinking = s.variant === "thinking";
    const spin = T / (thinking ? 60 : 180);
    const twitch = Math.floor(T / 100) % 13 === 0 ? 3 : 0;
    spiral(f, cxL + ox, cy, 13, spin);
    spiral(f, cxR + ox + twitch, cy - 1, 10, -spin * 1.4);

    if (thinking) {
      for (let dx = -14; dx <= 14; dx++) {
        const y = 53 + Math.trunc(3 * Math.sin(dx * 0.6 + T / 70));
        f.fillRect(64 + dx + ox, y, 1, 2, WHITE);
      }
      f.glyph(GLYPHS.Q, 61 + Math.round(4 * Math.sin(T / 200)), 1);
    } else {
      const mx = 42 + ox + Math.round(2 * Math.sin(T / 130));
      f.fillRoundRect(mx, 46, 44, 15, 6, WHITE);
      f.fillRoundRect(mx + 2, 48, 40, 11, 4, BLACK);
      for (let i = 0; i < 7; i++) f.fillRect(mx + 4 + i * 6, 48, 1, 11, WHITE);
      f.fillRect(mx + 2, 53, 40, 1, WHITE);
      if (twitch) f.glyph(GLYPHS.EXCL, 120, 2);
    }
    if (glitch) glitchLines(f, 4);
  },

  // s.mood: "NARAZ" (default) or "MAAN_GAYA" once the AI has forgiven you.
  KELA(f, s, h, t) {
    const T = Math.floor(t), cxL = h.faceCX(true), cxR = h.faceCX(false), cy = 27;
    const forgiven = s.mood === "MAAN_GAYA";
    const blush = (y) => {
      for (let i = 0; i < 3; i++) {
        f.line(cxL - 14 + i * 4, y + 3, cxL - 12 + i * 4, y, WHITE);
        f.line(cxR + 2 + i * 4, y + 3, cxR + 4 + i * 4, y, WHITE);
      }
    };
    const dots = (x0, y, period, step) => {
      const active = Math.floor(T / period) % 3;
      for (let i = 0; i < 3; i++) {
        if (i === active) f.fillCircle(x0 + i * step, y, 1, WHITE);
        else f.pixel(x0 + i * step, y, WHITE);
      }
    };

    banana(f, h, 120, 56, forgiven);

    if (forgiven) {
      if (s.variant === "react") {
        h.curve(cxL, cy + 2, 13, -6, 3);
        h.curve(cxR, cy + 2, 13, -6, 3);
        blush(42);
        h.curve(64, 47, 10, 5, 3);
        h.heart(64, 10, 2 + Math.floor(T / 200) % 2);
        return;
      }
      const thinking = s.variant === "thinking";
      const c = T % KELA_CYCLE_MS;
      const glance = c >= KELA_PEEK_AT && c < KELA_HMPH_AT;
      const px = thinking ? 0 : (glance ? 0 : 7);
      const py = thinking ? -5 : 3;
      h.glossyEye(cxL, cy + 2, 34, 26, 10, px, py, 6);
      h.glossyEye(cxR, cy + 2, 34, 26, 10, px, py, 6);
      h.brow(cxL - 13, 12, cxL + 13, 12);
      h.curve(cxR, 11, 13, -3, 2);
      blush(42);
      if (thinking) dots(56, 52, 250, 8);
      else h.curve(64, 49, 7, 3, 2);
      return;
    }

    if (s.variant === "react") {
      tearyEyes(f, h, cxL, cxR, cy, s.reactAge);
      pout(h, 64 + (Math.floor(T / 80) % 2 ? 1 : -1));
      vein(f, 121, 7, 5 + (Math.floor(T / 150) % 2) * 2);
      hmph(f, 49, 1, true);
      return;
    }

    if (s.variant === "thinking") {
      slitEyes(f, h, cxL, cxR, cy, T);
      f.circle(cxL - 6, 45, 5, WHITE);
      f.circle(cxR + 6, 45, 5, WHITE);
      pout(h, 70);
      thoughtBubble(f, T);
      return;
    }

    const c = T % KELA_CYCLE_MS;
    const puff = Math.floor(T / 400) % 2;
    if (c < KELA_HMPH_AT) {
      const px = c < KELA_PEEK_AT ? 10 : -3;
      sulkEye(f, cxL, cy, px, true);
      sulkEye(f, cxR, cy, px, false);
      h.brow(cxL - 16, 12, cxL + 14, 17);
      h.brow(cxR - 14, 17, cxR + 16, 12);
      f.circle(cxL - 6, 45, 5 + puff, WHITE);
      f.circle(cxR + 6, 45, 5 + puff, WHITE);
      pout(h, 70);
    } else {
      turnedAway(f, h, c - KELA_HMPH_AT);
      pout(h, 92);
      hmph(f, 16, 2, false);
    }
    vein(f, 121, 7, 4 + puff);
  },
};

// ---------------- Ammi / Shayar / Ustad / Secret (ports from face.cpp) ----------------

const AMMI_L = 38, AMMI_R = 90;
const USTAD_L = 36, USTAD_R = 92, USTAD_Y = 34;

function dots(f, x0, y, T, period) {
  const active = Math.floor(T / period) % 3;
  for (let i = 0; i < 3; i++) {
    if (i === active) f.fillCircle(x0 + i * 8, y, 1, WHITE);
    else f.pixel(x0 + i * 8, y, WHITE);
  }
}

Object.assign(FACES, {
  AMMI(f, s, h, t) {
    const T = Math.floor(t);
    h.curve(64, 12, 62, -11, 2);
    f.fillRect(2, 12, 2, 52, WHITE);
    f.fillRect(124, 12, 2, 52, WHITE);

    if (s.variant === "react") {
      const react = s.reactAge;
      for (const cx of [AMMI_L, AMMI_R]) {
        f.fillRoundRect(cx - 12, 22, 24, 16, 6, WHITE);
        f.fillCircle(cx, 30, 4, BLACK);
      }
      h.brow(AMMI_L - 13, 14, AMMI_L + 11, 19);
      h.brow(AMMI_R - 11, 19, AMMI_R + 13, 14);
      f.fillCircle(64, 52, 7, WHITE);
      f.fillCircle(64, 52, 4, BLACK);
      f.glyph(GLYPHS.O, 53, 5); f.glyph(GLYPHS.Y, 59, 5);
      f.glyph(GLYPHS.E, 65, 5); f.glyph(GLYPHS.EXCL, 71, 5);
      if (react < 1000) {
        const p = react / 1000;
        const x = 128 - Math.floor(react * 150 / 1000), y = 34 - Math.trunc(20 * Math.sin(p * 3.1416));
        f.fillRoundRect(x - 2, y - 8, 26, 15, 5, BLACK);
        f.fillRoundRect(x, y - 2, 22, 8, 4, WHITE);
        h.curve(x + 11, y - 1, 6, -6, 2);
      }
      return;
    }

    const thinking = s.variant === "thinking";
    const py = thinking ? 4 : -3;
    for (const cx of [AMMI_L, AMMI_R]) {
      f.fillRoundRect(cx - 12, 20, 24, 15, 6, WHITE);
      f.fillCircle(cx, 27 + py, 4, BLACK);
    }
    h.brow(AMMI_L - 13, 14, AMMI_L + 11, 16);
    h.brow(AMMI_R - 11, 16, AMMI_R + 13, 14);
    for (const cx of [AMMI_L, AMMI_R]) { f.fillRect(cx - 13, 36, 26, 2, WHITE); h.curve(cx, 37, 13, 8, 2); }
    f.line(AMMI_L + 13, 37, AMMI_R - 13, 37, WHITE);

    if (thinking) {
      f.fillRect(58, 55, 12, 2, WHITE);
      dots(f, 56, 16, T, 300);
    } else if (Math.floor(T / 150) % 2) {
      f.fillRoundRect(58, 52, 12, 8, 3, WHITE);
      f.fillRoundRect(60, 54, 8, 4, 2, BLACK);
    } else {
      f.fillRect(57, 55, 14, 2, WHITE);
    }
  },

  SHAYAR(f, s, h, t) {
    const T = Math.floor(t), cxL = h.faceCX(true), cxR = h.faceCX(false), cy = 30;
    if (s.variant === "react") {
      h.curve(cxL, cy + 2, 13, -5, 3);
      h.curve(cxR, cy + 2, 13, -5, 3);
      h.curve(64, 48, 10, 5, 3);
      let x = 40;
      for (let w = 0; w < 2; w++) {
        [GLYPHS.W, GLYPHS.A, GLYPHS.H].forEach((g, i) => f.glyph(g, x + i * 6, 2));
        x += 24;
      }
      f.glyph(GLYPHS.EXCL, x - 6, 2);
      const sr = 2 + Math.floor(T / 150) % 2;
      h.sparkle(8, 40, sr); h.sparkle(120, 40, sr);
      h.sparkle(16, 56, 4 - sr); h.sparkle(112, 56, 4 - sr);
      return;
    }

    f.fillCircle(110, 12, 8, WHITE);
    f.fillCircle(114, 9, 8, BLACK);
    [[22, 12], [46, 4], [76, 8], [92, 20]].forEach(([x, y], i) => h.sparkle(x, y, 1 + (Math.floor(T / 400) + i) % 2));

    if (s.variant === "thinking") {
      h.curve(cxL, cy + 2, 13, -5, 3);
      h.curve(cxR, cy + 2, 13, -5, 3);
      const len = Math.floor(T / 40) % 50;
      for (let dx = 0; dx < len; dx++) f.pixel(38 + dx, 58 + Math.trunc(2 * Math.sin(dx * 0.7)), WHITE);
      const qx = 38 + len;
      f.line(qx, 58, qx + 9, 44, WHITE);
      f.line(qx + 1, 58, qx + 10, 44, WHITE);
      f.fillTriangle(qx + 6, 47, qx + 14, 38, qx + 11, 49, WHITE);
      return;
    }

    for (const cx of [cxL, cxR]) {
      f.fillRoundRect(cx - 17, cy - 6, 34, 18, 8, WHITE);
      f.fillCircle(cx - 5, cy + 3, 5, BLACK);
      f.fillRect(cx - 18, cy - 7, 36, 7, BLACK);
      f.line(cx - 17, cy, cx - 21, cy - 3, WHITE);
      f.line(cx + 17, cy, cx + 21, cy - 3, WHITE);
    }
    h.curve(64, 50, 8, 3, 2);
  },

  USTAD(f, s, h, t) {
    const T = Math.floor(t), ey = USTAD_Y;
    f.fillTriangle(40, 6, 64, 0, 88, 6, WHITE);
    f.fillTriangle(40, 6, 64, 12, 88, 6, WHITE);
    f.fillRect(54, 10, 20, 5, WHITE);
    f.line(64, 6, 86, 8, WHITE);
    f.line(86, 8, 86, 15, WHITE);
    f.fillRect(85, 15, 3, 4, WHITE);
    const glasses = () => {
      for (const cx of [USTAD_L, USTAD_R]) {
        f.fillRect(cx - 15, ey - 10, 30, 1, WHITE); f.fillRect(cx - 15, ey + 10, 30, 1, WHITE);
        f.fillRect(cx - 15, ey - 10, 1, 21, WHITE); f.fillRect(cx + 14, ey - 10, 1, 21, WHITE);
        f.fillRect(cx - 14, ey - 9, 28, 1, WHITE); f.fillRect(cx - 14, ey + 9, 28, 1, WHITE);
        f.fillRect(cx - 14, ey - 9, 1, 19, WHITE); f.fillRect(cx + 13, ey - 9, 1, 19, WHITE);
      }
      f.line(USTAD_L + 15, ey - 4, USTAD_R - 15, ey - 4, WHITE);
    };
    const eyes = (px, py) => {
      for (const cx of [USTAD_L, USTAD_R]) {
        f.fillRoundRect(cx - 10, ey - 6, 20, 14, 5, WHITE);
        f.fillCircle(cx + px, ey + 1 + py, 4, BLACK);
      }
    };
    const react = s.variant === "react";

    if (react && s.mood === "CORRECT") {
      h.curve(USTAD_L, ey + 2, 9, -4, 2);
      h.curve(USTAD_R, ey + 2, 9, -4, 2);
      glasses();
      h.curve(64, 49, 10, 5, 3);
      for (let k = 0; k < 3; k++) { f.line(108, 38 + k, 114, 46 + k, WHITE); f.line(114, 46 + k, 125, 26 + k, WHITE); }
      const sr = 1 + Math.floor(T / 150) % 2;
      h.sparkle(10, 50, sr + 1); h.sparkle(118, 56, 3 - sr);
      return;
    }
    if (react && s.mood === "WRONG") {
      eyes(0, 0);
      glasses();
      h.brow(USTAD_L - 12, ey - 13, USTAD_L + 12, ey - 11);
      h.curve(USTAD_R, ey - 15, 12, -4, 2);
      for (let dx = -9; dx <= 9; dx++) f.fillRect(64 + dx, 53 + Math.trunc(2 * Math.sin(dx * 0.7)), 1, 2, WHITE);
      for (let k = 0; k < 3; k++) { f.line(110 + k, 26, 124 + k, 42, WHITE); f.line(124 + k, 26, 110 + k, 42, WHITE); }
      return;
    }
    if (react) {
      eyes(3, -2);
      glasses();
      h.curve(USTAD_R, ey - 14, 12, -2, 2);
      h.brow(USTAD_L - 12, ey - 14, USTAD_L + 12, ey - 14);
      h.curve(64, 50, 8, 4, 2);
      f.circle(117, 32, 6, WHITE);
      f.fillRect(115, 39, 5, 4, WHITE);
      if (Math.floor(T / 200) % 2) { f.line(117, 22, 117, 19, WHITE); f.line(108, 27, 106, 25, WHITE); f.line(126, 27, 127, 25, WHITE); }
      return;
    }
    if (s.variant === "thinking") {
      eyes(4, -3);
      glasses();
      h.brow(USTAD_L - 12, ey - 14, USTAD_L + 12, ey - 14);
      h.brow(USTAD_R - 12, ey - 16, USTAD_R + 12, ey - 13);
      h.curve(64, 52, 5, -1, 2);
      dots(f, 56, 60, T, 250);
      return;
    }
    eyes(0, 0);
    glasses();
    h.brow(USTAD_L - 12, ey - 14, USTAD_L + 12, ey - 14);
    h.curve(USTAD_R, ey - 14, 12, -2, 2);
    h.curve(64, 51, 7, 3, 2);
    if (T % 3000 < 300) {
      f.line(USTAD_R - 8, ey + 5, USTAD_R - 2, ey - 5, BLACK);
      f.line(USTAD_R - 5, ey + 5, USTAD_R + 1, ey - 5, BLACK);
    }
  },

  // A hidden personality is on, and this browser hasn't unlocked it: a padlock.
  SECRET(f, s, h, t) {
    const T = Math.floor(t);
    h.curve(64, 30, 10, -12, 3);
    f.fillRoundRect(50, 28, 28, 22, 4, WHITE);
    f.fillCircle(64, 36, 3, BLACK);
    f.fillRect(63, 38, 3, 6, BLACK);
    const sr = 1 + Math.floor(T / 500) % 2;
    h.sparkle(34, 22, sr); h.sparkle(94, 46, 3 - sr);
  },
});

// ---------------- Kela Kha Gya helpers (ports from face.cpp) ----------------

function hmph(f, x, y, bang) {
  f.glyph(GLYPHS.H, x, y); f.glyph(GLYPHS.M, x + 6, y);
  f.glyph(GLYPHS.P, x + 12, y); f.glyph(GLYPHS.H, x + 18, y);
  if (bang) f.glyph(GLYPHS.EXCL, x + 24, y);
}

function vein(f, x, y, s) {
  for (let k = 0; k < 2; k++) {
    f.line(x - s, y - 1 - k, x - 1 - k, y - 1 - k, WHITE);
    f.line(x - 1 - k, y - 1 - k, x - 1 - k, y - s, WHITE);
    f.line(x + 1 + k, y - s, x + 1 + k, y - 1 - k, WHITE);
    f.line(x + 1 + k, y - 1 - k, x + s, y - 1 - k, WHITE);
    f.line(x - s, y + 1 + k, x - 1 - k, y + 1 + k, WHITE);
    f.line(x - 1 - k, y + 1 + k, x - 1 - k, y + s, WHITE);
    f.line(x + 1 + k, y + s, x + 1 + k, y + 1 + k, WHITE);
    f.line(x + 1 + k, y + 1 + k, x + s, y + 1 + k, WHITE);
  }
}

function banana(f, h, x, y, peeled) {
  f.fillCircle(x, y, 8, WHITE);
  f.fillCircle(x + 4, y - 4, 8, BLACK);
  if (peeled) {
    f.fillCircle(x - 4, y - 10, 2, WHITE);
    f.line(x - 3, y - 7, x - 9, y - 3, WHITE);
    f.line(x - 2, y - 7, x + 2, y - 3, WHITE);
  } else {
    f.line(x - 3, y - 7, x - 5, y - 10, WHITE);
    f.line(x - 2, y - 7, x - 4, y - 10, WHITE);
  }
}

function sulkEye(f, cx, cy, px, leftEye) {
  f.fillRoundRect(cx - 18, cy - 9, 36, 20, 8, WHITE);
  f.fillCircle(cx + px, cy + 3, 6, BLACK);
  f.fillCircle(cx + px - 2, cy + 1, 1, WHITE);
  if (leftEye) f.fillTriangle(cx - 19, cy - 10, cx + 19, cy - 10, cx + 19, cy + 1, BLACK);
  else f.fillTriangle(cx - 19, cy - 10, cx + 19, cy - 10, cx - 19, cy + 1, BLACK);
}

function turnedAway(f, h, phase) {
  [[74, 24], [106, 16]].forEach(([cx, w]) => {
    f.fillRoundRect(cx - w / 2, 18, w, 18, 6, WHITE);
    f.fillCircle(cx + w / 2 - 5, 30, 4, BLACK);
    f.fillRect(cx - w / 2 - 1, 17, w + 2, 7, BLACK);
  });
  h.brow(62, 13, 86, 10);
  h.brow(98, 10, 114, 12);
  f.circle(70, 45, 7, WHITE);
  const x = 52 - Math.floor(phase / 40);
  f.circle(x, 40, 3, WHITE);
  f.circle(x - 6, 37, 2, WHITE);
  f.circle(x - 9, 43, 2, WHITE);
}

function slitEyes(f, h, cxL, cxR, cy, T) {
  const px = (T % 2000) < 1400 ? 9 : -6;
  for (const cx of [cxL, cxR]) {
    f.fillRoundRect(cx - 18, cy - 1, 36, 9, 4, WHITE);
    f.fillCircle(cx + px, cy + 3, 3, BLACK);
  }
  h.brow(cxL - 16, cy - 8, cxL + 14, cy - 4);
  h.brow(cxR - 14, cy - 4, cxR + 16, cy - 8);
}

function thoughtBubble(f, T) {
  f.fillCircle(80, 15, 1, WHITE);
  f.fillCircle(86, 11, 2, WHITE);
  f.fillRoundRect(92, 0, 32, 14, 6, WHITE);
  f.fillRoundRect(94, 2, 28, 10, 4, BLACK);
  const active = Math.floor(T / 300) % 3;
  for (let i = 0; i < 3; i++) {
    if (i === active) f.fillCircle(100 + i * 8, 7, 1, WHITE);
    else f.pixel(100 + i * 8, 7, WHITE);
  }
}

function tearyEyes(f, h, cxL, cxR, cy, react) {
  [cxL, cxR].forEach((cx, k) => {
    h.glossyEye(cx, cy + 1, 34, 28, 12, 0, 2, 9);
    f.fillCircle(cx + 4, cy + 6, 2, WHITE);
    const tx = k ? cx + 14 : cx - 14;
    const ty = cy + 14 + Math.floor(react / 60) % 10;
    f.fillCircle(tx, ty, 2, WHITE);
    f.fillTriangle(tx - 2, ty, tx + 2, ty, tx, ty - 5, WHITE);
  });
  h.brow(cxL - 14, cy - 17, cxL + 10, cy - 22);
  h.brow(cxR - 10, cy - 22, cxR + 12, cy - 17);
}

function pout(h, mx) {
  h.f.fillRoundRect(mx - 7, 47, 14, 10, 4, WHITE);
  h.f.fillRoundRect(mx - 5, 49, 10, 6, 2, BLACK);
  h.f.line(mx - 4, 52, mx + 3, 52, WHITE);
}

// ---------------- personality face helpers (ports from face.cpp) ----------------

function floatingHearts(f, h, T, count) {
  const xs = [5, 123, 64], y0s = [58, 58, 42], y1s = [14, 14, 6];
  for (let i = 0; i < count; i++) {
    const p = (T + i * 1000) % 3000;
    const y = y0s[i] - Math.floor((y0s[i] - y1s[i]) * p / 3000);
    const x = xs[i] + Math.round(2 * Math.sin((T + i * 700) / 300));
    h.heart(x, y, p < 2000 ? 2 : 1);
  }
}

function flame(f, x, base, hgt, lean) {
  f.fillCircle(x, base - 3, 4, WHITE);
  f.fillTriangle(x - 4, base - 3, x + 4, base - 3, x + lean, base - 3 - hgt, WHITE);
  f.fillTriangle(x - 4, base - 4, x - 1, base - 4, x - 3 - lean, base - 4 - Math.trunc(hgt / 2), WHITE);
  f.fillCircle(x, base - 2, 1, BLACK);
  f.fillTriangle(x - 1, base - 2, x + 1, base - 2, x + Math.trunc(lean / 2), base - 3 - Math.trunc(hgt / 3), BLACK);
}

function flames(f, T, extra) {
  const k = Math.floor(T / 90) % 3;
  const lean = Math.floor(T / 120) % 3 - 1;
  flame(f, 7, 64, 10 + k * 2 + extra, lean);
  flame(f, 16, 64, 6 + ((k + 1) % 3) * 2 + Math.trunc(extra / 2), -lean);
  flame(f, 121, 64, 10 + ((k + 2) % 3) * 2 + extra, -lean);
  flame(f, 112, 64, 6 + k * 2 + Math.trunc(extra / 2), lean);
}

function spiral(f, cx, cy, radius, spin) {
  const N = 40;
  let lastX = cx, lastY = cy;
  for (let k = 1; k <= N; k++) {
    const a = k * 0.42 + spin;
    const rr = radius * k / N;
    const x = cx + Math.round(rr * Math.cos(a));
    const y = cy + Math.round(rr * Math.sin(a));
    f.line(lastX, lastY, x, y, WHITE);
    f.line(lastX + 1, lastY, x + 1, y, WHITE);
    lastX = x; lastY = y;
  }
  f.circle(cx, cy, radius + 3, WHITE);
}

function glitchLines(f, amount) {
  const rnd = (a, b) => a + Math.floor(Math.random() * (b - a));
  for (let i = 0; i < amount; i++) {
    f.fillRect(0, rnd(0, H), W, 1 + rnd(0, 2), BLACK);
    f.fillRect(rnd(0, 120), rnd(0, H), rnd(4, 20), 1, WHITE);
  }
}

function irisWipe(f, age) {
  const r = 4 + Math.floor(age * 72 / INTRO_MS);
  for (let y = 0; y < H; y++) {
    const dy = y - 32;
    if (dy * dy >= r * r) { f.fillRect(0, y, W, 1, BLACK); continue; }
    const dx = Math.floor(Math.sqrt(r * r - dy * dy));
    if (64 - dx > 0) f.fillRect(0, y, 64 - dx, 1, BLACK);
    if (64 + dx < W) f.fillRect(64 + dx, y, W - (64 + dx), 1, BLACK);
  }
  f.circle(64, 32, r, WHITE);
}

const isPersonalityFace = (name) => PERSONALITY_FACES.includes(name);

/** The emotion faces (the gallery); personality faces are shown on the Modes page. */
export const EXPRESSIONS = Object.keys(FACES).filter((name) => !isPersonalityFace(name));

// ---------------- per-face motion, mirroring animations.cpp ----------------

function motionState(expression, t, sim) {
  const s = { eyeOffsetX: 0, eyeOffsetY: 0, eyeHeight: EYE_H, zs: sim.zs };
  switch (expression) {
    case "IDLE": {
      // blink every 3 s for 150 ms; look around 3 s out of every 10 s
      s.eyeHeight = (t % 3000) < 150 ? 3 : EYE_H;
      const cycle = Math.floor(t / 10000), phase = t % 10000;
      const dirs = [[-8, 0], [8, 0], [0, -8], [0, 8]];
      const [dx, dy] = phase > 7000 ? dirs[cycle % 4] : [0, 0];
      sim.ox += Math.sign(dx - sim.ox); sim.oy += Math.sign(dy - sim.oy);
      s.eyeOffsetX = sim.ox; s.eyeOffsetY = sim.oy;
      break;
    }
    case "HAPPY":
      s.eyeOffsetY = Math.floor(t / 120) % 2 ? -3 : 0;
      break;
    case "SAD":
      s.eyeOffsetY = 7; s.eyeHeight = 22;
      break;
    case "ANGRY": {
      s.eyeHeight = 22;
      const phase = t % 3500;                              // shake 1 s, hold 2.5 s
      s.eyeOffsetX = phase < 1000 ? (Math.floor(phase / 50) % 2 ? 2 : -2) : 0;
      break;
    }
    case "SLEEPING":
      if (t - sim.lastZ > 1000) {
        const free = sim.zs.find(z => !z.active);
        if (free) Object.assign(free, { x: 60 + Math.floor(Math.random() * 7) - 3, y: 50, size: 1, active: true });
        sim.lastZ = t;
      }
      while (t - sim.lastStep > 30) {
        sim.lastStep += 30;
        for (const z of sim.zs) {
          if (!z.active) continue;
          z.y -= 1; if (Math.random() < 0.5) z.x += 1;
          if (z.y < 35) z.size = 2;
          if (z.y < 5) z.active = false;
        }
      }
      break;
  }
  return s;
}

// ---------------- canvas widget ----------------

const COLORS = {
  on: [243, 235, 221],        // cream pixels
  off: [14, 13, 12],          // panel black
  offline: [110, 104, 96],    // dimmed when the robot is offline
};

export class OledView {
  /** @param {HTMLCanvasElement} canvas  displayed at any size; drawn pixel-perfect */
  /**
   * variant: "idle" | "thinking" | "react" (personality faces only).
   * cycle: demo loop idle -> thinking -> react, for previews of a personality face.
   */
  constructor(canvas, { expression = "IDLE", animated = true, variant = "idle", cycle = false, mood = "", cycleMoods = null } = {}) {
    this.canvas = canvas;
    this.canvas.width = W;
    this.canvas.height = H;
    this.ctx = canvas.getContext("2d");
    this.image = this.ctx.createImageData(W, H);
    this.frame = new Frame();
    this.expression = expression;
    this.offline = false;
    this.animated = animated;
    this.sim = { ox: 0, oy: 0, lastZ: 0, lastStep: 0, zs: [0, 1, 2].map(() => ({ active: false })) };
    this.variant = variant;
    this.cycle = cycle;
    this.mood = mood;
    this.cycleMoods = cycleMoods;      // previews: a different mood on every loop
    this.reactStart = -Infinity;
    this.introStart = -Infinity;
    this.draw(1234);
  }

  setExpression(name) {
    const upper = String(name || "IDLE").toUpperCase();
    const next = FACES[upper] ? upper : "IDLE";
    // Switching into, out of or between personalities opens with the iris, like the robot.
    const group = (e) => (isPersonalityFace(e) ? e : "NORMAL");
    if (group(next) !== group(this.expression)) this.introStart = performance.now();
    this.expression = next;
  }

  /** A personality's mood, e.g. KELA: "NARAZ" / "MAAN_GAYA". */
  setMood(mood) { this.mood = mood || ""; }

  /** "idle" | "thinking" | "react". A new "react" restarts the reaction. */
  setVariant(variant) {
    if (variant === "react" && this.variant !== "react") this.reactStart = performance.now();
    this.variant = variant;
  }

  setOffline(offline) { this.offline = offline; }

  draw(t) {
    const f = this.frame;
    f.clear();
    const s = motionState(this.expression, t, this.sim);
    s.mood = this.mood;
    if (this.cycle) {
      const phase = Math.floor(t) % 10000;              // 4 s idle, 2.5 s thinking, 3.5 s reaction
      s.variant = phase < 4000 ? "idle" : phase < 6500 ? "thinking" : "react";
      s.reactAge = phase - 6500;
      if (this.cycleMoods?.length) s.mood = this.cycleMoods[Math.floor(t / 10000) % this.cycleMoods.length];
    } else {
      s.reactAge = t - this.reactStart;
      s.variant = this.variant === "react" && (s.reactAge < 0 || s.reactAge >= REACT_MS) ? "idle" : this.variant;
    }
    FACES[this.expression](f, s, makeHelpers(f, s), t);
    if (t - this.introStart >= 0 && t - this.introStart < INTRO_MS) irisWipe(f, t - this.introStart);

    const on = this.offline ? COLORS.offline : COLORS.on;
    const data = this.image.data;
    for (let i = 0; i < W * H; i++) {
      const c = f.px[i] ? on : COLORS.off;
      const o = i * 4;
      data[o] = c[0]; data[o + 1] = c[1]; data[o + 2] = c[2]; data[o + 3] = 255;
    }
    this.ctx.putImageData(this.image, 0, 0);
  }
}

// One shared animation loop for every animated OLED on the page (~30 fps).
const views = new Set();
let last = 0;
function tick(now) {
  if (now - last > 33) {
    last = now;
    for (const v of views) {
      if (v.animated && v.canvas.isConnected && v.canvas.offsetParent !== null) v.draw(now);
    }
  }
  requestAnimationFrame(tick);
}
requestAnimationFrame(tick);

export function mountOled(canvas, options) {
  const view = new OledView(canvas, options);
  views.add(view);
  return view;
}

/** A still image of a face, e.g. next to a chat message. Personality faces show their reaction. */
export function staticFace(canvas, expression, mood = "") {
  const view = new OledView(canvas, { expression, animated: false, mood });
  view.expression = FACES[expression] ? expression : "IDLE";
  if (isPersonalityFace(view.expression)) {
    view.variant = "react";
    view.reactStart = 1234 - 1000;
  }
  view.draw(1234);
  return view;
}
