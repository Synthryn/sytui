import { createElement as h, type ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarInset,
  SidebarItem,
  SidebarProvider,
  SidebarTrigger,
  type SidebarProps,
  type SidebarProviderProps,
} from "../../src/components/sidebar/index.ts";
import { I18nProvider } from "../../src/components/shared/i18n.ts";
import { ThemeProvider } from "../../src/theme-provider/index.ts";
import { latestFocusHost, type DirectInstance } from "../../src/react/index.ts";
import type { VirtualCell } from "../../src/testing-virtual-screen.ts";
import { mount, unmountAll, type Mounted } from "./support.ts";

const app = (
  sidebar: SidebarProps = {},
  provider: SidebarProviderProps = {},
  onPress?: () => void,
): ReactElement =>
  h(
    "view",
    { className: "w-full h-[192px]" },
    h(
      SidebarProvider,
      provider,
      h(
        Sidebar,
        sidebar,
        h(
          SidebarContent,
          null,
          h(
            SidebarGroup,
            null,
            h(SidebarGroupLabel, null, "Workspace"),
            h(SidebarItem, { icon: "⌂", "aria-current": "page" }, "Home"),
            h(
              SidebarItem,
              { icon: "✉", ...(onPress === undefined ? {} : { onPress }) },
              "An inbox with a name far too long for one row of the sidebar",
            ),
          ),
        ),
      ),
      h(SidebarInset, null, h(SidebarTrigger), h("text", null, "Page body")),
    ),
  );

const open = (...parts: Parameters<typeof app>) => mount(app(...parts), { columns: 60, rows: 14 });

const node = (view: Mounted, role: string, name: string) =>
  view.accessibility().nodes.find((entry) => entry.role === role && entry.name === name);

const lineOf = (view: Mounted, text: string): string =>
  view
    .frame()
    .split("\n")
    .find((line) => line.includes(text)) ?? "";

/** The background of the first item once the keyboard has focused it, under the given tokens. */
async function focusedFill(variables: Record<string, string>): Promise<VirtualCell["background"]> {
  const view = await mount(h(ThemeProvider, { theme: variables }, app()), {
    columns: 60,
    rows: 14,
    painted: true,
  });
  await view.user.keyboard("{Tab}{Tab}");
  const { background } = view.cell("An inbox");
  await unmountAll();
  return background;
}

/** The props of every element of the mounted tree. */
function publishedProps(): Readonly<Record<string, unknown>>[] {
  const all = (instance: DirectInstance): DirectInstance[] => [
    instance,
    ...instance.children.flatMap(all),
  ];
  const roots = latestFocusHost()?.roots();
  if (roots === undefined) throw new Error("nothing is mounted");
  return roots.flatMap(all).map((entry) => entry.props);
}

const failing: () => unknown = async () => Promise.reject(new Error("no"));

