import { createElement as h, type ReactElement } from "react";
import type { Key } from "react-stately";
import { afterEach, describe, expect, it } from "vitest";
import { latestFocusHost, type DirectInstance } from "../../src/react/index.ts";
import { Breadcrumb, Breadcrumbs } from "../../src/components/breadcrumbs/index.ts";
import { Link } from "../../src/components/link/index.ts";
import { I18nProvider } from "../../src/components/shared/i18n.ts";
import doc from "../../../../showcase/src/docs/breadcrumbs/breadcrumbs.doc.tsx";
import crumbDoc from "../../../../showcase/src/docs/breadcrumbs/breadcrumb.doc.tsx";
import { checkDoc, DOC_TIMEOUT } from "./check-doc.ts";
import { cellOf } from "./grid-support.ts";
import { focusAfter, mountList } from "./list-support.ts";
import { defineLeafCells } from "./matrix.ts";
import { unmountAll } from "./support.ts";

const docPath = (name: string): string =>
  new URL(`../../../../showcase/src/docs/breadcrumbs/${name}.doc.tsx`, import.meta.url).pathname;

/** The `aria-current` and `isDisabled` of every mounted link by its text. */
function links(): Record<string, { current: unknown; disabled: unknown }> {
  const found: Record<string, { current: unknown; disabled: unknown }> = {};
  const walk = (instance: DirectInstance): void => {
    if (instance.props.role === "link") {
      const text =
        (instance.children.map((child) => child.text ?? "").join("") || instance.text) ?? "";
      found[text] = {
        current: instance.props["aria-current"],
        disabled: instance.props.isDisabled,
      };
    }
    instance.children.forEach(walk);
  };
  for (const root of latestFocusHost()?.roots() ?? []) walk(root);
  return found;
}

const label = (isCurrent: boolean): string => (isCurrent ? "here" : "away");

function trail(props: object = {}): ReactElement {
  return h(
    Breadcrumbs,
    { "aria-label": "Location", ...props },
    h(Breadcrumb, { id: "home" }, h(Link, null, "Home")),
    h(Breadcrumb, { id: "docs" }, h(Link, null, "Docs")),
    h(Breadcrumb, { id: "tabs" }, h(Link, null, "Tabs")),
  );
}

describe("Breadcrumbs", () => {
  afterEach(unmountAll);
  defineLeafCells({
    doc,
    docFile: docPath("breadcrumbs"),
    element: trail(),
    text: "Home › Docs › Tabs",
    themeLabel: "Home",
    token: "ring",
    long: h(
      Breadcrumbs,
      { "aria-label": "L" },
      h(Breadcrumb, { id: "a" }, h(Link, null, "x".repeat(1000))),
    ),
  });

  it(
    "documents Breadcrumb",
    async () => {
      expect((await checkDoc(crumbDoc, docPath("breadcrumb"))).size).toBeGreaterThan(0);
    },
    DOC_TIMEOUT,
  );

  it("publishes a navigation of items with links; the last is current and disabled", async () => {
    const view = await mountList(trail());
    expect(view.getByRole("navigation", { name: "Location" })).toBeDefined();
    expect(view.getByRole("link", { name: "Tabs", current: "page" })).toBeDefined();
    expect(view.queryByRole("link", { name: "Docs", current: true })).toBeNull();
    const nodes = view.accessibility().nodes;
    expect(nodes.filter((node) => node.role === "listitem").map((node) => node.name)).toEqual([
      "Home",
      "Docs",
      "Tabs",
    ]);
    const published = nodes.filter((node) => node.role === "link");
    expect(published.map((node) => node.name)).toEqual(["Home", "Docs", "Tabs"]);
  });

  it("marks the current link aria-current=page and no other", async () => {
    const view = await mountList(trail());
    expect(view.frame()).toContain("Home › Docs › Tabs");
    expect(links()).toEqual({
      Home: { current: undefined, disabled: undefined },
      Docs: { current: undefined, disabled: undefined },
      Tabs: { current: "page", disabled: true },
    });
  });

  it("walks the links with Tab, skipping the current one, and Enter runs onAction", async () => {
    const actions: Key[] = [];
    const view = await mountList(trail({ onAction: (key: Key) => actions.push(key) }));
    expect(await focusAfter(view, "{Tab}")).toBe("Home");
    await view.user.keyboard("{Enter}");
    expect(await focusAfter(view, "{Tab}")).toBe("Docs");
    await view.user.keyboard("{Enter}");
    expect(await focusAfter(view, "{Tab}")).toBe("after");
    expect(actions).toEqual(["home", "docs"]);
  });

  it("disables every link with isDisabled", async () => {
    const view = await mountList(trail({ isDisabled: true }));
    expect(await focusAfter(view, "{Tab}")).toBe("after");
  });

  it("builds steps from items and shows the separator", async () => {
    const view = await mountList(
      h(Breadcrumbs<{ id: string }>, {
        "aria-label": "Items",
        separator: ">",
        items: [{ id: "one" }, { id: "two" }],
        children: (item) => h(Breadcrumb, { id: item.id }, h(Link, null, item.id)),
      }),
    );
    expect(view.frame()).toContain("one > two");
  });

  it("a single step is current and has no separator", async () => {
    const view = await mountList(
      h(Breadcrumbs, { "aria-label": "One" }, h(Breadcrumb, { id: "only" }, h(Link, null, "Only"))),
    );
    expect(view.frame()).not.toContain("›");
    expect(links().Only?.current).toBe("page");
  });

  it("passes render props to a function child", async () => {
    const view = await mountList(
      h(
        Breadcrumbs,
        { "aria-label": "Render" },
        h(Breadcrumb, {
          id: "a",
          children: ({ isCurrent }: { isCurrent: boolean }) => h(Link, null, label(isCurrent)),
        }),
        h(Breadcrumb, {
          id: "b",
          children: ({ isCurrent }: { isCurrent: boolean }) => h(Link, null, label(isCurrent)),
        }),
      ),
    );
    expect(view.frame()).toContain("away › here");
  });

  it("mirrors the trail in a right-to-left locale", async () => {
    const view = await mountList(h(I18nProvider, { locale: "ar-EG" }, trail()));
    expect(cellOf(view, "Home", "Home").column).toBeGreaterThan(
      cellOf(view, "Home", "Tabs").column,
    );
  });
});
