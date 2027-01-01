import { createElement as h } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { mount, unmountAll } from "./support.ts";

describe("an element's accessible name", () => {
  afterEach(unmountAll);

  it("comes from the content only for the roles the web names that way", async () => {
    const view = await mount(
      h(
        "div",
        { className: "flex flex-col" },
        h("ul", null, h("li", null, "build"), h("li", null, "ship")),
        h("form", null, h("span", null, "Account")),
        h("button", null, "Save"),
      ),
      { columns: 30, rows: 10 },
    );
    expect(view.screen.getByRole("list").name).toBe("");
    expect(view.screen.getByRole("form").name).toBe("");
    expect(view.screen.getByRole("button").name).toBe("Save");
  });

  it("comes from aria-label, title or a fieldset's legend", async () => {
    const view = await mount(
      h(
        "div",
        { className: "flex flex-col" },
        h("ul", { "aria-label": "Steps" }, h("li", null, "build")),
        h("ol", { title: "Runs" }, h("li", null, "one")),
        h("fieldset", null, h("legend", null, "Delivery"), h("span", null, "by post")),
      ),
      { columns: 30, rows: 12 },
    );
    expect(view.screen.getByRole("list", { name: "Steps" }).role).toBe("list");
    expect(view.screen.getByRole("list", { name: "Runs" }).role).toBe("list");
    expect(view.screen.getByRole("group", { name: "Delivery" }).role).toBe("group");
  });
});
