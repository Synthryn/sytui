import { createElement as h, useState, type ReactElement } from "react";
import type { Key } from "react-stately";
import { afterEach, describe, expect, it } from "vitest";
import { latestFocusHost, type DirectInstance } from "../../src/react/index.ts";
import { Button } from "../../src/components/button/index.ts";
import {
  Disclosure,
  DisclosureGroup,
  DisclosurePanel,
} from "../../src/components/disclosure/index.ts";
import doc from "../../../../showcase/src/docs/disclosure/disclosure.doc.tsx";
import panelDoc from "../../../../showcase/src/docs/disclosure/disclosure-panel.doc.tsx";
import groupDoc from "../../../../showcase/src/docs/disclosure/disclosure-group.doc.tsx";
import { checkDoc, DOC_TIMEOUT } from "./check-doc.ts";
import { focusAfter, mountList } from "./list-support.ts";
import { defineLeafCells } from "./matrix.ts";
import { unmountAll } from "./support.ts";

const docPath = (name: string): string =>
  new URL(`../../../../showcase/src/docs/disclosure/${name}.doc.tsx`, import.meta.url).pathname;

function one(props: object = {}, title = "Details", body = "Body text"): ReactElement {
  return h(
    Disclosure,
    props,
    h(Button, { slot: "trigger" }, title),
    h(DisclosurePanel, null, body),
  );
}

function group(props: object = {}): ReactElement {
  return h(
    DisclosureGroup,
    props,
    one({ id: "a" }, "First", "Panel a"),
    one({ id: "b" }, "Second", "Panel b"),
    one({ id: "c" }, "Third", "Panel c"),
  );
}

/** The `data-state` of every mounted element that has one. */
function states(): string[] {
  const found: string[] = [];
  const walk = (instance: DirectInstance): void => {
    const state = instance.props["data-state"];
    if (typeof state === "string") found.push(state);
    instance.children.forEach(walk);
  };
  for (const root of latestFocusHost()?.roots() ?? []) walk(root);
  return found;
}

const open = (view: { queryByText: (text: string) => unknown }): string[] =>
  ["a", "b", "c"].filter((id) => view.queryByText(`Panel ${id}`) !== null);

function ControlledExpanded(): ReactElement {
  const [expanded, setExpanded] = useState(false);
  return one({ isExpanded: expanded, onExpandedChange: setExpanded });
}

describe("Disclosure", () => {
  afterEach(unmountAll);
  defineLeafCells({
    doc,
    docFile: docPath("disclosure"),
    element: one({ defaultExpanded: true }),
    text: "Details",
    token: "primary",
    property: "background",
    long: one({ defaultExpanded: true }, "x".repeat(1000), "y".repeat(1000)),
  });

  it(
    "documents DisclosurePanel and DisclosureGroup",
    async () => {
      expect((await checkDoc(panelDoc, docPath("disclosure-panel"))).size).toBeGreaterThan(0);
      expect((await checkDoc(groupDoc, docPath("disclosure-group"))).size).toBeGreaterThan(0);
    },
    DOC_TIMEOUT,
  );

  it("starts collapsed: a button with expanded=false and no panel", async () => {
    const view = await mountList(one());
    expect(view.accessibility().nodes.find((node) => node.role === "button")?.state?.expanded).toBe(
      false,
    );
    expect(view.queryByText("Body text")).toBeNull();
  });

  it("opens with Enter and Space and closes again; the panel is a group named by the trigger", async () => {
    const view = await mountList(one());
    expect(await focusAfter(view, "{Tab}")).toBe("Details");
    await view.user.keyboard("{Enter}");
    view.getByText("Body text");
    view.getByRole("group", { name: "Details" });
    expect(view.accessibility().nodes.find((node) => node.role === "button")?.state?.expanded).toBe(
      true,
    );
    await view.user.keyboard(" ");
    expect(view.queryByText("Body text")).toBeNull();
    expect(view.accessibility().nodes.find((node) => node.role === "button")?.state?.expanded).toBe(
      false,
    );
  });

  it("toggles with a press and reports onExpandedChange", async () => {
    const changes: boolean[] = [];
    const view = await mountList(
      one({ onExpandedChange: (value: boolean) => changes.push(value) }),
    );
    await view.user.press(view.getByText("Details"));
    await view.user.press(view.getByText("Details"));
    expect(changes).toEqual([true, false]);
  });

  it("is controlled by isExpanded", async () => {
    const view = await mountList(h(ControlledExpanded));
    await view.user.press(view.getByText("Details"));
    expect(view.getByText("Body text")).toMatchObject({ text: "Body text" });
  });

  it("opens by default with defaultExpanded", async () => {
    const view = await mountList(one({ defaultExpanded: true }));
    expect(view.getByText("Body text")).toMatchObject({ text: "Body text" });
  });

  it("a disabled disclosure keeps its trigger off the Tab walk and ignores a press", async () => {
    const view = await mountList(one({ isDisabled: true }));
    expect(await focusAfter(view, "{Tab}")).toBe("after");
    await view.user.press(view.getByText("Details"));
    expect(view.queryByText("Body text")).toBeNull();
  });

  it("publishes data-state and data-expanded on the root", async () => {
    const view = await mountList(one());
    expect(states()).toEqual(["collapsed"]);
    await view.user.press(view.getByText("Details"));
    expect(states()).toEqual(["expanded"]);
  });

  it("throws a panel outside a Disclosure", async () => {
    await expect(mountList(h(DisclosurePanel, null, "x"))).rejects.toThrow(/inside a Disclosure/u);
  });
});

