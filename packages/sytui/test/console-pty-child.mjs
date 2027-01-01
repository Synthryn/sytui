import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import process from "node:process";
import { createElement, useEffect, useState } from "react";

// A small app on the terminal it is started in. What it finds goes into the file `RESULT`, because
// the terminal shows its screen.
const { FOLDER = "", MODE = "", RESULT = "" } = process.env;

const loaded = [];
registerHooks({
  load: (url, context, next) => {
    const name = /\/dist\/console\/(.+)\.js/u.exec(url)?.[1];
    if (name !== undefined) loaded.push(name);
    return next(url, context);
  },
});

const printer = globalThis.console;
const before = { ...printer };
const { run, useApp } = await import("../dist/index.js");
if (FOLDER !== "") {
  const { consoleFolder } = await import("../dist/console/folder.js");
  consoleFolder.current = FOLDER;
}

function finish(result) {
  writeFileSync(RESULT, JSON.stringify(result));
}

function Report() {
  const app = useApp();
  useEffect(() => {
    const wrapped = Object.entries(before).some(([name, method]) => printer[name] !== method);
    const servers = process.getActiveResourcesInfo().filter((name) => name.includes("Server"));
    finish({ loaded, wrapped, servers });
    app.exit();
  }, [app]);
  return createElement("div", null, "report");
}

/** Ends once three keys came. */
function Keys() {
  const app = useApp();
  const [keys, setKeys] = useState("");
  useEffect(() => {
    if (keys.length < 3) return;
    finish(keys);
    app.exit();
  }, [app, keys]);
  return createElement(
    "div",
    { tabIndex: 0, autoFocus: true, onKeyDown: (event) => setKeys((typed) => typed + event.key) },
    keys,
  );
}

/** Prints, and stays until `SIGUSR2`. */
function Prints() {
  useEffect(() => {
    printer.log("from the app", { count: 1 });
    process.stdout.write("raw line\n");
    process.stderr.write("raw error\n");
    finish("ready");
  }, []);
  return createElement("div", null, "prints");
}

/** Prints what its password field holds, also through a child and without a line end; then clears it. */
function Clears() {
  const [password, setPassword] = useState("swordfish77");
  useEffect(() => {
    if (password === "") return;
    process.stderr.write(`tried ${password}\n`);
    spawnSync("sh", ["-c", 'echo "child tried $0" >&2', password], { stdio: "inherit" });
    process.stdout.write(`asking ${password}`);
    process.stderr.write(`asking ${password}`);
    setPassword("");
  }, [password]);
  return createElement("input", { type: "password", "aria-label": "Password", value: password });
}

if (MODE === "clears") {
  const handle = run(createElement(Clears), {
    advanced: {
      interrupts: {
        jobControl: true,
        // Stands in for stopping the process.
        jobControlStop: () => finish("suspended"),
      },
    },
  });
  await handle.whenIdle();
  // The one signal stops the app and the other ends it.
  process.once("SIGUSR2", () => handle.exit());
  finish(FOLDER === "" ? { loaded } : "cleared");
  if (FOLDER === "") handle.exit();
}
if (MODE === "report") run(createElement(Report));
if (MODE === "keys") run(createElement(Keys));
if (MODE === "quit") {
  const handle = run(createElement(Prints));
  handle.exit();
  await handle.waitUntilExit();
  finish("ended");
}
if (MODE === "prints" || MODE === "two") {
  const first = run(createElement(Prints), { id: "first" });
  process.once("SIGUSR2", () => first.exit());
  // Ends without closing the app, as `process.exit` in an app does.
  process.once("SIGUSR1", () => process.exit(0));
}
if (MODE === "two") {
  const { TestInputStream, TestOutputStream } = await import("../dist/testing-streams.js");
  const second = run(createElement("div", null, "second"), {
    id: "second",
    advanced: {
      input: new TestInputStream(40, 6),
      output: new TestOutputStream(40, 6),
      remote: true,
      interrupts: { signalPolicy: "caller" },
      environment: {
        inputIsTTY: true,
        outputIsTTY: true,
        route: "ssh",
        term: "xterm-256color",
        dimensions: { columns: 40, rows: 6 },
      },
    },
  });
  await second.whenIdle();
  finish("both ready");
}
