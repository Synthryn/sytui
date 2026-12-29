// Terminal model: @xterm/headless for cells, a small Kitty graphics state machine for images, and a comparer.
import zlib from "node:zlib";
import xterm from "@xterm/headless";
import { eastAsianWidth } from "get-east-asian-width";

// Kitty graphics commands, and the escapes that drop every placement.
const ESC = String.fromCharCode(27);
const APC_OR_SCREEN = `${ESC}_G([^;${ESC}]*)(?:;([^${ESC}]*))?${ESC}\\\\|${ESC}\\[2J|${ESC}\\[\\?1049[hl]`;

const { Terminal } = xterm;
// xterm.js' own grapheme add-on (0.4.0) gives U+1F44D width 1, so the agreeing terminal is modelled here.
const pack = (state, width, join) =>
  ((state & 0xffffff) << 3) | ((width & 3) << 1) | (join ? 1 : 0);
const cpw = new Map();
const kind = (cp) => {
  let k = cpw.get(cp);
  if (k) return k;
  const c = String.fromCodePoint(cp);
  const ri = cp >= 0x1f1e6 && cp <= 0x1f1ff;
  const pic = /\p{Extended_Pictographic}/u.test(c);
  const zero =
    /\p{Mn}|\p{Me}/u.test(c) ||
    cp === 0x200d ||
    (cp >= 0xfe00 && cp <= 0xfe0f) ||
    (cp >= 0x200b && cp <= 0x200f) ||
    cp === 0xfeff;
  k = {
    ri,
    pic,
    zero,
    mc: /\p{Mc}/u.test(c),
    tone: cp >= 0x1f3fb && cp <= 0x1f3ff,
    w: zero ? 0 : ri ? 1 : eastAsianWidth(cp),
  };
  cpw.set(cp, k);
  return k;
};
const AGREE = {
  version: "agree",
  wcwidth: (cp) => kind(cp).w,
  charProperties(cp, prev) {
    const k = kind(cp),
      st = prev >> 3,
      pw = (prev >> 1) & 3; // state 1 text, 2 pictographic, 3 after ZWJ, 4 one regional indicator
    if (cp === 0x200d && prev) return pack(3, pw, true);
    if (cp === 0xfe0f && prev) return pack(st, 2, true);
    if (k.zero) return prev ? pack(st, pw, true) : pack(1, 0, false);
    if (k.mc && prev) return pack(1, Math.min(2, pw + 1), true);
    if (k.tone && st === 2) return pack(2, 2, true);
    if (st === 3 && k.pic) return pack(2, 2, true);
    if (k.ri) return st === 4 ? pack(1, 2, true) : pack(4, 1, false);
    return pack(k.pic ? 2 : 1, k.w, false);
  },
};
export class Model {
  constructor(cols, rows, { cw = 8, ch = 16 } = {}) {
    this.cw = cw;
    this.ch = ch;
    this.requested = [cols, rows];
    this.term = new Terminal({ cols, rows, allowProposedApi: true, scrollback: 0 });
    this.term.unicode.register(AGREE);
    this.term.unicode.activeVersion = "agree";
    this.term.write("\x1b[?1049h\x1b[?25l"); // no reflow on resize, as in the app
    this.images = new Map();
    this.placements = new Map();
    this.pending = null;
    this.tail = "";
    this.errors = [];
    this.seq = 0;
    this.bytes = 0;
    this.clears = 0;
  }
  resize(cols, rows) {
    this.term.resize(cols, rows);
  }
  w(s) {
    return s.length
      ? new Promise((resolve) => this.term.write(Buffer.from(s, "latin1"), resolve))
      : undefined;
  }
  async feed(buf) {
    this.bytes += buf.length;
    const t = this.tail + buf.toString("latin1");
    this.tail = "";
    const re = new RegExp(APC_OR_SCREEN, "g");
    let at = 0,
      m;
    while ((m = re.exec(t))) {
      if (m.index > at) await this.w(t.slice(at, m.index));
      at = m.index + m[0].length;
      if (m[1] === undefined) {
        await this.w(m[0]);
        this.placements.clear();
        this.clears++;
      } else this.graphics(m[1], m[2] ?? "");
    }
    const rest = t.slice(at);
    const open = rest.lastIndexOf("\x1b_G");
    if (open >= 0) {
      await this.w(rest.slice(0, open));
      this.tail = rest.slice(open);
    } else await this.w(rest);
  }
  decode(c, p) {
    let d = Buffer.from(p, "base64");
    if (c.o === "z") d = zlib.inflateSync(d);
    const w = +c.s,
      h = +c.v;
    if ((c.f ?? "32") === "24") {
      const o = Buffer.alloc(w * h * 4, 255);
      for (let i = 0, j = 0; i + 2 < d.length; i += 3, j += 4) {
        o[j] = d[i];
        o[j + 1] = d[i + 1];
        o[j + 2] = d[i + 2];
      }
      d = o;
    }
    if (d.length !== w * h * 4) this.errors.push(`size mismatch i=${c.i} ${d.length} vs ${w}x${h}`);
    return { w, h, data: d };
  }
  graphics(ct, payload) {
    let c = Object.fromEntries(
      ct
        .split(",")
        .filter((p) => p.includes("="))
        .map((p) => [p.slice(0, p.indexOf("=")), p.slice(p.indexOf("=") + 1)]),
    );
    if (this.pending && continues(this.pending.c, c)) {
      this.pending.payload += payload;
      if (c.m === "1") return;
      c = this.pending.c;
      payload = this.pending.payload;
      this.pending = null;
    } else {
      // Kitty allows no other graphics command until the last chunk of a transfer.
      if (this.pending) {
        this.errors.push(`command inside a chunked transfer: ${ct}`);
        this.pending = null;
      }
      if (c.m === "1") {
        this.pending = { c, payload };
        return;
      }
    }
    const a = c.a ?? "t";
    if (a === "q") return;
    if (a === "t" || a === "T") {
      if ((c.t ?? "d") !== "d") return;
      this.images.set(c.i, this.decode(c, payload));
      for (const k of this.placements.keys())
        if (k.startsWith(c.i + ":")) this.placements.delete(k);
      if (a === "T") this.place(c);
      return;
    }
    if (a === "p") return this.place(c);
    if (a === "f") {
      const g = this.images.get(c.i);
      if (!g) {
        this.errors.push(`frame edit of unknown image ${c.i}`);
        return;
      }
      const p = this.decode(c, payload),
        ox = +(c.x ?? 0),
        oy = +(c.y ?? 0);
      for (let y = 0; y < p.h; y++)
        for (let x = 0; x < p.w; x++) {
          const tx = ox + x,
            ty = oy + y;
          if (tx >= g.w || ty >= g.h) {
            this.errors.push(`edit outside image ${c.i}`);
            y = p.h;
            break;
          }
          const s = (y * p.w + x) * 4,
            d = (ty * g.w + tx) * 4;
          if (c.X === "1" || p.data[s + 3] === 255) p.data.copy(g.data, d, s, s + 4);
          else over(g.data, d, p.data, s);
        }
      return;
    }
    if (a === "d") {
      const d = c.d ?? "a";
      if (d === "a" || d === "A") {
        this.placements.clear();
        if (d === "A") this.images.clear();
      } else if (d === "i" || d === "I") {
        for (const k of this.placements.keys()) {
          const [i, p] = k.split(":");
          if (i === c.i && (c.p === undefined || p === c.p)) this.placements.delete(k);
        }
        if (d === "I" && ![...this.placements.keys()].some((k) => k.startsWith(c.i + ":")))
          this.images.delete(c.i);
      } else this.errors.push(`delete mode ${d}`);
      return;
    }
    this.errors.push(`unknown action ${a}`);
  }
  place(c) {
    const b = this.term.buffer.active,
      g = this.images.get(c.i);
    if (!g) {
      if (!(c.p === "3" && c.c === "1")) this.errors.push(`place of unknown image ${c.i}`);
      return;
    } // p=3 on a deleted 1x1 image is the capability probe
    if (c.U === "1") {
      this.virtual ??= new Map();
      this.virtual.set(c.i, c);
      return;
    }
    this.placements.set(`${c.i}:${c.p ?? 0}`, {
      i: c.i,
      col: b.cursorX,
      row: b.cursorY,
      x: +(c.x ?? 0),
      y: +(c.y ?? 0),
      w: +(c.w ?? 0) || g.w - +(c.x ?? 0),
      h: +(c.h ?? 0) || g.h - +(c.y ?? 0),
      X: +(c.X ?? 0),
      Y: +(c.Y ?? 0),
      c: +(c.c ?? 0),
      r: +(c.r ?? 0),
      z: +(c.z ?? 0),
    });
  }
  /** Cells as [chars, fg, bg, flags, width, link]; a blank cell keeps only what is visible on it. */
  cells() {
    const b = this.term.buffer.active,
      out = [];
    for (let y = 0; y < this.term.rows; y++) {
      const l = b.getLine(b.baseY + y);
      for (let x = 0; x < this.term.cols; x++) {
        const c = l.getCell(x);
        const w = c.getWidth();
        if (w === 0) {
          out.push("0");
          continue;
        }
        const col = (f) => {
          const v = f ? c.getFgColor() : c.getBgColor();
          return (f ? c.isFgRGB() : c.isBgRGB())
            ? "#" + v.toString(16).padStart(6, "0")
            : (f ? c.isFgPalette() : c.isBgPalette())
              ? "p" + v
              : "d";
        };
        const ch = c.getChars() || " ",
          inv = !!c.isInverse();
        let fl =
          (c.isBold() ? 1 : 0) |
          (c.isItalic() ? 2 : 0) |
          (c.isDim() ? 4 : 0) |
          (c.isUnderline() ? 8 : 0) |
          (inv ? 16 : 0) |
          (c.isInvisible() ? 32 : 0) |
          (c.isStrikethrough() ? 64 : 0) |
          (c.isOverline() ? 128 : 0);
        let fg = col(true);
        const ext = c.extended;
        const us = fl & 8 && ext ? `u${ext.underlineStyle}:${ext.underlineColor}` : "";
        const link = ext?.urlId
          ? (Reflect.get(Reflect.get(this.term, "_core"), "_oscLinkService").getLinkData(ext.urlId)
              ?.uri ?? "?")
          : "";
        if (ch === " " && !(fl & (8 | 16 | 64 | 128))) {
          fl = 0;
          fg = "-";
        }
        out.push(`${ch}|${fg}|${col(false)}|${fl}|${w}|${us}|${link}`);
      }
    }
    return out;
  }
  cursor() {
    const b = this.term.buffer.active;
    const hidden = !!Reflect.get(this.term, "_core").coreService.isCursorHidden;
    return hidden ? "hidden" : `${b.cursorX},${b.cursorY}`;
  }
  /** Two RGBA layers: images below the text (z<0) and above it. */
  layers() {
    const W = this.term.cols * this.cw,
      H = this.term.rows * this.ch;
    const lay = [Buffer.alloc(W * H * 4), Buffer.alloc(W * H * 4)];
    const ps = [...this.placements.values()].toSorted((a, b) => a.z - b.z || +a.i - +b.i);
    for (const p of ps) {
      const g = this.images.get(p.i);
      if (!g) {
        this.errors.push(`placement without image ${p.i}`);
        continue;
      }
      const L = lay[p.z < 0 ? 0 : 1];
      const sw = Math.min(p.w, g.w - p.x),
        sh = Math.min(p.h, g.h - p.y);
      const dw = p.c ? p.c * this.cw : sw,
        dh = p.r ? p.r * this.ch : sh;
      for (let y = 0; y < dh; y++) {
        const ty = p.row * this.ch + p.Y + y;
        if (ty < 0 || ty >= H) continue;
        const sy = p.y + Math.min(sh - 1, Math.floor(((y + 0.5) * sh) / dh));
        for (let x = 0; x < dw; x++) {
          const tx = p.col * this.cw + p.X + x;
          if (tx < 0 || tx >= W) continue;
          const sx = p.x + Math.min(sw - 1, Math.floor(((x + 0.5) * sw) / dw));
          over(L, (ty * W + tx) * 4, g.data, (sy * g.w + sx) * 4);
        }
      }
    }
    return { W, H, lay };
  }
  text() {
    const b = this.term.buffer.active;
    return Array.from({ length: this.term.rows }, (_, y) =>
      b.getLine(b.baseY + y).translateToString(true),
    );
  }
}
// A later chunk has `m` and may have `q`. One of a frame edit also has `a=f`; Kitty takes the
// image and frame it names again, which its releases before 0.49 need.
function continues(start, chunk) {
  const repeated = start.a === "f" ? ["a", "i", "r"] : [];
  return (
    chunk.m !== undefined &&
    Object.entries(chunk).every(
      ([key, value]) =>
        key === "m" || key === "q" || (repeated.includes(key) && value === start[key]),
    )
  );
}
function over(D, d, S, s) {
  const a = S[s + 3] / 255;
  if (a === 0) return;
  if (a === 1) {
    D[d] = S[s];
    D[d + 1] = S[s + 1];
    D[d + 2] = S[s + 2];
    D[d + 3] = 255;
    return;
  }
  const b = D[d + 3] / 255,
    o = a + b * (1 - a);
  for (let k = 0; k < 3; k++) D[d + k] = Math.round((S[s + k] * a + D[d + k] * b * (1 - a)) / o);
  D[d + 3] = Math.round(o * 255);
}
export function compare(A, B, { cursor = true, pixelTolerance = 2 } = {}) {
  const out = [];
  const a = A.cells(),
    b = B.cells();
  if (a.length !== b.length) return [{ kind: "size" }];
  const cols = A.term.cols;
  for (let i = 0; i < a.length; i++)
    if (a[i] !== b[i])
      out.push({
        kind: "cell",
        sub: sub(a[i], b[i]),
        x: i % cols,
        y: Math.floor(i / cols),
        inc: a[i],
        full: b[i],
      });
  if (cursor && A.cursor() !== B.cursor())
    out.push({ kind: "cursor", inc: A.cursor(), full: B.cursor() });
  if (A.placements.size || B.placements.size) {
    const p = A.layers(),
      q = B.layers();
    for (const z of [0, 1]) {
      let n = 0,
        max = 0,
        first = null,
        x0 = 1e9,
        y0 = 1e9,
        x1 = -1,
        y1 = -1;
      const u = p.lay[z],
        v = q.lay[z];
      if (u.equals(v)) continue;
      for (let i = 0; i < u.length; i += 4) {
        let d = Math.abs(u[i + 3] - v[i + 3]);
        if (u[i + 3] || v[i + 3])
          for (let k = 0; k < 3; k++) d = Math.max(d, Math.abs(u[i + k] - v[i + k]));
        if (d > pixelTolerance) {
          n++;
          if (d > max) max = d;
          const x = (i / 4) % p.W,
            y = Math.floor(i / 4 / p.W);
          first ??= [x, y];
          x0 = Math.min(x0, x);
          x1 = Math.max(x1, x);
          y0 = Math.min(y0, y);
          y1 = Math.max(y1, y);
        }
      }
      if (n)
        out.push({
          kind: "image",
          layer: z ? "above" : "below",
          pixels: n,
          max,
          first,
          box: [x0, y0, x1, y1],
        });
    }
  }
  for (const [n, M] of [
    ["inc", A],
    ["full", B],
  ])
    if (M.errors.length) out.push({ kind: "protocol", side: n, errors: M.errors.slice(0, 4) });
  return out;
}
const parts = (c) => (c === "0" ? null : c.split("|"));
const glyph = (fields) => fields.slice(0, -6).join("|");
/** What differs: blank background, glyph, or style of the same glyph. */
function sub(a, b) {
  const p = parts(a),
    q = parts(b);
  if (!p || !q) return "width";
  if (glyph(p) !== glyph(q)) return "glyph";
  return glyph(p) === " " ? "blank-bg" : "style";
}
