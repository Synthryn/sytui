// Writes the icon artwork table of the paint engine from a Lucide release.
// usage: node scripts/build/generate-icons.mjs <unpacked lucide-static package>
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Engine icon name to the Lucide file that draws it. */
const ICONS = {
  check: "check",
  close: "x",
  plus: "plus",
  minus: "minus",
  "chevron-up": "chevron-up",
  "chevron-down": "chevron-down",
  "chevron-left": "chevron-left",
  "chevron-right": "chevron-right",
  "arrow-up": "arrow-up",
  "arrow-down": "arrow-down",
  "arrow-left": "arrow-left",
  "arrow-right": "arrow-right",
  search: "search",
  menu: "menu",
  info: "info",
  warning: "triangle-alert",
  error: "circle-x",
  star: "star",
  heart: "heart",
  folder: "folder",
  file: "file",
  copy: "copy",
  trash: "trash-2",
  settings: "settings",
  play: "play",
  pause: "pause",
  user: "user",
};
/** Control-point distance of a quarter circle drawn as one cubic, per unit of radius. */
const KAPPA = 0.5522847498;
const UNIT = 256;

const [source] = process.argv.slice(2);
if (source === undefined) throw new Error("usage: generate-icons.mjs <lucide-static package>");
const root = join(import.meta.dirname, "../..");
const crate = join(root, "crates/sytui-engine-paint");
const { version } = JSON.parse(readFileSync(join(source, "package.json"), "utf8"));

const fixed = (values) => values.map((value) => Math.round(value * UNIT)).join(", ");

/** Cubic segments of the SVG elliptical arc from `(x1, y1)` to `(x2, y2)`. */
function arc(x1, y1, rx, ry, rotation, large, sweep, x2, y2) {
  const phi = (rotation * Math.PI) / 180;
  const cos = Math.cos(phi);
  const sin = Math.sin(phi);
  const px = (cos * (x1 - x2) + sin * (y1 - y2)) / 2;
  const py = (-sin * (x1 - x2) + cos * (y1 - y2)) / 2;
  const excess = Math.sqrt(Math.max(1, px ** 2 / rx ** 2 + py ** 2 / ry ** 2));
  const a = Math.abs(rx) * excess;
  const b = Math.abs(ry) * excess;
  const top = a * a * b * b - a * a * py * py - b * b * px * px;
  const factor =
    (large === sweep ? -1 : 1) *
    Math.sqrt(Math.max(0, top) / (a * a * py * py + b * b * px * px));
  const cxp = (factor * a * py) / b;
  const cyp = (-factor * b * px) / a;
  const cx = cos * cxp - sin * cyp + (x1 + x2) / 2;
  const cy = sin * cxp + cos * cyp + (y1 + y2) / 2;
  const angle = (x, y) => Math.atan2((y - cyp) / b, (x - cxp) / a);
  const start = angle(px, py);
  let delta = angle(-px, -py) - start;
  if (sweep && delta < 0) delta += 2 * Math.PI;
  if (!sweep && delta > 0) delta -= 2 * Math.PI;
  const count = Math.max(1, Math.ceil(Math.abs(delta) / (Math.PI / 2) - 1e-6));
  const step = delta / count;
  const handle = (4 / 3) * Math.tan(step / 4);
  const point = (u, v) => [cx + a * u * cos - b * v * sin, cy + a * u * sin + b * v * cos];
  return Array.from({ length: count }, (_, index) => {
    const from = start + index * step;
    const to = from + step;
    const first = point(
      Math.cos(from) - handle * Math.sin(from),
      Math.sin(from) + handle * Math.cos(from),
    );
    const second = point(
      Math.cos(to) + handle * Math.sin(to),
      Math.sin(to) - handle * Math.cos(to),
    );
    const end = index === count - 1 ? [x2, y2] : point(Math.cos(to), Math.sin(to));
    return `C::CubicTo(${fixed([...first, ...second, ...end])})`;
  });
}

