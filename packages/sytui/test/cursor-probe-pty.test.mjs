import assert from "node:assert/strict";
import process from "node:process";
import test, { afterEach } from "node:test";
import { fileURLToPath } from "node:url";

import { ptySupport } from "./pty/node-pty-test-helper.mjs";
import { supportsCanonicalNodeVersion } from "../../../scripts/release/release-package-contract.mjs";

const COLUMNS = 60;
const ROWS = 12;
const MARKER_PREFIX = "\u001b]9;sytui-cursor-probe:";
const MARKER_SUFFIX = "\u0007";
const DEVICE_ATTRIBUTES_REPLY = "\u001b[?62;22c";
const ESCAPE = "\u001b";
const CLEAR_SCREEN = new RegExp(`${ESCAPE}\\[[02]?J`, "gu");
const CHILD = fileURLToPath(new URL("./cursor-probe-pty-child.mjs", import.meta.url));

const { nodePty, skip } = await ptySupport(supportsCanonicalNodeVersion(process.versions.node));
const testOptions = Object.freeze({
  skip,
});
// A test that hits its limit leaves its child running; nothing else would end it.
const live = new Set();
afterEach(() => {
  for (const terminal of live) terminal.kill();
  live.clear();
});

test(
  "a terminal proven after its first frame clears the screen once, then updates incrementally",
  testOptions,
  async () => {
    // The report waits for the first frame; an earlier one would let that frame use the proof.
    const run = await runChild({ answer: "tracked-late" });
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
    // The first frame cleared the screen and placed every cell, so the proof leaves nothing to redraw.
    const transition = run.between("settled", "updated-a");
    assert.ok(transition.includes("aaaaaa"), run.summary());
    assert.ok(!transition.includes("stable-header"), "the proof does not repaint the screen");
    const started = run.before("updated-b");
    assert.equal(started.match(CLEAR_SCREEN)?.length, 1, run.summary());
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
  "the size the host sends at start does not restart the startup probes",
  testOptions,
  async () => {
    const run = await runChild({ answer: "tracked-da1" });
    assert.deepEqual(run.markerNames(), ["settled", "updated-a", "updated-b", "closed"]);
    // One challenge when the session starts and one when the host binds its route, which changes
    // the route generation. The viewport matches the size the probes were armed with.
    assert.equal(run.probes.length, 2, run.summary());
    for (const query of ["\u001b[14t", "\u001b[16t", "\u001b_G"]) {
      assert.ok(run.output.includes(query), `the ${JSON.stringify(query)} probe is still sent`);
    }
  },
);

test("a real size change while the startup probes wait restarts them", testOptions, async () => {
  const unchanged = await runChild({ answer: "silent" });
  const resized = await runChild({ answer: "silent", resize: true });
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
  "a host without cursor authority gets plain output when the terminal gives no proof",
  testOptions,
  async () => {
    for (const answer of ["silent", "ignores-cup"]) {
      const run = await runChild({ answer, authority: "unknown" });
      assert.deepEqual(
        run.markerNames(),
        ["settled", "updated-a", "updated-b", "closed"],
        run.summary(),
      );
      assert.ok(run.before("settled").includes("stable-header"), "the first frame is written");
      for (const [from, to] of [
        ["settled", "updated-a"],
        ["updated-a", "updated-b"],
      ]) {
        const positions = run
          .between(from, to)
          .split("\u001b[")
          .slice(1)
          .filter((sequence) => /^[\d;]*H/u.test(sequence));
        assert.deepEqual(positions, [], "an update never positions the cursor without proof");
      }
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
    // A child that died early would have sent no challenge either.
    assert.ok(run.markerNames().includes("closed"), run.summary());
  });
}

/**
 * Run the child in a PTY that tracks the cursor through DECSC, DECRC and CUP. `answer` picks its
 * replies: `tracked` answers `CSI 6n` with that position, `tracked-da1` also answers DA1,
 * `tracked-late` reports after 400 ms, `ignores-cup` reports home, `silent` stays quiet, and
 * `held` answers CPR and DA1 only once the first frame is on screen.
 */
async function runChild({ answer, authority = "configured", environment = {}, resize = false }) {
  assert.ok(nodePty, "node-pty is required");
  // A multiplexer marker inherited from the developer's terminal turns the probes off.
  const {
    NO_COLOR: _noColor,
    TMUX: _tmux,
    SSH_CONNECTION: _ssh,
    REX_BLOCK: _rexBlock,
    REX_SERVER: _rexServer,
    REX_SESSION: _rexSession,
    TERM_PROGRAM: _program,
    ...inherited
  } = process.env;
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
  live.add(terminal);
  const run = {
    output: "",
    probes: [],
    rejected: null,
    markers: [],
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

  // `held` and `tracked-late`: replies wait for the first frame. An app that waits for a reply
  // never paints and the test times out, whatever the machine's speed.
  const held = [];
  const holdReply = (reply) => {
    held.push(reply);
    if (run.headerAt !== null) releaseReplies();
  };
  // One challenge at session start and one when the host binds its route; a resize adds one.
  let settleKeySent = false;
  const sendSettleKey = () => {
    if (settleKeySent || held.length > 0 || run.probes.length < (resize ? 3 : 2)) return;
    settleKeySent = true;
    terminal.write("s");
  };
  const releaseReplies = () => {
    for (const reply of held.splice(0)) {
      run.firstReplyAt ??= performance.now();
      run.firstReplyOffset ??= run.output.length;
      terminal.write(reply);
    }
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
        // The second challenge is the one the host sends when it binds its route.
        if (resize && run.probes.length === 2) terminal.resize(COLUMNS + 10, ROWS + 2);
        if (answer === "tracked" || answer === "tracked-da1") {
          terminal.write(`\u001b[${cursor.row};${cursor.column}R`);
        } else if (answer === "held" || answer === "tracked-late") {
          holdReply(`\u001b[${cursor.row};${cursor.column}R`);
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

  await new Promise((resolve) => {
    terminal.onData((chunk) => {
      run.output += chunk;
      if (run.headerAt === null && run.output.includes("stable-header")) {
        run.headerAt = performance.now();
      }
      consume();
      if (run.headerAt !== null) releaseReplies();
      sendSettleKey();
      scanMarkers();
      if (run.markers.some((marker) => marker.name === "closed")) {
        terminal.kill();
        resolve();
      }
    });
    terminal.onExit(() => {
      resolve();
    });
  });
  return run;
}

function within(value, minimum, maximum) {
  return value >= minimum && value <= maximum;
}
