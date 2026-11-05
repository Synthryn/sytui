import {
  getElement,
  getElementById,
  getElementByRole,
  isBackdrop,
  projectUi,
  queryElements,
  renderNative,
  requireRender,
  sceneNodeByRole,
  semanticName,
  semanticRole,
  textOf,
} from "./helpers.ts";
import { ListController, SelectionController } from "@sytui/controllers";
import { createActionRegistry } from "@sytui/jsx";
import { describe, expect, it, vi } from "vitest";

import { Select } from "../src/select.ts";
import { Text } from "../src/controls.ts";

function trackedString(target: StringConstructor, onCall: () => void): StringConstructor {
  return new Proxy(target, {
    apply(stringTarget, thisArgument, argumentsList: unknown[]) {
      onCall();
      const result: unknown = Reflect.apply(stringTarget, thisArgument, argumentsList);
      if (typeof result !== "string") throw new TypeError("String call returned a non-string");
      return result;
    },
  });
}

const items = [
  { id: "summary", label: "Summary" },
  { id: "logs", label: "Logs", description: "recent activity" },
  { id: "disabled", label: "Disabled", disabled: true },
] as const;

function controllerItems(): readonly {
  readonly id: string;
  readonly label: string;
  readonly disabled?: boolean;
}[] {
  return items.map((item) => ({
    id: item.id,
    label: item.label,
    disabled: "disabled" in item && item.disabled,
  }));
}

