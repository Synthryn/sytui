import assert from "node:assert/strict";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { until } from "../support/until.mjs";
import { loadGuardedNodePty } from "./node-pty-test-helper.mjs";
import { PTY_ROOT } from "./pty-constants.mjs";

const nodePty = await loadGuardedNodePty();
const COLUMNS = 80;
const ROWS = 24;
const GROUPS = 400;

/** The same numbers for the same seed, so a failure repeats. */
function generator(seed) {
  let state = seed;
  const random = () => (state = (state * 48_271) % 2_147_483_647) / 2_147_483_647;
  const int = (limit) => Math.floor(random() * limit);
  return { int, pick: (values) => values[int(values.length)] };
}

/** One thing a terminal may send, right or wrong. F12 and Ctrl+C end the app, so they are left out. */
function group({ int, pick }) {
  // On the screen, at its edges, outside of it, and beyond what a cell number holds.
  const place = (size) => pick([1 + int(size), 1 + int(size), 1, size, size + 1, 0, -3, 65_536]);
  const at = () => `${place(COLUMNS)};${place(ROWS)}`;
  const numbers = () => Array.from({ length: int(4) }, () => int(70_000)).join(";");
  return pick([
    () => `\x1b[<${pick([0, 1, 2, 3, 32, 35, 64, 65, 66, 128, 200])};${at()}${pick(["M", "m"])}`,
    () => `\x1b[M${String.fromCharCode(32 + int(90), 32 + int(90), 32 + int(90))}`,
    () => `\x1b[${pick([97, 9, 13, 27, 57_358, 57_441])};${1 + int(256)}:${1 + int(3)}u`,
    () => `\x1b[1;${1 + int(256)}${pick(["A", "B", "C", "D", "F", "H"])}`,
    () =>
      pick(["a", "é", "漢", "👩‍👩‍👧", "\r", "\t", "\x1b[Z", "\x7f", "\x1b", "\x0c", "\x01", "\x0b"]),
    () => `\x1b[200~${"pasted é漢\n".repeat(int(30))}${pick(["\x1b[201~", "\x1b[201~", ""])}`,
    () => pick(["\x1b[I", "\x1b[O", "\x1b[0n", `\x1b[${numbers()}R`, `\x1b[${numbers()}t`]),
    () => `\x1b[?${numbers()}${pick(["c", "u", "$y", "n"])}`,
    () =>
      `\x1b]${pick([4, 10, 11, 52, 99])};${pick(["?", "rgb:0/0/0", "!", ""])}${pick(["\x07", "\x1b\\"])}`,
    () => `\x1b${pick(["P", "_G", "_"])}${pick(["i=1;OK", ">|term", "", "x"])}\x1b\\`,
  ])();
}

for (const [index, screenMode] of ["alternate-screen", "split-footer"].entries()) {
  void test(
    `${screenMode}: an app takes any input and ends when it is asked to`,
    {
      skip:
        nodePty === null
          ? "node-pty unavailable"
          : process.platform === "win32"
            ? "a Windows console reads the input itself"
            : false,
    },
    async (t) => {
      const app = join(PTY_ROOT, "arbitrary-input-app.mjs");
      const terminal = nodePty.spawn(process.execPath, [app, screenMode], {
        cols: COLUMNS,
        rows: ROWS,
        cwd: PTY_ROOT,
        env: { ...process.env, TERM: "xterm-256color" },
        name: "xterm-256color",
      });
      let output = "";
      let exit = null;
      terminal.onData((chunk) => {
        output = (output + chunk).slice(-20_000);
      });
      terminal.onExit((result) => {
        exit = result;
      });
      const describe = () => JSON.stringify(output.slice(-3000));
      try {
        await until(t.signal, () => output.includes("ready, pressed"), describe);
        const seeded = generator(index + 1);
        for (let sent = 0; sent < GROUPS; sent += 1) terminal.write(group(seeded));
        // Closes a string or a paste that was left open, then F12.
        terminal.write("\x1b\\\x1b[201~\x1b[24~");
        await until(t.signal, () => exit !== null, describe);
        assert.equal(exit.exitCode, 0, describe());
      } finally {
        if (exit === null) terminal.kill("SIGKILL");
      }
    },
  );
}
