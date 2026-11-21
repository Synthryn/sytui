// Qualification fixture: one app, behavior selected by SYTUI_QUAL_SCENARIO.
// State changes are SIGUSR2-driven by the harness so a headless PTY run needs no keyboard.
// The app runs under run (default interrupt handling); the harness ends it
// with Ctrl-C, a signal, or the crash scenario.
import process from "node:process";
import { crc32, deflateSync } from "node:zlib";
import { createElement, useState } from "react";
import { Button, Canvas, Chart, Dialog, Image, Modal, run } from "sytui";
import { noisePng } from "./noise-png.mjs";
import { SCENARIO_ADVANCES } from "./scenario-advances.mjs";

const scenario = process.env.SYTUI_QUAL_SCENARIO ?? "cards";
// The scenarios are about cell text, images and their traffic: every label is `font-mono`
// (cells). Text with no family is sans pixels on the Kitty route, a surface of its own that
// every change of its string uploads again.

function pngChunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
}

/** 8x4 truecolor PNG: left half pure red, right half pure blue. */
function tinyPng() {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(8, 0);
  header.writeUInt32BE(4, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.concat([
    Buffer.from([0]),
    ...Array.from({ length: 8 }, (_, x) => Buffer.from(x < 4 ? [255, 0, 0] : [0, 0, 255])),
  ]);
  const raw = Buffer.concat(Array.from({ length: 4 }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

const h = createElement;
const column = (className, ...children) =>
  h("view", { className: `flex flex-col ${className}` }, ...children);
const row = (className, ...children) =>
  h("view", { className: `flex flex-row ${className}` }, ...children);
const mediaLabel = (text) => h("text", { className: "font-mono text-muted" }, text);

function mediaView() {
  return [
    row(
      "gap-1",
      h(Image, {
        alt: "ALTIMG",
        cellFallback: "FALLIMG",
        bounds: { columns: 16, rows: 4 },
        source: { mimeType: "image/png", data: tinyPng().toString("base64"), width: 8, height: 4 },
      }),
      mediaLabel("<-image"),
    ),
    row(
      "gap-1",
      h(Canvas, {
        width: 16,
        height: 4,
        alt: "ALTCANVAS",
        cellFallback: h("text", null, "FALLCANVAS"),
        shapes: [{ path: "M 4 4 L 124 4 L 124 60 L 4 60 Z", fill: "#00ff00" }],
      }),
      mediaLabel("<-canvas"),
    ),
  ];
}

const sparkPoints = [1, 4, 2, 6, 3, 8, 5, 9].map((value, index) => ({ x: index, value }));

function chartsView() {
  return [
    row(
      "gap-1",
      h(Chart, {
        label: "builds",
        width: 20,
        height: 5,
        mode: "blocks",
        cellFallback: h("text", null, "FALLCHART"),
        series: [
          {
            id: "builds",
            kind: "bar",
            points: [3, 5, 2, 8].map((value, index) => ({
              id: `b${String(index)}`,
              label: `b${String(index)}`,
              x: index,
              value,
            })),
          },
        ],
      }),
      mediaLabel("<-chart"),
    ),
    // sytui has no Sparkline component: a one-row line Chart whose authored cell fallback is a block string.
    row(
      "gap-1",
      h(Chart, {
        label: "latency",
        width: 16,
        height: 1,
        mode: "blocks",
        cellFallback: h("text", null, "▁▃▂▅▃▇▄█"),
        series: [{ id: "latency", kind: "line", points: sparkPoints }],
      }),
      mediaLabel("<-spark"),
    ),
  ];
}

/** One ~500 KiB PNG: above the old 64 KiB byte property cap, below the 1 MiB media cap. */
function largeImageView() {
  const png = noisePng(360, 360);
  return [
    row(
      "gap-1",
      h(Image, {
        alt: "ALTBIG",
        cellFallback: "FALLBIG",
        bounds: { columns: 16, rows: 4 },
        source: { mimeType: "image/png", data: png.toString("base64"), width: 360, height: 360 },
      }),
      mediaLabel("<-big"),
    ),
  ];
}

const CARD_PAINT = [
  "rounded-lg bg-[#203060] bg-gradient-to-r from-[#3050c0] to-[#c03070] shadow-md",
  "rounded-2xl bg-[#602030] bg-gradient-to-r from-[#c05030] to-[#c03070] shadow-xl",
];

function card(key, title, body, variant) {
  return column(
    `w-[30ch] gap-1 p-1 ${CARD_PAINT[variant]}`,
    h("text", { key: "title", className: "font-mono font-bold text-accent" }, title),
    h("text", { key: "body", className: "font-mono text-muted" }, body),
  );
}

/**
 * One-row rounded buttons; the second sits in a faded group, so its label needs pixels.
 * The labels are `font-mono`: sans text is always pixels, and these scenarios are about cell text.
 * `rowClass` styles the row: without a background class the backdrop is the
 * default theme's terminal-default canvas, which a faded group cannot composite against.
 */
const button = (label, className) =>
  h(
    Button,
    {
      className: `h-1 p-0 rounded-lg bg-slate-600 text-white ${className}`,
      onPress: () => undefined,
    },
    h("text", { className: "font-mono" }, label),
  );

function buttonsView(rowClass, fade) {
  // An explicit text color: ink the cells cannot show exactly under opacity is what the surface draws.
  return [row(`gap-8 ${rowClass}`, button("Plain", ""), button("Faded", fade))];
}

function View({ state }) {
  const children = [
    h(
      "text",
      { key: "title", className: "font-mono font-bold text-accent" },
      "SyTUI qualification",
    ),
  ];
  if (scenario === "media") {
    children.push(...mediaView());
  } else if (scenario === "charts") {
    children.push(...chartsView());
  } else if (scenario === "media-large") {
    children.push(...largeImageView());
  } else if (scenario === "buttons") {
    // An opaque backdrop: a faded group composites against what lies behind it.
    children.push(...buttonsView("bg-slate-800", "opacity-80"));
  } else if (scenario === "buttons-default-canvas") {
    children.push(...buttonsView("", "opacity-50"));
  } else if (scenario === "scroll") {
    for (let index = state.offset; index < state.offset + 3; index += 1) {
      children.push(card(index, `Session ${index}`, `row ${index} of 40`, state.variant));
    }
  } else if (scenario === "busy") {
    // A busy settings-style screen: a grid of rounded, shadowed gradient cards.
    for (let line = 0; line < 24; line += 1) {
      children.push(
        row(
          "gap-2",
          ...[0, 1, 2, 3, 4].map((col) =>
            card(col, `Card ${line * 5 + col}`, "rounded gradient shadow", state.variant),
          ),
        ),
      );
    }
  } else if (scenario === "stream") {
    // The counter keeps every token visible: the clipped body hides some appends.
    children.push(card(0, `Transcript ${state.tokens}`, state.text, state.variant));
  } else {
    children.push(
      row(
        "gap-2",
        card(0, "Sessions", "12 active, 3 queued", state.variant),
        card(1, "Models", "claude-opus", state.variant),
        card(2, "Usage", "41% of budget", state.variant),
      ),
    );
  }
  children.push(
    h(
      Modal,
      { isOpen: state.modal, isDismissable: true },
      h(
        Dialog,
        {
          role: "alertdialog",
          "aria-label": "confirm",
          className: "p-2 bg-slate-700 rounded-lg shadow-lg",
        },
        h("text", { className: "font-mono" }, "Overlap the cards?"),
      ),
    ),
  );
  return column("gap-1 p-2", ...children);
}

let setState;
function Screen() {
  const [state, update] = useState({ offset: 0, text: "", tokens: 0, modal: false, variant: 0 });
  setState = update;
  return h(View, { state });
}
const updateState = (updater) => setState(updater);

/**
 * Scenario state changes run on SIGUSR2, one per signal, sent by the harness
 * only after the previous change has been drawn. No timer decides when a frame
 * happens, so a loaded machine cannot merge or reorder them.
 * @type {Record<string, Array<() => void>>}
 */
const ACTIONS = {
  scroll: Array.from(
    { length: SCENARIO_ADVANCES.scroll },
    (_, index) => () => updateState((s) => ({ ...s, offset: index + 1 })),
  ),
  stream: Array.from(
    { length: SCENARIO_ADVANCES.stream },
    (_, index) => () =>
      updateState((s) => ({
        ...s,
        tokens: index + 1,
        text: `${s.text}token${index + 1} `.slice(-90),
      })),
  ),
  busy: [
    () => updateState((s) => ({ ...s, modal: true })),
    () => updateState((s) => ({ ...s, modal: false })),
  ],
  modal: [
    () => updateState((s) => ({ ...s, modal: true })),
    () => updateState((s) => ({ ...s, modal: false })),
  ],
  replace: [() => updateState((s) => ({ ...s, variant: 1 }))],
  crash: [
    () => {
      throw new Error("qualification crash");
    },
  ],
};
const actions = ACTIONS[scenario] ?? [];
if (actions.length !== (SCENARIO_ADVANCES[scenario] ?? 0)) {
  throw new Error(`scenario ${scenario} advance count disagrees with the harness`);
}
const pending = actions.values();
process.on("SIGUSR2", () => {
  pending.next().value?.();
});

await run(h(Screen)).waitUntilExit();
