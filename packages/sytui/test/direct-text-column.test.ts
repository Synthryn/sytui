import { describe, expect, it } from "vitest";
import { TextSelectionController } from "../src/controllers/index.ts";
import type { DirectPointerEvent } from "../src/direct-event-types.ts";
import type { InputInteractionReceipt, InputMouseEvent } from "../src/host/index.ts";
import { pressCommandId } from "../src/direct-interaction-props.ts";
import { nativeInputRecord } from "../src/host/native-input.ts";
import { createFixture, h } from "./direct-events-helpers.ts";
import { nativeHitTest } from "./host/native-interaction-fixtures.ts";

const WITNESS = {
  transaction: "1",
  sessionGeneration: "1",
  sceneRevision: "1",
  rootEpoch: "1",
  columns: 80,
  rows: 24,
};

const PRESSED: InputInteractionReceipt = {
  command: null,
  event: { type: "focus", focused: true, routeGeneration: "native-source" },
  handled: false,
  keyboard: null,
  pointer: null,
  route: "pointer",
  targetId: null,
  terminalFocused: true,
  viewport: null,
};

type Box = Readonly<{ column: number; row: number; width: number; height: number }>;

/** A commit in which `node` stands at `rect`. */
function commit(node: bigint, rect: Box) {
  return {
    ...WITNESS,
    geometry: {
      geometryHash: "1",
      witness: WITNESS,
      hitRegions: [],
      placements: [
        {
          node: String(node),
          generation: "1",
          owner: null,
          nativeNode: String(node),
          nativeOwner: null,
          rect,
          contentRect: rect,
          clippedRect: rect,
          scrollExtent: { width: rect.width, height: rect.height },
          scrollOffset: { columns: 0, rows: 0 },
          visible: true,
          isOverlay: false,
          zIndex: 0,
          sourceOrder: 0,
        },
      ],
    },
  };
}

/** A report of the first column as the native session gives it, on `target`. */
function report(
  target: bigint,
  action: "press" | "release",
  textColumn?: number,
  button: "primary" | "middle" = "primary",
) {
  const hitTest = { ...nativeHitTest(target, 1), column: 0, row: 0 };
  return nativeInputRecord(
    {
      sequence: "1",
      routeGeneration: "native-source",
      kind: "mouse",
      inputOffset: "0",
      target: hitTest.target,
      hitTestPresent: true,
      hitTest,
      pointerId: "1",
      action,
      button,
      column: 0,
      ...(textColumn === undefined ? {} : { textColumn }),
      row: 0,
      delta: 0,
      modifiers: [],
    },
    "text-column",
    (message) => new Error(message),
  );
}

function mouse(action: "press" | "release", textColumn?: number): InputMouseEvent {
  const { event } = report(1n, action, textColumn);
  if (event.type !== "mouse") throw new Error("not a mouse report");
  return event;
}

describe("a pointer on right-to-left text the terminal shows turned", () => {
  it("places the caret by the letter shown there and keeps its own column", () => {
    const carets: number[] = [];
    const columns: number[] = [];
    const fixture = createFixture();
    fixture.render(
      h(
        "view",
        { onPointerDown: (event: DirectPointerEvent) => columns.push(event.column) },
        h("input", {
          id: "in",
          value: "\u05d0\u05d1\u05d2",
          onSelectionChange: (event: { readonly cursor: number }) => carets.push(event.cursor),
        }),
      ),
    );
    const node = fixture.node("in");
    fixture.events.acceptCommit(commit(node, { column: 0, row: 0, width: 10, height: 1 }));
    fixture.events.postRouteRecord(report(node, "press", 2), PRESSED);
    fixture.events.postRouteRecord(report(node, "release", 2), null);
    expect(carets.at(-1)).toBe(2);
    expect(columns).toEqual([0]);
  });

  it.each([
    { name: "whose parent takes no pointer", parent: {} },
    { name: "whose parent takes the pointer", parent: { onPointerDown: () => undefined } },
  ])("clicks the link $name", ({ parent }) => {
    const seen: string[] = [];
    const columns: number[] = [];
    const fixture = createFixture();
    fixture.render(
      h(
        "view",
        parent,
        h(
          "text",
          {
            id: "link",
            onPress: () => seen.push("press"),
            onDoubleClick: (event: DirectPointerEvent) => {
              seen.push("double");
              columns.push(event.column);
            },
            onAuxClick: () => seen.push("aux"),
          },
          "\u05d2",
        ),
      ),
    );
    const node = fixture.node("link");
    fixture.events.acceptCommit(commit(node, { column: 2, row: 0, width: 1, height: 1 }));
    const released: InputInteractionReceipt = {
      ...PRESSED,
      targetId: node,
      command: {
        commandId: pressCommandId(node),
        actionId: null,
        inputRoute: "pointer",
        targetId: node,
        arguments: {},
      },
    };
    for (let click = 0; click < 2; click += 1) {
      fixture.events.postRouteRecord(report(node, "press", 2), PRESSED);
      fixture.events.postRouteRecord(report(node, "release", 2), released);
    }
    fixture.events.postRouteRecord(report(node, "press", 2, "middle"), PRESSED);
    fixture.events.postRouteRecord(report(node, "release", 2, "middle"), PRESSED);
    expect(seen).toEqual(["press", "press", "double", "aux"]);
    expect(columns).toEqual([0]);
  });

  it("selects the letter shown there", () => {
    const controller = new TextSelectionController({
      frame: {
        unicodeProfile: "sytui-unicode-17-narrow-v1",
        columns: 3,
        rows: 1,
        spans: ["\u05d0", "\u05d1", "\u05d2"].map((text, column) => ({
          row: 0,
          column,
          width: 1,
          text,
        })),
      },
    });
    expect(controller.dispatchPointer(mouse("press", 2)).handled).toBe(true);
    controller.dispatchPointer(mouse("release", 2));
    expect(controller.copy()).toBe("\u05d2");
    controller.clear();
    controller.dispatchPointer(mouse("press"));
    controller.dispatchPointer(mouse("release"));
    expect(controller.copy()).toBe("\u05d0");
  });
});
