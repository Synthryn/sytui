import { renderNative, type NativeRendered, type NativeRenderOptions } from "./helpers.ts";
import { createStyleStateSnapshot, DARK_THEME, type StyleTheme } from "@sytui/core";
import { cx, type UIElement } from "@sytui/jsx";
import { describe, expect, it } from "vitest";

import {
  Button,
  Dialog,
  FailureState,
  Input,
  List,
  LoadingState,
  Popover,
  Table,
  StatusBar,
  Tabs,
  Text,
  UI_THEME_PRESET_NAMES,
  UI_THEME_PRESETS,
} from "../src/index.ts";

const baseOptions = {
  baseRevision: null,
  revision: 1n,
  sessionGeneration: 1n,
  viewport: { columns: 40, rows: 8 },
} as const;

function requireRendered(result: ReturnType<typeof renderNative>): NativeRendered {
  return result.value;
}

function render(element: UIElement, options: Partial<NativeRenderOptions> = {}): NativeRendered {
  return requireRendered(renderNative(element, { ...baseOptions, ...options }));
}

function requireTarget(rendered: NativeRendered, role: "button" | "textbox"): bigint {
  const target = rendered.interaction.targets.find((candidate) => {
    const node = rendered.scene.nodes.find(
      (sceneNode) => sceneNode.id === String(candidate.nodeId),
    );
    return node?.semantics?.role === role;
  });
  if (target === undefined) throw new Error(`missing ${role} target`);
  return target.nodeId;
}

