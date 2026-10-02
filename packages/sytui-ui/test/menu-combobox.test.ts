import { childAt, projectUi, renderNative, requireRender } from "./helpers.ts";
import {
  ComboboxController,
  ContextMenuController,
  MenuController,
  TextInputController,
  type ControllerItem,
} from "@sytui/controllers";
import {
  inputControllerMetadataFor,
  type UIElement,
  type UIActionContext,
  type UIPointerActionMetadata,
} from "@sytui/jsx";
import { describe, expect, it } from "vitest";

import type { MenuItem } from "../src/component-types.ts";
import { Combobox, type ComboboxProps } from "../src/combobox.ts";
import { ContextMenu } from "../src/context-menu.ts";
import { dispatchControllerAction } from "../src/controllers.ts";
import { Menu } from "../src/menu.ts";
import type { MenuRenderOptions } from "../src/menu-model.ts";
import { renderEntries as renderMenuEntries } from "../src/menu-rendering.ts";

const items = [
  { id: "open", label: "Open" },
  { id: "rename", label: "Rename", description: "change the name" },
  { id: "disabled", label: "Disabled", disabled: true },
] as const;

function renderMenuEntriesForTest(
  menuItems: readonly MenuItem[],
  visibleActionStart = 0,
  visibleActionEnd = Number.MAX_SAFE_INTEGER,
  activeActionIndex = -1,
): UIElement[] {
  const options: MenuRenderOptions = {
    activeActionIndex,
    actionIndexOffset: 0,
    closeCommandId: "menu.close",
    dismissible: true,
    controller: undefined,
    disabled: false,
    itemKeys: menuItems.map((item) => item.id),
    items: menuItems,
    label: "Actions",
    navigation: false,
    openSubmenuId: null,
    openDelay: 0,
    closeDelay: 0,
    ownerId: "menu",
    partStyles: undefined,
    role: "menu",
    routedBindings: undefined,
    selectCommandId: "menu.select",
    selectedId: undefined,
    selection: undefined,
    submenuCloseCommandId: "menu.submenu.close",
    submenuCommandId: "menu.submenu.open",
    typeahead: false,
    visibleActionStart,
    visibleActionEnd,
  };
  return renderMenuEntries(options);
}

function controllerItems(): readonly ControllerItem[] {
  return items.map((item): ControllerItem => {
    if (item.id === "disabled") return { id: item.id, label: item.label, disabled: true };
    return { id: item.id, label: item.label };
  });
}

function withEnhancement(props: ComboboxProps, key: string, value: unknown): ComboboxProps {
  Object.defineProperty(props, key, { configurable: true, enumerable: true, value });
  return props;
}

function pointerContext(
  nodeId: string,
  commandId: string,
  gesture: "activate" | "context",
  x: number,
  y: number,
): UIActionContext {
  const pointer: UIPointerActionMetadata = {
    phase: "press",
    x,
    y,
    dx: 0,
    dy: 0,
    modifiers: [],
  };
  return {
    nodeId,
    actionId: commandId,
    commandId,
    inputRoute: "pointer",
    gesture,
    button: gesture === "context" ? "secondary" : "primary",
    pointer,
  };
}

