import { beforeEach, describe, expect, it, vi } from "vitest";
import { TextInputController } from "../../src/controllers/index.ts";

const segmentation = vi.hoisted(() => ({
  calls: 0,
  maximumInputLength: 0,
}));

type SegmentMethod = (this: Intl.Segmenter, text: string) => Intl.Segments;
const nativeSegment: unknown = Object.getOwnPropertyDescriptor(
  Intl.Segmenter.prototype,
  "segment",
)?.value;
if (!isSegmentMethod(nativeSegment)) throw new Error("Intl.Segmenter.segment is unavailable");

function isSegmentMethod(value: unknown): value is SegmentMethod {
  return typeof value === "function";
}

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

describe("TextInputController local editing budget", () => {
  beforeEach(() => {
    vi.spyOn(Intl.Segmenter.prototype, "segment").mockImplementation(function (
      this: Intl.Segmenter,
      text: string,
    ) {
      segmentation.calls += 1;
      segmentation.maximumInputLength = Math.max(segmentation.maximumInputLength, text.length);
      return Reflect.apply(nativeSegment, this, [text]);
    });
  });

  it("skips Unicode segmentation for an independent ASCII value", () => {
    segmentation.calls = 0;
    const value = "x".repeat(4_096);
    const controller = new TextInputController({ value, maxLength: 65_536 });

    expect(controller.snapshot.cursor).toBe(value.length);
    expect(segmentation.calls).toBe(0);
  });

  it("reuses cached boundaries for grapheme cursor navigation", () => {
    const value = "😀".repeat(1_024);
    const controller = new TextInputController({ value });
    segmentation.calls = 0;

    for (let index = 0; index < 128; index += 1) dispatch(controller, "ArrowLeft");

    expect(controller.snapshot.cursor).toBe(value.length - 256);
    expect(segmentation.calls).toBe(0);
  });

  it("keeps stable grapheme edits to one local segmentation per operation", () => {
    const controller = new TextInputController({
      value: "😀".repeat(1_024),
      maxLength: 65_536,
    });
    segmentation.calls = 0;
    segmentation.maximumInputLength = 0;

    dispatch(controller, "Home");
    const edits = 16;
    for (let index = 0; index < edits; index += 1) insert(controller, "x");
    dispatch(controller, "Home");
    for (let index = 0; index < edits; index += 1) dispatch(controller, "Delete");

    expect(controller.snapshot.value).toBe("😀".repeat(1_024));
    expect(controller.snapshot.cursor).toBe(0);
    expect(segmentation.calls).toBe(edits + 1);
    expect(segmentation.maximumInputLength).toBeLessThanOrEqual(8);
  });
});
