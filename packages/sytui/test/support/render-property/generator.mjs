// Random UI states as plain JSON (so a failing sequence can be saved and shrunk), and their React form.
import React from "react";
import * as S from "@synthryn/sytui";
const h = React.createElement;
export function rng(seed) {
  let a = seed >>> 0;
  const f = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  f.int = (n) => Math.floor(f() * n);
  f.pick = (xs) => xs[f.int(xs.length)];
  f.chance = (p) => f() < p;
  return f;
}
const COLORS = [
  "red-500",
  "blue-500",
  "green-300",
  "slate-900",
  "white",
  "black",
  "amber-400",
  "primary",
  "muted",
];
const GROUPS = [
  () => ["flex-row", "flex-col", "flex-row flex-wrap", "flex-col-reverse", "block"],
  () => ["gap-0", "gap-1", "gap-2"],
  () => ["p-0", "p-1", "px-2", "py-1", "pl-3", "pt-2"],
  () => ["m-0", "m-1", "mt-1", "ml-2", "-ml-1", "-mt-1", "mx-auto"],
  () => ["w-4", "w-8", "w-12", "w-full", "w-1/2", "w-auto", "w-1", "w-3"],
  () => ["h-1", "h-2", "h-4", "h-full", "h-auto"],
  () => [
    "overflow-hidden",
    "overflow-visible",
    "overflow-y-auto",
    "truncate",
    "whitespace-nowrap",
    "whitespace-pre",
    "break-all",
  ],
  () => [
    "border",
    "border-2",
    "border-l",
    "border-b",
    "border-0",
    "border border-dashed",
    "border-t-4",
  ],
  () => ["rounded", "rounded-lg", "rounded-full", "rounded-none"],
  () => COLORS.map((c) => `bg-${c}`),
  () => COLORS.map((c) => `bg-${c}/50`),
  () => COLORS.map((c) => `text-${c}`),
  () => COLORS.map((c) => `border-${c}`),
  () => [
    "font-bold",
    "italic",
    "underline",
    "line-through",
    "font-normal",
    "underline decoration-red-500 decoration-wavy",
    "uppercase",
    "opacity-50",
  ],
  () => [
    "absolute top-0 left-0",
    "absolute top-1 left-2",
    "absolute bottom-0 right-0",
    "absolute inset-0",
    "relative",
    "absolute -top-1 -left-1",
  ],
  () => ["z-0", "z-10", "-z-10"],
  () => ["items-center", "items-end", "justify-between", "justify-end", "justify-center"],
  () => ["text-center", "text-right", "text-left"],
  () => ["grow", "shrink-0", "grow-0"],
  () => ["hidden", "invisible", "visible"],
  () => ["ring-1 ring-red-500", "shadow-lg", "shadow-none", "ring-0"],
  () => ["bg-gradient-to-r from-red-500 to-blue-500"],
  () => ["text-xs", "text-lg", "text-2xl", "text-base"],
  () => ["max-w-6", "min-w-6", "max-h-2", "min-h-3"],
  () => ["grid grid-cols-2", "grid grid-cols-3"],
];
export const TEXTS = [
  "a",
  "ok",
  "hello",
  "hello world foo",
  "The quick brown fox jumps over the lazy dog",
  "世界",
  "你好世界你好世界你好世界",
  "a世b界c",
  "👍",
  "👩‍👩‍👧‍👦 fam",
  "e\u0301e\u0301",
  "❤️x",
  "🇯🇵🇫🇷",
  "שלום abc",
  "tab\tx",
  "ｗｉｄｅ",
  "  lead",
  "trail  ",
  "",
  " ",
  "123456789012345678901234567890",
  "x\ny",
  "한국어",
  "→←↑↓",
  "─│┌",
  "\u200bzw",
  "👍🏽",
  "ﬁ",
  "1️⃣2",
  "ก็",
  "नि",
  "™️",
  "a\u00adb",
  "①②",
];
const SAFE = TEXTS.filter((t) => !/[\t\u200b\u00ad\r]/.test(t));
let pool = TEXTS;
export const useSafe = () => {
  pool = SAFE;
};
let serial = 0;
export const resetSerial = (n = 0) => {
  serial = n;
};
const COMPONENTS = [
  "Button",
  "Checkbox",
  "Switch",
  "ProgressBar",
  "Separator",
  "Markdown",
  "CodeBlock",
  "DiffView",
  "ListBox",
  "TextField",
  "Modal",
  "Link",
  "Meter",
];
const text = (r) => {
  let t = r.pick(pool);
  while (r.chance(0.25)) t += r.pick([" ", ""]) + r.pick(pool);
  return t;
};
const classes = (r, n) => {
  const out = [];
  for (let i = 0; i < n; i++) out.push(r.pick(r.pick(GROUPS)()));
  return out;
};
export function node(r, depth, opt) {
  const k = `n${serial++}`;
  if (opt.components && r.chance(0.18))
    return { k, t: r.pick(COMPONENTS), c: classes(r, r.int(2)), x: text(r), v: r.int(101) };
  if (depth <= 0 || r.chance(0.4)) return { k, t: "span", c: classes(r, r.int(4)), x: text(r) };
  return {
    k,
    t: "div",
    c: [r.pick(["flex", "flex", "block"]), ...classes(r, r.int(6))],
    ch: Array.from({ length: r.int(5) }, () => node(r, depth - 1, opt)),
  };
}
export const root = (r, opt) => ({
  k: "root",
  t: "div",
  c: [
    "flex",
    r.pick(["flex-col", "flex-col", "flex-row"]),
    ...(r.chance(0.6) ? ["w-full"] : []),
    ...(r.chance(0.5) ? ["h-full"] : []),
    ...(r.chance(0.5) ? [`bg-${r.pick(COLORS)}`] : []),
  ],
  ch: Array.from({ length: 1 + r.int(4) }, () => node(r, 3, opt)),
});
export const all = (n, out = []) => {
  out.push(n);
  for (const c of n.ch ?? []) all(c, out);
  return out;
};
export function mutate(r, tree, opt) {
  const t = structuredClone(tree);
  const times = 1 + (r.chance(0.3) ? r.int(4) : 0);
  for (let i = 0; i < times; i++) {
    const nodes = all(t);
    const n = r.pick(nodes);
    const parents = nodes.filter((x) => x.ch);
    switch (r.int(8)) {
      case 0:
      case 1: {
        const l = nodes.filter((x) => x.x !== undefined);
        if (l.length) {
          const m = r.pick(l);
          m.x = r.chance(0.3)
            ? m.x + r.pick(pool)
            : r.chance(0.3)
              ? [...m.x].slice(0, -1).join("")
              : text(r);
          if (m.v !== undefined) m.v = r.int(101);
        }
        break;
      }
      case 2: {
        const p = r.pick(parents);
        p.ch.splice(r.int(p.ch.length + 1), 0, node(r, 2, opt));
        break;
      }
      case 3: {
        const p = r.pick(parents);
        if (p.ch.length) p.ch.splice(r.int(p.ch.length), 1);
        break;
      }
      case 4:
      case 5:
        if (n.c.length && r.chance(0.5)) n.c.splice(r.int(n.c.length), 1);
        else n.c.push(...classes(r, 1));
        break;
      case 6: {
        const p = r.pick(parents);
        if (p.ch.length > 1) {
          const [m] = p.ch.splice(r.int(p.ch.length), 1);
          p.ch.splice(r.int(p.ch.length + 1), 0, m);
        }
        break;
      }
      case 7:
        if (n.c.length) n.c[r.int(n.c.length)] = classes(r, 1)[0];
        break;
    }
  }
  return t;
}
export function sequence(seed, opt) {
  const r = rng(seed);
  serial = 0;
  const size = [6 + r.int(40), 3 + r.int(14)];
  let tree = root(r, opt);
  const steps = [{ op: "tree", tree }];
  const count = 2 + r.int(opt.steps ?? 8);
  const overlay = {
    k: "ov",
    t: "div",
    c: [
      "absolute",
      r.pick([
        "inset-0",
        "top-1 left-1 w-8 h-3",
        "bottom-0 right-0 w-12",
        "-top-1 -left-2 w-6 h-4",
      ]),
      `bg-${r.pick(COLORS)}`,
      "border",
    ],
    ch: [{ k: "ovt", t: "span", c: [], x: text(r) }],
  };
  for (let i = 0; i < count; i++) {
    const u = r();
    if (u < 0.12) steps.push({ op: "resize", size: [4 + r.int(44), 2 + r.int(16)] });
    else if (opt.input && u < 0.24)
      steps.push({ op: "wheel", at: [r.int(40), r.int(14)], dy: r.pick([1, -1, 2, 3, -2]) });
    else if (opt.input && u < 0.3)
      steps.push({ op: "key", key: r.pick(["\t", "\x1b[Z", "\x1b[B", " ", "\r", "z"]) });
    else if (opt.input && u < 0.36) steps.push({ op: "click", at: [r.int(40), r.int(14)] });
    else if (u < 0.44) {
      const open = structuredClone(tree);
      open.ch.push(overlay);
      steps.push({ op: "tree", tree: open });
      steps.push({ op: "tree", tree });
    } else {
      tree = mutate(r, tree, opt);
      steps.push({ op: "tree", tree });
    }
  }
  return { seed, size, steps };
}
const only = (xs) => xs.join(" ");
export function toReact(n) {
  const key = n.k,
    className = only(n.c);
  switch (n.t) {
    case "div":
      return h("div", { key, className }, n.ch.map(toReact));
    case "span":
      return h("span", { key, className }, n.x);
    case "Button":
      return h(S.Button, { key, className }, n.x || "B");
    case "Checkbox":
      return h(S.Checkbox, { key, isSelected: n.v % 2 === 0, onChange() {} }, n.x || "c");
    case "Switch":
      return h(S.Switch, { key, isSelected: n.v % 2 === 0, onChange() {} }, n.x || "s");
    case "ProgressBar":
      return h(S.ProgressBar, { key, "aria-label": "p", value: n.v, className });
    case "Meter":
      return h(S.Meter, { key, "aria-label": "m", value: n.v, className });
    case "Separator":
      return h(S.Separator, { key, className });
    case "Link":
      return h(S.Link, { key, className, href: "https://example.com/" + n.v }, n.x || "l");
    case "Markdown":
      return h(S.Markdown, {
        key,
        className,
        source: `# ${n.x}\n\n- *${n.x}* [l](https://e.com/${n.v})\n\n\`${n.v}\``,
      });
    case "CodeBlock":
      return h(S.CodeBlock, {
        key,
        className,
        language: "ts",
        code: `const a = ${n.v};\n// ${n.x}`,
      });
    case "DiffView":
      return h(S.DiffView, { key, className, oldText: `a\nb ${n.v}\n`, newText: `a\nc ${n.x}\n` });
    case "ListBox":
      return h(
        S.ListBox,
        { key, "aria-label": "lb", className },
        ["one", "two", n.x || "z"].map((x, i) =>
          h(S.ListBoxItem, { key: i, id: String(i), textValue: x }, x),
        ),
      );
    case "TextField":
      return h(
        S.TextField,
        { key, "aria-label": "t", value: n.x, onChange() {} },
        h(S.Input, null),
      );
    case "Modal":
      return h(
        S.ModalOverlay,
        { key, isOpen: n.v % 2 === 0, onOpenChange() {} },
        h(S.Modal, null, h(S.Dialog, { "aria-label": "d" }, n.x)),
      );
    default:
      throw new Error(`no React form for ${n.t}`);
  }
}
