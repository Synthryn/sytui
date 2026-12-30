import { createElement as h, useState, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Button } from "../../src/components/button/index.ts";
import { mount, unmountAll } from "./support.ts";

function Rows(): ReactElement {
  const [rows, setRows] = useState(["a", "b", "c", "d"]);
  const [pressed, setPressed] = useState("");
  return h(
    "div",
    { className: "flex flex-col" },
    h(Button, { onPress: () => setPressed("top") }, "top"),
    ...rows.map((row) =>
      h(
        "div",
        { key: row, className: "flex flex-row gap-1" },
        h("span", null, row),
        h(
          Button,
          {
            onPress: () => {
              setPressed(row);
              setRows((left) => left.filter((other) => other !== row));
            },
          },
          `del ${row}`,
        ),
      ),
    ),
    h("span", null, `pressed ${pressed}`),
  );
}

describe("removing the focused row with its own button", () => {
  afterEach(unmountAll);

  it("keeps the place: the next row's button, else the one before", async () => {
    const view = await mount(h(Rows), { columns: 30, rows: 12 });
    await view.user.press(view.getByRole("button", { name: "del b" }));
    await view.user.keyboard("{Enter}");
    expect(view.frame()).toContain("pressed c");
    // "d" is last: the focus goes back to "a".
    await view.user.keyboard("{Enter}");
    expect(view.frame()).toContain("pressed d");
    await view.user.keyboard("{Enter}");
    expect(view.frame()).toContain("pressed a");
  });
});
