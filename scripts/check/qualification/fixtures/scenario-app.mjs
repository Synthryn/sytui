// Qualification fixture: one app, behavior selected by SYTUI_QUAL_SCENARIO.
// State changes are SIGUSR2-driven by the harness so a headless PTY run needs no keyboard.
// The app runs under run (default interrupt handling); the harness ends it
// with Ctrl-C, a signal, or the crash scenario.
import process from "node:process";
import { crc32, deflateSync } from "node:zlib";
import { run } from "sytui";
import {
  Button,
  Canvas,
  Chart,
  ConfirmDialog,
  Icon,
  Image,
  Panel,
  Sparkline,
  Stack,
  Text,
} from "sytui/ui";
import { createNativeScreen } from "./native-screen.mjs";
import { noisePng } from "./noise-png.mjs";
import { SCENARIO_ADVANCES } from "./scenario-advances.mjs";

const scenario = process.env.SYTUI_QUAL_SCENARIO ?? "cards";
const CARD_ID_BASE = 100n;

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

function mediaLabel(text) {
  return Text({ text, className: "fg-muted" });
}

function mediaView() {
  return [
    Stack({
      direction: "row",
      gap: 1,
      className: "row gap-1",
      children: [
        Image({
          alt: "ALTIMG",
          cellFallback: "FALLIMG",
          bounds: { columns: 16, rows: 4 },
          columns: 16,
          source: {
            mimeType: "image/png",
            data: tinyPng().toString("base64"),
            width: 8,
            height: 4,
          },
        }),
        mediaLabel("<-image"),
      ],
    }),
    Stack({
      direction: "row",
      gap: 1,
      className: "row gap-1",
      children: [
        Canvas({
          width: 16,
          height: 4,
          alt: "ALTCANVAS",
          cellFallback: Text({ text: "FALLCANVAS" }),
          shapes: [{ path: "M 4 4 L 124 4 L 124 60 L 4 60 Z", fill: "#00ff00" }],
        }),
        mediaLabel("<-canvas"),
      ],
    }),
    Stack({
      direction: "row",
      gap: 1,
      className: "row gap-1",
      children: [
        Icon({ name: "check", size: 2, label: "OK", className: "fg-accent" }),
        mediaLabel("<-icon"),
      ],
    }),
  ];
}