function ControlledKeys(): ReactElement {
  const [keys, setKeys] = useState<Set<Key>>(new Set(["b"]));
  return group({ expandedKeys: keys, onExpandedChange: setKeys });
}

describe("DisclosureGroup", () => {
  afterEach(unmountAll);

  it("opens one at a time by default", async () => {
    const view = await mountList(group({ defaultExpandedKeys: ["a"] }));
    expect(open(view)).toEqual(["a"]);
    await view.user.press(view.getByText("Second"));
    expect(open(view)).toEqual(["b"]);
    await view.user.press(view.getByText("Second"));
    expect(open(view)).toEqual([]);
  });

  it("allowsMultipleExpanded keeps several open", async () => {
    const changes: Key[][] = [];
    const view = await mountList(
      group({
        allowsMultipleExpanded: true,
        onExpandedChange: (keys: Set<Key>) => changes.push([...keys]),
      }),
    );
    await view.user.press(view.getByText("First"));
    await view.user.press(view.getByText("Third"));
    expect(open(view)).toEqual(["a", "c"]);
    expect(changes).toEqual([["a"], ["a", "c"]]);
  });

  it("every trigger is a Tab stop and Enter toggles; there is no arrow navigation", async () => {
    const view = await mountList(group());
    expect(await focusAfter(view, "{Tab}")).toBe("First");
    expect(await focusAfter(view, "{ArrowDown}")).toBe("First");
    await view.user.keyboard("{Enter}");
    expect(open(view)).toEqual(["a"]);
    expect(await focusAfter(view, "{Tab}")).toBe("Second");
    expect(await focusAfter(view, "{Tab}")).toBe("Third");
    expect(await focusAfter(view, "{Tab}")).toBe("after");
  });

  it("is controlled by expandedKeys", async () => {
    const view = await mountList(h(ControlledKeys));
    expect(open(view)).toEqual(["b"]);
    await view.user.press(view.getByText("Third"));
    expect(open(view)).toEqual(["c"]);
  });

  it("disables every disclosure with isDisabled", async () => {
    const view = await mountList(group({ isDisabled: true, defaultExpandedKeys: ["a"] }));
    expect(open(view)).toEqual(["a"]);
    expect(await focusAfter(view, "{Tab}")).toBe("after");
    await view.user.press(view.getByText("Second"));
    expect(open(view)).toEqual(["a"]);
  });
});
