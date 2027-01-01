import { createElement as h, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import {
  Badge,
  Chip,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  DialogFooter,
} from "../../src/components/index.ts";
import { mount, unmountAll } from "./support.ts";

describe("Badge and Card", () => {
  afterEach(unmountAll);

  const BROKEN = "safe\nmiddle\u2028last";
  const row = (child: ReactElement): ReactElement =>
    h("div", { className: "flex flex-row" }, child);

  it.each([
    ["a Badge as the root", h(Badge, null, BROKEN)],
    ["a Badge in a row", row(h(Badge, null, BROKEN))],
    ["a Chip in a row", row(h(Chip, null, BROKEN))],
    ["a pressable Chip", row(h(Chip, { onPress: () => {} }, BROKEN))],
  ])("%s shows text with line breaks on one row", async (_name, element) => {
    const view = await mount(element, { columns: 40, rows: 5 });
    expect(view.frame().trim()).toMatch(/^\S?safe middle last\S?$/u);
  });

  it("a Badge keeps the blanks between its pieces, and grows with lines an element breaks", async () => {
    const view = await mount(
      h(
        "div",
        { className: "flex flex-col" },
        h(Badge, null, 3, " items"),
        h(Badge, null, h("b", null, "upper\nlower")),
      ),
      { columns: 40, rows: 5 },
    );
    expect(view.frame()).toContain("3 items");
    expect(view.frame()).toMatch(/upper[^]*lower/u);
  });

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
