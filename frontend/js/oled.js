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

  // Classic 5x7 Adafruit font, only the "Z" the sleeping face needs.
  charZ(x, y, size) {
    const cols = [0x61, 0x51, 0x49, 0x45, 0x43];
    cols.forEach((bits, i) => {
      for (let r = 0; r < 8; r++) {
        if ((bits >> r) & 1) this.fillRect(x + i * size, y + r * size, size, size, 1);
      }
    });
  }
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
  return { faceCX, faceCY, mouthY, curve, brow, glossyEye, sparkle, heart, eyes };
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
};

export const EXPRESSIONS = Object.keys(FACES);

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
  constructor(canvas, { expression = "IDLE", animated = true } = {}) {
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
    this.draw(1234);
  }

  setExpression(name) {
    const upper = String(name || "IDLE").toUpperCase();
    this.expression = FACES[upper] ? upper : "IDLE";
  }

  setOffline(offline) { this.offline = offline; }

  draw(t) {
    const f = this.frame;
    f.clear();
    const s = motionState(this.expression, t, this.sim);
    FACES[this.expression](f, s, makeHelpers(f, s), t);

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

/** A still image of a face, e.g. next to a chat message. */
export function staticFace(canvas, expression) {
  const view = new OledView(canvas, { expression, animated: false });
  view.setExpression(expression);
  view.draw(1234);
  return view;
}
