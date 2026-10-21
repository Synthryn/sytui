import { StrictMode, useEffect, type ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { createElement, lowerSemanticTreeWithMetadata, type UIElement } from "@sytui/jsx";
import * as Native from "@sytui/ui";
import * as UI from "@sytui/react";
import { CommandRegistry } from "../../sytui-core/src/index.ts";

const items = [
  { id: "a", label: "Alpha" },
  { id: "b", label: "Beta" },
] as const;
const inspection = { legend: [], layers: [], truncated: false } as const;
function text(value: string): UIElement {
  return createElement("text", { text: value });
}
function project(element: UIElement, columns = 80, focusedNodeId: string | null = null) {
  const result = lowerSemanticTreeWithMetadata(element, {
    baseRevision: null,
    focusedNodeId: focusedNodeId === null ? null : BigInt(focusedNodeId),
    revision: 1n,
    sessionGeneration: 1n,
    viewport: { columns, rows: 24 },
  });
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.value.scene;
}
function normalized(element: UIElement, columns: number): unknown {
  const scene = project(element, columns);
  const ids = new Map(scene.nodes.map((node, index) => [node.id, index]));
  return scene.nodes.map(({ id: _id, children, bindings, semantics, ...node }, index) => ({
    ...node,
    bindings: bindings.map(({ actionId: _actionId, ...binding }, bindingIndex) => ({
      ...binding,
      actionId: `${index}:${bindingIndex}`,
    })),
    semantics:
      semantics === null
        ? null
        : {
            ...semantics,
            relationships: semantics.relationships.map((id) => ids.get(id) ?? id),
          },
    children: children.map((id) => ids.get(id)),
  }));
}
const cases: readonly [string, ReactElement, UIElement][] = [
  ["List", <UI.List items={items} selectedId="b" />, Native.List({ items, selectedId: "b" })],
  [
    "Menu",
    <UI.Menu items={[{ ...items[0], content: <text>Custom</text> }]} />,
    Native.Menu({ items: [{ ...items[0], content: text("Custom") }] }),
  ],
  ["Select", <UI.Select items={items} open />, Native.Select({ items, open: true })],
  [
    "Combobox",
    <UI.Combobox items={items} query="a" open />,
    Native.Combobox({ items, query: "a", open: true }),
  ],
  ["ContextMenu", <UI.ContextMenu items={items} open />, Native.ContextMenu({ items, open: true })],
  [
    "CommandPalette",
    <UI.CommandPalette items={items} open />,
    Native.CommandPalette({ items, open: true }),
  ],
  [
    "Tabs",
    <UI.Tabs items={[{ ...items[0], panel: <text>Panel</text> }]} />,
    Native.Tabs({ items: [{ ...items[0], panel: text("Panel") }] }),
  ],
  [
    "Table",
    <UI.Table
      columns={[{ id: "name", label: "Name" }]}
      rows={[{ id: "a", cells: [{ content: <text>Cell</text> }] }]}
    />,
    Native.Table({
      columns: [{ id: "name", label: "Name" }],
      rows: [{ id: "a", cells: [{ content: text("Cell") }] }],
    }),
  ],
  [
    "DataGridColumnHeader",
    <UI.DataGridColumnHeader column={{ id: "name", label: "Name" }} />,
    Native.DataGridColumnHeader({ column: { id: "name", label: "Name" } }),
  ],
  [
    "Tree",
    <UI.Tree
      items={[{ ...items[0], icon: <text>+</text>, expanded: true, children: [items[1]] }]}
    />,
    Native.Tree({
      items: [{ ...items[0], icon: text("+"), expanded: true, children: [items[1]] }],
    }),
  ],
  [
    "Accordion",
    <UI.Accordion items={[{ ...items[0], content: <text>Body</text>, expanded: true }]} />,
    Native.Accordion({ items: [{ ...items[0], content: text("Body"), expanded: true }] }),
  ],
  [
    "Keymap",
    <UI.Keymap items={[{ ...items[0], keys: ["Enter"] }]} />,
    Native.Keymap({ items: [{ ...items[0], keys: ["Enter"] }] }),
  ],
  ["WhichKey", <UI.WhichKey inspection={inspection} />, Native.WhichKey({ inspection })],
  [
    "SegmentedControl",
    <UI.SegmentedControl items={items} activeId="b" />,
    Native.SegmentedControl({ items, activeId: "b" }),
  ],
  [
    "RadioGroup",
    <UI.RadioGroup items={items} selectedId="b" />,
    Native.RadioGroup({ items, selectedId: "b" }),
  ],
  [
    "Pagination",
    <UI.Pagination page={2} pageCount={5} />,
    Native.Pagination({ page: 2, pageCount: 5 }),
  ],
];

describe("React collections", () => {
  it.each(cases)("matches native %s at narrow and wide viewports", (_name, react, native) => {
    const root = UI.createRoot();
    try {
      root.render(react);
      for (const columns of [20, 80, 120]) {
        expect(normalized(root.source.element, columns)).toEqual(
          normalized(createElement("fragment", {}, native), columns),
        );
      }
    } finally {
      root.unmount();
    }
  });

  it.each([
    "List",
    "Menu",
    "Select",
    "Combobox",
    "ContextMenu",
    "CommandPalette",
    "Tabs",
    "Tree",
    "Accordion",
    "Table",
    "RadioGroup",
    "SegmentedControl",
  ] as const)(
    "dispatches %s item identity once per route through StrictMode and reorder",
    async (name) => {
      const select = vi.fn<UI.CollectionSelectionHandler>();
      const root = UI.createRoot();
      const render = (reverse: boolean): void => {
        const entries = reverse ? items.toReversed() : items;
        const shared = { id: 51n, onSelect: select };
        let component: ReactElement;
        switch (name) {
          case "List":
            component = <UI.List {...shared} items={entries} />;
            break;
          case "Menu":
            component = <UI.Menu {...shared} items={entries} />;
            break;
          case "Select":
            component = <UI.Select {...shared} items={entries} open />;
            break;
          case "Combobox":
            component = <UI.Combobox {...shared} items={entries} open />;
            break;
          case "ContextMenu":
            component = <UI.ContextMenu {...shared} items={entries} open />;
            break;
          case "CommandPalette":
            component = <UI.CommandPalette {...shared} items={entries} open />;
            break;
          case "Tabs":
            component = <UI.Tabs {...shared} items={entries} />;
            break;
          case "Tree":
            component = <UI.Tree {...shared} items={entries} />;
            break;
          case "Accordion":
            component = (
              <UI.Accordion
                {...shared}
                items={entries.map((item) => ({ ...item, content: <text>Body</text> }))}
              />
            );
            break;
          case "Table":
            component = (
              <UI.Table
                {...shared}
                columns={[{ id: "name", label: "Name" }]}
                rows={entries.map((item) => ({ ...item, cells: [item.label] }))}
              />
            );
            break;
          case "RadioGroup":
            component = <UI.RadioGroup {...shared} items={entries} />;
            break;
          case "SegmentedControl":
            component = <UI.SegmentedControl {...shared} items={entries} />;
            break;
        }
        root.render(<StrictMode>{component}</StrictMode>);
      };
      try {
        render(false);
        const first = project(root.source.element);
        const expectedName = name === "Table" ? "row a" : "Alpha";
        const target = first.nodes.find(
          (node) => node.semantics?.name === expectedName && node.bindings.length > 0,
        );
        expect(target).toBeDefined();
        if (target === undefined) throw new Error("missing item action");
        for (const input of [
          { kind: "keyboard", key: "Enter" },
          { kind: "pointer", gesture: "activate", button: "primary" },
        ] as const) {
          await expect(
            root.actionRegistry.dispatch(first, target.id, input),
          ).resolves.toMatchObject({ ok: true });
        }
        expect(select).toHaveBeenCalledTimes(2);
        expect(select.mock.calls.map(([id]) => id)).toEqual(["a", "a"]);
        render(true);
        const reordered = project(root.source.element, 80, target.id);
        expect(reordered.nodes.find((node) => node.id === target.id)?.semantics?.name).toBe(
          expectedName,
        );
        await expect(
          root.actionRegistry.dispatch(reordered, target.id, { kind: "keyboard", key: "Enter" }),
        ).resolves.toMatchObject({ ok: true });
        expect(select).toHaveBeenCalledTimes(3);
        expect(select.mock.calls[2]?.[0]).toBe("a");
      } finally {
        root.unmount();
      }
    },
  );

  it.each(["registry", "inspection"] as const)(
    "dispatches %s palette commands once with their original identity",
    async (source) => {
      const registry = new CommandRegistry();
      expect(
        registry.register({
          id: "project.build",
          title: "Build project",
          source: "application",
          keyboardRoutes: [{ keys: [{ key: "b" }] }],
        }),
      ).toMatchObject({ ok: true });
      const select = vi.fn<UI.CollectionSelectionHandler>();
      const action = vi.fn<UI.UIActionHandler>();
      const root = UI.createRoot();
      try {
        for (const columns of [undefined, 20, 120]) {
          root.render(
            <StrictMode>
              <UI.CommandPalette
                id={81n}
                open
                columns={columns}
                {...(source === "registry"
                  ? { commandRegistry: registry }
                  : { inspection: registry.inspect() })}
                items={[{ id: "local", label: "Local action" }]}
                onSelect={select}
                onAction={action}
              />
            </StrictMode>,
          );
          const scene = project(root.source.element, columns ?? 80);
          const target = scene.nodes.find(
            (node) => node.semantics?.name === "Build project" && node.bindings.length > 0,
          );
          if (target === undefined) throw new Error("missing registry command");
          for (const input of [
            { kind: "keyboard", key: "Enter" },
            { kind: "pointer", gesture: "activate", button: "primary" },
          ] as const) {
            select.mockClear();
            action.mockClear();
            await expect(
              root.actionRegistry.dispatch(scene, target.id, input),
            ).resolves.toMatchObject({ ok: true });
            expect(select).toHaveBeenCalledExactlyOnceWith(
              "project.build",
              expect.objectContaining({
                commandId: "project.build",
                nodeId: target.id,
                inputRoute: input.kind,
              }),
            );
            expect(action).toHaveBeenCalledExactlyOnceWith(
              expect.objectContaining({
                commandId: "project.build",
                nodeId: target.id,
                inputRoute: input.kind,
              }),
            );
          }
        }
      } finally {
        root.unmount();
      }
    },
  );

  it.each(["Keymap", "WhichKey"] as const)(
    "preserves native %s output from a populated registry inspection",
    (name) => {
      const registry = new CommandRegistry();
      expect(
        registry.register({
          id: "project.build",
          title: "Build project",
          source: "application",
          keyboardRoutes: [{ keys: [{ key: "b" }] }],
        }),
      ).toMatchObject({ ok: true });
      const snapshot = registry.inspect();
      const root = UI.createRoot();
      try {
        root.render(
          name === "Keymap" ? (
            <UI.Keymap inspection={snapshot} />
          ) : (
            <UI.WhichKey inspection={snapshot} />
          ),
        );
        const native =
          name === "Keymap"
            ? Native.Keymap({ inspection: snapshot })
            : Native.WhichKey({ inspection: snapshot });
        for (const columns of [20, 120]) {
          expect(normalized(root.source.element, columns)).toEqual(
            normalized(createElement("fragment", {}, native), columns),
          );
        }
      } finally {
        root.unmount();
      }
    },
  );

  it("retains nested menu content and tab panel React identity during reorder", () => {
    const mount = vi.fn<() => void>();
    const dispose = vi.fn<() => void>();
    function Content({ label }: { readonly label: string }): ReactElement {
      useEffect(() => {
        mount();
        return dispose;
      }, []);
      return <text>{label}</text>;
    }
    const root = UI.createRoot();
    try {
      for (const entries of [items, items.toReversed()]) {
        root.render(
          <UI.Menu
            items={[
              {
                id: "group",
                kind: "group",
                items: entries.map((item) => ({
                  ...item,
                  content: <Content label={item.label} />,
                })),
              },
            ]}
          />,
        );
      }
      expect(mount).toHaveBeenCalledTimes(2);
      expect(dispose).not.toHaveBeenCalled();
    } finally {
      root.unmount();
    }
    expect(dispose).toHaveBeenCalledTimes(2);
  });

  it.each(["Keymap", "WhichKey", "Pagination", "DataGridColumnHeader"] as const)(
    "retains %s semantic actions across keyed StrictMode reorder",
    async (name) => {
      const action = vi.fn<UI.UIActionHandler>();
      const bindings = [
        {
          commandId: "catalogue.activate",
          keyboardRoutes: [{ keys: ["Enter"] }],
          pointerRoutes: [{ gesture: "activate" as const, button: "primary" as const }],
        },
      ];
      const root = UI.createRoot();
      const shared = { id: 71n, key: name, bindings, onAction: action };
      const component =
        name === "Keymap" ? (
          <UI.Keymap {...shared} items={items} />
        ) : name === "WhichKey" ? (
          <UI.WhichKey {...shared} inspection={inspection} />
        ) : name === "Pagination" ? (
          <UI.Pagination {...shared} page={2} pageCount={4} />
        ) : (
          <UI.DataGridColumnHeader {...shared} column={{ id: "name", label: "Name" }} />
        );
      try {
        root.render(
          <StrictMode>
            {component}
            <text key="sibling">Sibling</text>
          </StrictMode>,
        );
        root.render(
          <StrictMode>
            <text key="sibling">Sibling</text>
            {component}
          </StrictMode>,
        );
        const scene = project(root.source.element, 80, "71");
        expect(scene.nodes.find((node) => node.id === "71")).toBeDefined();
        for (const input of [
          { kind: "keyboard", key: "Enter" },
          { kind: "pointer", gesture: "activate", button: "primary" },
        ] as const) {
          await expect(root.actionRegistry.dispatch(scene, "71", input)).resolves.toMatchObject({
            ok: true,
          });
        }
        expect(action).toHaveBeenCalledTimes(2);
        expect(action.mock.calls.map(([context]) => context.commandId)).toEqual([
          "catalogue.activate",
          "catalogue.activate",
        ]);
      } finally {
        root.unmount();
      }
    },
  );
});
