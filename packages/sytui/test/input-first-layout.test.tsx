import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Input } from "../src/components/index.ts";
import { render, type RenderResult } from "../src/testing.ts";
import { TestOutputStream } from "../src/testing-streams.ts";

const LONG = "the quick brown fox jumps over the lazy dog";

let mounted: RenderResult | null = null;

describe("a focused field whose value is longer than its box", () => {
  afterEach(async () => {
    vi.restoreAllMocks();
    await mounted?.unmount();
    mounted = null;
  });

  it.each([
    ["raw", "cell"],
    ["raw", "kitty"],
    ["library", "cell"],
    ["library", "kitty"],
  ] as const)("shows the end and the caret at once: %s input, %s route", async (kind, renderer) => {
    const snapshot = vi.spyOn(TestOutputStream.prototype, "snapshot");
    const props = { autoFocus: true, defaultValue: LONG, className: "w-[20ch]" };
    mounted = await render(
      kind === "raw" ? createElement("input", props) : createElement(Input, props),
      { columns: 40, rows: 8, renderer },
    );
    const lines = mounted.frame().split("\n");
    const row = lines.findIndex((line) => line.includes("lazy dog"));
    expect(row, mounted.frame()).toBeGreaterThanOrEqual(0);
    mounted.ansi();
    expect(snapshot.mock.results.at(-1)?.value).toMatchObject({
      cursor: { visible: true, row, column: lines[row]!.indexOf("dog") + 3 },
    });
  });
});
