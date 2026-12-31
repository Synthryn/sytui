import { describe, expect, it } from "vitest";
import type { JSX } from "../src/jsx-runtime.ts";
import { render } from "../src/testing.ts";

type PressEvent = Parameters<NonNullable<JSX.IntrinsicElements["button"]["onPress"]>>[0];
type Call = readonly [handler: string, event: PressEvent];

const rejecting = (): unknown => Promise.reject(new Error("rejected"));

describe("onClick and onPress on one element", () => {
  it("both run once, onClick first, with the same event, by pointer and by key", async () => {
    const calls: Call[] = [];
    const view = await render(
      <button
        onPress={(event) => calls.push(["press", event])}
        onClick={(event) => calls.push(["click", event])}
      >
        go
      </button>,
    );
    await view.user.press(view.getByText("go"));
    await view.user.keyboard("{Enter}");
    await view.user.keyboard(" ");
    expect(calls.map(([handler, event]) => `${handler} ${event.pointerType}`)).toEqual([
      "click mouse",
      "press mouse",
      "click keyboard",
      "press keyboard",
      "click keyboard",
      "press keyboard",
    ]);
    expect(calls[1]?.[1]).toBe(calls[0]?.[1]);
    await view.unmount();
  });

  it("runs onPress although onClick throws or rejects, and reports both", async () => {
    const calls: string[] = [];
    const errors: unknown[] = [];
    const view = await render(
      <div>
        <button
          onClick={() => {
            throw new Error("thrown");
          }}
          onPress={() => calls.push("after throw")}
        >
          one
        </button>
        <button
          onClick={rejecting}
          onPress={() => calls.push("after reject")}
        >
          two
        </button>
      </div>,
      { onError: (error) => errors.push(error) },
    );
    await view.user.press(view.getByText("one"));
    await view.user.press(view.getByText("two"));
    expect(calls).toEqual(["after throw", "after reject"]);
    expect(errors).toEqual([
      expect.objectContaining({ message: "thrown" }),
      expect.objectContaining({ message: "rejected" }),
    ]);
    await view.unmount();
  });
});

describe("focusable on an element", () => {
  it("true makes it a Tab stop; false keeps the focus off it, and a click still presses", async () => {
    const focused: string[] = [];
    const clicked: string[] = [];
    const view = await render(
      <div>
        <div focusable onFocus={() => focused.push("first")}>
          first
        </div>
        <div
          focusable={false}
          tabIndex={0}
          onClick={() => clicked.push("skipped")}
          onFocus={() => focused.push("skipped")}
        >
          skipped
        </div>
        <div focusable onFocus={() => focused.push("last")}>
          last
        </div>
      </div>,
    );
    await view.user.keyboard("{Tab}{Tab}{Tab}");
    await view.user.press(view.getByText("skipped"));
    expect(focused.filter((name) => name === "skipped")).toEqual([]);
    expect(focused).toContain("last");
    expect(clicked).toEqual(["skipped"]);
    await view.unmount();
  });
});
