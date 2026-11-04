import { describe, expect, it, vi } from "vitest";

import {
  elementLifecycleMetadataFor,
  retainElementLifecycle,
  View,
  type UIElement,
} from "@sytui/jsx";
import { testRender, type ComponentTestSource } from "../src/index.ts";

describe("component renderer element lifecycle", () => {
  it("routes host focus and pointer transitions and coalesces one subscription refresh", async () => {
    const events: string[] = [];
    const renders = vi.fn<() => UIElement>();
    let notify: (() => void) | undefined;
    const metadata = {
      onFocus: () => events.push("focus"),
      onPointerEnter: () => events.push("enter"),
      onPointerLeave: () => events.push("leave"),
      subscribe: (listener: () => void) => {
        notify = listener;
        return () => {
          notify = undefined;
        };
      },
    };
    const root = retainElementLifecycle(
      View({
        id: 21n,
        label: "lifecycle",
        style: { interaction: { focusable: true, pointerEvents: "auto" } },
      }),
      metadata,
    );
    const source: ComponentTestSource<null> = {
      getSnapshot: () => null,
      render: () => {
        renders();
        return root;
      },
      subscribe: () => () => undefined,
      dispose: () => undefined,
    };
    const renderer = testRender(source, { viewport: { columns: 20, rows: 4 } });
    const initialRenders = renders.mock.calls.length;

    expect((await renderer.user.pointer({ action: "move", column: 0, row: 0 })).ok).toBe(true);
    expect((await renderer.user.pointer({ action: "move", column: 19, row: 3 })).ok).toBe(true);
    expect(events).toEqual(["focus", "enter", "leave"]);

    notify?.();
    notify?.();
    await renderer.user.idle();
    expect(renders.mock.calls.length).toBe(initialRenders + 1);

    expect(renderer.dispose().ok).toBe(true);
    expect(elementLifecycleMetadataFor(root)).toBeDefined();
    notify?.();
    expect(renders.mock.calls.length).toBe(initialRenders + 1);
  });
});
