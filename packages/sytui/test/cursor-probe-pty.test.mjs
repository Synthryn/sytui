import assert from "node:assert/strict";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { ptySupport } from "./pty/node-pty-test-helper.mjs";
import { supportsCanonicalNodeVersion } from "../../../scripts/release/release-package-contract.mjs";

const COLUMNS = 60;
const ROWS = 12;
const TIMEOUT_MS = 20_000;
const MARKER_PREFIX = "\u001b]9;sytui-cursor-probe:";
const MARKER_SUFFIX = "\u0007";
const DEVICE_ATTRIBUTES_REPLY = "\u001b[?62;22c";
const ESCAPE = "\u001b";
const HELD_REPLY_MS = 700;
const CHILD = fileURLToPath(new URL("./cursor-probe-pty-child.mjs", import.meta.url));

const { nodePty, skip } = await ptySupport(supportsCanonicalNodeVersion(process.versions.node));
const testOptions = Object.freeze({
  timeout: TIMEOUT_MS + 5_000,
  skip,
});

test(
  "a terminal proven after its first frame repaints fully once, then updates incrementally",
  testOptions,
  async () => {
    const run = await runChild({ answer: "tracked" });
    assert.ok(run.probes.length >= 1, run.summary());
    for (const probe of run.probes) {
      assert.ok(within(probe.challenge.row, 2, ROWS), run.summary());
      assert.ok(within(probe.challenge.column, 2, COLUMNS), run.summary());
      // Save, move, ask and restore leave the cursor where the application had it.
      assert.deepEqual(probe.restored, probe.saved, run.summary());
    }
    assert.deepEqual(run.markerNames(), ["settled", "updated-a", "updated-b", "closed"]);
    const firstFrame = run.before("settled");
    assert.equal(firstFrame.split("stable-header").length - 1, 1, "one complete first frame");
    const transition = run.between("settled", "updated-a");
    assert.ok(transition.includes("aaaaaa"), run.summary());
    assert.equal(transition.split("stable-header").length - 1, 1, "one transition repaint");
    const incremental = run.between("updated-a", "updated-b");
    assert.ok(incremental.includes("bbbbbb"), run.summary());
    assert.ok(!incremental.includes("stable-header"), "later updates repaint only what changed");
  },
);

test(
  "the first frame paints before any startup probe reply and the late replies leave no stray output",
  testOptions,
  async () => {
    const run = await runChild({ answer: "held" });
    assert.ok(run.probes.length >= 1, `the challenge is written: ${run.summary()}`);
    assert.ok(run.headerAt !== null && run.firstReplyAt !== null, run.summary());
    assert.ok(
      run.headerAt < run.firstReplyAt,
      `first frame ${String(run.headerAt)} came after the first reply ${String(run.firstReplyAt)}: ${run.summary()}`,
    );
    assert.deepEqual(run.markerNames(), ["settled", "updated-a", "updated-b", "closed"]);
    // A reply the application did not consume would show up as printed text.
    const afterReplies = run.output.slice(run.firstReplyOffset);
    assert.ok(!/62;22c|\d+;\d+R/u.test(afterReplies), `a reply leaked: ${run.summary()}`);
    assert.ok(run.between("updated-a", "updated-b").includes("bbbbbb"), run.summary());
  },
);

test(
  "a terminal that answers DA1 but never 14t or 16t paints its first frame without waiting out the probes",
  testOptions,
  async () => {
    const run = await runChild({ answer: "tracked-da1" });
    assert.deepEqual(run.markerNames(), ["settled", "updated-a", "updated-b", "closed"]);
    assert.ok(run.headerAt !== null, "the first frame is painted");
    // DA1 after each unanswered query settles every probe at once.
    const waited = run.headerAt - run.firstByteAt;
    assert.ok(waited < 500, `first frame ${waited} ms after the first byte: ${run.summary()}`);
  },
);

test(
  "the size the host sends at start keeps the startup probes and the first frame waits for them",
  testOptions,
  async () => {
    const run = await runChild({ answer: "tracked-da1" });
    assert.deepEqual(run.markerNames(), ["settled", "updated-a", "updated-b", "closed"]);
    // One challenge when the session starts and one when the host binds its route, which
    // changes the route generation. The viewport matches the terminal the probes were armed
    // with, so its size asks nothing again.
    assert.equal(run.probes.length, 2, run.summary());
    const header = run.output.indexOf("stable-header");
    const probeEnds = ["\u001b[14t", "\u001b[16t", "\u001b_G"].map((query) =>
      run.output.indexOf(query),
    );
    assert.ok(
      probeEnds.every((offset) => offset >= 0),
      run.summary(),
    );
    assert.ok(
      probeEnds.every((offset) => offset < header),
      `the first frame came before the probes settled: ${run.summary()}`,
    );
  },
);

test("a real size change while the startup probes wait restarts them", testOptions, async () => {
  const unchanged = await runChild({ answer: "held" });
  const resized = await runChild({ answer: "held", resizeAfterMs: 300 });
  assert.ok(resized.probes.length > unchanged.probes.length, resized.summary());
  assert.deepEqual(resized.markerNames(), ["settled", "updated-a", "updated-b", "closed"]);
});

