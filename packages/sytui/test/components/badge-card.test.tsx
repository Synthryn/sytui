import { createElement as h } from "react";
import { afterEach, describe, expect, it } from "vitest";
import {
  Badge,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  DialogFooter,
} from "../../src/components/index.ts";
import { mount, unmountAll } from "./support.ts";

describe("Badge and Card", () => {
  afterEach(unmountAll);

  it("a Card spaces its header from its content, and a footer puts its actions at the end", async () => {
    const view = await mount(
      h(
        "div",
        { className: "flex flex-col w-[30ch]" },
        h(
          Card,
          null,
          h(CardHeader, null, h(CardTitle, null, "Title")),
          h(CardContent, null, h("span", null, "Body")),
        ),
        h(DialogFooter, null, h(Badge, null, "New")),
      ),
      { columns: 40, rows: 12 },
    );
    const title = view.getByText("Title");
    const body = view.getByText("Body");
    expect(body.column).toBe(title.column);
    expect(Number(body.row) - Number(title.row)).toBeGreaterThanOrEqual(2);
    expect(view.getByText("New").column).toBeGreaterThan(20);
  });
});
