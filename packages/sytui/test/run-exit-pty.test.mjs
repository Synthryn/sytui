import assert from "node:assert/strict";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { ptySupport } from "./pty/node-pty-test-helper.mjs";
import { supportsCanonicalNodeVersion } from "../../../scripts/release/release-package-contract.mjs";
import { until } from "./support/until.mjs";

const CHILD = fileURLToPath(new URL("./run-exit-pty-child.mjs", import.meta.url));
const ENTER_ALT = "\u001b[?1049h";
const LEAVE_ALT = "\u001b[?1049l";

const { nodePty, skip } = await ptySupport(supportsCanonicalNodeVersion(process.versions.node));

const testOptions = Object.freeze({
  skip,
});

/** A terminal that supports colour-scheme reports, so the app switches them on. */
function answerColorSchemeQuery(terminal) {
  let seen = "";
  const reply = terminal.onData((chunk) => {
    seen += chunk;
    if (seen.includes("\u001b[?2031$p")) {
      reply.dispose();
      terminal.write("\u001b[?2031;2$y\u001b[?62;22c");
    }
  });
}

/** Focus and colour-scheme reports were both on, and are both off again. */
function assertReportsOff(output, summary, modes = ["1004", "2031"]) {
  for (const mode of modes) {
    const enabled = output.lastIndexOf(`\u001b[?${mode}h`);
    assert.ok(enabled >= 0, `mode ${mode} was never on: ${summary}`);
    assert.ok(output.lastIndexOf(`\u001b[?${mode}l`) > enabled, `mode ${mode} left on: ${summary}`);
  }
}

test(
  "run() renders a tiny app and useApp().exit() ends it with the terminal restored",
  testOptions,
  async (t) => {
    assert.ok(nodePty, "node-pty is required");
    const command = [
      "stty sane",
      "snapshot() { stty -a | sed -e 's/-pendin//' -e 's/pendin//'; }",
      "before=$(snapshot)",
      '"$SYTUI_TEST_RUN_NODE" "$SYTUI_TEST_RUN_CHILD"',
      "status=$?",
      "after=$(snapshot)",
      "if [ \"$before\" = \"$after\" ]; then printf 'SYTUI_PTY_TERMIOS_RESTORED:yes\\n'; else printf 'SYTUI_PTY_TERMIOS_RESTORED:no\\n'; fi",
      'exit "$status"',
    ].join("; ");
    const { NO_COLOR: _noColor, TMUX: _tmux, SSH_CONNECTION: _ssh, ...inherited } = process.env;
    const terminal = nodePty.spawn("sh", ["-c", command], {
      cols: 60,
      rows: 10,
      cwd: fileURLToPath(new URL("../../..", import.meta.url)),
      env: {
        ...inherited,
        TERM: "xterm-256color",
        SYTUI_TEST_RUN_NODE: process.execPath,
        SYTUI_TEST_RUN_CHILD: CHILD,
      },
      name: "xterm-256color",
    });
    let output = "";
    terminal.onData((chunk) => {
      output += chunk;
    });
    t.after(() => terminal.kill("SIGKILL"));
    await until(
      t.signal,
      () => output.includes("SYTUI_PTY_TERMIOS_RESTORED:"),
      () => `the app never exited: ${JSON.stringify(output.slice(-400))}`,
    );
    const summary = JSON.stringify(output.slice(-400));
    assert.ok(output.includes("run-exit-ready"), `the app never rendered: ${summary}`);
    assert.ok(output.includes("SYTUI_RUN_EXIT:closed"), `run did not settle closed: ${summary}`);
    assert.ok(
      output.includes("SYTUI_PTY_TERMIOS_RESTORED:yes"),
      `termios not restored: ${summary}`,
    );
    assert.equal(
      output.split(ENTER_ALT).length,
      output.split(LEAVE_ALT).length,
      "alternate screen pairs",
    );
    assert.ok(output.indexOf("run-exit-ready") < output.lastIndexOf(LEAVE_ALT), summary);
  },
);

