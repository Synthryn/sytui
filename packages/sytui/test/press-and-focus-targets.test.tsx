import { createElement as h } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { getFocused } from "../src/direct-focus.ts";
import { render, type RenderResult } from "../src/testing.ts";

let mounted: RenderResult | null = null;

describe("press and focus targets", () => {
  afterEach(async () => {
    await mounted?.unmount();
    mounted = null;
  });

  it("finds a press target by its aria-label when the visible text differs", async () => {
    const pressed: string[] = [];
    mounted = await render(
      h("view", { className: "flex-col" }, [
        h(
          "view",
          {
            key: "x",
            "aria-label": "Close dialog",
            onPress: () => pressed.push("x"),
            className: "w-[24px] h-[16px]",
          },
          h("text", null, "x"),
        ),
        h(
          "view",
          {
            key: "y",
            "aria-label": "Other",
            onPress: () => pressed.push("y"),
            className: "w-[24px] h-[16px]",
          },
          h("text", null, "y"),
        ),
      ]),
      { columns: 30, rows: 6 },
    );
    const target = mounted.getByRole("button", { name: "Close dialog" });
    expect(target.column).not.toBeNull();
    await mounted.user.press(target);
    expect(pressed).toEqual(["x"]);
  });

  it("Tab reaches an input with an empty defaultValue and no placeholder", async () => {
    mounted = await render(
      h("view", { className: "flex-col" }, h("input", { id: "field", defaultValue: "" })),
      { columns: 30, rows: 6 },
    );
    await mounted.user.keyboard("{Tab}");
    expect(getFocused()?.id).toBe("field");
  });
});
