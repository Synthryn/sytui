import { createElement as h, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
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

describe("Sidebar", () => {
  afterEach(unmountAll);

  it("publishes a named navigation, a named group and the current item", async () => {
    const view = await open();
    expect(node(view, "navigation", "Sidebar")).toBeDefined();
    expect(node(view, "group", "Workspace")).toBeDefined();
    expect(node(view, "button", "⌂Home")?.state.current).toBe("page");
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
});