for (const screenMode of ["alternate-screen", "split-footer"]) {
  test(
    `what an app asks for right before exit() goes out (${screenMode})`,
    testOptions,
    async (t) => {
      assert.ok(nodePty, "node-pty is required");
      const { TMUX: _tmux, SSH_CONNECTION: _ssh, ...inherited } = process.env;
      const terminal = nodePty.spawn(process.execPath, [CHILD], {
        cols: 60,
        rows: 10,
        cwd: fileURLToPath(new URL("../../..", import.meta.url)),
        env: {
          ...inherited,
          TERM: "xterm-256color",
          TERM_PROGRAM: "ghostty",
          SYTUI_TEST_RUN_LAST_WORDS: screenMode,
        },
        name: "xterm-256color",
      });
      let output = "";
      let exited = false;
      terminal.onData((chunk) => {
        output += chunk;
      });
      terminal.onExit(() => {
        exited = true;
      });
      t.after(() => {
        if (!exited) terminal.kill("SIGKILL");
      });
      await until(
        t.signal,
        () => exited && output.includes("SYTUI_RUN_EXIT:"),
        () => `the app never exited: ${JSON.stringify(output.slice(-400))}`,
      );
      const asked = [
        "]2;last-title",
        `]52;c;${Buffer.from("one").toString("base64")}`,
        "]9;4;1;50",
        `]52;c;${Buffer.from("two").toString("base64")}`,
        "]9;last-words",
      ];
      const at = asked.map((sequence) => output.indexOf(sequence));
      assert.ok(!at.includes(-1), `${at.join()}: ${JSON.stringify(output.slice(-800))}`);
      assert.deepEqual(
        at,
        at.toSorted((a, b) => a - b),
      );
    },
  );
}

test("run() renders a 5,000-row list and exits cleanly", testOptions, async (t) => {
  assert.ok(nodePty, "node-pty is required");
  const terminal = nodePty.spawn(process.execPath, [CHILD], {
    cols: 60,
    rows: 10,
    cwd: fileURLToPath(new URL("../../..", import.meta.url)),
    env: {
      ...process.env,
      TERM: "xterm-256color",
      SYTUI_TEST_RUN_ROWS: "5000",
    },
    name: "xterm-256color",
  });
  let output = "";
  let exitCode;
  terminal.onData((chunk) => {
    output += chunk;
  });
  terminal.onExit((event) => {
    exitCode = event.exitCode;
  });
  t.after(() => terminal.kill("SIGKILL"));
  await until(
    t.signal,
    () => exitCode !== undefined,
    () => `large list did not exit: ${JSON.stringify(output.slice(-400))}`,
  );
  assert.equal(exitCode, 0, output);
  assert.ok(output.includes("large-list-ready"), output);
  assert.ok(output.includes("SYTUI_RUN_EXIT:closed"), output);
  assert.ok(output.indexOf("large-list-ready") < output.lastIndexOf(LEAVE_ALT), output);
});

for (const [ending, variable, status] of [
  ["process.exit()", "SYTUI_TEST_RUN_PROCESS_EXIT", 3],
  ["an uncaught error", "SYTUI_TEST_RUN_CRASH", 1],
]) {
  test(`${ending} in a running app gives the terminal back`, testOptions, async (t) => {
    assert.ok(nodePty, "node-pty is required");
    const command = [
      "stty sane",
      "before=$(stty -g)",
      '"$SYTUI_TEST_RUN_NODE" "$SYTUI_TEST_RUN_CHILD"',
      "echo SYTUI_STATUS:$?:",
      'if [ "$before" = "$(stty -g)" ]; then echo SYTUI_TERMIOS:yes; else echo SYTUI_TERMIOS:no; fi',
    ].join("; ");
    const terminal = nodePty.spawn("sh", ["-c", command], {
      cols: 60,
      rows: 10,
      cwd: fileURLToPath(new URL("../../..", import.meta.url)),
      env: {
        ...process.env,
        TERM: "xterm-256color",
        SYTUI_TEST_RUN_NODE: process.execPath,
        SYTUI_TEST_RUN_CHILD: CHILD,
        SYTUI_TEST_RUN_STAY: "1",
        [variable]: "1",
      },
      name: "xterm-256color",
    });
    let output = "";
    terminal.onData((chunk) => {
      output += chunk;
    });
    answerColorSchemeQuery(terminal);
    t.after(() => terminal.kill("SIGKILL"));
    await until(
      t.signal,
      () => /SYTUI_TERMIOS:\w+/u.test(output),
      () => `the app never exited: ${JSON.stringify(output.slice(-400))}`,
    );
    const summary = JSON.stringify(output.slice(-400));
    assert.ok(output.includes(`SYTUI_STATUS:${status}:`), summary);
    assertReportsOff(output, summary);
    assert.ok(output.includes("SYTUI_TERMIOS:yes"), `termios not restored: ${summary}`);
    const left = output.lastIndexOf(LEAVE_ALT);
    assert.ok(
      left > output.lastIndexOf(ENTER_ALT),
      `the alternate screen was not left: ${summary}`,
    );
    assert.ok(output.lastIndexOf("\u001b[?25h") > output.lastIndexOf("\u001b[?25l"), summary);
  });
}

