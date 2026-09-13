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

    expect(button.props.className).toContain("bg-danger");
    expect(button.props.style).toMatchObject({
      paint: { foreground: "warning" },
      interaction: { disabled: false, focusable: true },
    });
    expect(button.children[0]?.props.className).toContain("underline");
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

    expect(input.props.className).toContain("bg-danger");
    expect(input.props.className).toContain("underline");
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

    expect(input.props.className).toContain("fg-danger border-danger");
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
        tab: { className: "selected:bg-selection" },
        tabpanel: { className: "p-2" },
      },
      items: [
        { id: "overview", label: "Overview" },
        { id: "logs", label: "Logs", panel: Text({ text: "log output" }) },
      ],
    });

    const tabList = tabs.children[0];
    const panel = tabs.children[1];
    expect(tabs.props.className).toContain("border-danger");
    expect(tabs.props.className).toContain("bg-surface");
    expect(tabList?.props.className).toContain("bg-surface");
    expect(tabList?.props.className).toContain("border-border");
    expect(tabList?.children[1]?.props.className).toContain("selected:bg-selection");
    expect(panel?.props.className).toContain("p-2");
    expect(panel?.props.className).toContain("bg-surface");
    expect(tabList?.children[1]?.props.semantics).toMatchObject({
      role: "tab",
      state: { selected: true, disabled: false },
    });
  });

  it("styles list items while preserving selection and navigation bindings", () => {
    const list = List({
      id: "files",
      selectedId: "readme",
      partStyles: {
        root: { className: "border-danger" },
        item: { className: "selected:bg-selection" },
      },
      items: [
        { id: "src", label: "src" },
        { id: "readme", label: "README" },
      ],
    });

    const selected = list.children[1];
    expect(list.props.className).toContain("border-danger");
    expect(list.props.className).toContain("fg-text");
    expect(selected?.props.className).toContain("bg-surface");
    expect(selected?.props.className).toContain("selected:bg-selection");
    expect(selected?.props.semantics).toMatchObject({
      role: "listitem",
      state: { selected: true, disabled: false },
    });
    expect(selected?.props.bindings).toEqual(
      expect.arrayContaining([expect.objectContaining({ commandId: "list.select" })]),
    );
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

    for (const surface of [dialog, popover]) {
      expect(surface.props.className).toBe("border-danger");
      expect(surface.props.semantics).toMatchObject({ role: "dialog" });
      expect(surface.children[0]?.props.className).toBe("p-2");
      expect(surface.children[1]?.props.className).toBe("bg-surface");
      expect(surface.children[1]?.props.stacking).toBe("backdrop");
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
    const item = status.children[0];

    expect(status.props.className).toBe("border-danger");
    expect(item?.props.className).toBe("underline");
    expect(item?.children[0]?.props.className).toBe("fg-accent");
    expect(status.props.semantics).toMatchObject({ role: "status", live: "polite" });

    const loading = LoadingState({
      message: "loading",
      partStyles: { message: { className: "underline" } },
    });
    expect(loading.children[0]?.props.className).toContain("underline");
    expect(loading.props.semantics).toMatchObject({ role: "status", live: "polite" });
  });
});
