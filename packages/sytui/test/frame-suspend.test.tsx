import { EventEmitter } from "node:events";
import { setImmediate } from "node:timers/promises";
import { describe, expect, it } from "vitest";
import { run } from "../src/index.ts";
import { TestInputStream, TestOutputStream } from "../src/testing-streams.ts";

/** A terminal that can be told to hold what it is sent until it drains. */
class HoldingOutput extends TestOutputStream {
  text = "";
  holds = false;
  held = false;

  override write(...arguments_: unknown[]): boolean {
    const [chunk] = arguments_;
    this.text += chunk instanceof Uint8Array ? new TextDecoder().decode(chunk) : String(chunk);
    super.write(...arguments_);
    this.held ||= this.holds;
    return !this.holds;
  }

  drain(): void {
    this.holds = false;
    this.emit("drain");
  }
}

function open() {
  const signals = new EventEmitter();
  const input = new TestInputStream(40, 6);
  const output = new HoldingOutput(40, 6);
  const handle = run(<span>before</span>, {
    advanced: {
      input,
      output,
      remote: false,
      environment: { inputIsTTY: true, outputIsTTY: true, term: "xterm-256color" },
      interrupts: {
        jobControl: true,
        jobControlSource: signals,
        // As the real stop: it returns once the process is continued.
        jobControlStop: () => void signals.emit("SIGCONT"),
      },
    },
  });
  return { handle, output, stop: () => void signals.emit("SIGTSTP") };
}

describe("Ctrl+Z while a frame is under way", () => {
  it.each([0, 1, 2, 3, 4, 5, 6, 8, 12])(
    "brings the app back, %i turns into the frame",
    async (turns) => {
      const { handle, output, stop } = open();
      await handle.whenIdle();
      handle.rerender(<span>during</span>);
      for (let turn = 0; turn < turns; turn += 1) await setImmediate();
      stop();
      await handle.whenIdle();
      output.text = "";
      handle.rerender(<span>after</span>);
      await handle.whenIdle();
      expect(output.text).toContain("after");
      handle.exit();
      await expect(handle.waitUntilExit()).resolves.toMatchObject({ outcome: "closed" });
    },
  );

  it("brings the app back when the terminal had not taken the frame yet", async () => {
    const { handle, output, stop } = open();
    await handle.whenIdle();
    output.holds = true;
    handle.rerender(<span>during</span>);
    while (!output.held) await setImmediate();
    stop();
    output.drain();
    await handle.whenIdle();
    output.text = "";
    handle.rerender(<span>after</span>);
    await handle.whenIdle();
    expect(output.text).toContain("after");
    handle.exit();
    await expect(handle.waitUntilExit()).resolves.toMatchObject({ outcome: "closed" });
  });
});