for (const [signal, status] of [
  ["SIGHUP", 129],
  ["SIGTERM", 143],
]) {
  test(`${signal} as run() takes the terminal gives it back`, testOptions, async (t) => {
    assert.ok(nodePty, "node-pty is required");
    const command = [
      "stty sane",
      "before=$(stty -g)",
      `sh -c 'echo SYTUI_PID:$$:; exec "$SYTUI_TEST_RUN_NODE" "$SYTUI_TEST_RUN_CHILD"'`,
      "echo SYTUI_STATUS:$?:",
      'if [ "$before" = "$(stty -g)" ]; then echo SYTUI_TERMIOS:yes; else echo SYTUI_TERMIOS:no; fi',
    ].join("; ");
    const terminal = nodePty.spawn("sh", ["-c", command], {
      cols: 60,
      rows: 10,
      cwd: fileURLToPath(new URL("../../..", import.meta.url)),
      env: {
        ...process.env,
        TERM: "xterm-256color",
        SYTUI_TEST_RUN_NODE: process.execPath,
        SYTUI_TEST_RUN_CHILD: CHILD,
        SYTUI_TEST_RUN_STAY: "1",
      },
      name: "xterm-256color",
    });
    let output = "";
    let sent = false;
    terminal.onData((chunk) => {
      output += chunk;
      const pid = /SYTUI_PID:(\d+):/u.exec(output)?.[1];
      if (!sent && pid !== undefined && output.includes(ENTER_ALT)) {
        sent = true;
        process.kill(Number(pid), signal);
      }
    });
    t.after(() => terminal.kill("SIGKILL"));
    await until(
      t.signal,
      () => /SYTUI_TERMIOS:\w+/u.test(output),
      () => `the app never exited: ${JSON.stringify(output.slice(-400))}`,
    );
    const summary = JSON.stringify(output.slice(-400));
    assert.ok(output.includes(`SYTUI_STATUS:${status}:`), summary);
    assert.ok(output.includes("SYTUI_TERMIOS:yes"), `termios not restored: ${summary}`);
    assert.ok(output.includes(LEAVE_ALT), `the alternate screen was not left: ${summary}`);
    assertReportsOff(output, summary, ["1004"]);
  });
}

test("the answers of a terminal that got slow do not reach the shell", testOptions, async (t) => {
  assert.ok(nodePty, "node-pty is required");
  // What is still to come after the app is typed into this.
  const shell =
    'let left = ""; process.stdin.setRawMode(true).on("data", (typed) => (left += typed));' +
    'setTimeout(() => { console.log("LEFT:" + JSON.stringify(left) + ":"); process.exit(); }, 1500);';
  const { TMUX: _tmux, SSH_CONNECTION: _ssh, ...inherited } = process.env;
  const app = 'sh -c \'echo PID:$$:; exec "$NODE" "$CHILD"\'';
  const command = `${app}; exec "$NODE" -e "$SHELL_CODE"`;
  const terminal = nodePty.spawn("sh", ["-c", command], {
    cols: 60,
    rows: 20,
    cwd: fileURLToPath(new URL("../../..", import.meta.url)),
    env: {
      ...inherited,
      TERM: "xterm-ghostty",
      NODE: process.execPath,
      CHILD: fileURLToPath(new URL("./tmux-late-size-pty-child.mjs", import.meta.url)),
      SHELL_CODE: shell,
      NOTES: "[10]",
      FOOTER: JSON.stringify({ rows: 3, footerHeight: 3 }),
      LIMIT_MS: "60000",
    },
    name: "xterm-ghostty",
  });
  let output = "";
  let asked = "";
  let delay = 0;
  terminal.onData((chunk) => {
    output += chunk;
    asked += chunk;
    const question = new RegExp(
      String.raw`\x1b\[(?:(>q)|(9999;9999H\x1b\[6n)|(6n)|(5n)|(c))`,
      "gu",
    );
    let answers = "";
    let end = 0;
    for (const match of asked.matchAll(question)) {
      end = match.index + match[0].length;
      const which = match.slice(1).findIndex((group) => group !== undefined);
      answers += [
        "\u001bP>|ghostty 1.4.0\u001b\\",
        "\u001b[20;60R",
        "\u001b[3;4R",
        "\u001b[0n",
        "\u001b[?62;22c",
      ][which];
    }
    asked = asked.slice(end);
    if (answers !== "") setTimeout(() => terminal.write(answers), delay);
  });
  t.after(() => terminal.kill("SIGKILL"));
  const reached = (text) =>
    until(
      t.signal,
      () => output.includes(text),
      () => `no ${text}: ${JSON.stringify(output.slice(-600))}`,
    );
  await reached("input 2");
  // lint-tests-allow no-real-sleep: the app says nothing when it has read the answers to its first questions
  await new Promise((resolve) => setTimeout(resolve, 500));
  delay = 700;
  process.kill(Number(/PID:(\d+):/u.exec(output)[1]), "SIGUSR2");
  await reached("LEFT:");
  assert.match(output, /LEFT:"":/u);
});
