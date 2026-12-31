import { describe, expect, it } from "vitest";
import type { DirectPressEvent } from "../src/index.ts";
import { render } from "../src/testing.ts";

type Call = readonly [handler: string, event: DirectPressEvent];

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
        <button onClick={rejecting} onPress={() => calls.push("after reject")}>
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

describe("the two names of a hover or an edit on one element", () => {
  it("both run for each hover, the DOM name first", async () => {
    const calls: string[] = [];
    const view = await render(
      <div>
        <div
          onHoverStart={() => calls.push("onHoverStart")}
          onHoverEnd={() => calls.push("onHoverEnd")}
          onMouseEnter={() => calls.push("onMouseEnter")}
          onMouseLeave={() => calls.push("onMouseLeave")}
        >
          over
        </div>
        <div>away</div>
      </div>,
    );
    await view.user.hover(view.getByText("over"));
    await view.user.hover(view.getByText("away"));
    expect(calls).toEqual(["onMouseEnter", "onHoverStart", "onMouseLeave", "onHoverEnd"]);
    await view.unmount();
  });

  it.each(["input", "textarea"] as const)(
    "both run once for each edit of a %s, onInput first",
    async (Tag) => {
      const calls: string[] = [];
      const view = await render(
        <Tag
          aria-label="field"
          onChange={(value) => calls.push(`change ${value}`)}
          onInput={(value) => calls.push(`input ${value}`)}
        />,
      );
      await view.user.type("ab");
      expect(calls).toEqual(["input a", "change a", "input ab", "change ab"]);
      await view.unmount();
    },
  );

  it("runs onChange although onInput throws, and reports it", async () => {
    const calls: string[] = [];
    const errors: unknown[] = [];
    const view = await render(
      <input
        aria-label="field"
        onInput={() => {
          throw new Error("thrown");
        }}
        onChange={(value) => calls.push(value)}
      />,
      { onError: (error) => errors.push(error) },
    );
    await view.user.type("a");
    expect(calls).toEqual(["a"]);
    expect(errors).toEqual([expect.objectContaining({ message: "thrown" })]);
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
