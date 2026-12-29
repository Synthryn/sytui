// Runs in the PTY of render-diff-kitty-pty.test.mjs: draws the random UI sequences in one app and
// marks in the output stream where each comparison starts and ends.
import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import { createElement, useEffect, useState } from "react";
import { run } from "@synthryn/sytui";
import { sequence, toReact } from "./support/render-property/generator.mjs";
import { until } from "./support/until.mjs";

const seeds = Number(process.env.SYTUI_RENDER_PROPERTY_SEEDS);
const first = Number(process.env.SYTUI_RENDER_PROPERTY_FIRST_SEED);
let publish = () => undefined;
let committed = () => undefined;
function Screen() {
  const [scene, setScene] = useState(null);
  publish = setScene;
  useEffect(() => committed());
  // The rounded gradient is a picture: its upload shows the parent that graphics are in use.
  return scene === null
    ? createElement("view", {
        className: "w-20 h-5 rounded-2xl bg-gradient-to-r from-indigo-700 to-sky-500",
      })
    : createElement("view", { key: scene.seed, className: "h-full" }, toReact(scene.tree));
}

// Suspending and continuing through this source repaints in full without stopping the process.
const jobs = new EventEmitter();
const app = run(createElement(Screen), {
  advanced: {
    // The marks have to reach the parent while the app is on screen.
    externalOutputMode: "passthrough",
    interrupts: {
      enabled: false,
      jobControl: true,
      jobControlSource: jobs,
      // Continues at once, as the default does: a frame must not reach the released terminal.
      jobControlStop: () => jobs.emit("SIGCONT"),
    },
  },
});
// The parent owns the time limit and kills this child.
const wait = (ready) => until(new AbortController().signal, ready);
const mark = (message) =>
  process.stdout.write(`\u001b]7777;${Buffer.from(JSON.stringify(message)).toString("hex")}\u0007`);
// The parent answers once it has replied to everything written so far, with F12 if the app wrote
// nothing since the last time. Until then graphics replies and the frames they cause are pending.
const answer = () =>
  new Promise((resolve) => {
    const receive = (data) => {
      const text = String(data);
      const quiet = text.includes("\u001b[24~");
      if (!quiet && !text.includes("\u001b[23~")) return;
      process.stdin.removeListener("data", receive);
      resolve(quiet);
    };
    process.stdin.on("data", receive);
    mark({ type: "sync" });
  });
const settled = async () => {
  for (let quiet = false; !quiet;) {
    quiet = await answer();
    await app.whenIdle();
  }
};
const show = async (seed, tree) => {
  const commit = new Promise((resolve) => (committed = resolve));
  publish({ seed, tree });
  await commit;
  await app.whenIdle();
};
const resize = async ([columns, rows]) => {
  if (process.stdout.columns === columns && process.stdout.rows === rows) return;
  mark({ type: "resize", columns, rows });
  await wait(() => process.stdout.columns === columns && process.stdout.rows === rows);
  await app.whenIdle();
};

// The first frame paints before the graphics probes answer.
await wait(() => existsSync(process.env.SYTUI_TEST_PHASE_GATE));
await app.whenIdle();
for (let seed = first; seed < first + seeds; seed += 1) {
  const { size, steps } = sequence(seed, { components: true, input: false, steps: 6 });
  await resize(size);
  for (const [index, step] of steps.entries()) {
    if (step.op === "resize") await resize(step.size);
    else if (step.op === "tree") await show(seed, step.tree);
    // Suspend while the parent may still owe graphics replies: it must not wait for them. Only
    // some seeds, so the others reach their comparison on incremental writes alone.
    if (index === 0 && seed % 5 === 1) jobs.emit("SIGTSTP");
  }
  // A continue after a suspension re-enters the terminal and repaints in full. The comparison
  // needs the last frame on the terminal first.
  await settled();
  mark({ type: "repaint", seed });
  jobs.emit("SIGTSTP");
  await settled();
  mark({ type: "repainted", seed });
}
mark({ type: "done" });
await app.waitUntilExit();
