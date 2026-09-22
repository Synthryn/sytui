import { childAt, projectUi, renderNative, requireRender } from "./helpers.ts";
import { ListController, SelectionController } from "@sytui/controllers";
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
    const trigger = childAt(select, 0);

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
    expect(childAt(trigger, 0).props).toMatchObject({ text: "select an option" });
    expect(childAt(select, 1).props).toMatchObject({ style: { interaction: { disabled: true } } });
  });

  it("reuses List and a matching controller for the open option surface", () => {
    const controller = new ListController({
      items: controllerItems(),
      selectedIndex: 1,
    });
    const select = Select({ id: "view", label: "View", items, open: true, controller });
    const trigger = childAt(select, 0);
    const popover = childAt(select, 1);
    const panel = childAt(popover, 0);
    const list = childAt(panel, 0);
    const active = childAt(list, 1);
    const backdrop = childAt(popover, 1);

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

  it("keeps controller selection dispatchable through the public action boundary", () => {
    const controller = new ListController({
      items: controllerItems(),
      selectedIndex: 1,
    });
    const scene = projectUi(Select({ items, open: true, controller }));
    const logs = scene.nodes.find((node) => node.semantics?.name === "Logs");
    expect(logs).toBeDefined();
    const binding = logs?.bindings.find((candidate) => candidate.commandId === "select.select");
    expect(binding?.actionId).toBeDefined();
    expect(logs?.bindings).toEqual([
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

    expect(childAt(disabled, 0).props).toMatchObject({
      semantics: { state: { disabled: true, expanded: false } },
      bindings: [{ disabled: true }],
    });
    expect(childAt(empty, 1)).toMatchObject({
      kind: "overlay",
      props: { semantics: { role: "menu" } },
    });
    const emptyList = childAt(childAt(childAt(empty, 1), 0), 0);
    expect(emptyList.props).toMatchObject({ semantics: { role: "list", value: "no modes" } });
    expect(childAt(error, 2).props).toMatchObject({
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
    const popover = childAt(select, 1);
    const options = childAt(childAt(popover, 0), 0);
    const clear = childAt(select, 2);

    expect(select.props).toMatchObject({ semantics: { value: "Alpha, Beta" } });
    expect(popover.props).toMatchObject({ semantics: { role: "listbox" } });
    expect(options.props).toMatchObject({ semantics: { role: "listbox" } });
    expect(options.children[0]?.props).toMatchObject({ className: "bold" });
    expect(clear.props).toMatchObject({
      semantics: { role: "button", name: "clear Modes" },
      bindings: [{ commandId: "select.clear", pointerRoutes: [{ gesture: "activate" }] }],
    });
    expect(options.children[0]?.children[1]?.props).toMatchObject({
      semantics: { state: { selected: true, checked: true } },
    });
  });

  it("keeps large option surfaces bounded around the selected row", () => {
    const select = Select({
      id: "large",
      items: Array.from({ length: 100 }, (_, index) => ({ id: index, label: `Mode ${index}` })),
      selectedId: 50,
      maxVisibleItems: 3,
      open: true,
    });
    const list = childAt(childAt(childAt(select, 1), 0), 0);
    expect(list.children).toHaveLength(3);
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
