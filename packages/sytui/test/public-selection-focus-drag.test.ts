import { describe, expect, it } from "vitest";
import { TextSelectionController } from "../src/controllers/index.ts";
import type { NativeFrameSnapshot } from "../src/host/index.ts";
import { nativeFrameSnapshot } from "../src/host/native-frame.ts";
import { publicSelectionOptions } from "../src/native-public-bridge.ts";

function rowFrame(text: string): NativeFrameSnapshot {
  const spans = Array.from(text, (character, column) => ({
    id: String(column + 1),
    row: 0,
    column,
    width: 1,
    text: character,
    selectable: true,
    selected: false,
    sourceEnd: null,
    sourceNode: null,
    sourceStart: null,
    styleId: "0",
  }));
  return {
    frameHash: text,
    unicodeProfile: "sytui-unicode-17-narrow-v1",
    columns: text.length,
    rows: 1,
    spans,
    cells: spans.map((span) => ({
      kind: "head" as const,
      spanId: span.id,
      headOffset: null,
      selectable: true,
      selected: false,
      styleId: "0",
    })),
    cursor: null,
  };
}

function frameCallback(
  controller: TextSelectionController,
  source: { current: unknown },
): (frame: NativeFrameSnapshot | null) => void {
  const options = publicSelectionOptions(controller, { getSnapshot: () => source.current });
  const { selectionFrame } = options;
  if (selectionFrame === undefined) throw new Error("selection frame callback is unavailable");
  return (frame) => selectionFrame(frame, undefined);
}

const press = { action: "press", button: "primary", column: 1, row: 0 } as const;
const move = { action: "move", button: "primary", column: 4, row: 0 } as const;

describe("public selection frame delivery during a drag", () => {
  it("keeps a drag alive across frames that do not follow a source update", () => {
    const controller = new TextSelectionController();
    const source = { current: "state-1" };
    const deliver = frameCallback(controller, source);
    deliver(rowFrame("alpha-one"));
    controller.dispatchPointer(press);
    // A focus or hover republication of the same scene state.
    deliver(rowFrame("alpha-one"));

    expect(controller.snapshot.dragging).toBe(true);
    controller.dispatchPointer(move);
    expect(controller.copy()).toBe("lpha");
  });

  it("ends the drag when the frame follows an actual source update", () => {
    const controller = new TextSelectionController();
    const source = { current: "state-1" };
    const deliver = frameCallback(controller, source);
    deliver(rowFrame("alpha-one"));
    controller.dispatchPointer(press);
    source.current = "state-2";
    deliver(rowFrame("alpha-one"));

    expect(controller.snapshot.dragging).toBe(false);
  });

  it("adopts the latest frame once no drag is in progress", () => {
    const controller = new TextSelectionController();
    const source = { current: "state-1" };
    const deliver = frameCallback(controller, source);
    deliver(rowFrame("alpha-one"));
    deliver(rowFrame("beta"));

    expect(controller.frame?.columns).toBe(4);
  });

  it("has no selection frame once native dropped the tables of the delivered frame", () => {
    const controller = new TextSelectionController();
    const deliver = frameCallback(controller, { current: "state-1" });
    const header = {
      frameHash: "9",
      unicodeProfile: "sytui-unicode-17-narrow-v1",
      columns: 3,
      rows: 1,
      cursor: null,
    };
    deliver(nativeFrameSnapshot(header, "native-fixture.node", () => null));

    expect(controller.frame).toBeNull();
    controller.dispatchPointer(press);
    expect(controller.snapshot.dragging).toBe(false);
  });
});

describe("public selection marking", () => {
  it("marks nothing for a press that has not moved", () => {
    const controller = new TextSelectionController();
    const source = { current: "state-1" };
    const options = publicSelectionOptions(controller, { getSnapshot: () => source.current });
    frameCallback(controller, source)(rowFrame("alpha-one"));

    controller.dispatchPointer(press);
    controller.dispatchPointer({ ...press, action: "release" });
    expect(options.selection?.()).toBeUndefined();

    controller.dispatchPointer({ ...press, column: 2 });
    controller.dispatchPointer({ ...move, action: "release" });
    expect(options.selection?.()).toEqual({
      anchor: { column: 2, row: 0 },
      extent: { column: 4, row: 0 },
    });
  });

  it("leaves the copy key alone after a plain click", () => {
    const controller = new TextSelectionController();
    frameCallback(controller, { current: "state-1" })(rowFrame("alpha-one"));
    controller.dispatchPointer(press);
    controller.dispatchPointer({ ...press, action: "release" });

    const copyKey = { key: "c", modifiers: ["control"] };
    expect(controller.dispatchKeyboard(copyKey).handled).toBe(false);
  });

  it.each([
    ["a double click", [press, { ...press, action: "release" }, press], { from: 0, to: 4 }],
    [
      "a shift-click",
      [press, { ...press, action: "release" }, { ...press, column: 4, modifiers: ["shift"] }],
      { from: 1, to: 4 },
    ],
  ] as const)("marks the text of %s", (_name, gesture, { from, to }) => {
    const controller = new TextSelectionController();
    const source = { current: "state-1" };
    const options = publicSelectionOptions(controller, { getSnapshot: () => source.current });
    frameCallback(controller, source)(rowFrame("alpha-one"));

    for (const event of gesture) controller.dispatchPointer(event);

    expect(options.selection?.()).toEqual({
      anchor: { column: from, row: 0 },
      extent: { column: to, row: 0 },
    });
  });
});