describe("Sidebar", () => {
  afterEach(unmountAll);

  it("publishes a named navigation, a named group and the current item", async () => {
    const view = await open();
    expect(node(view, "navigation", "Sidebar")).toMatchObject({ name: "Sidebar" });
    expect(node(view, "group", "Workspace")).toMatchObject({ name: "Workspace" });
    expect(node(view, "button", "Home")?.state.current).toBe("page");
  });

  it("keeps a long item on one row", async () => {
    const view = await open();
    expect(lineOf(view, "An inbox")).toContain("…");
    expect(view.frame()).not.toContain("of the sidebar");
  });

  it("presses an item by keyboard and by pointer", async () => {
    let presses = 0;
    const view = await open({}, {}, () => {
      presses += 1;
    });
    await view.user.keyboard("{Tab}{Tab}{Enter}");
    expect(presses).toBe(1);
    await view.user.press(view.getByText("An inbox", { exact: false }));
    expect(presses).toBe(2);
  });

  it("collapses off the screen and comes back through the trigger", async () => {
    const changes: boolean[] = [];
    const view = await open({}, { onExpandedChange: (isExpanded) => changes.push(isExpanded) });
    expect(lineOf(view, "Page body").indexOf("Page body")).toBeGreaterThanOrEqual(28);
    await view.user.press(view.getByRole("button", { name: "Toggle Sidebar" }));
    expect(view.frame()).not.toContain("Home");
    expect(lineOf(view, "Page body").indexOf("Page body")).toBe(0);
    expect(node(view, "button", "Toggle Sidebar")?.state.expanded).toBe(false);
    await view.user.press(view.getByRole("button", { name: "Toggle Sidebar" }));
    expect(view.frame()).toContain("Home");
    expect(changes).toEqual([false, true]);
  });

  it("collapses to a rail of icons that keep their names", async () => {
    const view = await open({ collapsible: "icon" }, { defaultExpanded: false });
    expect(view.frame()).toContain("⌂");
    expect(view.frame()).not.toContain("Home");
    expect(view.frame()).not.toContain("Workspace");
    expect(node(view, "button", "Home")?.state.current).toBe("page");
    // The icon stands in the middle of the rail's row.
    expect(lineOf(view, "⌂").indexOf("⌂")).toBeGreaterThan(1);
    expect(lineOf(view, "Page body").indexOf("Page body")).toBe(8);
  });

  it("stays open when it is not collapsible, and follows a controlled state otherwise", async () => {
    const view = await open({ collapsible: "none" }, { isExpanded: false });
    expect(view.frame()).toContain("Home");
    await view.rerender(app({}, { isExpanded: false }));
    expect(view.frame()).not.toContain("Home");
    await view.rerender(app({}, { isExpanded: true }));
    expect(view.frame()).toContain("Home");
  });

  it("stands after the content on the right side", async () => {
    const view = await open({ side: "right" });
    expect(lineOf(view, "Page body").indexOf("Page body")).toBe(0);
    expect(view.frame()).toContain("Home");
  });

  it.each(
    (
      [
        ["he-IL", undefined],
        ["en-US", "rtl"],
        ["he-IL", "ltr"],
      ] as const
    ).flatMap(([locale, dir]) =>
      (
        [
          ["left", ["Menu", "Page"]],
          ["right", ["Page", "Menu"]],
        ] as const
      ).flatMap(([side, order]) =>
        (["before", "after"] as const).map((place) => ({ locale, dir, side, place, order })),
      ),
    ),
  )(
    "stands on the $side in $locale with dir $dir, written $place the content",
    async ({ locale, dir, side, place, order }) => {
      const bar = h(Sidebar, { side, key: "bar" }, h("text", null, "Menu"));
      const page = h(SidebarInset, { key: "page" }, h("text", null, "Page"));
      const children = { before: [bar, page], after: [page, bar] }[place];
      const row = h(SidebarProvider, null, children);
      const view = await mount(
        h(I18nProvider, { locale }, h("div", { dir, className: "w-full h-full" }, row)),
        { columns: 60, rows: 4 },
      );
      const words = lineOf(view, "Menu").trim();
      expect(words.split(/[\s│]+/u)).toEqual(order);
    },
  );

  it("tells the hovered current item from another hovered item", async () => {
    const view = await mount(app(), { columns: 60, rows: 14, painted: true });
    await view.user.hover(view.getByText("An inbox", { exact: false }));
    const other = view.cell("An inbox").background;
    await view.user.hover(view.getByText("Home", { exact: false }));
    expect(view.cell("Home").background).not.toEqual(other);
  });

  it("fills a focused item with the sidebar's ring colour", async () => {
    expect(await focusedFill({ "--color-sidebar-ring": "#ff0000" })).not.toEqual(
      await focusedFill({}),
    );
  });

  it("mirrors its rows in a right-to-left locale", async () => {
    const view = await mount(h(I18nProvider, { locale: "he-IL" }, app()), {
      columns: 60,
      rows: 14,
    });
    const line = lineOf(view, "Home");
    expect(line.indexOf("Home")).toBeLessThan(line.indexOf("⌂"));
  });

  it("names itself in the locale's language and draws its trigger in ASCII", async () => {
    const view = await mount(h(I18nProvider, { locale: "de-DE" }, app()), {
      columns: 60,
      rows: 14,
      styleEnvironment: { ascii: true },
    });
    expect(node(view, "navigation", "Seitenleiste")).toMatchObject({ name: "Seitenleiste" });
    expect(node(view, "button", "Seitenleiste umschalten")).toMatchObject({
      name: "Seitenleiste umschalten",
    });
    expect(view.frame()).not.toContain("≡");
  });

  it("points its trigger at each sidebar by an id of its own", async () => {
    await mount(
      h(
        SidebarProvider,
        null,
        h(Sidebar, { "aria-label": "One" }),
        h(Sidebar, { "aria-label": "Two", side: "right" }),
        h(SidebarTrigger),
      ),
      { columns: 80, rows: 6 },
    );
    const published = publishedProps();
    const ids = ["One", "Two"].map(
      (name) => published.find((props) => props["aria-label"] === name)?.["id"],
    );
    expect(new Set(ids).size).toBe(2);
    const trigger = published.find((props) => props["aria-label"] === "Toggle Sidebar");
    expect(trigger?.["aria-controls"]).toBe(ids.join(" "));
  });

  it("reports an onExpandedChange that rejects", async () => {
    const errors: unknown[] = [];
    const view = await mount(app({}, { onExpandedChange: failing }), {
      columns: 60,
      rows: 14,
      onError: (error) => errors.push(error),
    });
    await view.user.press(view.getByRole("button", { name: "Toggle Sidebar" }));
    await vi.waitFor(() => expect(errors).toHaveLength(1));
  });

  it("keeps the id and data attributes of SidebarContent", async () => {
    const attributes: object = { id: "middle", "data-testid": "content" };
    const view = await mount(
      h(
        SidebarProvider,
        null,
        h(Sidebar, null, h(SidebarContent, attributes, h("span", null, "x"))),
      ),
    );
    expect(view.getAllByTestId("content")).toHaveLength(1);
    expect(publishedProps().filter((props) => props["id"] === "middle")).toHaveLength(1);
  });

  it("names a group by its label only when it has one, and lets the caller's name win", async () => {
    const own: object = { "aria-labelledby": "theirs" };
    const view = await mount(
      h(
        SidebarProvider,
        null,
        h(
          Sidebar,
          null,
          h(
            SidebarContent,
            null,
            h(SidebarGroup, null, h(SidebarGroupLabel, null, "Heading"), h("span", null, "a")),
            h(SidebarGroup, null, h("span", null, "Bare")),
            h(SidebarGroup, own, h(SidebarGroupLabel, null, "Other"), h("span", null, "c")),
            h("span", { id: "theirs" }, "Theirs"),
          ),
        ),
      ),
    );
    const groups = view
      .accessibility()
      .nodes.filter((entry) => entry.role === "group")
      .map((entry) => entry.name);
    // The group without a label has no name.
    expect(groups).toEqual(["Heading", "", "Theirs"]);
    // No reference points at an element that is not there.
    const published = publishedProps();
    const ids = new Set(published.map((props) => props["id"]));
    const references = published
      .map((props) => props["aria-labelledby"])
      .filter((id) => id !== undefined);
    expect(references).toHaveLength(2);
    expect(references.filter((id) => !ids.has(id))).toEqual([]);
  });

  it("keeps a trigger that stands alone at the start of the content, not in its middle", async () => {
    const view = await open();
    const line = lineOf(view, "Page body");
    const trigger = view
      .frame()
      .split("\n")
      .find((text) => text.includes("≡"));
    expect(trigger?.indexOf("≡")).toBeLessThanOrEqual(line.indexOf("Page body") + 2);
  });
});