/** The engine commands of one SVG path `d` attribute. */
function commands(d) {
  const out = [];
  let at = 0;
  let x = 0;
  let y = 0;
  let startX = 0;
  let startY = 0;
  let verb = "";
  const skip = () => {
    while (/[\s,]/.test(d[at] ?? "")) at += 1;
  };
  const number = () => {
    skip();
    const match = /^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?/.exec(d.slice(at));
    if (match === null) throw new Error(`bad number at ${at} of ${d}`);
    at += match[0].length;
    return Number(match[0]);
  };
  const flag = () => {
    skip();
    return d[at++] === "1";
  };
  for (skip(); at < d.length; skip()) {
    if (/[a-z]/i.test(d[at])) verb = d[at++];
    const kind = verb.toUpperCase();
    const relative = verb !== kind;
    const dx = relative ? x : 0;
    const dy = relative ? y : 0;
    if (kind === "M") {
      x = number() + dx;
      y = number() + dy;
      startX = x;
      startY = y;
      out.push(`C::MoveTo(${fixed([x, y])})`);
      verb = relative ? "l" : "L";
    } else if (kind === "L" || kind === "H" || kind === "V") {
      if (kind !== "V") x = number() + dx;
      if (kind !== "H") y = number() + dy;
      out.push(`C::LineTo(${fixed([x, y])})`);
    } else if (kind === "C") {
      const values = [0, 1, 2, 3, 4, 5].map((index) => number() + (index % 2 ? dy : dx));
      [x, y] = values.slice(4);
      out.push(`C::CubicTo(${fixed(values)})`);
    } else if (kind === "A") {
      const [rx, ry, rotation] = [number(), number(), number()];
      const [large, sweep] = [flag(), flag()];
      const [endX, endY] = [number() + dx, number() + dy];
      out.push(...arc(x, y, rx, ry, rotation, large, sweep, endX, endY));
      [x, y] = [endX, endY];
    } else if (kind === "Z") {
      out.push("C::Close");
      [x, y] = [startX, startY];
    } else {
      throw new Error(`unsupported path command ${verb} in ${d}`);
    }
  }
  return out;
}

/** The elements Lucide draws with, as path data. */
function pathData(tag, value) {
  if (tag === "path") return value("d");
  if (tag === "circle") {
    const [cx, cy, r] = ["cx", "cy", "r"].map((name) => Number(value(name)));
    const k = r * KAPPA;
    return `M${cx + r} ${cy}C${cx + r} ${cy + k} ${cx + k} ${cy + r} ${cx} ${cy + r}C${cx - k} ${cy + r} ${cx - r} ${cy + k} ${cx - r} ${cy}C${cx - r} ${cy - k} ${cx - k} ${cy - r} ${cx} ${cy - r}C${cx + k} ${cy - r} ${cx + r} ${cy - k} ${cx + r} ${cy}Z`;
  }
  if (tag === "rect") {
    const [x, y, w, h, r] = ["x", "y", "width", "height", "rx"].map((name) => Number(value(name)));
    return `M${x + r} ${y}H${x + w - r}A${r} ${r} 0 0 1 ${x + w} ${y + r}V${y + h - r}A${r} ${r} 0 0 1 ${x + w - r} ${y + h}H${x + r}A${r} ${r} 0 0 1 ${x} ${y + h - r}V${y + r}A${r} ${r} 0 0 1 ${x + r} ${y}Z`;
  }
  throw new Error(`unsupported element ${tag}`);
}

const rows = Object.entries(ICONS).map(([name, file]) => {
  const svg = readFileSync(join(source, "icons", `${file}.svg`), "utf8");
  const elements = [...svg.matchAll(/<(path|circle|rect|line|polyline|polygon|ellipse)\s([^>]*)\/>/g)];
  const art = elements.flatMap(([, tag, attributes]) =>
    commands(
      pathData(tag, (key) => new RegExp(`(?:^|\\s)${key}="([^"]*)"`).exec(attributes)?.[1]),
    ),
  );
  return `    ("${name}", &[${art.join(", ")}]),`;
});

writeFileSync(
  join(crate, "src/icons/art.rs"),
  `//! Lucide ${version} artwork (ISC; see \`LICENSE-LUCIDE\`) on a 24x24 grid in 24.8 fixed point.
//! Written by \`scripts/build/generate-icons.mjs\`; do not edit.
use crate::paint::PathCommand as C;

#[rustfmt::skip]
pub(super) const ART: &[(&str, &[C])] = &[
${rows.join("\n")}
];
`,
);
writeFileSync(join(crate, "LICENSE-LUCIDE"), readFileSync(join(source, "LICENSE")));