describe("navigation catalogue", () => {
  it("keeps action offsets linear across flat items, groups, and separators", () => {
    const menuItems: readonly MenuItem[] = [
      { id: "first", label: "First" },
      { id: "divider", kind: "separator" },
      {
        id: "group",
        kind: "group",
        items: [
          { id: "group-first", label: "Group first" },
          {
            id: "nested-group",
            kind: "group",
            items: [{ id: "target", label: "Target" }],
          },
          { id: "group-last", label: "Group last" },
        ],
      },
      { id: "last", label: "Last" },
    ];

    const targetWindow = renderMenuEntriesForTest(menuItems, 2, 3, 2);
    expect(targetWindow.map((entry) => entry.props.label)).toEqual(["divider", "group"]);
    const nestedGroup = childAt(targetWindow[1], 0);
    const target = childAt(nestedGroup, 0);
    expect(target.props.label).toBe("Target");
    expect(target.props.style).toMatchObject({ interaction: { focusable: true } });

    const lastWindow = renderMenuEntriesForTest(menuItems, 4, 5, 4);
    expect(lastWindow.map((entry) => entry.props.label)).toEqual(["divider", "Last"]);
    expect(lastWindow[1].props.style).toMatchObject({
      interaction: { focusable: true },
    });
  });

  it("keeps public menu window and relationships linear for a large flat menu", () => {
    let kindReads = 0;
    const largeMenu: MenuItem[] = Array.from({ length: 1_024 }, (_, index) => {
      const item: MenuItem = { id: `item-${String(index)}`, label: `Item ${String(index)}` };
      Object.defineProperty(item, "kind", {
        get() {
          kindReads += 1;
          return undefined;
        },
      });
      return item;
    });

    const menu = Menu({
      id: "large-menu",
      items: largeMenu,
      selectedId: "item-1023",
      maxVisibleItems: 8,
    });

    expect(menu.children).toHaveLength(8);
    expect(menu.children.map((entry) => entry.props.label)).toEqual(
      Array.from({ length: 8 }, (_, index) => `Item ${String(index + 1_016)}`),
    );
    expect(menu.children[7].props.style).toMatchObject({ interaction: { focusable: true } });
    expect(kindReads).toBeLessThanOrEqual(largeMenu.length * 20);
  });

  it("preserves maxVisibleItems across separators and grouped actions", () => {
    const menu = Menu({
      id: "bounded-menu",
      selectedId: "last",
      maxVisibleItems: 1,
      items: [
        { id: "first", label: "First" },
        { id: "divider", kind: "separator" },
        {
          id: "group",
          kind: "group",
          items: [
            { id: "group-first", label: "Group first" },
            { id: "group-last", label: "Group last" },
          ],
        },
        { id: "last", label: "Last" },
      ],
    });

    expect(menu.children).toHaveLength(2);
    expect(menu.children.map((entry) => entry.props.label)).toEqual(["divider", "Last"]);
    expect(childAt(menu, 1).props.style).toMatchObject({ interaction: { focusable: true } });
  });

  it("keeps leading and interleaved separators out of controller indexes", () => {
    const controller = new MenuController({
      items: [
        { id: "alpha", label: "Alpha" },
        { id: "bravo", label: "Bravo" },
      ],
      selectedIndex: 1,
    });
    const menu = Menu({
      id: "separator-menu",
      controller,
      items: [
        { id: "leading", kind: "separator" },
        { id: "alpha", label: "Alpha" },
        { id: "middle", kind: "separator" },
        { id: "bravo", label: "Bravo" },
      ],
    });

    expect(childAt(menu, 1).props.style).toMatchObject({ interaction: { focusable: false } });
    expect(childAt(menu, 3).props.style).toMatchObject({ interaction: { focusable: true } });
    expect(menu.props.semantics).toMatchObject({
      value: "Bravo",
      relationships: [
        "separator-menu:menu-separator:key-leading",
        "separator-menu:menu-item:key-alpha",
        "separator-menu:menu-separator:key-middle",
        "separator-menu:menu-item:key-bravo",
      ],
    });
  });

  it("projects grouped, checkable, and nested entries with cell-safe parts", () => {
    const menu = Menu({
      id: "file-menu",
      typeahead: true,
      partStyles: {
        content: { className: "fg-accent" },
        indicator: { className: "bold" },
        shortcut: { className: "fg-muted" },
        submenu: { className: "bg-raised" },
      },
      items: [
        {
          id: "file-group",
          kind: "group",
          label: "File",
          items: [
            { id: "new", label: "New", shortcut: "Ctrl+N" },
            {
              id: "recent",
              label: "Recent",
              submenuOpen: true,
              submenu: [{ id: "one", label: "One" }],
            },
          ],
        },
        { id: "divider", kind: "separator" },
        { id: "autosave", label: "Autosave", kind: "checkbox", checked: true },
        { id: "mode", label: "Mode", kind: "radio", checked: false },
      ],
    });
    expect(menu.props).toMatchObject({
      semantics: {
        role: "menu",
        relationships: [
          "file-menu:menu-group:key-file-group",
          "file-menu:menu-separator:key-divider",
          "file-menu:menu-item:key-autosave",
          "file-menu:menu-item:key-mode",
        ],
      },
    });
    const group = childAt(menu, 0);
    const groupEntry = childAt(group, 2);
    const submenu = childAt(group, 3);
    expect(group.props.semantics).toMatchObject({ role: "region" });
    expect(groupEntry.props.semantics).toMatchObject({
      role: "menuitem",
      state: { expanded: true },
    });
    expect(submenu).toMatchObject({
      kind: "overlay",
      props: { anchorId: "file-menu:menu-item:key-recent" },
    });
    expect(childAt(menu, 1).props.semantics).toMatchObject({ role: "separator" });
    expect(childAt(menu, 2).props.semantics).toMatchObject({ state: { checked: true } });
    expect(childAt(menu, 3).props.semantics).toMatchObject({ state: { checked: false } });
  });

  it("renders menu items as semantic menuitems with roving keyboard and pointer routes", () => {
    const controller = new MenuController({
      items: controllerItems(),
      selectedIndex: 1,
    });
    const menu = Menu({ id: "actions", label: "Actions", items, controller });
    const active = childAt(menu, 1);

    expect(menu.props).toMatchObject({
      semantics: {
        role: "menu",
        name: "Actions",
        value: "Rename",
        relationships: items.map((item) => `actions:menu-item:key-${item.id}`),
      },
    });
    expect(active.props).toMatchObject({
      semantics: { role: "menuitem", name: "Rename", state: { selected: true } },
      style: { interaction: { focusable: true, disabled: false } },
      bindings: [
        {
          commandId: "menu.select",
        },
        {
          commandId: "selection.previous",
          keyboardRoutes: [{ keys: ["ArrowUp"] }, { keys: ["k"] }],
        },
        { commandId: "selection.next", keyboardRoutes: [{ keys: ["ArrowDown"] }, { keys: ["j"] }] },
        { commandId: "selection.first" },
        { commandId: "selection.last" },
        { commandId: "selection.scroll" },
        { commandId: "menu.close", keyboardRoutes: [{ keys: ["Escape"] }] },
      ],
    });
    expect(childAt(menu, 2).props).toMatchObject({
      semantics: { role: "menuitem", state: { disabled: true, selected: false } },
      bindings: [{ commandId: "menu.select", disabled: true }],
    });
    const scene = projectUi(menu);
    expect(scene.nodes.some((node) => node.semantics?.role === "menuitem")).toBe(true);
  });

  it("routes only one duplicate menu key while preserving exact item commands", () => {
    const menu = Menu({
      id: "duplicate-actions",
      typeahead: true,
      items: [
        {
          id: "commands",
          kind: "group",
          items: [
            { id: "same", label: "First", commandId: "duplicate.first" },
            { id: "same", label: "Second", commandId: "duplicate.second" },
            { id: "same", label: "Disabled", commandId: "duplicate.disabled", disabled: true },
          ],
        },
      ],
    });
    const group = childAt(menu, 0);
    const first = childAt(group, 0);
    const second = childAt(group, 1);
    const disabled = childAt(group, 2);

    expect(first.props.style).toMatchObject({
      interaction: { focusable: true, disabled: false },
    });
    expect(second.props.style).toMatchObject({
      interaction: { focusable: false, disabled: false },
    });
    expect(disabled.props.style).toMatchObject({
      interaction: { focusable: false, disabled: true },
    });
    expect(first.props.bindings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ commandId: "duplicate.first" }),
        expect.objectContaining({ commandId: "selection.next" }),
        expect.objectContaining({ commandId: "menu.typeahead" }),
        expect.objectContaining({ commandId: "menu.close" }),
      ]),
    );
    expect(second.props.bindings).toEqual([
      expect.objectContaining({
        commandId: "duplicate.second",
        keyboardRoutes: [{ keys: ["Enter"] }, { keys: [" "] }],
        pointerRoutes: [{ gesture: "activate", button: "primary" }],
      }),
    ]);
    expect(disabled.props.bindings).toEqual([
      expect.objectContaining({ commandId: "duplicate.disabled", disabled: true }),
    ]);
  });

  it("renders a filtered combobox and keeps the open menu anchored to its input", () => {
    const controller = new ComboboxController({
      items: controllerItems(),
      query: "re",
      open: true,
      selectedIndex: 1,
    });
    const combobox = Combobox({ id: "command", label: "Command", items, controller });
    const input = childAt(combobox, 0);
    const popover = childAt(combobox, 1);
    const panel = childAt(popover, 0);
    const menu = childAt(panel, 0);

    expect(combobox.props).toMatchObject({
      semantics: { role: "combobox", name: "Command", state: { expanded: true } },
    });
    expect(input).toMatchObject({
      kind: "input",
      props: {
        value: "re",
        semantics: { role: "textbox", name: "Command", state: { expanded: true } },
      },
    });
    expect(input.props.bindings).toEqual(
      expect.arrayContaining([expect.objectContaining({ commandId: "combobox.close" })]),
    );
    expect(popover).toMatchObject({
      kind: "overlay",
      props: {
        semantics: { role: "listbox" },
      },
    });
    expect(popover.props.className).toBeUndefined();
    expect(panel).toMatchObject({
      kind: "overlay",
      props: {
        anchorId: "command:input",
        semantics: { relationships: ["command:input"] },
      },
    });
    expect(menu.props).toMatchObject({ semantics: { role: "listbox", value: "Rename" } });
    expect(menu.children).toHaveLength(1);
    expect(childAt(menu, 0).props).toMatchObject({
      semantics: { role: "option", name: "Rename" },
    });
  });

  it("keeps the query semantic value separate from the selected option", () => {
    const combobox = Combobox({ id: "command", items, query: "re", open: true });
    const input = childAt(combobox, 0);

    expect(combobox.props.semantics).toMatchObject({ value: "re" });
    expect(input.props).toMatchObject({ value: "re", semantics: { value: "re" } });
  });

  it("retains active and selected identities through a filtered async refresh", () => {
    const controller = new ComboboxController({
      items: controllerItems(),
      activeId: "rename",
      selectedId: "open",
      open: true,
    });
    const refreshed = Combobox({
      id: "command",
      items: [
        { id: "rename", label: "Rename updated" },
        { id: "open", label: "Open updated" },
      ],
      controller,
    });
    const menu = childAt(childAt(childAt(refreshed, 1), 0), 0);

    expect(childAt(menu, 0).props).toMatchObject({
      semantics: { name: "Rename updated", state: { selected: false } },
      style: { interaction: { focusable: true } },
    });
    expect(childAt(menu, 1).props).toMatchObject({
      semantics: { name: "Open updated", state: { selected: true } },
    });
  });

  it("attaches an editable query controller without replacing input semantics", () => {
    const queryController = new TextInputController({ value: "re" });
    const combobox = Combobox(
      withEnhancement({ id: "command", items, open: true }, "queryController", queryController),
    );
    const input = childAt(combobox, 0);

    expect(input).toMatchObject({
      kind: "input",
      props: {
        value: "re",
        semantics: { role: "textbox", value: "re" },
      },
    });
  });

  it("supports inline autocomplete and an explicit closed free-form policy", () => {
    const completed = Combobox(
      withEnhancement({ id: "command", items, query: "re", open: true }, "autocomplete", "inline"),
    );
    expect(childAt(completed, 0).props).toMatchObject({
      value: "Rename",
      selectionStart: 2,
      selectionEnd: 6,
    });

    const constrained = Combobox(
      withEnhancement({ id: "command", items, query: "custom value" }, "freeForm", false),
    );
    expect(childAt(constrained, 0).props.value).toBe("");
  });

  it("keeps a query controller attached while inline completion overrides its textbox value", () => {
    const queryController = new TextInputController({ value: "re" });
    const selectionController = new ComboboxController({
      items: controllerItems(),
      query: "re",
      open: true,
      selectedIndex: 1,
    });
    const combobox = Combobox(
      withEnhancement(
        {
          id: "command",
          items,
          controller: selectionController,
          autocomplete: "inline",
        },
        "queryController",
        queryController,
      ),
    );
    const input = childAt(combobox, 0);
    const panel = childAt(childAt(combobox, 1), 0);

    expect(input.props).toMatchObject({
      value: "Rename",
      selectionStart: 2,
      selectionEnd: 6,
      semantics: { role: "textbox", value: "Rename" },
    });
    expect(input.props.id).toBeUndefined();
    expect(panel.props).toMatchObject({
      anchorId: "command",
      semantics: { relationships: ["command"] },
    });
    expect(inputControllerMetadataFor(input)?.controller).toBe(queryController);
    expect(
      queryController.dispatch({ kind: "command", commandId: "input.insert", text: "!" }),
    ).toMatchObject({
      ok: true,
      value: { snapshot: { value: "re!" } },
    });
  });

  it("projects a context trigger and secondary-click close surface safely", () => {
    const controller = new ContextMenuController({
      items: controllerItems(),
      open: true,
    });
    const contextMenu = ContextMenu({
      id: "file",
      label: "File actions",
      children: "README.md",
      items,
      controller,
    });
    const trigger = childAt(contextMenu, 0);
    const popover = childAt(contextMenu, 1);
    const backdrop = childAt(popover, 1);

    expect(trigger.props).toMatchObject({
      semantics: { role: "button", name: "File actions", state: { expanded: true } },
      bindings: [
        {
          commandId: "context-menu.open",
          keyboardRoutes: [{ keys: ["ContextMenu"] }, { keys: ["Shift+F10"] }],
          pointerRoutes: [
            { gesture: "context", button: "secondary" },
            { gesture: "activate", button: "primary" },
          ],
        },
      ],
    });
    expect(backdrop.props).toMatchObject({
      style: { interaction: { focusable: false, pointerEvents: "auto", disabled: false } },
      bindings: [
        {
          commandId: "context-menu.close",
          pointerRoutes: [
            { gesture: "activate", button: "primary" },
            { gesture: "context", button: "secondary" },
          ],
        },
      ],
    });
    expect(popover.props.className).toBeUndefined();
    const rendered = requireRender(
      renderNative(contextMenu, {
        sessionGeneration: 1n,
        revision: 1n,
        baseRevision: null,
        viewport: { columns: 40, rows: 8 },
      }),
    );
    expect(rendered.cellFrame.cells).toHaveLength(40 * 8);
  });

  it("uses the bounded cell-origin fallback when no trigger is rendered", () => {
    const contextMenu = ContextMenu({
      id: "headless-context",
      label: "Headless actions",
      items,
      open: true,
    });
    const popover = childAt(contextMenu, 0);
    const panel = childAt(popover, 0);

    expect(popover.props.anchorId).toBeUndefined();
    expect(panel.props.anchorId).toBeUndefined();
    expect(popover.props.semantics).toMatchObject({ role: "menu" });
  });

  it("keeps a loading menu semantic and inert while applying its recipe", () => {
    const menu = Menu({
      id: "loading-actions",
      label: "Actions",
      items,
      loading: true,
      className: "fg-accent",
    });

    expect(menu.props).toMatchObject({
      className:
        "col p-1 bg-surface fg-text border-border focus:border-focus focus:inverse hover:border-focus hover:inverse active:bg-selection active:border-focus active:inverse active:underline disabled:dim disabled:fg-muted fg-accent",
      semantics: {
        role: "menu",
        name: "Actions",
        value: "loading...",
        description: "menu items are loading",
        state: { disabled: true },
      },
      style: { interaction: { disabled: true, focusable: false } },
    });
    expect(menu.children).toHaveLength(1);
    expect(childAt(menu, 0)).toMatchObject({ props: { text: "loading..." } });
    expect(menu.props.bindings).toBeUndefined();
  });

  it("keeps a loading context menu open but blocks trigger and dismissal routes", () => {
    const controller = new ContextMenuController({ items: controllerItems(), open: true });
    const contextMenu = ContextMenu({
      id: "file",
      label: "File actions",
      children: "README.md",
      items,
      loading: true,
      controller,
    });
    const trigger = childAt(contextMenu, 0);
    const popover = childAt(contextMenu, 1);
    const menu = childAt(childAt(popover, 0), 0);
    const backdrop = childAt(popover, 1);

    expect(trigger.props).toMatchObject({
      semantics: { state: { disabled: true, expanded: true } },
      bindings: [{ commandId: "context-menu.open", disabled: true }],
    });
    expect(popover.props).toMatchObject({
      semantics: { role: "menu" },
    });
    expect(popover.props.bindings).toBeUndefined();
    expect(menu.props).toMatchObject({
      semantics: { value: "loading...", state: { disabled: true } },
    });
    expect(backdrop.props).toMatchObject({
      style: { interaction: { disabled: true, pointerEvents: "auto" } },
      bindings: [{ commandId: "context-menu.close", disabled: true }],
    });
    expect(contextMenu.props).toMatchObject({
      style: { interaction: { disabled: true, focusable: false } },
    });
  });

  it("keeps a loading combobox open but inert while exposing its failure message", () => {
    const controller = new ComboboxController({
      items: controllerItems(),
      open: true,
      selectedIndex: 1,
    });
    const combobox = Combobox({
      id: "command",
      label: "Command",
      items,
      controller,
      loading: true,
      error: "unable to load commands",
    });
    const input = childAt(combobox, 0);
    const popover = childAt(combobox, 1);
    const menu = childAt(childAt(popover, 0), 0);
    const backdrop = childAt(popover, 1);
    const failure = childAt(combobox, 2);

    expect(combobox.props).toMatchObject({
      semantics: { state: { disabled: true, expanded: true } },
    });
    expect(input.props).toMatchObject({
      style: { interaction: { disabled: true, focusable: true } },
      semantics: { description: "error: unable to load commands" },
      bindings: [
        { commandId: "combobox.close", disabled: true },
        { commandId: "combobox.clear", disabled: true },
      ],
    });
    expect(menu.props).toMatchObject({
      semantics: { value: "loading...", state: { disabled: true } },
    });
    expect(backdrop.props).toMatchObject({
      style: { interaction: { disabled: true, pointerEvents: "auto" } },
      bindings: [{ commandId: "combobox.close", disabled: true }],
    });
    expect(failure.props).toMatchObject({
      semantics: {
        role: "status",
        name: "Command error",
        value: "unable to load commands",
        live: "assertive",
      },
    });
  });

  it.each([20, 40, 80, 120])("keeps a loading menu frame bounded at %i columns", (columns) => {
    const rendered = requireRender(
      renderNative(Menu({ label: "Actions", items, loading: true }), {
        sessionGeneration: 1n,
        revision: 1n,
        baseRevision: null,
        viewport: { columns, rows: 8 },
      }),
    );

    expect(rendered.cellFrame.columns).toBe(columns);
    expect(rendered.cellFrame.cells).toHaveLength(columns * 8);
  });

  it.each([20, 40, 80, 120])("keeps menu composites bounded at %i columns", (columns) => {
    const elements = [
      Combobox({ label: "Command", items, open: true }),
      ContextMenu({ label: "File actions", items, open: true, children: "README.md" }),
    ];
    for (const element of elements) {
      const rendered = requireRender(
        renderNative(element, {
          sessionGeneration: 1n,
          revision: 1n,
          baseRevision: null,
          viewport: { columns, rows: 8 },
        }),
      );
      expect(rendered.cellFrame.columns).toBe(columns);
      expect(rendered.cellFrame.cells).toHaveLength(columns * 8);
    }
  });

  it("routes pointer, keyboard, and programmatic invocations through one context controller", () => {
    const controller = new ContextMenuController({ items: controllerItems() });
    const element = ContextMenu({
      id: "context",
      children: "README.md",
      items,
      controller,
    });
    expect(element.children[0]?.props.id).toBe("context:trigger");

    expect(
      dispatchControllerAction(
        controller,
        pointerContext("context:trigger", "context-menu.open", "activate", 4, 2),
      ),
    ).toMatchObject({
      ok: true,
      value: {
        snapshot: {
          open: true,
          invokerId: "context:trigger",
          invocation: { column: 4, row: 2 },
        },
      },
    });
    expect(
      dispatchControllerAction(
        controller,
        pointerContext("context:close", "context-menu.close", "context", 9, 6),
      ),
    ).toMatchObject({
      ok: true,
      value: {
        snapshot: {
          open: false,
          invokerId: "context:trigger",
          invocation: { column: 4, row: 2 },
        },
      },
    });

    expect(
      dispatchControllerAction(controller, {
        nodeId: "context:trigger",
        actionId: "context-menu.open",
        commandId: "context-menu.open",
        inputRoute: "keyboard",
        key: "ContextMenu",
        modifiers: [],
        sequence: [{ key: "ContextMenu", modifiers: [] }],
      }),
    ).toMatchObject({
      ok: true,
      value: { snapshot: { open: true, invokerId: "context:trigger", invocation: null } },
    });
    expect(
      dispatchControllerAction(controller, {
        nodeId: "context:trigger",
        actionId: "context-menu.open",
        commandId: "context-menu.open",
        inputRoute: "keyboard",
        key: "F10",
        modifiers: [],
        sequence: [{ key: "F10", modifiers: ["shift"] }],
      }),
    ).toMatchObject({
      ok: true,
      value: { snapshot: { open: true, invokerId: "context:trigger", invocation: null } },
    });
    expect(
      dispatchControllerAction(
        controller,
        {
          nodeId: "context:programmatic",
          actionId: "context-menu.open",
          commandId: "context-menu.open",
          inputRoute: "programmatic",
        },
        { column: 12, row: 7 },
      ),
    ).toMatchObject({
      ok: true,
      value: {
        snapshot: {
          open: true,
          invokerId: "context:programmatic",
          invocation: { column: 12, row: 7 },
        },
      },
    });
  });

  it("keeps a disposed context menu lifecycle snapshot unchanged", () => {
    const controller = new ContextMenuController({ items: controllerItems() });
    expect(
      controller.dispatch({ kind: "pointer", gesture: "context", column: 2, row: 1 }),
    ).toMatchObject({ ok: true });
    const beforeDispose = controller.snapshot;
    expect(controller.dispose()).toMatchObject({ ok: true });
    expect(controller.dispatch({ kind: "command", commandId: "context-menu.close" })).toMatchObject(
      {
        ok: false,
        error: { code: "controller-disposed" },
      },
    );
    expect(controller.snapshot).toEqual(beforeDispose);
  });
});
