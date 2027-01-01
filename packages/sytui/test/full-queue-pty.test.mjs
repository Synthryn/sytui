import assert from "node:assert/strict";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { ptySupport } from "./pty/node-pty-test-helper.mjs";
import { supportsCanonicalNodeVersion } from "../../../scripts/release/release-package-contract.mjs";
import { until } from "./support/until.mjs";

const CHILD = fileURLToPath(new URL("./full-queue-pty-child.mjs", import.meta.url));
const ROUNDS = 3;
const SEQUENCES = {
  copy: "\u001b\\]52;c;([A-Za-z0-9+/=]+)",
  directory: "\u001b\\]7;file://[^/]*/round-([0-9])",
  title: "\u001b\\][02];([a-z]*-?title-[0-9])",
};

/** Each screen, and the requests it has no use for. */
const SCREENS = {
  "alternate-screen": ["clearScrollback", "rewriteAbove", "setFooterRows", "writeAbove"],
  "split-footer": [],
};
/** Nothing in SyTUI asks for these, or only once the input has ended. */
const UNUSED = ["commit", "composition", "eof", "feedInput"];

const { nodePty, skip } = await ptySupport(supportsCanonicalNodeVersion(process.versions.node));

const found = (output, kind) =>
  Array.from(output.matchAll(new RegExp(SEQUENCES[kind], "gu")), ([, text]) => text);

/** An app whose native queue refuses one request in two. */
function start(t, screen, env) {
  const terminal = nodePty.spawn(process.execPath, [CHILD], {
    cols: 80,
    rows: 24,
    cwd: fileURLToPath(new URL("../../..", import.meta.url)),
    env: {
      ...process.env,
      TERM: "xterm-256color",
      SCREEN: screen,
      ...env,
    },
    name: "xterm-256color",
  });
  let output = "";
  let exit;
  terminal.onData((chunk) => {
    output += chunk;
  });
  terminal.onExit((event) => {
    exit = event;
  });
  t.after(() => {
    if (exit === undefined) terminal.kill("SIGKILL");
  });
  const shows = async (text) => {
    await until(
      t.signal,
      () => output.includes(text) || exit !== undefined,
      () => `${text} never appeared: ${JSON.stringify(output.slice(-600))}`,
    );
    assert.ok(output.includes(text), `the app ended: ${JSON.stringify(output.slice(-1500))}`);
  };
  const ended = async () => {
    await until(
      t.signal,
      () => exit !== undefined,
      () => `the app did not end: ${JSON.stringify(output.slice(-600))}`,
    );
    const report = /sytui-report:(\{.*\})/u.exec(output)?.[1];
    assert.ok(report, `the app reported nothing: ${JSON.stringify(output.slice(-1500))}`);
    return { exit, output, ...JSON.parse(report) };
  };
  return { ended, shows, terminal };
}

/** Everything an app can ask for, some rounds of it, and then Ctrl+C. */
async function runRefused(t, screen, seed) {
  const { ended, shows, terminal } = start(t, screen, { SEED: String(seed) });
  await shows("sytui-ready");
  for (let round = 1; round <= ROUNDS; round += 1) {
    // There and back: the same size, and a screen that may be damaged.
    terminal.resize(90, 30);
    terminal.resize(80, 24);
    terminal.write(`typed-${round}\f\r`);
    await shows(`round-${round}\u0007`);
  }
  // Only an item above the footer is laid out again for another width.
  if (screen === "split-footer") await shows(`item-${ROUNDS}`);
  terminal.write("-end");
  terminal.resize(100, 30);
  await shows("at 100");
  // Alone, Escape is known only once nothing has followed it for a while. What it asks for comes
  // after every write above the footer.
  terminal.write("\u001b");
  await shows("/round-4");
  terminal.write("\u0003");
  return ended();
}

for (const [screen, unused] of Object.entries(SCREENS)) {
  for (const seed of [1, 2, 3]) {
    test(
      `no request ends an app or is lost while the native queue is full (${screen}, seed ${seed})`,
      { skip },
      async (t) => {
        const { exit, output, receipts, refused, typed } = await runRefused(t, screen, seed);

        assert.equal(exit.exitCode, 0);
        assert.deepEqual(
          receipts,
          Array.from({ length: ROUNDS * 4 }, () => true),
        );
        assert.equal(typed, "typed-1typed-2typed-3-end");
        const copies = found(output, "copy").map((text) => Buffer.from(text, "base64").toString());
        assert.deepEqual(copies, ["copy-1", "copy-2", "copy-3"]);
        assert.deepEqual(found(output, "directory"), ["1", "2", "3", "4"]);
        assert.equal(found(output, "title").at(-1), "later-title-3");
        // A kind of request nobody asked for here would go untested.
        const untested = Object.keys(refused).filter((method) => refused[method] === 0);
        assert.deepEqual(untested.toSorted(), [...UNUSED, ...unused].toSorted());
      },
    );
  }

  test(`an app ends while its native queue stays full (${screen})`, { skip }, async (t) => {
    const { ended, shows, terminal } = start(t, screen, { ENDS_FULL: "1" });
    await shows("sytui-ready");
    terminal.write("\u001b");
    const { exit, late, output } = await ended();

    assert.equal(exit.exitCode, 0);
    // The close ended each wait; one that ran into its own limit would name the full queue.
    const reasons = late.filter((reason) => reason !== null);
    assert.ok(reasons.length >= 3, JSON.stringify(late));
    assert.deepEqual(
      reasons.filter((reason) => typeof reason !== "string" || reason.includes("queue is full")),
      [],
    );
    assert.deepEqual(found(output, "copy"), []);
  });
}
