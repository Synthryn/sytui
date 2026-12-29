import { createElement as h, useState, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { getFocused } from "../src/direct-focus.ts";
import { mount, unmountAll } from "./components/support.ts";

function Late(): ReactElement {
  const [shown, setShown] = useState(false);
  return h(
    "div",
    { className: "flex flex-col" },
    h("button", { id: "open", autoFocus: true, onClick: () => setShown(true) }, "open"),
    shown ? h("input", { id: "name", autoFocus: true }) : null,
  );
}

describe("autoFocus on HTML elements", () => {
  afterEach(unmountAll);

  it("focuses the element when it mounts, at start and later", async () => {
    const view = await mount(h(Late));
    expect(getFocused()?.id).toBe("open");
    await view.user.keyboard("{Enter}");
    expect(getFocused()?.id).toBe("name");
  });
});
