import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { ptySupport } from "./pty/node-pty-test-helper.mjs";
import { supportsCanonicalNodeVersion } from "../../../scripts/release/release-package-contract.mjs";
import { until } from "./support/until.mjs";

const CHILD = fileURLToPath(new URL("./console-pty-child.mjs", import.meta.url));
const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const FOLDER_MODULE = new URL("../dist/console/folder.js", import.meta.url).href;
const ROOT = fileURLToPath(new URL("../../..", import.meta.url));

const { nodePty, skip } = await ptySupport(supportsCanonicalNodeVersion(process.versions.node));

// The terminal, link or multiplexer around the test run would choose the route.
const INHERITED = Object.fromEntries(
  Object.entries(process.env).filter(
    ([name]) => !/^(?:CI$|NO_COLOR$|REX_|SSH_|SYTUI_|TERM_PROGRAM|TMUX)/u.test(name),
  ),
);

/** A folder for running apps, never the user's own, and what a test starts there. */
function scene(t) {
  const root = mkdtempSync(join(tmpdir(), "sytui-con-"));
  const folder = join(root, "apps");
  const result = join(root, "result.json");
  const preload = join(root, "folder.mjs");
  writeFileSync(
    preload,
    `import { consoleFolder } from ${JSON.stringify(FOLDER_MODULE)};\n` +
      `consoleFolder.current = ${JSON.stringify(folder)};\n`,
  );
  const running = new Set();
  t.after(() => {
    for (const terminal of running) terminal.kill("SIGKILL");
    rmSync(root, { recursive: true });
  });

  function spawn(arguments_, environment) {
    const terminal = nodePty.spawn(process.execPath, arguments_, {
      cols: 60,
      rows: 10,
      cwd: ROOT,
      env: { ...INHERITED, TERM: "xterm-256color", ...environment },
      name: "xterm-256color",
    });
    running.add(terminal);
    let output = "";
    let code = null;
    terminal.onData((chunk) => {
      output += chunk;
    });
    terminal.onExit(({ exitCode }) => {
      running.delete(terminal);
      code = exitCode;
    });
    const shown = () => `it wrote ${JSON.stringify(output.slice(-2000))}`;
    return {
      terminal,
      shown,
      output: () => output,
      /** Waits for its end, which must be a good one. */
      ended: async () => {
        await until(t.signal, () => code !== null, shown);
        assert.equal(code, 0, shown());
      },
      /** Waits until the app said this in its result. */
      said: (expected) => until(t.signal, () => existsSync(result) && found() === expected, shown),
    };
  }

  /** What the app found; null while it is writing. */
  function found() {
    try {
      return JSON.parse(readFileSync(result, "utf8"));
    } catch {
      return null;
    }
  }

  return {
    root,
    folder,
    result,
    found,
    app: (mode, environment) =>
      spawn([CHILD, "--password=hunter2"], { MODE: mode, RESULT: result, ...environment }),
    on: { SYTUI_CONSOLE: "1", FOLDER: folder },
    files: () => readdirSync(folder).toSorted(),
    /** The app's own; the terminal may know that of a helper around it. */
    appPid: () => Number.parseInt(readdirSync(folder)[0], 10),
    /** A command on a terminal. */
    view: (arguments_, environment) =>
      spawn(["--import", preload, CLI, ...arguments_], environment),
    /** A command whose output is read. */
    sytui: (...arguments_) => {
      const { status, stdout, stderr } = spawnSync(
        process.execPath,
        ["--import", preload, CLI, ...arguments_],
        { encoding: "utf8", env: INHERITED },
      );
      return { status, stdout, stderr };
    },
  };
}

for (const environment of [{}, { SYTUI_CONSOLE: "0" }]) {
  test(
    `an app loads, wraps and opens nothing with ${JSON.stringify(environment)}`,
    { skip },
    async (t) => {
      const { app, found } = scene(t);
      const running = app("report", environment);

      await running.ended();

      assert.deepEqual(found(), { loaded: [], wrapped: false, servers: [] }, running.shown());
    },
  );
}

test("an app without a console loads nothing that could keep a password", { skip }, async (t) => {
  const { app, found } = scene(t);
  const running = app("clears", {});

  await running.ended();

  assert.deepEqual(found(), { loaded: [] }, running.shown());
});

test("an app has a console with SYTUI_CONSOLE=1", { skip }, async (t) => {
  const { app, found, files, on } = scene(t);
  const running = app("report", on);

  await running.ended();

  assert.equal(found()?.wrapped, true, running.shown());
  assert.deepEqual(files(), []);
});

test("an app is read by the commands while it runs", { skip }, async (t) => {
  const { app, appPid, folder, files, on, sytui } = scene(t);
  const running = app("prints", on);
  await running.said("ready");
  const pid = appPid();

  const apps = sytui("apps", "--json");
  const printed = sytui("console", "--json");

  assert.equal(apps.status, 0, `${apps.stderr}; ${running.shown()}`);
  const { app: name, pid: shownPid, command } = JSON.parse(apps.stdout);
  assert.deepEqual([name, shownPid], ["first", pid]);
  assert.ok(command.includes(CHILD), command);
  assert.doesNotMatch(
    apps.stdout + readFileSync(join(folder, `${pid}.json`), "utf8"),
    /hunter2|password/u,
  );
  const records = printed.stdout
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line));
  for (const [source, message] of [
    ["app", "from the app { count: 1 }"],
    ["stdout", "raw line"],
    ["stderr", "raw error"],
  ]) {
    const sources = records.filter((record) => record.message === message);
    assert.deepEqual(
      sources.map((record) => record.source),
      [source],
      `${message}: ${printed.stdout}${printed.stderr}`,
    );
  }

  process.kill(pid, "SIGUSR2");
  await running.ended();
  assert.deepEqual(files(), []);
});

