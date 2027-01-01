import assert from "node:assert/strict";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { ptySupport } from "./pty/node-pty-test-helper.mjs";
import { supportsCanonicalNodeVersion } from "../../../scripts/release/release-package-contract.mjs";
import { until } from "./support/until.mjs";

const CHILD = fileURLToPath(new URL("./unread-size-pty-child.mjs", import.meta.url));

const pty = await ptySupport(supportsCanonicalNodeVersion(process.versions.node));
const { nodePty } = pty;
// The child takes the right to open the terminal away from itself, which root cannot.
const skip = pty.skip || (process.getuid?.() === 0 && "root can open every terminal");

// Node reads the size of its stderr at every resize, and here stderr is a file while it is held.
for (const screenMode of ["alternate-screen", "split-footer"]) {
  test(
    `an app whose stderr has no size follows every resize (${screenMode})`,
    { skip },
    async (t) => {
      const terminal = nodePty.spawn(process.execPath, [CHILD], {
        cols: 100,
        rows: 24,
        cwd: fileURLToPath(new URL("../../..", import.meta.url)),
        env: { ...process.env, TERM: "xterm-256color", SYTUI_TEST_HELD: screenMode },
        name: "xterm-256color",
      });
      let output = "";
      let exit = null;
      terminal.onData((chunk) => {
        output += chunk;
      });
      terminal.onExit((status) => {
        exit = status;
      });
      t.after(() => {
        if (exit === null) terminal.kill("SIGKILL");
      });
      /** Waits for `text` in what comes after `act`. */
      const shows = async (text, act = () => undefined) => {
        const before = output.length;
        act();
        await until(
          t.signal,
          () => exit !== null || output.slice(before).includes(text),
          () => `no ${text}: ${JSON.stringify(output.slice(before).slice(-600))}`,
        );
        assert.equal(exit, null, `the app ended: ${JSON.stringify(output.slice(-600))}`);
      };

      await shows("wide-100.");
      await shows("wide-90.", () => terminal.resize(90, 24));
      await shows("wide-90.", () => terminal.write("s"));
      await shows("wide-80.", () => terminal.resize(80, 24));
      await shows("lent", () => terminal.write("l"));
      await shows("wide-70.", () => {
        terminal.resize(70, 24);
        terminal.write("\r");
      });
      await shows("wide-60.", () => terminal.resize(60, 24));
      terminal.write("q");
      await until(
        t.signal,
        () => exit !== null,
        () => `no exit: ${JSON.stringify(output.slice(-600))}`,
      );
      assert.equal(exit.exitCode, 0);
      assert.ok(!output.includes("getWindowSize"), "the failure was printed");
    },
  );
}
