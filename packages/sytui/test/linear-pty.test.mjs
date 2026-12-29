import assert from "node:assert/strict";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { supportsCanonicalNodeVersion } from "../../../scripts/release/release-package-contract.mjs";
import { ptySupport } from "./pty/node-pty-test-helper.mjs";

const { nodePty, skip } = await ptySupport(supportsCanonicalNodeVersion(process.versions.node));
const child = fileURLToPath(new URL("./linear-pty-child.mjs", import.meta.url));
const quote = (value) => `'${value.replaceAll("'", "'\\''")}'`;

test(
  "a linear app takes and echoes each key as typed and restores the terminal",
  { skip, timeout: 60_000 },
  async (t) => {
    assert.ok(nodePty, "node-pty is required");
    const command = `before=$(stty -g); ${quote(process.execPath)} ${quote(child)}; result=$?; after=$(stty -g); [ "$before" = "$after" ] && printf 'TERMIOS_RESTORED\\n'; exit "$result"`;
    const terminal = nodePty.spawn("sh", ["-c", command], {
      cols: 40,
      rows: 24,
      env: { ...process.env, TERM: "xterm-256color" },
      name: "xterm-256color",
    });
    let output = "";
    let typed = false;
    const { promise, resolve, reject } = Promise.withResolvers();
    t.signal.addEventListener("abort", () =>
      reject(new Error(`PTY stalled: ${JSON.stringify(output)}`)),
    );
    terminal.onData((chunk) => {
      output += chunk;
      if (typed || !output.includes("Prompt, textbox")) return;
      typed = true;
      // No newline after `a`: a terminal still in line mode would hold it back.
      terminal.write("a");
    });
    let entered = false;
    terminal.onData(() => {
      if (entered || !output.includes("Prompt: a")) return;
      entered = true;
      terminal.write("\r");
    });
    terminal.onExit(({ exitCode }) => resolve(exitCode));
    try {
      assert.equal(await promise, 0, JSON.stringify(output));
    } finally {
      terminal.kill();
    }
    assert.match(output, /keys:a,Enter;/u);
    assert.doesNotMatch(output, /Prompt: aa/u);
    assert.match(output, /raw-after:false;/u);
    assert.match(output, /TERMIOS_RESTORED/u);
  },
);
