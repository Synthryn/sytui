import assert from "node:assert/strict";
import { createTerminalModel } from "../../../examples/sytui-showcase/test/terminal-model.mjs";

const quote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
export async function assertConfirmDialogPty(nodePty, child, runtime = process.execPath) {
  const command = `before=$(stty -g); ${quote(runtime)} ${quote(child)}; result=$?; after=$(stty -g); [ "$before" = "$after" ] && printf '\\nTERMIOS_RESTORED\\n'; exit "$result"`;
  const terminal = nodePty.spawn("sh", ["-c", command], {
    cols: 20,
    rows: 24,
    env: { ...process.env, TERM: "xterm-256color" },
    name: "xterm-256color",
  });
  const screen = createTerminalModel(20, 24);
  let output = "";
  let phase = "ready";
  let exited = false;
  let escapeAt = 0;
  let cancellationTimeout;
  try {
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error(`PTY stalled in ${phase}: ${JSON.stringify(output)}`)),
        12000,
      );
      terminal.onData((chunk) => {
        try {
          output += chunk;
          screen.replay(chunk);
          const visible = screen.snapshot().join("\n");
          if (phase === "ready" && output.includes("sytui-confirm:ready\u0007")) {
            assert.match(visible, /ready/u);
            phase = "open";
            terminal.write("o");
          } else if (phase === "open" && output.includes("sytui-confirm:open\u0007")) {
            assert.match(visible, /Apply change\?/u);
            phase = "cancel";
            escapeAt = performance.now();
            cancellationTimeout = setTimeout(() => {
              clearTimeout(timeout);
              reject(new Error("Escape did not cancel the dialog within 1000ms"));
            }, 1000);
            terminal.write("\u001b");
          } else if (phase === "cancel" && output.includes("sytui-confirm:cancelled\u0007")) {
            clearTimeout(cancellationTimeout);
            assert.ok(performance.now() - escapeAt <= 1000, "Escape cancellation exceeded 1000ms");
            assert.match(visible, /cancelled/u);
            assert.doesNotMatch(visible, /Apply change\?/u);
            phase = "quit";
            terminal.write("q");
          }
        } catch (cause) {
          clearTimeout(timeout);
          clearTimeout(cancellationTimeout);
          reject(cause);
        }
      });
      terminal.onExit(({ exitCode, signal }) => {
        exited = true;
        clearTimeout(timeout);
        clearTimeout(cancellationTimeout);
        try {
          assert.equal(exitCode, 0, output);
          assert.equal(signal, 0, output);
          assert.equal(phase, "quit", output);
          assert.match(output, /TERMIOS_RESTORED/u);
          for (const sequence of [
            "\u001b[?1049l",
            "\u001b[?25h",
            "\u001b[?1002l",
            "\u001b[?1006l",
            "\u001b[?2004l",
          ])
            assert.ok(output.includes(sequence), JSON.stringify(sequence));
          resolve();
        } catch (cause) {
          reject(cause);
        }
      });
    });
  } finally {
    clearTimeout(cancellationTimeout);
    if (!exited) terminal.kill();
  }
}
