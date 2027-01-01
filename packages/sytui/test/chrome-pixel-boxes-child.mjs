// Runs in the PTY of chrome-pixel-boxes-pty.test.mjs: lays the stored flex and grid cases out with
// `layout: "pixels"`, one after another, and writes each node's box in device pixels to a file.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import process from "node:process";
import { createElement as h, useState } from "react";
import { run } from "@synthryn/sytui";
import { until } from "./support/until.mjs";

const cases = JSON.parse(
  readFileSync(new URL("./chrome/data/layout.json", import.meta.url), "utf8"),
);

const element = (node) =>
  h(
    "div",
    { key: node.id, className: node.cls, "data-testid": node.id },
    node.text ?? node.kids?.map(element),
  );

let show;
function Cases() {
  const [index, setIndex] = useState(-1);
  show = setIndex;
  // The gradient is a picture: its upload shows the parent that graphics are in use.
  if (index < 0)
    return h("div", { className: "w-20 h-8 bg-gradient-to-r from-red-700 to-sky-500" });
  return h("div", { key: index, "data-testid": `case ${index}` }, element(cases[index].root));
}

let frame = null;
const app = run(h(Cases), {
  onFrameAccessibility: (next) => {
    frame = next;
  },
});
// The parent owns the time limit and ends this child.
const wait = (ready) => until(new AbortController().signal, ready);
await wait(() => existsSync(process.env.SYTUI_TEST_PHASE_GATE));
await app.whenIdle();

const results = {};
for (const [index, { id }] of cases.entries()) {
  show(index);
  await wait(() => frame?.nodes.some(({ testId }) => testId === `case ${index}`));
  await app.whenIdle();
  results[id] = Object.fromEntries(
    frame.nodes
      .filter(({ testId }) => testId !== `case ${index}`)
      .map(({ testId, pixelRect }) => [
        testId,
        pixelRect && [pixelRect.x, pixelRect.y, pixelRect.width, pixelRect.height],
      ]),
  );
}
writeFileSync(process.env.SYTUI_TEST_BOXES, JSON.stringify(results));
app.exit();
await app.waitUntilExit();
