import assert from "node:assert/strict";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { loadNodePty } from "../../../examples/sytui-pty-smoke/test/node-pty-test-helper.mjs";
import { supportsCanonicalNodeVersion } from "../../../scripts/release-package-contract.mjs";

const COLUMNS = 60;
const ROWS = 12;
const TIMEOUT_MS = 20_000;
const MARKER_PREFIX = "\u001b]9;sytui-cursor-probe:";
const MARKER_SUFFIX = "\u0007";
const CHILD = fileURLToPath(new URL("./cursor-probe-pty-child.mjs", import.meta.url));

const supported =
  supportsCanonicalNodeVersion(process.versions.node) &&
  process.platform === "darwin" &&
  process.arch === "arm64";
const nodePty = supported ? await loadNodePty() : null;
const testOptions = Object.freeze({
  timeout: TIMEOUT_MS + 5_000,
  skip: supported ? false : "requires supported Node 22 darwin-arm64 PTY",
});

test(
  "a terminal that answers the cursor challenge gets positioned incremental output",
  testOptions,
  async () => {
    const run = await runChild({ answer: "tracked" });
    assert.ok(run.probes.length >= 1, run.summary());
    for (const probe of run.probes) {
      assert.ok(probe.challenge.row >= 2 && probe.challenge.row <= ROWS, run.summary());
      assert.ok(probe.challenge.column >= 2 && probe.challenge.column <= COLUMNS, run.summary());
      // Save, move, ask and restore leave the cursor where the application had it.
      assert.deepEqual(probe.restored, probe.saved, run.summary());
    }
    assert.deepEqual(run.markerNames(), ["started", "updated", "closed"], run.summary());

    const first = run.between("started", "updated");
    assert.ok(first.includes("second-line"), run.summary());
    assert.ok(!first.includes("stable-header"), "the update repaints only the changed line");
    assert.ok(
      run.before("started").includes("stable-header"),
      "the proof transition repaints fully",
    );
  },
);

test(
  "a silent terminal never gets positioned output and the app fails closed",
  testOptions,
  async () => {
    const run = await runChild({ answer: "silent" });
    assert.ok(run.probes.length >= 1, "the challenge is written");
    assert.deepEqual(run.markerNames(), ["rejected", "closed"], run.summary());
    assert.equal(run.rejected.lastCode, "SYTUI_APP_WRITE_FAILURE", run.summary());
    assert.ok(!run.output.includes("stable-header"), "no frame is written without cursor proof");
  },
);

test(
  "a terminal that ignores CUP reports home and does not prove addressing",
  testOptions,
  async () => {
    const run = await runChild({ answer: "ignores-cup" });
    assert.deepEqual(run.markerNames(), ["rejected", "closed"], run.summary());
    assert.equal(run.rejected.lastCode, "SYTUI_APP_WRITE_FAILURE", run.summary());
    assert.ok(!run.output.includes("stable-header"), "no frame is written without cursor proof");
  },
);

test("a multiplexer route never receives the cursor challenge", testOptions, async () => {
  const run = await runChild({ answer: "tracked", environment: { TMUX: "/tmp/tmux,1,0" } });
  assert.equal(run.probes.length, 0, run.summary());
  assert.deepEqual(run.markerNames(), ["rejected", "closed"], run.summary());
});

test("a dumb terminal never receives the cursor challenge", testOptions, async () => {
  const run = await runChild({ answer: "tracked", environment: { TERM: "dumb" } });
  assert.equal(run.probes.length, 0, run.summary());
});

/**
 * Run the child in a PTY whose peer tracks the cursor through DECSC, DECRC and
 * CUP and answers `CSI 6n` according to `answer`: `tracked` reports the
 * tracked position, `ignores-cup` reports home, `silent` stays quiet.
 */
async function runChild({ answer, environment = {} }) {
  assert.ok(nodePty, "node-pty is required");
  const { NO_COLOR: _noColor, TMUX: _tmux, SSH_CONNECTION: _ssh, ...inherited } = process.env;
  // node-pty derives TERM from `name`, so the route's TERM must be that name.
  const term = environment.TERM ?? "xterm-256color";
  const terminal = nodePty.spawn(process.execPath, [CHILD], {
    cols: COLUMNS,
    rows: ROWS,
    cwd: fileURLToPath(new URL("../../..", import.meta.url)),
    env: { ...inherited, COLORTERM: "truecolor", ...environment, TERM: term },
    name: term,
  });
  const run = {
    output: "",
    probes: [],
    rejected: null,
    markers: [],
    markerNames() {
      return this.markers.map((marker) => marker.name);
    },
    before(name) {
      return this.output.slice(0, this.markerOffset(name));
    },
    between(from, to) {
      return this.output.slice(this.markerOffset(from), this.markerOffset(to));
    },
    markerOffset(name) {
      const found = this.markers.find((marker) => marker.name === name);
      assert.ok(found, `marker ${name} missing: ${this.summary()}`);
      return found.offset;
    },
    summary() {
      return JSON.stringify({
        probes: this.probes,
        markers: this.markers,
        tail: this.output.slice(-400),
      });
    },
  };
  const cursor = { row: 1, column: 1 };
  let saved = { row: 1, column: 1 };
  let scanned = 0;
  let markerScan = 0;

  const consume = () => {
    const pattern = /\u001b7|\u001b8|\u001b\[(\d*);?(\d*)H|\u001b\[6n/gu;
    pattern.lastIndex = scanned;
    for (let match = pattern.exec(run.output); match !== null; match = pattern.exec(run.output)) {
      scanned = pattern.lastIndex;
      const [sequence, row, column] = match;
      if (sequence === "\u001b7") {
        saved = { ...cursor };
        run.pendingSave = { ...cursor };
      } else if (sequence === "\u001b8") {
        Object.assign(cursor, saved);
        const probe = run.probes.at(-1);
        if (probe && probe.restored === null) probe.restored = { ...cursor };
      } else if (sequence === "\u001b[6n") {
        run.probes.push({
          saved: run.pendingSave ?? { ...cursor },
          challenge: { ...cursor },
          restored: null,
        });
        if (answer === "tracked") terminal.write(`\u001b[${cursor.row};${cursor.column}R`);
        else if (answer === "ignores-cup") terminal.write("\u001b[1;1R");
      } else {
        cursor.row = Number(row || "1");
        cursor.column = Number(column || "1");
      }
    }
  };
  const scanMarkers = () => {
    for (;;) {
      const start = run.output.indexOf(MARKER_PREFIX, markerScan);
      if (start < 0) return;
      const end = run.output.indexOf(MARKER_SUFFIX, start);
      if (end < 0) return;
      markerScan = end + 1;
      const marker = JSON.parse(run.output.slice(start + MARKER_PREFIX.length, end));
      run.markers.push({ ...marker, offset: start });
      if (marker.name === "rejected") run.rejected = marker;
    }
  };

  await new Promise((resolve, reject) => {
    const deadline = setTimeout(() => {
      terminal.kill();
      reject(new Error(`child did not close within ${TIMEOUT_MS}ms: ${run.summary()}`));
    }, TIMEOUT_MS);
    terminal.onData((chunk) => {
      run.output += chunk;
      consume();
      scanMarkers();
      if (run.markers.some((marker) => marker.name === "closed")) {
        clearTimeout(deadline);
        terminal.kill();
        resolve();
      }
    });
    terminal.onExit(() => {
      clearTimeout(deadline);
      resolve();
    });
  });
  return run;
}