describe("@sytui/ui semantic visual recipes", () => {
  it("gives buttons and inputs visible focus and disabled states", () => {
    const buttonElement = Button({
      id: "save",
      label: "Save",
      children: Text({ text: "Save" }),
    });
    const buttonBaseline = render(buttonElement);
    const buttonId = requireTarget(buttonBaseline, "button");
    const buttonState = createStyleStateSnapshot({
      interaction: buttonBaseline.interaction,
      focusedNodeId: buttonId,
    });
    const focusedButton = render(buttonElement, {
      focusedNodeId: buttonId,
      styleState: buttonState,
    });

    expect(focusedButton.cellFrame.styles).toContainEqual(
      expect.objectContaining({ background: "yellow", attributes: ["inverse"] }),
    );

    const disabledButton = render(
      Button({ id: "disabled", label: "Disabled", disabled: true, children: Text({ text: "x" }) }),
    );
    expect(disabledButton.cellFrame.styles).toContainEqual(
      expect.objectContaining({ foreground: "cyan", attributes: ["dim"] }),
    );

    const inputElement = Input({ id: "query", label: "Query", value: "hello" });
    const inputBaseline = render(inputElement);
    const inputId = requireTarget(inputBaseline, "textbox");
    const inputState = createStyleStateSnapshot({
      interaction: inputBaseline.interaction,
      focusedNodeId: inputId,
    });
    const focusedInput = render(inputElement, {
      focusedNodeId: inputId,
      styleState: inputState,
    });

    expect(focusedInput.cellFrame.styles).toContainEqual(
      expect.objectContaining({ background: "black", attributes: ["inverse"] }),
    );
  });

  it("keeps lifecycle distinctions when colors are unavailable", () => {
    const options = { styleEnvironment: { ascii: true, noColor: true } };
    const loading = render(LoadingState({ message: "loading" }), options);
    const failure = render(FailureState({ message: "failed" }), options);

    expect(loading.cellFrame.styles).toContainEqual(
      expect.objectContaining({ foreground: "default", attributes: ["dim"] }),
    );
    expect(failure.cellFrame.styles).toContainEqual(
      expect.objectContaining({ foreground: "default", attributes: ["bold"] }),
    );
    expect(loading.result.styleEnvironment).toMatchObject({ ascii: true, noColor: true });
  });

  it("lets caller utilities override the catalogue default", () => {
    const rendered = render(
      Button({ className: "bg-danger", label: "Delete", children: Text({ text: "Delete" }) }),
      { focusedNodeId: null },
    );

    expect(rendered.cellFrame.styles).toContainEqual(
      expect.objectContaining({ background: "red" }),
    );
  });

  it("styles core collections with recipe paint and preserves caller precedence", () => {
    const list = List({
      id: "files",
      className: "bg-danger",
      style: { paint: { foreground: "accent" } },
      partStyles: { root: { className: "bold" }, item: { className: "underline" } },
      items: [{ id: "one", label: "One" }],
    });
    const tabs = Tabs({
      id: "views",
      partStyles: {
        tablist: { className: "gap-2" },
        tab: { className: "bold" },
        tabpanel: { className: "p-0" },
      },
      items: [{ id: "one", label: "One", panel: Text({ text: "one" }) }],
    });
    const table = Table({
      id: "jobs",
      columns: [{ id: "name", label: "Name" }],
      rows: [{ id: "one", cells: ["One"] }],
    });

    expect(list.props.className).toContain("fg-text");
    expect(list.props.className).toContain("bg-danger");
    expect(list.props.className).toContain("bold");
    expect(list.children[0]?.props.className).toContain("bg-surface");
    expect(list.children[0]?.props.className).toContain("underline");
    expect(tabs.props.className).toContain("bg-surface");
    expect(tabs.children[0]?.props.className).toContain("gap-2");
    expect(tabs.children[1]?.props.className).toContain("p-0");
    expect(table.props.className).toContain("fg-text");
    expect(table.children[1]?.children[1]?.props.className).toContain("bg-surface");
    expect(table.children[1]?.children[1]?.props.className).toContain("selected:bg-selection");

    for (const presetName of UI_THEME_PRESET_NAMES) {
      const rendered = render(table, { theme: UI_THEME_PRESETS[presetName] });
      expect(rendered.cellFrame.columns).toBe(40);
      expect(rendered.cellFrame.cells).toHaveLength(40 * 8);
    }
    expect(table.props.className).toContain("fg-text");
  });

  it("keeps a selected collection row perceivable at 20 columns without colour", () => {
    const table = Table({
      id: "jobs",
      selectedId: "selected",
      columns: [{ id: "name", label: "Name" }],
      rows: [
        { id: "other", cells: ["Other"] },
        { id: "selected", cells: ["Selected"] },
      ],
    });
    const rendered = render(table, {
      viewport: { columns: 20, rows: 8 },
      styleEnvironment: { ascii: true, noColor: true },
    });
    const selected = rendered.scene.nodes.find((node) => node.semantics?.name === "row selected");

    expect(selected?.style.paint).toMatchObject({
      background: "default",
      emphasis: ["inverse"],
    });
    expect(rendered.cellFrame.columns).toBe(20);
    expect(rendered.cellFrame.cells).toHaveLength(20 * 8);
  });

  it("keeps custom recipe surfaces and composed aliases on the public path", () => {
    const theme: StyleTheme = {
      ...DARK_THEME,
      id: "ui-custom-recipe-theme",
      utilityAliases: { card: "p-1 fg-brand" },
      tokens: { ...DARK_THEME.tokens, brand: "red" },
      recipes: {
        "app-button": {
          base: { paint: { background: "surface" } },
          variants: [
            {
              name: "focus",
              when: { state: { focus: true } },
              style: { paint: { background: "warning" } },
            },
          ],
        },
      },
    };
    const element = Button({
      id: 11n,
      label: "Apply",
      className: cx("card", "focus:ansi256:underline"),
      style: { recipe: "app-button" },
    });

    const baseline = render(element, {
      theme,
      focusedNodeId: null,
      styleEnvironment: { colorDepth: "ansi16" },
    });
    const focused = render(element, {
      theme,
      focusedNodeId: 11n,
      styleEnvironment: { colorDepth: "ansi256" },
    });

    expect(baseline.cellFrame.styles).toContainEqual(
      expect.objectContaining({ background: "black", foreground: "red" }),
    );
    expect(focused.cellFrame.styles).toContainEqual(
      expect.objectContaining({ background: "yellow", attributes: ["underline"] }),
    );
  });

  it("lets representative headless surfaces replace defaults with one recipe", () => {
    const surfaces = [
      Button({ style: { recipe: "app-surface" }, children: "button" }),
      Input({ style: { recipe: "app-surface" }, value: "input" }),
      Tabs({ style: { recipe: "app-surface" }, items: [{ id: "one", label: "One" }] }),
      List({ style: { recipe: "app-surface" }, items: [{ id: "one", label: "One" }] }),
      Dialog({ style: { recipe: "app-surface" }, children: "dialog" }),
      Popover({ open: true, style: { recipe: "app-surface" }, children: "popover" }),
      StatusBar({ style: { recipe: "app-surface" }, items: [{ id: "one", label: "One" }] }),
    ];
    for (const surface of surfaces) {
      expect(surface.props.style).toMatchObject({ recipe: "app-surface" });
      expect(surface.props.className).toBeUndefined();
    }
  });
});
