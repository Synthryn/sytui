import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { ptySupport } from "./pty/node-pty-test-helper.mjs";
import { supportsCanonicalNodeVersion } from "../../../scripts/release/release-package-contract.mjs";
import { createProbeResponder } from "../src/testing-kitty-responder.ts";
import { until } from "./support/until.mjs";

const CHILD = fileURLToPath(new URL("./busy-exit-pty-child.mjs", import.meta.url));
const { nodePty, skip } = await ptySupport(supportsCanonicalNodeVersion(process.versions.node));

const ALTERNATE = "1049";
const MODES = [ALTERNATE, "1000", "1002", "1003", "1004", "1006", "2004", "2026"];

/** What names the terminal, link or multiplexer around the test run: it would choose the route. */
const AROUND = /^(?:NO_COLOR$|REX_|SSH_|TERM_PROGRAM|TMUX)/u;

/** Runs the app under a shell that compares the line mode before and after it. */
async function runBusy(t, { pixels, screen, ending, from }) {
  assert.ok(nodePty, "node-pty is required");
  const line = "$(stty -a | sed -e 's/-pendin//' -e 's/pendin//')";
  const script = `before="${line}"; "$0" "$1"; echo "status:$?"; [ "$before" = "${line}" ] && echo "line mode:same" || echo "line mode:changed"`;
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !AROUND.test(name)),
  );
  const size = { cols: 60, rows: 12 };
  const terminal = nodePty.spawn("/bin/sh", ["-c", script, process.execPath, CHILD], {
    ...size,
    cwd: fileURLToPath(new URL("../../..", import.meta.url)),
    env: {
      ...inherited,
      TERM: pixels ? "xterm-kitty" : "xterm-256color",
      COLORTERM: "truecolor",
      ...(pixels ? { KITTY_WINDOW_ID: "1" } : {}),
      SCREEN: screen,
      ENDING: ending,
      FROM: String(from),
    },
    name: "xterm-256color",
  });
  t.after(() => terminal.kill("SIGKILL"));
  const responder = createProbeResponder({ ...size, cellPixelWidth: 10, cellPixelHeight: 20 });
  let output = "";
  terminal.onData((chunk) => {
    output += chunk;
    const reply = pixels ? responder.feed(chunk) : "";
    if (reply !== "") terminal.write(reply);
  });
  const shown = () => JSON.stringify(output.slice(-600));
  if (ending === "Ctrl+C") {
    // A frame in pixels asks the terminal whether it has taken it. One in cells on a local terminal
    // asks nothing, but writes the changed number in the default colours.
    const mark = pixels ? "\u001b[5n" : "\u001b[0;39;49m";
    const frames = () => output.split(mark).length - 1;
    await until(
      t.signal,
      () => frames() >= from,
      () => `${frames()} frames: ${shown()}`,
    );
    terminal.write("\u0003");
  }
  await until(
    t.signal,
    () => output.includes("line mode:"),
    () => `no end: ${shown()}`,
  );
  return output;
}

function assertRestored(output, { pixels, screen }) {
  const shown = JSON.stringify(output.slice(-600));
  assert.ok(!output.includes("status:137"), `the app went on drawing: ${shown}`);
  assert.match(output, /line mode:same/u, shown);
  assert.equal(output.includes(`\u001b[?${ALTERNATE}h`), screen === "alternate-screen", shown);
  for (const mode of MODES) {
    const on = output.lastIndexOf(`\u001b[?${mode}h`);
    if (on !== -1) assert.ok(output.lastIndexOf(`\u001b[?${mode}l`) > on, `mode ${mode}: ${shown}`);
  }
  assert.ok(
    output.lastIndexOf("\u001b[?25h") > output.lastIndexOf("\u001b[?25l"),
    `the cursor is hidden: ${shown}`,
  );
  // The pictures of the page; those that ask the terminal what it can do are placed otherwise.
  const placements = output.split("\u001b_Ga=p,q=1,i=").slice(1);
  const placed = new Set(placements.map((placement) => Number.parseInt(placement, 10)));
  assert.equal(placed.size > 0, pixels, "pictures were drawn only in pixels");
  for (const id of placed) {
    const last = output.slice(output.lastIndexOf(`,i=${id},p=`));
    assert.ok(last.includes(`\u001b_Ga=d,i=${id},d=I`), `picture ${id} stays: ${shown}`);
  }
}

const ENDINGS = ["Ctrl+C", "exit", "SIGTERM", "SIGHUP", "error"];
for (const route of [
  { name: "a full screen", screen: "alternate-screen", pixels: false },
  { name: "a full screen in pixels", screen: "alternate-screen", pixels: true },
  { name: "a split footer", screen: "split-footer", pixels: false },
]) {
  for (const ending of ENDINGS) {
    // From the first frame on, and once frames have been running for a while.
    for (const from of [1, 30]) {
      test(
        `${ending} from frame ${from} ends an app on ${route.name} whose frames never stop`,
        { skip },
        async (t) => {
          const output = await runBusy(t, { ...route, ending, from });
          assertRestored(output, route);
        },
      );
    }
  }
}

test(
  "exit from frame 30 prints and ends an app without a terminal whose frames never stop",
  { skip },
  () => {
    const { stdout, status, signal } = spawnSync(process.execPath, [CHILD], {
      encoding: "utf8",
      env: { ...process.env, SCREEN: "alternate-screen", ENDING: "exit", FROM: "30" },
    });
    assert.equal(signal, null, "the app went on drawing");
    assert.equal(status, 0);
    assert.match(stdout, /busy \d+/u);
  },
);
