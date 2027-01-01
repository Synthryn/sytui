import { spawnSync } from "node:child_process";
import { chmodSync } from "node:fs";

// Importing `node:process` or the package would create the streams before this.
// While the terminal cannot be opened a second time, Node's streams stand on the descriptors
// themselves, and the one of stderr is no terminal once it is held.
const { stdout } = spawnSync("tty", { stdio: ["inherit", "pipe", "ignore"] });
const terminal = stdout.toString().trim();
chmodSync(terminal, 0);
if (Reflect.get(process.stderr, "_handle").fd !== 2)
  throw new Error("stderr got its own descriptor");
chmodSync(terminal, 0o600);

const { createElement } = await import("react");
const { run, useApp, useRenderContext } = await import("@synthryn/sytui");

/** Stands in for stopping the process. */
function jobControlStop() {
  setTimeout(() => process.kill(process.pid, "SIGCONT"), 200);
}

function Screen() {
  const app = useApp();
  const { columns } = useRenderContext().viewport;
  const onKeyDown = ({ key }) => {
    if (key === "s") app.suspend();
    if (key === "q") app.exit();
    if (key === "l") {
      // Until the next key, which the borrower reads.
      void app.withTerminal(() =>
        spawnSync("sh", ["-c", "echo lent; read key"], { stdio: "inherit" }),
      );
    }
  };
  return createElement("view", { autoFocus: true, focusable: true, onKeyDown }, `wide-${columns}.`);
}

const handle = run(createElement(Screen), {
  advanced: {
    interrupts: { jobControl: true, jobControlStop },
    screenMode: process.env.SYTUI_TEST_HELD,
  },
});
await handle.waitUntilExit();