test("an app leaves no file when its process exits under it", { skip }, async (t) => {
  const { app, appPid, files, on } = scene(t);
  const running = app("prints", on);
  await running.said("ready");
  const pid = appPid();
  assert.deepEqual(files(), [`${pid}.json`, `${pid}.sock`], running.shown());

  process.kill(pid, "SIGUSR1");
  await running.ended();

  assert.deepEqual(files(), []);
});

test(
  "an app is alone in the answers when another draws on its own streams",
  { skip },
  async (t) => {
    const { app, appPid, files, on, sytui } = scene(t);
    const running = app("two", on);
    await running.said("both ready");
    const pid = appPid();

    const answers = ["apps", "screen", "inspect", "frames"].map((name) => sytui(name, "--json"));

    assert.equal(answers[0].status, 0, `${answers[0].stderr}; ${running.shown()}`);
    assert.equal(JSON.parse(answers[0].stdout).app, "first");
    assert.ok(!JSON.stringify(answers).includes("second"), JSON.stringify(answers));
    assert.deepEqual(files(), [`${pid}.json`, `${pid}.sock`]);
  },
);

for (const { when, signals } of [
  { when: "stops", signals: ["SIGTSTP", "SIGCONT", "SIGUSR2"] },
  { when: "ends", signals: ["SIGUSR2"] },
]) {
  test(
    `an app that ${when} tells no password it printed while a field held it`,
    { skip },
    async (t) => {
      const { app, appPid, on, root, view } = scene(t);
      const log = join(root, "log.jsonl");
      const running = app("clears", { ...on, SYTUI_LOG: `warn,file=${log}` });
      await running.said("cleared");
      const pid = appPid();
      const viewer = view(["console", "--follow", "--json"], {});
      await until(t.signal, () => viewer.output().includes("tried <redacted>"), viewer.shown);

      for (const signal of signals) {
        process.kill(pid, signal);
        if (signal === "SIGTSTP") await running.said("suspended");
      }
      await running.ended();
      await viewer.ended();

      const printed = viewer.output().replaceAll("\r\n", "");
      assert.doesNotMatch(printed, /swordfish/u);
      assert.match(printed, /terminal\.held_stderr bytes=\d+"/u);
      assert.equal(printed.split("asking <redacted>").length, 3, printed);
      assert.match(readFileSync(log, "utf8"), /held_stderr.*child tried swordfish77/u);
    },
  );
}

test("an app gets the keys typed while its console is being opened", { skip }, async (t) => {
  const { app, found, on } = scene(t);
  const running = app("keys", on);
  running.terminal.write("abc");

  await running.ended();

  assert.equal(found(), "abc", running.shown());
});

test(
  "an app that is told to end before it started ends as without a console",
  { skip },
  async (t) => {
    const { app, found, files, on, result } = scene(t);
    await app("quit", on).ended();
    const withConsole = found();
    rmSync(result);

    await app("quit", {}).ended();

    assert.equal(withConsole, "ended");
    assert.equal(found(), "ended");
    assert.deepEqual(files(), []);
  },
);

test(
  "an app runs without a console where no folder can be made, and says so once",
  { skip },
  async (t) => {
    const { app, found, root } = scene(t);
    const closed = join(root, "closed");
    mkdirSync(closed);
    chmodSync(closed, 0o500);
    const log = join(root, "log.jsonl");
    const running = app("keys", {
      SYTUI_CONSOLE: "1",
      FOLDER: join(closed, "apps"),
      SYTUI_LOG: `warn,file=${log}`,
    });
    running.terminal.write("abc");

    await running.ended();

    assert.equal(found(), "abc", running.shown());
    const events = readFileSync(log, "utf8")
      .split("\n")
      .filter((line) => line.includes('"event":"sytui.console.'));
    assert.equal(events.length, 1, events.join("\n"));
    assert.match(events[0], /sytui\.console\.unavailable.*EACCES/u);
    assert.ok(!existsSync(join(closed, "apps")));
  },
);

test("the commands colour levels on a terminal unless NO_COLOR is set", { skip }, async (t) => {
  const { app, on, view } = scene(t);
  await app("prints", on).said("ready");

  const coloured = view(["console", "--source", "stderr"], {});
  const plain = view(["console", "--source", "stderr"], { NO_COLOR: "1" });
  await coloured.ended();
  await plain.ended();

  assert.ok(coloured.output().includes("\u001b[33mraw error\u001b[0m"), coloured.shown());
  assert.ok(plain.output().includes("raw error"), plain.shown());
  assert.ok(!plain.output().includes("\u001b"), plain.shown());
});
