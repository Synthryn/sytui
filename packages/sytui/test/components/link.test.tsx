import { createElement as h, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Link, LinkContext } from "../../src/components/link/index.ts";
import { Provider, provide, type KeyboardEvent } from "../../src/components/shared/index.ts";
import doc from "../../../../showcase/src/docs/link/link.doc.tsx";
import { getFocused } from "../../src/direct-focus.ts";
import { defineLeafCells } from "./matrix.ts";
import { mount, unmountAll } from "./support.ts";

const stop = (id: string): ReactElement =>
  h("view", { key: id, id, focusable: true }, h("text", null, id));

const ringText = ({ isFocused, isFocusVisible }: { isFocused: boolean; isFocusVisible: boolean }) =>
  h("text", null, `${isFocused ? "focused" : "idle"}${isFocusVisible ? "-visible" : ""}`);

const continueUp = (keys: string[]) => (event: KeyboardEvent) => {
  keys.push(`link:${event.key}`);
  if (event.key === "ArrowUp") event.continuePropagation();
};

describe("Link", () => {
  afterEach(unmountAll);
  defineLeafCells({
    doc,
    docFile: new URL("../../../../showcase/src/docs/link/link.doc.tsx", import.meta.url).pathname,
    element: h(Link, null, "Docs"),
    text: "Docs",
    token: "ring",
    long: h(Link, null, "x".repeat(1000)),
  });

  it("is a named link pressed by Enter and a click, never by Space", async () => {
    const presses: string[] = [];
    const view = await mount(
      h(Link, { onPress: (event) => presses.push(event.pointerType) }, "Docs"),
    );
    view.getByRole("link", { name: "Docs" });
    await view.user.keyboard("{Enter}");
    await view.user.keyboard(" ");
    await view.user.keyboard("{Space}");
    await view.user.press(view.getByText("Docs"));
    expect(presses).toEqual(["keyboard", "mouse"]);
  });

  it("owns the keys its handler receives unless it continues them", async () => {
    const keys: string[] = [];
    const view = await mount(
      h(
        "view",
        { onKeyDown: (event) => keys.push(`outer:${event.key}`) },
        h(
          Link,
          {
            onKeyDown: continueUp(keys),
          },
          "Docs",
        ),
      ),
    );
    await view.user.keyboard("{ArrowDown}{ArrowUp}");
    expect(keys).toEqual(["link:ArrowDown", "link:ArrowUp", "outer:ArrowUp"]);
  });

  it("lets keys reach ancestors when it has no handler", async () => {
    const keys: string[] = [];
    const view = await mount(
      h("view", { onKeyDown: (event) => keys.push(event.key) }, h(Link, null, "Docs")),
    );
    await view.user.keyboard("{ArrowDown}");
    expect(keys).toEqual(["ArrowDown"]);
  });

  it("reports hover, pressed and the focus ring", async () => {
    const view = await mount(
      h("view", { className: "flex-col" }, stop("lead"), h(Link, { children: ringText })),
    );
    await view.user.keyboard("{Tab}{Tab}");
    view.getByText("focused-visible");
    await view.user.keyboard("{Tab}");
    await view.user.press(view.getByText("idle"));
    view.getByText("focused");
    expect(view.queryByText("focused-visible")).toBeNull();
  });

  it("tracks hover and pressed state in className", async () => {
    const seen: string[] = [];
    const view = await mount(
      h(
        "view",
        { className: "flex-col" },
        h(Link, {
          className: (values) => (
            seen.push(`${values.isHovered}/${values.isPressed}`),
            "text-primary"
          ),
          children: "Docs",
        }),
        h("text", null, "away"),
      ),
    );
    await view.user.hover(view.getByText("Docs"));
    expect(seen.at(-1)).toBe("true/false");
    await view.user.pointer({ target: view.getByText("Docs"), action: "down" });
    expect(seen.at(-1)).toBe("true/true");
    await view.user.pointer({ target: view.getByText("Docs"), action: "up" });
    expect(seen.at(-1)).toBe("true/false");
  });

  it("paints hover and press apart from rest", async () => {
    const view = await mount(h("view", { className: "flex-col" }, h(Link, null, "Docs")), {
      columns: 20,
      rows: 3,
      painted: true,
    });
    const fill = () => view.cellAt(0, 0).background;
    const rest = fill();
    await view.user.pointer({ column: 0, row: 0, action: "move" });
    const hovered = fill();
    expect(hovered).not.toEqual(rest);
    await view.user.pointer({ column: 0, row: 0, action: "down" });
    expect(fill()).not.toEqual(hovered);
    await view.user.pointer({ column: 0, row: 0, action: "up" });
  });

  it("aria-current marks it current for className", async () => {
    const seen: boolean[] = [];
    await mount(
      h(Link, {
        "aria-current": "page",
        className: (values) => (seen.push(values.isCurrent), "text-primary"),
        children: "Home",
      }),
    );
    expect(seen.at(-1)).toBe(true);
  });

  it("disabled: no press, skipped by Tab", async () => {
    const presses: string[] = [];
    const view = await mount(
      h(
        "view",
        { className: "flex-col" },
        stop("lead"),
        h(Link, { isDisabled: true, onPress: () => presses.push("p") }, "Off"),
        stop("tail"),
      ),
    );
    await view.user.press(view.getByText("Off"));
    await view.user.keyboard("{Tab}{Tab}{Enter}");
    expect(getFocused()?.id).toBe("tail");
    expect(presses).toEqual([]);
  });

  it("reads props from LinkContext by slot and takes style and children functions", async () => {
    const presses: string[] = [];
    const view = await mount(
      h(
        Provider,
        {
          values: [
            provide(LinkContext, { slots: { docs: { onPress: () => presses.push("docs") } } }),
          ],
        },
        h(Link, { slot: "docs", style: () => ({}), children: () => "Docs" }),
      ),
    );
    await view.user.keyboard("{Enter}");
    expect(presses).toEqual(["docs"]);
  });

  it("survives 200 rapid presses", async () => {
    let presses = 0;
    const view = await mount(h(Link, { onPress: () => (presses += 1) }, "Go"));
    for (let count = 0; count < 200; count += 1) await view.user.keyboard("{Enter}");
    expect(presses).toBe(200);
  });
});
