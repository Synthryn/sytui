import assert from "node:assert/strict";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { ptySupport } from "./pty/node-pty-test-helper.mjs";
import { supportsCanonicalNodeVersion } from "../../../scripts/release/release-package-contract.mjs";
import { until } from "./support/until.mjs";
import {
  createOwnedDirectory,
  removeOwnedDirectory,
} from "../../../scripts/release/owned-temporary-directory.mjs";

const CHILD = fileURLToPath(new URL("./link-open-pty-child.mjs", import.meta.url));
const { nodePty, skip } = await ptySupport(supportsCanonicalNodeVersion(process.versions.node));

test(
  "one click on an OSC 8 link hands its address to the desktop opener once",
  { skip },
  async (t) => {
    const directory = createOwnedDirectory("sytui-link-open-");
    t.after(() => removeOwnedDirectory(directory));
    const log = join(directory, "opened");
    // Stand-ins for the desktop's opener, which write down what they were given.
    for (const name of ["open", "xdg-open"]) {
      writeFileSync(join(directory, name), `#!/bin/sh\necho "$1" >> '${log}'\n`);
      chmodSync(join(directory, name), 0o755);
    }
    const { SSH_TTY: _tty, SSH_CONNECTION: _connection, SSH_CLIENT: _client, ...env } = process.env;
    const terminal = nodePty.spawn(process.execPath, [CHILD], {
      cols: 40,
      rows: 10,
      env: { ...env, TERM: "xterm-256color", PATH: `${directory}${delimiter}${env.PATH}` },
      name: "xterm-256color",
    });
    let output = "";
    let exited = false;
    terminal.onData((data) => (output += data));
    terminal.onExit(() => (exited = true));
    t.after(() => exited || terminal.kill());
    const tail = () => JSON.stringify(output.slice(-600));
    await until(t.signal, () => output.includes("there"), tail);
    assert.ok(output.includes("\u001b]8;"), "the terminal was given the hyperlink");
    terminal.write("\u001b[<0;1;1M\u001b[<0;1;1m");
    await until(t.signal, () => existsSync(log), tail);
    terminal.write("\u0003");
    await until(t.signal, () => exited, tail);
    assert.equal(readFileSync(log, "utf8"), "https://a.example/\n");
  },
);