describe("@sytui/ui select", () => {
  it("projects a closed trigger as a controlled button with a placeholder", () => {
    const select = Select({ id: "view", label: "View", items });
    const trigger = getElementByRole(select, "button", "View");

    expect(select.props).toMatchObject({
      semantics: { role: "region", name: "View", value: "select an option" },
    });
    expect(trigger.props).toMatchObject({
      id: "view:trigger",
      semantics: {
        role: "button",
        name: "View",
        value: "select an option",
        state: { expanded: false, disabled: false },
      },
      style: { interaction: { focusable: true, disabled: false } },
      bindings: [
        {
          commandId: "select.open",
          keyboardRoutes: [
            { keys: ["Enter"] },
            { keys: [" "] },
            { keys: ["ArrowDown"] },
            { keys: ["ArrowUp"] },
          ],
        },
      ],
    });
    expect(textOf(trigger)).toBe("select an option▾");
    expect(JSON.stringify(trigger)).toContain("chevron-down");
    expect(getElementById(select, "view:popover").props).toMatchObject({
      style: { interaction: { disabled: true } },
    });
  });

  it("reuses List and a matching controller for the open option surface", () => {
    const controller = new ListController({
      items: controllerItems(),
      selectedIndex: 1,
    });
    const select = Select({ id: "view", label: "View", items, open: true, controller });
    const trigger = getElementByRole(select, "button", "View");
    const popover = getElementById(select, "view:popover");
    const panel = getElementByRole(select, "region", "View option panel");
    const list = getElementByRole(select, "list", "View options");
    const active = getElementByRole(list, "listitem", "Logs");
    const backdrop = getElement(popover, isBackdrop, "select backdrop");

    expect(trigger.props).toMatchObject({
      semantics: { state: { expanded: true }, value: "Logs" },
      bindings: [{ commandId: "select.close" }],
    });
    expect(popover).toMatchObject({
      kind: "overlay",
      props: {
        layer: "popover",
        semantics: {
          role: "menu",
          name: "View options",
        },
        bindings: [
          {
            commandId: "select.close",
            keyboardRoutes: [{ keys: ["Escape"] }],
            pointerRoutes: [{ gesture: "context", button: "secondary" }],
          },
        ],
      },
    });
    expect(popover.props.className).toBeUndefined();
    expect(panel).toMatchObject({
      kind: "overlay",
      props: {
        anchorId: "view:trigger",
        semantics: { relationships: ["view:trigger"] },
      },
    });
    expect(list.props).toMatchObject({ semantics: { role: "list", value: "Logs" } });
    expect(active.props).toMatchObject({
      semantics: { role: "listitem", name: "Logs", state: { selected: true } },
      style: { interaction: { focusable: true, disabled: false } },
      bindings: [
        { commandId: "select.select" },
        {
          commandId: "selection.previous",
          keyboardRoutes: [{ keys: ["ArrowUp"] }, { keys: ["k"] }],
        },
        {
          commandId: "selection.next",
          keyboardRoutes: [{ keys: ["ArrowDown"] }, { keys: ["j"] }],
        },
        { commandId: "selection.first" },
        { commandId: "selection.last" },
        { commandId: "selection.scroll" },
      ],
    });
    expect(backdrop.props).toMatchObject({
      label: "close View",
      style: { interaction: { focusable: false, disabled: false, pointerEvents: "auto" } },
      bindings: [
        {
          commandId: "select.close",
          pointerRoutes: [
            { gesture: "activate", button: "primary" },
            { gesture: "context", button: "secondary" },
          ],
        },
      ],
    });
  });

  it("keeps controller selection dispatchable through the public action boundary", async () => {
    const controller = new ListController({
      items: controllerItems(),
      selectedIndex: 1,
    });
    const scene = projectUi(Select({ items, open: true, controller }));
    const logs = sceneNodeByRole(scene, "listitem", "Logs");
    const registry = createActionRegistry();
    expect(registry.register("select.select", () => undefined)).toMatchObject({ ok: true });
    expect(registry.register("selection.next", () => undefined)).toMatchObject({ ok: true });
    await expect(
      registry.dispatch(scene, logs.id, { kind: "keyboard", key: "Enter" }),
    ).resolves.toMatchObject({ ok: true, value: { commandId: "select.select", nodeId: logs.id } });
    await expect(
      registry.dispatch(scene, logs.id, { kind: "keyboard", key: "ArrowDown" }),
    ).resolves.toMatchObject({ ok: true, value: { commandId: "selection.next", nodeId: logs.id } });
    expect(logs.bindings).toEqual([
      expect.objectContaining({ commandId: "select.select" }),
      expect.objectContaining({ commandId: "selection.previous" }),
      expect.objectContaining({ commandId: "selection.next" }),
      expect.objectContaining({ commandId: "selection.first" }),
      expect.objectContaining({ commandId: "selection.last" }),
      expect.objectContaining({ commandId: "selection.scroll" }),
    ]);
  });

  it("renders disabled, empty, and error states without losing a useful message", () => {
    const disabled = Select({
      label: "Mode",
      items: [{ id: "only", label: "Only", disabled: true }],
      disabled: true,
      open: true,
    });
    const empty = Select({ label: "Mode", items: [], open: true, emptyLabel: "no modes" });
    const error = Select({
      id: "mode",
      label: "Mode",
      items,
      error: "unable to load modes",
    });

    expect(getElementByRole(disabled, "button", "Mode").props).toMatchObject({
      semantics: { state: { disabled: true, expanded: false } },
      bindings: [{ disabled: true }],
    });
    expect(getElementByRole(empty, "menu", "Mode options")).toMatchObject({ kind: "overlay" });
    const emptyList = getElementByRole(empty, "list", "Mode options");
    expect(emptyList.props).toMatchObject({ semantics: { role: "list", value: "no modes" } });
    expect(textOf(emptyList)).toBe("no modes");
    expect(getElementByRole(error, "status", "Mode error").props).toMatchObject({
      semantics: {
        role: "status",
        name: "Mode error",
        value: "unable to load modes",
        live: "assertive",
      },
    });
  });

  it("projects multiple selection, typeahead, clear, groups, and replaceable cells", () => {
    const controller = new SelectionController({
      items: [
        { id: "alpha", label: "Alpha" },
        { id: "beta", label: "Beta" },
      ],
      selectionMode: "multiple",
      selectedIds: ["alpha", "beta"],
    });
    const select = Select({
      id: "multi",
      label: "Modes",
      items: [
        {
          id: "group",
          label: "Modes",
          kind: "group",
          items: [
            { id: "alpha", label: "Alpha", content: Text({ text: "A" }) },
            { id: "beta", label: "Beta" },
          ],
        },
      ],
      multiple: true,
      typeahead: true,
      clearable: true,
      open: true,
      controller,
      partStyles: { group: { className: "bold" } },
    });
    const popover = getElementById(select, "multi:popover");
    const options = getElementById(select, "multi:options");
    const clear = getElementByRole(select, "button", "clear Modes");

    expect(select.props).toMatchObject({ semantics: { value: "Alpha, Beta" } });
    expect(popover.props).toMatchObject({ semantics: { role: "listbox" } });
    expect(options.props).toMatchObject({ semantics: { role: "listbox" } });
    expect(getElementByRole(options, "region", "Modes").props).toMatchObject({ className: "bold" });
    expect(clear.props).toMatchObject({
      semantics: { role: "button", name: "clear Modes" },
      bindings: [{ commandId: "select.clear", pointerRoutes: [{ gesture: "activate" }] }],
    });
    for (const name of ["Alpha", "Beta"]) {
      expect(getElementByRole(options, "option", name).props).toMatchObject({
        semantics: { state: { selected: true, checked: true } },
      });
    }
    const customCell = textOf(getElementByRole(options, "option", "Alpha"));
    expect(customCell).toMatch(/A$/u);
    expect(customCell).not.toContain("Alpha");
  });

  it("keeps large option surfaces bounded around the selected row", () => {
    const select = Select({
      id: "large",
      items: Array.from({ length: 100 }, (_, index) => ({ id: index, label: `Mode ${index}` })),
      selectedId: 50,
      maxVisibleItems: 3,
      open: true,
    });
    const list = getElementById(select, "large:options");
    expect(
      queryElements(list, (element) => semanticRole(element) === "listitem").map(semanticName),
    ).toEqual(["Mode 49", "Mode 50", "Mode 51"]);
  });

  it("keeps rich grouped multi-select windows bounded around the active option", () => {
    const select = Select({
      id: "large-rich",
      items: Array.from({ length: 100 }, (_, index) => ({
        id: `option-${index}`,
        label: `Option ${index}`,
        group: "Options",
      })),
      selectedIds: ["option-50"],
      multiple: true,
      typeahead: true,
      maxVisibleItems: 3,
      open: true,
    });
    const scene = projectUi(select);
    const options = scene.nodes.filter((node) => node.semantics?.role === "option");
    expect(options).toHaveLength(3);
    expect(options.filter((node) => node.semantics?.state.selected)).toHaveLength(1);
    expect(
      options.find((node) => node.semantics?.name === "Option 50")?.style.interaction.focusable,
    ).toBe(true);
  });

  it("keeps large multiple-selection key lookup linear", () => {
    const count = 256;
    const ids = Array.from({ length: count }, (_, index) => `option-${index}`);
    let keyConversions = 0;

    try {
      vi.stubGlobal(
        "String",
        trackedString(globalThis.String, () => {
          keyConversions += 1;
        }),
      );
      const select = Select({
        items: ids.map((id, index) => ({ id, label: `Option ${index}` })),
        selectedIds: ids,
        selectionMode: "multiple",
      });

      expect(select.props).toMatchObject({
        semantics: { value: ids.map((_, index) => `Option ${index}`).join(", ") },
      });
    } finally {
      vi.unstubAllGlobals();
    }

    expect(keyConversions).toBeLessThanOrEqual(count * 10);
  });

  it.each([20, 40, 80, 120])("keeps the select render bounded at %i columns", (columns) => {
    const rendered = requireRender(
      renderNative(
        Select({
          id: "view",
          label: "View",
          items,
          selectedId: "logs",
          open: true,
        }),
        {
          sessionGeneration: 1n,
          revision: 1n,
          baseRevision: null,
          viewport: { columns, rows: 8 },
        },
      ),
    );

    expect(rendered.cellFrame.columns).toBe(columns);
    expect(rendered.cellFrame.cells).toHaveLength(columns * 8);
  });
});