for (const [answer, description] of [
  ["silent", "silent"],
  ["ignores-cup", "CUP-ignoring"],
]) {
  test(`a ${description} terminal is never promoted to a full repaint`, testOptions, async () => {
    const run = await runChild({ answer });
    assert.ok(run.probes.length >= 1, "the challenge is written");
    assert.deepEqual(run.markerNames(), ["settled", "updated-a", "updated-b", "closed"]);
    const update = run.between("settled", "updated-a");
    assert.ok(update.includes("aaaaaa"), run.summary());
    assert.ok(!update.includes("stable-header"), "no proof, no transition repaint");
  });
}

test(
  "a host without cursor authority fails closed whatever the terminal answers",
  testOptions,
  async () => {
    for (const answer of ["silent", "ignores-cup"]) {
      const run = await runChild({ answer, authority: "unknown" });
      assert.deepEqual(run.markerNames(), ["rejected", "closed"], run.summary());
      assert.equal(run.rejected.lastCode, "SYTUI_APP_WRITE_FAILURE", run.summary());
      assert.ok(!run.output.includes("stable-header"), "no frame is written without cursor proof");
    }
  },
);

test(
  "a host without cursor authority commits once a late cursor report arrives",
  testOptions,
  async () => {
    const run = await runChild({ answer: "tracked-late", authority: "unknown" });
    assert.deepEqual(
      run.markerNames(),
      ["settled", "updated-a", "updated-b", "closed"],
      run.summary(),
    );
    assert.ok(run.before("settled").includes("stable-header"), "the first frame is written");
    assert.ok(run.between("updated-a", "updated-b").includes("bbbbbb"), run.summary());
  },
);

for (const { route, environment } of [
  { route: "multiplexer", environment: { TMUX: "/tmp/tmux,1,0" } },
  { route: "dumb", environment: { TERM: "dumb" } },
]) {
  test(`a ${route} route never receives the cursor challenge`, testOptions, async () => {
    const run = await runChild({ answer: "tracked", environment });
    assert.equal(run.probes.length, 0, run.summary());
  });
}

/**
 * Run the child in a PTY whose peer tracks the cursor through DECSC, DECRC and
 * CUP and answers `CSI 6n` according to `answer`: `tracked` reports the
 * tracked position, `tracked-da1` also answers every DA1 (and nothing else), `tracked-late` reports it after 400 ms, `ignores-cup` reports home, `silent` stays quiet, `held` answers every
 * query, CPR and DA1, only after HELD_REPLY_MS. `resizeAfterMs` resizes the terminal that long
 * after the spawn.
 */
async function runChild({
  answer,
  authority = "configured",
  environment = {},
  resizeAfterMs = null,
}) {
  assert.ok(nodePty, "node-pty is required");
  const { NO_COLOR: _noColor, TMUX: _tmux, SSH_CONNECTION: _ssh, ...inherited } = process.env;
  // node-pty derives TERM from `name`, so the route's TERM must be that name.
  const term = environment.TERM ?? "xterm-256color";
  const terminal = nodePty.spawn(process.execPath, [CHILD], {
    cols: COLUMNS,
    rows: ROWS,
    cwd: fileURLToPath(new URL("../../..", import.meta.url)),
    env: {
      ...inherited,
      COLORTERM: "truecolor",
      SYTUI_TEST_CURSOR_AUTHORITY: authority,
      ...environment,
      TERM: term,
    },
    name: term,
  });
  if (resizeAfterMs !== null) {
    setTimeout(() => terminal.resize(COLUMNS + 10, ROWS + 2), resizeAfterMs);
  }
  const run = {
    output: "",
    probes: [],
    rejected: null,
    markers: [],
    firstByteAt: null,
    firstReplyAt: null,
    firstReplyOffset: null,
    headerAt: null,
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

  // `held`: every reply is written only after HELD_REPLY_MS, so the first frame cannot have
  // waited for one.
  const holdReply = (reply) => {
    setTimeout(() => {
      run.firstReplyAt ??= performance.now();
      run.firstReplyOffset ??= run.output.length;
      terminal.write(reply);
    }, HELD_REPLY_MS);
  };
  const consume = () => {
    const pattern = new RegExp(
      String.raw`${ESCAPE}7|${ESCAPE}8|${ESCAPE}\[(\d*);?(\d*)H|${ESCAPE}\[6n|${ESCAPE}\[c`,
      "gu",
    );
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
      } else if (sequence === "\u001b[c") {
        if (answer === "tracked-da1") terminal.write(DEVICE_ATTRIBUTES_REPLY);
        else if (answer === "held") holdReply(DEVICE_ATTRIBUTES_REPLY);
      } else if (sequence === "\u001b[6n") {
        run.probes.push({
          saved: run.pendingSave ?? { ...cursor },
          challenge: { ...cursor },
          restored: null,
        });
        if (answer === "tracked" || answer === "tracked-da1") {
          terminal.write(`\u001b[${cursor.row};${cursor.column}R`);
        } else if (answer === "held") {
          holdReply(`\u001b[${cursor.row};${cursor.column}R`);
        } else if (answer === "tracked-late") {
          const report = `\u001b[${cursor.row};${cursor.column}R`;
          setTimeout(() => terminal.write(report), 400);
        } else if (answer === "ignores-cup") terminal.write("\u001b[1;1R");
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
      run.firstByteAt ??= performance.now();
      run.output += chunk;
      if (run.headerAt === null && run.output.includes("stable-header")) {
        run.headerAt = performance.now();
      }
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

function within(value, minimum, maximum) {
  return value >= minimum && value <= maximum;
}
