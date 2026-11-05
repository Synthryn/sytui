import { describe, expect, it } from "vitest";

import {
  Button,
  Dialog,
  Input,
  List,
  LoadingState,
  Popover,
  StatusBar,
  Tabs,
  Text,
} from "../src/index.ts";
import {
  bindingCommandIds,
  classTokens,
  getElement,
  getElementByRole,
  getElementByText,
  isBackdrop,
  textOf,
} from "./helpers.ts";

describe("headless component part contracts", () => {
  it("styles button content and preserves native focus semantics", () => {
    const button = Button({
      id: "run",
      label: "Run",
      partStyles: {
        root: { className: "bg-danger", style: { paint: { foreground: "warning" } } },
        content: { className: "underline" },
      },
      children: Text({ text: "Run" }),
    });

    expect(classTokens(button)).toContain("bg-danger");
    expect(button.props.style).toMatchObject({
      paint: { foreground: "warning" },
      interaction: { disabled: false, focusable: true },
    });
    expect(classTokens(getElementByText(button, "Run"))).toContain("underline");
    expect(button.props.semantics).toMatchObject({ role: "button", state: { disabled: false } });
  });

  it("applies both root and input overrides without moving controller state", () => {
    const input = Input({
      id: "query",
      value: "draft",
      partStyles: {
        root: { className: "bg-danger" },
        input: { className: "underline", style: { paint: { foreground: "accent" } } },
      },
    });

    expect(classTokens(input)).toEqual(expect.arrayContaining(["bg-danger", "underline"]));
    expect(input.props.style).toMatchObject({ paint: { foreground: "accent" } });
    expect(input.props.semantics).toMatchObject({ role: "textbox", value: "draft" });
  });

  it("projects validation and read-only state without changing the input role", () => {
    const input = Input({
      label: "Name",
      value: "draft",
      readOnly: true,
      invalid: true,
      error: "use a different name",
      semantics: { description: "project name", role: "region" },
    });

    expect(classTokens(input)).toEqual(expect.arrayContaining(["fg-danger", "border-danger"]));
    expect(input.props).toMatchObject({
      readOnly: true,
      style: { interaction: { disabled: false, focusable: true } },
      semantics: {
        role: "textbox",
        name: "Name",
        description: "project name; read-only; error: use a different name",
      },
    });
  });

  it("exposes tablist, tab, and panel surfaces with selected state", () => {
    const tabs = Tabs({
      id: "sections",
      activeId: "logs",
      partStyles: {
        root: { className: "border-danger" },
        tablist: { className: "bg-surface" },
        tab: { className: "bold" },
        tabpanel: { className: "p-2" },
      },
      items: [
        { id: "overview", label: "Overview" },
        { id: "logs", label: "Logs", panel: Text({ text: "log output" }) },
      ],
    });

    const tabList = getElementByRole(tabs, "tablist");
    const selectedTab = getElementByRole(tabs, "tab", "Logs");
    const panel = getElementByRole(tabs, "tabpanel", "Logs");
    expect(classTokens(tabs)).toEqual(expect.arrayContaining(["border-danger", "col"]));
    expect(classTokens(tabList)).toContain("row");
    expect(classTokens(selectedTab)).toEqual(
      expect.arrayContaining(["border-b", "selected:border-accent", "selected:bold"]),
    );
    expect(classTokens(getElementByRole(tabs, "tab", "Overview"))).toContain("selected:bold");
    expect(classTokens(panel)).toEqual(expect.arrayContaining(["p-2", "pt-1"]));
    expect(selectedTab.props.semantics).toMatchObject({
      role: "tab",
      state: { selected: true, disabled: false },
    });
    expect(textOf(panel)).toBe("log output");
  });

  it("styles list items while preserving selection and navigation bindings", () => {
    const list = List({
      id: "files",
      selectedId: "readme",
      partStyles: {
        root: { className: "border-danger" },
        item: { className: "bold" },
      },
      items: [
        { id: "src", label: "src" },
        { id: "readme", label: "README" },
      ],
    });

    const selected = getElementByRole(list, "listitem", "README");
    expect(classTokens(list)).toEqual(expect.arrayContaining(["border-danger", "fg-text"]));
    expect(classTokens(selected)).toEqual(expect.arrayContaining(["bg-surface", "bold"]));
    expect(selected.props.semantics).toMatchObject({
      role: "listitem",
      state: { selected: true, disabled: false },
    });
    expect(bindingCommandIds(selected)).toContain("list.select");
    expect(getElementByRole(list, "listitem", "src").props.semantics).toMatchObject({
      state: { selected: false },
    });
  });

  it("styles dialog and popover content plus modal backdrops without changing roles", () => {
    const partStyles = {
      root: { className: "border-danger", style: { recipe: "app-surface" } },
      content: { className: "p-2" },
      backdrop: { className: "bg-surface", style: { interaction: { pointerEvents: "none" } } },
    } as const;
    const dialog = Dialog({
      columns: 80,
      children: Text({ text: "dialog" }),
      partStyles,
    });
    const popover = Popover({
      open: true,
      layer: "modal",
      children: Text({ text: "popover" }),
      partStyles,
    });

    for (const [surface, content] of [
      [dialog, "dialog"],
      [popover, "popover"],
    ] as const) {
      expect(surface.props.className).toBe("border-danger");
      expect(surface.props.semantics).toMatchObject({ role: "dialog" });
      expect(getElementByText(surface, content).props.className).toBe("p-2");
      expect(getElement(surface, isBackdrop, "modal backdrop").props.className).toBe("bg-surface");
    }
  });

  it("styles status values and keeps lifecycle state in semantic props", () => {
    const status = StatusBar({
      partStyles: {
        root: { className: "border-danger" },
        item: { className: "underline" },
        value: { className: "fg-accent" },
      },
      items: [{ id: "build", label: "build", value: "ready" }],
    });
    expect(status.props.className).toBe("border-danger");
    expect(getElementByRole(status, "status", "build").props.className).toBe("underline");
    expect(getElementByText(status, "build: ready").props.className).toBe("fg-accent");
    expect(status.props.semantics).toMatchObject({ role: "status", live: "polite" });

    const loading = LoadingState({
      message: "loading",
      partStyles: { message: { className: "underline" } },
    });
    expect(classTokens(getElementByText(loading, "loading"))).toContain("underline");
    expect(loading.props.semantics).toMatchObject({ role: "status", live: "polite" });
  });
});
