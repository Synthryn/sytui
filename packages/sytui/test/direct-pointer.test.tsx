import { createElement, useState, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import type {
  DirectPointerEvent,
  DirectPressEvent,
  DirectStateEvent,
} from "../src/direct-event-types.ts";
import { render, type RenderResult } from "../src/testing.ts";

let mounted: RenderResult | null = null;
const seen: string[] = [];

const describeEvent = (event: DirectPointerEvent): string =>
  `${event.type} ${event.target.id} @${String(event.column)},${String(event.row)} local ${String(event.localColumn)},${String(event.localRow)} ${event.pointerType}/${event.button}`;

const pointerProps = (): Record<string, unknown> => ({
  onPointerDown: (event: DirectPointerEvent) => seen.push(describeEvent(event)),
  onPointerMove: (event: DirectPointerEvent) => seen.push(describeEvent(event)),
  onPointerUp: (event: DirectPointerEvent) => seen.push(describeEvent(event)),
  onPointerCancel: (event: DirectPointerEvent) => seen.push(describeEvent(event)),
});

/** A 20 x 1 cell track on row 1 under a line of text. */
const track = (
  extra: Record<string, unknown> = {},
  inner: ReactElement | null = null,
): ReactElement =>
  createElement(
    "view",
    { className: "flex-col" },
    createElement("text", { key: "above" }, "above"),
    createElement(
      "view",
      { key: "track", id: "track", className: "w-[160px] h-[16px]", ...extra },
      inner,
    ),
  );

async function mount(element: ReactElement): Promise<RenderResult> {
  mounted = await render(element, { columns: 40, rows: 8 });
  return mounted;
}

/** Rows of a roving collection: pressing one makes it the only tab stop. */
function Roving({ pressed }: { pressed: string[] }): ReactElement {
  const [roving, setRoving] = useState("a");
  return createElement(
    "view",
    { className: "flex-col" },
    ...["a", "b"].map((id) =>
      createElement(
        "view",
        {
          key: id,
          id,
          tabIndex: roving === id ? 0 : -1,
          onPressStart: () => setRoving(id),
          onPress: () => pressed.push(id),
        },
        createElement("text", null, id),
      ),
    ),
  );
}

describe("pointer events", () => {
  afterEach(async () => {
    await mounted?.unmount();
    mounted = null;
    seen.length = 0;
  });

  it("delivers down with window and element-local cells", async () => {
    const { user } = await mount(track(pointerProps()));
    await user.pointer({ column: 5, row: 1, action: "down" });
    expect(seen).toEqual(["pointerdown track @5,1 local 5,0 mouse/primary"]);
  });

  it("reports one down and one up when a second button chords into a held one", async () => {
    let presses = 0;
    const { user } = await mount(track({ ...pointerProps(), onPress: () => (presses += 1) }));
    const at = { column: 5, row: 1 };
    await user.pointer({ ...at, action: "down" });
    await user.pointer({ ...at, action: "down", button: "secondary" });
    await user.pointer({ ...at, action: "up", button: "secondary" });
    await user.pointer({ ...at, action: "up" });
    expect(seen).toEqual([
      "pointerdown track @5,1 local 5,0 mouse/primary",
      "pointerup track @5,1 local 5,0 mouse/primary",
    ]);
    expect(presses).toBe(1);
  });

  it("tells held buttons and modifiers, and sends the click events", async () => {
    const log: string[] = [];
    const push = (event: DirectPointerEvent): void => {
      log.push(`${event.type} ${String(event.buttons)}`);
    };
    const { user } = await mount(
      track({
        onPointerDown: push,
        onPointerUp: push,
        onContextMenu: push,
        onDoubleClick: push,
        onAuxClick: push,
        onPress: (event: DirectPressEvent) => log.push(`press shift=${String(event.shiftKey)}`),
        onHoverStart: (event: DirectStateEvent) => log.push(`hover ${String(event.pointerType)}`),
      }),
    );
    const at = { column: 5, row: 1 };
    await user.pointer({ ...at, action: "down", modifiers: ["shift"] });
    await user.pointer({ ...at, action: "up", modifiers: ["shift"] });
    await user.pointer({ ...at, clickCount: 2 });
    await user.pointer({ ...at, action: "down", button: "secondary" });
    await user.pointer({ ...at, action: "up", button: "secondary" });
    // Released outside the element: no auxclick.
    await user.pointer({ ...at, action: "down", button: "middle" });
    await user.pointer({ column: 39, row: 7, action: "up", button: "middle" });
    expect(log).toEqual([
      "hover mouse",
      "pointerdown 1",
      "pointerup 0",
      "press shift=true",
      "pointerdown 1",
      "pointerup 0",
      "press shift=false",
      "pointerdown 1",
      "pointerup 0",
      "press shift=false",
      "dblclick 0",
      "pointerdown 2",
      "contextmenu 2",
      "pointerup 0",
      "auxclick 0",
      "pointerdown 4",
      "pointerup 0",
    ]);
  });

  it("keeps delivering move, up to the pressed element after the pointer left it", async () => {
    const { user } = await mount(track(pointerProps()));
    await user.pointer({ column: 5, row: 1, action: "down" });
    seen.length = 0;
    await user.pointer({ column: 33, row: 6, action: "move" });
    await user.pointer({ column: 39, row: 7, action: "up" });
    expect(seen).toEqual([
      "pointermove track @33,6 local 33,5 mouse/primary",
      "pointerup track @39,7 local 39,6 mouse/primary",
    ]);
  });

  it("cancels a captured pointer when the terminal resizes, and ignores its later release", async () => {
    const { user } = await mount(track(pointerProps()));
    await user.pointer({ column: 5, row: 1, action: "down" });
    await user.pointer({ column: 9, row: 2, action: "move" });
    seen.length = 0;
    await user.resize(30, 8);
    expect(seen).toEqual(["pointercancel track @9,2 local 9,1 mouse/primary"]);
    seen.length = 0;
    await user.pointer({ column: 9, row: 2, action: "up" });
    expect(seen).toEqual([]);
  });

  it("ends a press without onPress when the terminal resizes", async () => {
    const log: string[] = [];
    const { user } = await mount(
      track({
        onPressStart: () => log.push("start"),
        onPressEnd: () => log.push("end"),
        onPress: () => log.push("press"),
      }),
    );
    await user.pointer({ column: 5, row: 1, action: "down" });
    await user.resize(30, 8);
    await user.pointer({ column: 5, row: 1, action: "up" });
    expect(log).toEqual(["start", "end"]);
  });

  it("stops following after the release", async () => {
    const { user } = await mount(
      createElement(
        "view",
        { className: "flex-col" },
        track(pointerProps()),
        createElement("text", null, "below"),
      ),
    );
    await user.pointer({ column: 5, row: 1, action: "down" });
    await user.pointer({ column: 30, row: 5, action: "up" });
    seen.length = 0;
    await user.pointer({ column: 30, row: 5, action: "move" });
    expect(seen).toEqual([]);
  });

  it("sends an unpressed move to the element under the pointer that has onPointerMove", async () => {
    const { user } = await mount(track({ onPointerMove: pointerProps().onPointerMove }));
    await user.pointer({ column: 7, row: 1, action: "move" });
    expect(seen).toEqual(["pointermove track @7,1 local 7,0 mouse/none"]);
  });

  it("gives a press on a descendant to the nearest ancestor with a pointer handler", async () => {
    const { user } = await mount(track(pointerProps(), createElement("text", null, "inner")));
    await user.pointer({ column: 1, row: 1, action: "down" });
    expect(seen).toEqual(["pointerdown track @1,1 local 1,0 mouse/primary"]);
  });

  it("does not deliver to a disabled element", async () => {
    const { user } = await mount(track({ ...pointerProps(), isDisabled: true }));
    await user.pointer({ column: 5, row: 1, action: "down" });
    await user.pointer({ column: 6, row: 1, action: "move" });
    await user.pointer({ column: 6, row: 1, action: "up" });
    expect(seen).toEqual([]);
  });

  it("still presses a pressable element that also handles pointers", async () => {
    const pressed: string[] = [];
    const { user, getByText } = await mount(
      track(
        { ...pointerProps(), onPress: () => pressed.push("press") },
        createElement("text", null, "go"),
      ),
    );
    await user.press(getByText("go"));
    expect(pressed).toEqual(["press"]);
    expect(seen.map((line) => line.split(" ")[0])).toEqual([
      "pointermove",
      "pointerdown",
      "pointerup",
    ]);
  });

  it("completes a press when the tab order changes between press and release", async () => {
    const pressed: string[] = [];
    const { user, getByText } = await mount(createElement(Roving, { pressed }));
    await user.pointer({ target: getByText("b"), action: "down" });
    await user.pointer({ target: getByText("b"), action: "up" });
    expect(pressed).toEqual(["b"]);
  });
});
