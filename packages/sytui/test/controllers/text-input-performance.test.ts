import { beforeEach, describe, expect, it } from "vitest";
import { TextInputController } from "../../src/controllers/index.ts";
import { spyOnSegmentation, type SegmentationStats } from "../support/spies.ts";

const segmentation: SegmentationStats = { calls: 0, maximumInputLength: 0 };

function dispatch(
  controller: TextInputController,
  input: "Home" | "Delete" | "Backspace" | "ArrowLeft",
): void {
  const result = controller.dispatch({ kind: "keyboard", key: input });
  if (!result.ok) throw new Error(`unexpected controller failure: ${result.error.code}`);
}

function insert(controller: TextInputController, text: string): void {
  const result = controller.dispatch({ kind: "command", commandId: "input.insert", text });
  if (!result.ok) throw new Error(`unexpected controller failure: ${result.error.code}`);
}

describe("TextInputController long-value editing budget", () => {
  beforeEach(() => {
    spyOnSegmentation(segmentation);
  });

  it("skips Unicode segmentation for an independent ASCII value", () => {
    segmentation.calls = 0;
    const value = "x".repeat(65_000);
    const controller = new TextInputController({ value, maxLength: 65_536 });

    expect(controller.snapshot.cursor).toBe(value.length);
    expect(segmentation.calls).toBe(0);
  });

  it("reuses cached boundaries for long-value cursor navigation", () => {
    const value = "😀".repeat(16_384);
    const controller = new TextInputController({ value });
    segmentation.calls = 0;

    for (let index = 0; index < 1_024; index += 1) dispatch(controller, "ArrowLeft");

    expect(controller.snapshot.cursor).toBe(value.length - 2_048);
    expect(segmentation.calls).toBe(0);
  });

  it("keeps long ASCII edits off the Unicode segmentation path", () => {
    const value = "x".repeat(65_000);
    const controller = new TextInputController({ value, maxLength: 65_536 });
    segmentation.calls = 0;
    segmentation.maximumInputLength = 0;

    dispatch(controller, "Home");
    for (let index = 0; index < 128; index += 1) insert(controller, "y");
    dispatch(controller, "Home");
    for (let index = 0; index < 128; index += 1) dispatch(controller, "Delete");

    expect(controller.snapshot.value).toBe(value);
    expect(controller.snapshot.cursor).toBe(0);
    expect(segmentation.calls).toBe(0);
  });

  it("keeps stable grapheme edits to one local segmentation per operation", () => {
    const controller = new TextInputController({
      value: "😀".repeat(16_384),
      maxLength: 65_536,
    });
    segmentation.calls = 0;
    segmentation.maximumInputLength = 0;

    dispatch(controller, "Home");
    const edits = 128;
    for (let index = 0; index < edits; index += 1) insert(controller, "x");
    dispatch(controller, "Home");
    for (let index = 0; index < edits; index += 1) dispatch(controller, "Delete");

    expect(controller.snapshot.value).toBe("😀".repeat(16_384));
    expect(controller.snapshot.cursor).toBe(0);
    expect(segmentation.calls).toBe(edits + 1);
    expect(segmentation.maximumInputLength).toBeLessThanOrEqual(8);
  });

  it("keeps grapheme-aware backspace edits local after a long prefix", () => {
    const controller = new TextInputController({
      value: `${"😀".repeat(8_192)}${"👨‍👩‍👧‍👦".repeat(512)}`,
      maxLength: 65_536,
    });
    segmentation.calls = 0;
    segmentation.maximumInputLength = 0;

    dispatch(controller, "Home");
    // Backspace takes one code point of such a cluster: first the accent, then its letter
    // (`backspaceStart` in `text-input-graphemes.ts`).
    const accented = "e\u0301";
    for (let index = 0; index < 64; index += 1) insert(controller, accented);
    for (let index = 0; index < 64 * accented.length; index += 1) dispatch(controller, "Backspace");

    expect(controller.snapshot.value).toBe(`${"😀".repeat(8_192)}${"👨‍👩‍👧‍👦".repeat(512)}`);
    expect(controller.snapshot.cursor).toBe(0);
    // One for each edit, and a second for each accent taken: its own cluster changed, so the one
    // before it is looked at too. The first cluster has none before it.
    expect(segmentation.calls).toBe(64 + 64 * accented.length + 63);
    expect(segmentation.maximumInputLength).toBeLessThanOrEqual(16);
  });
});
