import { describe, expect, it } from "vitest";

import type { NativeFrameSnapshot } from "@sytui/host-node";
import { TextSelectionController } from "@sytui/controllers";

import { updateSelectionFrame } from "../src/component-renderer-selection.ts";

describe("component renderer selection frame admission", () => {
  it("checks profile agreement before changing the controller", () => {
    const controller = new TextSelectionController();
    let notifications = 0;
    controller.subscribe(() => {
      notifications += 1;
    });
    const frame = nativeFrame();
    const commit = { applied: { nativeFrame: frame } };
    const semantic = { unicodeProfile: "sytui-unicode-17-narrow-v1" as const };

    expect(() =>
      updateSelectionFrame(
        controller,
        { applied: { nativeFrame: { ...frame, unicodeProfile: "sytui-unicode-17-cjk-wide-v1" } } },
        semantic,
      ),
    ).toThrow(/does not match/);
    expect(controller.frame).toBeNull();
    expect(notifications).toBe(0);

    updateSelectionFrame(controller, commit, semantic);
    expect(controller.frame?.unicodeProfile).toBe("sytui-unicode-17-narrow-v1");
    expect(notifications).toBe(1);
  });
});

function nativeFrame(): NativeFrameSnapshot {
  return {
    frameHash: "1",
    unicodeProfile: "sytui-unicode-17-narrow-v1",
    columns: 1,
    rows: 1,
    spans: [
      {
        id: "1",
        row: 0,
        column: 0,
        width: 1,
        text: "a",
        styleId: "0",
        sourceStart: null,
        sourceEnd: null,
        sourceNode: null,
      },
    ],
    cells: [
      {
        kind: "head",
        spanId: "1",
        headOffset: null,
        styleId: "0",
        selectable: true,
      },
    ],
    cursor: null,
  };
}
