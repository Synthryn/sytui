import assert from "node:assert/strict";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { ptySupport } from "./pty/node-pty-test-helper.mjs";
import { supportsCanonicalNodeVersion } from "../../../scripts/release/release-package-contract.mjs";
import { until } from "./support/until.mjs";

const CHILD = fileURLToPath(new URL("./screen-mode-change-pty-child.mjs", import.meta.url));
const { nodePty, skip } = await ptySupport(supportsCanonicalNodeVersion(process.versions.node));
/** What an app asks last. Until it is answered the app reads what comes, in raw mode. */
const CLOSING_QUESTION = "\u001b[5n\u001b[c\u001b[5n";
const MOUSE_REPORT = "\u001b[<35;44;6M";
/** The reports were on their way when the terminal was told to send no more. */
const typeBetweenReports = (terminal) => terminal.write(`c${MOUSE_REPORT}d\r${MOUSE_REPORT}`);
/** What a terminal without pictures says to the questions it knows: status, attributes, cursor. */
const ANSWERS = { "5n": "\u001b[0n", c: "\u001b[?62;22c", "6n": "\u001b[1;1R" };
const QUESTION = new RegExp(String.raw`\u001b\[(5n|c|6n)`, "gu");
/** The shell says which line mode the program left. */
const SHELL = `"$0" "$1"; echo "LEFT:$?"; stty -a`;

/**
 * Starts the two apps on a terminal that answers; `onClosing` runs before it answers the first
 * close. With `pointer` the mouse moves all the time: "real" reports it only while the app asks for
 * that, as terminals do, and "endless" goes on reporting after it was told to stop.
 */
function start(t, environment, onClosing, pointer = null) {
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !/^(?:NO_COLOR$|REX_|SSH_|TERM_PROGRAM|TMUX)/u.test(name),
    ),
  );
  const terminal = nodePty.spawn("sh", ["-c", SHELL, process.execPath, CHILD], {
    cols: 60,
    rows: 12,
    env: { ...inherited, TERM: "xterm-256color", ...environment },
  });
  let answered = 0;
  const session = { terminal, output: "", closing: false, exited: false };
  session.shown = () => JSON.stringify(session.output.slice(-900));
  terminal.onData((chunk) => {
    session.output += chunk;
    if (!session.closing && session.output.includes(CLOSING_QUESTION)) {
      session.closing = true;
      onClosing(terminal);
    }
    const asked = [...session.output.matchAll(QUESTION)];
    for (const [, question] of asked.slice(answered)) terminal.write(ANSWERS[question]);
    answered = asked.length;
  });
  const moving = setInterval(() => {
    const on = session.output.lastIndexOf("\u001b[?1003h");
    const reporting = pointer === "endless" || on > session.output.lastIndexOf("\u001b[?1003l");
    if (on >= 0 && reporting && !session.output.includes("LEFT:")) terminal.write(MOUSE_REPORT);
  }, 5);
  if (pointer === null) clearInterval(moving);
  t.after(() => clearInterval(moving));
  terminal.onExit(() => {
    session.exited = true;
    clearInterval(moving);
  });
  t.after(() => {
    if (!session.exited) terminal.kill("SIGKILL");
  });
  return session;
}

function assertUsableShell(session) {
  const mode = session.output.slice(session.output.lastIndexOf("LEFT:"));
  assert.match(mode, / icanon/u, session.shown());
  assert.match(mode, / echo /u, session.shown());
}

for (const pointer of ["real", "endless"]) {
  for (const [FIRST, SECOND] of [
    ["alternate-screen", "split-footer"],
    ["split-footer", "alternate-screen"],
  ]) {
    test(
      `keys typed while ${FIRST} changes to ${SECOND} arrive once and in order (${pointer} mouse)`,
      { skip },
      async (t) => {
        const session = start(t, { FIRST, SECOND }, typeBetweenReports, pointer);
        await until(t.signal, () => session.output.includes("first-ready"), session.shown);
        // Read with the key that ends the app, so nobody has handled them when it does.
        session.terminal.write("xab");
        await until(t.signal, () => session.output.includes("second-ready"), session.shown);
        session.terminal.write("eq");
        await until(t.signal, () => session.exited, session.shown);

        assert.ok(session.output.includes("sytui-keys:xabcdEntereq:null"), session.shown());
        // A terminal that never stops reports into the moment in which no app has it.
        if (pointer === "real") assert.ok(!session.output.includes("^["), session.shown());
        assertUsableShell(session);
      },
    );
  }
}

const SCREENS = { FIRST: "alternate-screen", SECOND: "split-footer" };

test("Ctrl+C typed while the screen mode changes ends the next app", { skip }, async (t) => {
  const session = start(t, SCREENS, (terminal) => terminal.write("\u0003"));
  await until(t.signal, () => session.output.includes("first-ready"), session.shown);
  session.terminal.write("x");
  await until(t.signal, () => session.exited, session.shown);
  assert.match(session.output, /sytui-keys:x:(?:SIGINT|interrupt|null)/u, session.shown());
  assertUsableShell(session);
});

test("SIGTERM while the screen mode changes ends the program", { skip }, async (t) => {
  let pid = 0;
  const session = start(t, SCREENS, () => process.kill(pid, "SIGTERM"));
  await until(t.signal, () => session.output.includes("first-ready"), session.shown);
  pid = Number(/sytui-pid:(\d+)/u.exec(session.output)?.[1]);
  session.terminal.write("x");
  await until(t.signal, () => session.exited, session.shown);
  assert.ok(session.output.includes("LEFT:143"), session.shown());
  assert.ok(!session.output.includes("second-ready"), session.shown());
  assertUsableShell(session);
});

test("an error between two apps leaves a usable shell", { skip }, async (t) => {
  const session = start(t, { ...SCREENS, CRASH: "1" }, (terminal) => terminal.write("abc"));
  await until(t.signal, () => session.output.includes("first-ready"), session.shown);
  session.terminal.write("x");
  await until(t.signal, () => session.exited, session.shown);
  assert.ok(session.output.includes("LEFT:1"), session.shown());
  assert.ok(session.output.includes("between the apps"), session.shown());
  assertUsableShell(session);
});