function chartsView() {
  return [
    Stack({
      direction: "row",
      gap: 1,
      className: "row gap-1",
      children: [
        Chart({
          label: "builds",
          columns: 20,
          height: 5,
          profile: "paint",
          cellFallback: Text({ text: "FALLCHART" }),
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
      ],
    }),
    Stack({
      direction: "row",
      gap: 1,
      className: "row gap-1",
      children: [
        Sparkline({
          label: "latency",
          columns: 16,
          width: 16,
          profile: "paint",
          values: [1, 4, 2, 6, 3, 8, 5, 9],
        }),
        mediaLabel("<-spark"),
      ],
    }),
  ];
}

/** One ~500 KiB PNG: above the old 64 KiB byte property cap, below the 1 MiB media cap. */
function largeImageView() {
  const png = noisePng(360, 360);
  return [
    Stack({
      direction: "row",
      gap: 1,
      className: "row gap-1",
      children: [
        Image({
          alt: "ALTBIG",
          cellFallback: "FALLBIG",
          bounds: { columns: 16, rows: 4 },
          columns: 16,
          source: { mimeType: "image/png", data: png.toString("base64"), width: 360, height: 360 },
        }),
        mediaLabel("<-big"),
      ],
    }),
  ];
}

function card(index, title, body, variant) {
  return Panel({
    id: CARD_ID_BASE + BigInt(index),
    label: title,
    className: "col gap-1 p-1",
    style: {
      layout: { width: { kind: "cells", value: 30 } },
      paint: {
        radius: variant === 0 ? 1 : 2,
        background: variant === 0 ? "#203060" : "#602030",
        gradient: {
          stops: [
            { position: 0, color: variant === 0 ? "#3050c0" : "#c05030" },
            { position: 10000, color: "#c03070" },
          ],
        },
        shadow: {
          offset: { x: 1, y: 1 },
          blurRadius: variant === 0 ? 2 : 4,
          spread: 0,
          color: "#000000",
        },
      },
    },
    children: [
      Text({ text: title, className: "bold fg-heading" }),
      Text({ text: body, className: "fg-muted" }),
    ],
  });
}

/**
 * One-row rounded buttons; the second sits in a faded group, so its label needs pixels.
 * `rowClass` styles the row: without a background class the backdrop is the
 * default theme's terminal-default canvas, which a faded group cannot composite against.
 */
function buttonsView(rowClass, fade) {
  const oneRow = { layout: { height: { kind: "cells", value: 1 }, padding: 0 } };
  const button = (label, className) =>
    Button({
      label,
      commandId: "noop",
      variant: "secondary",
      style: oneRow,
      className,
      children: Text({ text: label }),
    });
  return [
    Stack({
      direction: "row",
      gap: 2,
      className: rowClass,
      children: [button("Plain", undefined), button("Faded", fade)],
    }),
  ];
}

function view(state) {
  const radius = state.variant;
  const children = [Text({ text: "SyTUI qualification", className: "bold fg-accent" })];
  if (scenario === "media") {
    children.push(...mediaView());
  } else if (scenario === "charts") {
    children.push(...chartsView());
  } else if (scenario === "media-large") {
    children.push(...largeImageView());
  } else if (scenario === "buttons") {
    // An opaque backdrop: a faded group composites against what lies behind it.
    children.push(...buttonsView("row gap-2 bg-slate-800", "opacity-80"));
  } else if (scenario === "buttons-default-canvas") {
    children.push(...buttonsView("row gap-2", "opacity-50"));
  } else if (scenario === "scroll") {
    for (let row = 0; row < 3; row += 1) {
      const index = state.offset + row;
      children.push(card(row, `Session ${index}`, `row ${index} of 40`, radius));
    }
  } else if (scenario === "busy") {
    // A busy settings-style screen: a grid of rounded, shadowed gradient cards.
    for (let line = 0; line < 24; line += 1) {
      children.push(
        Stack({
          direction: "row",
          gap: 2,
          className: "row gap-2",
          children: [0, 1, 2, 3, 4].map((column) =>
            card(line * 5 + column, `Card ${line * 5 + column}`, "rounded gradient shadow", radius),
          ),
        }),
      );
    }
  } else if (scenario === "stream") {
    // The counter keeps every token visible: the clipped body hides some appends.
    children.push(card(0, `Transcript ${state.tokens}`, state.text, radius));
  } else {
    children.push(
      Stack({
        direction: "row",
        gap: 2,
        className: "row gap-2",
        children: [
          card(0, "Sessions", "12 active, 3 queued", radius),
          card(1, "Models", "claude-opus", radius),
          card(2, "Usage", "41% of budget", radius),
        ],
      }),
    );
  }
  children.push(
    ConfirmDialog({
      open: state.modal,
      label: "confirm",
      message: "Overlap the cards?",
    }),
  );
  return Stack({
    direction: "column",
    gap: 1,
    className: "col gap-1 p-2 bg-canvas",
    children,
  });
}

const source = createNativeScreen({
  initialState: { offset: 0, text: "", tokens: 0, modal: false, variant: 0 },
  view,
});
/**
 * Scenario state changes run on SIGUSR2, one per signal, sent by the harness
 * only after the previous change has been drawn. No timer decides when a frame
 * happens, so a loaded machine cannot merge or reorder them.
 * @type {Record<string, Array<() => void>>}
 */
const ACTIONS = {
  scroll: Array.from(
    { length: SCENARIO_ADVANCES.scroll },
    (_, index) => () => source.updateState((s) => ({ ...s, offset: index + 1 })),
  ),
  stream: Array.from(
    { length: SCENARIO_ADVANCES.stream },
    (_, index) => () =>
      source.updateState((s) => ({
        ...s,
        tokens: index + 1,
        text: `${s.text}token${index + 1} `.slice(-90),
      })),
  ),
  busy: [
    () => source.updateState((s) => ({ ...s, modal: true })),
    () => source.updateState((s) => ({ ...s, modal: false })),
  ],
  modal: [
    () => source.updateState((s) => ({ ...s, modal: true })),
    () => source.updateState((s) => ({ ...s, modal: false })),
  ],
  replace: [() => source.updateState((s) => ({ ...s, variant: 1 }))],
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

await run(source.element, { actions: { noop() {} } }).waitUntilExit();
