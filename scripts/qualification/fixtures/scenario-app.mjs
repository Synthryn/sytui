// Qualification fixture: one app, behavior selected by SYTUI_QUAL_SCENARIO.
// State changes are timer-driven so a headless PTY run needs no keyboard.
// The app runs under runApp (default interrupt handling); the harness ends it
// with Ctrl-C, a signal, or the crash scenario.
import process from "node:process";
import { createAppSource, runApp } from "sytui";
import { ConfirmDialog, Panel, Stack, Text } from "sytui/ui";

const scenario = process.env.SYTUI_QUAL_SCENARIO ?? "cards";
const CARD_ID_BASE = 100n;
// First graphics frame lands ~300ms after startup proof; change state after it.
const SETTLE_MS = 1500;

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

function view(state) {
  const radius = state.variant;
  const children = [Text({ text: "SyTUI qualification", className: "bold fg-accent" })];
  if (scenario === "scroll") {
    for (let row = 0; row < 3; row += 1) {
      const index = state.offset + row;
      children.push(card(row, `Session ${index}`, `row ${index} of 40`, radius));
    }
  } else if (scenario === "stream") {
    children.push(card(0, "Transcript", state.text, radius));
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
  return Stack({ direction: "column", gap: 1, className: "col gap-1 p-2 bg-canvas", children });
}

const source = createAppSource({
  initialState: { offset: 0, text: "", modal: false, variant: 0 },
  render: view,
});
/** @param {number} ms @param {() => void} fn */
const after = (ms, fn) => setTimeout(fn, ms);
if (scenario === "scroll") {
  for (let step = 1; step <= 6; step += 1) {
    after(SETTLE_MS + step * 150, () => source.updateState((s) => ({ ...s, offset: step })));
  }
} else if (scenario === "stream") {
  for (let step = 1; step <= 40; step += 1) {
    after(SETTLE_MS + step * 25, () =>
      source.updateState((s) => ({ ...s, text: `${s.text}token${step} `.slice(-90) })),
    );
  }
} else if (scenario === "modal") {
  after(SETTLE_MS, () => source.updateState((s) => ({ ...s, modal: true })));
  after(SETTLE_MS + 800, () => source.updateState((s) => ({ ...s, modal: false })));
} else if (scenario === "replace") {
  after(SETTLE_MS, () => source.updateState((s) => ({ ...s, variant: 1 })));
} else if (scenario === "crash") {
  after(SETTLE_MS, () => {
    throw new Error("qualification crash");
  });
}

await runApp({ source, actions: {} });
