#!/usr/bin/env node
// Cost of one testing-renderer commit on SyPi-like trees.
//
//   node scripts/bench/commit.mjs [--iterations N] [--warmup N] [--transcript N] [--out FILE]
//
// Scenarios (each iteration is one state change followed by `user.idle()`, i.e. one commit):
//   dashboard      the showcase component docs at 140x44; the theme switches every iteration
//   dashboard-nav  the same app, but every iteration navigates to another component page
//   transcript  N wrapped RichText entries (default 40; the renderer rejects ~60 unscrolled entries) in a column; each iteration streams one
//               more word into the last entry, and every 10th appends a new entry
// Reports wall ms per commit (median and mean), process CPU ms per commit (all threads, so the
// Rust workers count and other load on the machine does not) and native layout probes per commit. Run it with one
// fixed machine load, one scenario at a time; needs `npm run build` and the native host build.
import { writeFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { createElement, useSyncExternalStore } from "react";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const arg = (name, fallback) => {
  const at = process.argv.indexOf(`--${name}`);
  return at < 0 ? fallback : process.argv[at + 1];
};
const ITERATIONS = Number(arg("iterations", 40));
const WARMUP = Number(arg("warmup", 5));
const TRANSCRIPT_ENTRIES = Number(arg("transcript", 40));

const { createRoot, Column, RichText, Row, Text } = await import("@sytui/react");
const { testRender } = await import("@sytui/testing");
const { NativeLayoutProbe } = await import("@sytui/host-node");
const { render } = await import("sytui/testing");
const { componentThemeCss } = await import("sytui");
const { Showcase } = await import(
  new URL("examples/sytui-showcase/dist/index.js", `file://${ROOT}/`).href
);

let probes = 0;
const measure = Reflect.get(NativeLayoutProbe.prototype, "measure");
NativeLayoutProbe.prototype.measure = function (...args) {
  probes += 1;
  return Reflect.apply(measure, this, args);
};

const WORDS =
  "stream tokens through the transcript and wrap them across several terminal rows".split(" ");
const sentence = (seed, words) =>
  Array.from({ length: words }, (_, i) => WORDS[(seed + i) % WORDS.length]).join(" ");

async function run(name, renderer, step) {
  const times = [];
  let probed = 0;
  let cpu = 0;
  for (let i = 0; i < WARMUP + ITERATIONS; i += 1) {
    const before = probes;
    const cpuBefore = process.cpuUsage();
    const start = performance.now();
    await step(i);
    if (renderer.user.idle !== undefined) {
      const idle = await renderer.user.idle();
      if (!idle.ok) throw new Error(`${name}: idle failed`);
    }
    if (i >= WARMUP) {
      times.push(performance.now() - start);
      const used = process.cpuUsage(cpuBefore);
      cpu += (used.user + used.system) / 1000;
      probed += probes - before;
    }
  }
  const sorted = times.toSorted((a, b) => a - b);
  return {
    scenario: name,
    commits: times.length,
    msMedian: Number(sorted[sorted.length >> 1].toFixed(1)),
    msMean: Number((times.reduce((a, b) => a + b, 0) / times.length).toFixed(1)),
    cpuMsPerCommit: Number((cpu / times.length).toFixed(1)),
    probesPerCommit: Number((probed / times.length).toFixed(2)),
  };
}

const NAV_PAGES = ["button", "slider", "switch", "button", "checkbox", "link"];

async function dashboard(nav) {
  const showcase = (slug) => createElement(Showcase, { key: slug, initialSlug: slug });
  const view = await render(showcase(NAV_PAGES[0]), {
    columns: 140,
    rows: 44,
    tailwind: { theme: componentThemeCss() },
  });
  try {
    return await run(nav ? "dashboard-nav" : "dashboard", view, (i) =>
      nav
        ? view.rerender(showcase(NAV_PAGES[i % NAV_PAGES.length]))
        : view.user.press(view.getByRole("button", { name: i % 2 === 0 ? "light" : "dark" })),
    );
  } finally {
    await view.unmount();
  }
}

async function transcript() {
  let entries = Array.from({ length: TRANSCRIPT_ENTRIES }, (_, i) => sentence(i, 40));
  const listeners = new Set();
  const subscribe = (l) => (listeners.add(l), () => listeners.delete(l));
  const set = (next) => {
    entries = next;
    for (const l of listeners) l();
  };
  const Transcript = () => {
    const current = useSyncExternalStore(subscribe, () => entries);
    // A fixed sidebar leaves the transcript column narrower than the frame, so each RichText
    // factory settles at a width that is not the viewport's.
    return createElement(
      Row,
      { label: "transcript", className: "row gap-1 p-1" },
      createElement(
        Column,
        { label: "sidebar", className: "col w-24" },
        createElement(Text, { text: "sessions" }),
      ),
      createElement(
        Column,
        { label: "entries", className: "col gap-1 grow" },
        current.map((text, i) =>
          createElement(RichText, { key: i, label: `entry ${i}`, wrap: true, runs: [{ text }] }),
        ),
      ),
    );
  };
  const root = createRoot({});
  root.render(createElement(Transcript));
  const renderer = testRender(root, {
    viewport: { columns: 120, rows: 50 },
    actionRegistry: root.actionRegistry,
  });
  try {
    return await run("transcript", renderer, (i) =>
      i % 10 === 9
        ? set([...entries, sentence(i, 12)])
        : set([...entries.slice(0, -1), `${entries.at(-1)} ${WORDS[i % WORDS.length]}`]),
    );
  } finally {
    renderer.dispose();
  }
}

const results = [await dashboard(false), await dashboard(true), await transcript()];
console.table(results);
const out = arg("out", undefined);
if (out !== undefined) writeFileSync(out, `${JSON.stringify(results, null, 2)}\n`);
