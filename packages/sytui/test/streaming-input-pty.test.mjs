import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadGuardedNodePty as loadNodePty } from "../../../examples/sytui-pty-smoke/test/node-pty-test-helper.mjs";
import { createTerminalModel } from "../../../examples/sytui-showcase/test/terminal-model.mjs";
import { supportsCanonicalNodeVersion } from "../../../scripts/release/release-package-contract.mjs";

const COLUMNS = 40;
const ROWS = 8;
const INPUTS = 12;
const INPUT_GAP_MS = 40;
const DELIVERY_BUDGET_MS = 3000;
// Child startup (module load, native init) takes ~7s under machine load; wait on the
// observable readiness signals below with a generous cap instead of a short fixed budget.
const STARTUP_BUDGET_MS = 60000;
const RECEIPT_PREFIX = "\u001b]9;sytui-stream:";
const RECEIPT_SUFFIX = "\u0007";
const CHILD = fileURLToPath(new URL("./streaming-input-pty-child.mjs", import.meta.url));
const SPIN_CHILD = fileURLToPath(new URL("./streaming-input-spin-child.ts", import.meta.url));

const supported =
  supportsCanonicalNodeVersion(process.versions.node) &&
  process.platform === "darwin" &&
  process.arch === "arm64";
const nodePty = supported ? await loadNodePty() : null;
const testOptions = {
  timeout: STARTUP_BUDGET_MS * 2 + 20000,
  skip: supported ? false : "requires supported Node 22 darwin-arm64 PTY",
};

function latestReceipt(output) {
  // The trailing piece is a receipt still arriving; only terminated ones are complete.
  const complete = output.split(RECEIPT_SUFFIX).slice(0, -1);
  const receipts = complete
    .filter((part) => part.includes(RECEIPT_PREFIX))
    .map((part) =>
      JSON.parse(part.slice(part.lastIndexOf(RECEIPT_PREFIX) + RECEIPT_PREFIX.length)),
    );
  return receipts.at(-1) ?? null;
}

function locate(screen, label) {
  for (const [row, line] of screen.entries()) {
    const column = line.indexOf(label);
    if (column >= 0) return { column, row };
  }
  return null;
}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

for (const { description, args } of [
  { description: "a new frame every 16ms through createHostedApp", args: [CHILD] },
  {
    description: "a new frame as fast as it can render (never idle) through createHostedApp",
    args: [CHILD, "--spin"],
  },
  {
    description: "a new frame as fast as it can render (never idle) on the internal source host",
    args: ["--import", "tsx", SPIN_CHILD],
  },
]) {
  test(`clicks and keys all land while the app streams ${description}`, testOptions, () =>
    assertInputLands(args),
  );
}

async function assertInputLands(args) {
  assert.ok(nodePty, "node-pty is required");
  const terminal = nodePty.spawn(process.execPath, args, {
    cols: COLUMNS,
    rows: ROWS,
    env: { ...process.env, TERM: "xterm-256color", COLORTERM: "truecolor" },
    name: "xterm-256color",
  });
  const screen = createTerminalModel(COLUMNS, ROWS);
  let output = "";
  let exit = null;
  terminal.onData((chunk) => {
    output += chunk;
    screen.replay(chunk);
  });
  terminal.onExit((event) => {
    exit = event;
  });
  const until = async (condition, what, budgetMs = DELIVERY_BUDGET_MS * 2) => {
    const deadline = Date.now() + budgetMs;
    while (!condition()) {
      assert.ok(Date.now() < deadline, `${what}: ${JSON.stringify(latestReceipt(output))}`);
      await pause(10);
    }
  };
  try {
    await until(
      () => latestReceipt(output) !== null,
      "child never became ready",
      STARTUP_BUDGET_MS,
    );
    await until(
      () => locate(screen.snapshot(), "press me") !== null,
      "button never painted",
      STARTUP_BUDGET_MS,
    );
    const button = locate(screen.snapshot(), "press me");
    const started = latestReceipt(output).ticks;
    const click =
      `\u001b[<0;${button.column + 2};${button.row + 1}M` +
      `\u001b[<0;${button.column + 2};${button.row + 1}m`;
    for (let sent = 0; sent < INPUTS; sent += 1) {
      terminal.write(click);
      await pause(INPUT_GAP_MS);
      terminal.write("k");
      await pause(INPUT_GAP_MS);
    }
    await until(() => {
      const receipt = latestReceipt(output);
      return receipt.clicks === INPUTS && receipt.keys === INPUTS;
    }, `not every input landed (wanted ${INPUTS} clicks and ${INPUTS} keys)`);
    const finished = latestReceipt(output);
    // The app kept committing a new frame throughout, so the inputs were not delivered in a lull.
    assert.ok(
      finished.ticks - started >= INPUTS,
      `stream stalled: ${started} -> ${finished.ticks}`,
    );
    terminal.write("q");
    await until(() => exit !== null, "child did not exit after q");
    assert.deepEqual({ code: exit.exitCode, signal: exit.signal }, { code: 0, signal: 0 }, output);
  } finally {
    if (exit === null) terminal.kill();
  }
}
