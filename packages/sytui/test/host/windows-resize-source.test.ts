import { EventEmitter } from "node:events";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { createWindowsResizeSource } from "../../src/host/resize-source.ts";

/** Like a Node console stream: it learns a new size, and says so, only when asked to read it. */
class ConsoleOutput extends EventEmitter {
  columns = 120;
  rows = 40;
  window = { columns: 120, rows: 40 };
  reads = 0;
  write(): boolean {
    return true;
  }
  _refreshSize(): void {
    this.reads += 1;
    if (this.window.columns === this.columns && this.window.rows === this.rows) return;
    Object.assign(this, this.window);
    this.emit("resize");
  }
}

const listener = (): void => undefined;

describe("Windows resize source", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  test("a silent console resize reaches the stream's listeners until the source is released", () => {
    const output = new ConsoleOutput();
    const sizes: string[] = [];
    output.on("resize", () => sizes.push(`${output.columns}x${output.rows}`));
    const source = createWindowsResizeSource(output);
    source.on("SIGWINCH", listener);
    vi.advanceTimersByTime(1000);
    expect(sizes).toEqual([]);
    output.window = { columns: 52, rows: 16 };
    vi.advanceTimersByTime(1000);
    expect(sizes).toEqual(["52x16"]);

    source.removeListener("SIGWINCH", listener);
    const reads = output.reads;
    output.window = { columns: 98, rows: 29 };
    vi.advanceTimersByTime(1000);
    expect(output.reads).toBe(reads);
    expect(sizes).toEqual(["52x16"]);
  });
});
