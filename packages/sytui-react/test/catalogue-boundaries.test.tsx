import { StrictMode, type ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { DialogController } from "@sytui/controllers";
import {
  createElement,
  lowerSemanticTreeWithMetadata,
  resolveViewportTree,
  type UIElement,
} from "@sytui/jsx";
import * as Native from "@sytui/ui";
import * as UI from "@sytui/react";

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
function descendants(element: UIElement): UIElement[] {
  return [element, ...element.children.flatMap(descendants)];
}
function normalized(element: UIElement, columns: number): unknown {
  const scene = project(element, columns);
  const ids = new Map(scene.nodes.map((node, index) => [node.id, index]));
  return scene.nodes.map(({ id: _id, children, bindings, semantics, ...node }, index) => ({
    ...node,
    children: children.map((id) => ids.get(id)),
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
  }));
}

describe("catalogue ownership boundaries", () => {
  it("snapshots structural renderer output before publication", () => {
    const style = { paint: { opacity: 0.5 } };
    const child: UIElement = {
      kind: "view",
      key: "caller",
      props: { label: "caller", style },
      children: [],
    };
    const root = UI.createRoot();
    try {
      root.render(
        <UI.Transcript records={[{ id: "r", text: "source" }]} renderRecord={() => child} />,
      );
      const published = descendants(root.source.element).find(
        (entry) => entry.props.label === "caller",
      );
      expect(published).toBeDefined();
      style.paint.opacity = 1;
      expect(published?.props.style).toEqual({ paint: { opacity: 0.5 } });
      expect(Object.isFrozen(published?.props.style)).toBe(true);
    } finally {
      root.unmount();
    }
  });

  it("rejects callbacks nested in structural renderer output", () => {
    const root = UI.createRoot();
    try {
      expect(() =>
        root.render(
          <UI.Transcript
            records={[{ id: "r", text: "source" }]}
            renderRecord={() =>
              ({
                kind: "view",
                key: null,
                props: { style: { callback: () => undefined } },
                children: [],
              }) as unknown as UIElement
            }
          />,
        ),
      ).toThrow(/react-adapter-render-failed.*ReactHostError/u);
    } finally {
      root.unmount();
    }
  });

  it.each(["field", "styled", "viewport"] as const)(
    "keeps distinct child and parent callbacks through %s clones",
    async (mode) => {
      const parent = vi.fn<UI.UIActionHandler>();
      const child = vi.fn<UI.UIActionHandler>();
      const root = UI.createRoot();
      const binding = [{ commandId: "parent", keyboardRoutes: [{ keys: ["p"] }] }];
      let element: ReactElement;
      if (mode === "field")
        element = (
          <UI.FormField label="Field" bindings={binding} onAction={parent}>
            <UI.Button label="Child" commandId="child" onAction={child} />
          </UI.FormField>
        );
      else if (mode === "styled")
        element = (
          <UI.Column
            bindings={binding}
            onAction={parent}
            partStyles={{ content: { className: "fg-muted" } }}
          >
            <UI.Button label="Child" commandId="child" onAction={child} />
          </UI.Column>
        );
      else
        element = (
          <UI.FormField
            label="Field"
            bindings={binding}
            onAction={parent}
            partStyles={{ control: { className: "fg-muted" } }}
          >
            <UI.Sidebar
              label="Child"
              bindings={[{ commandId: "child", keyboardRoutes: [{ keys: ["Enter"] }] }]}
              onAction={child}
            />
          </UI.FormField>
        );
      try {
        root.render(element);
        for (const width of [20, 80]) {
          parent.mockClear();
          child.mockClear();
          const scene = project(root.source.element, width);
          const target = scene.nodes.find(
            (node) => node.semantics?.name === "Child" && node.bindings.length > 0,
          );
          if (target === undefined) throw new Error("missing child action");
          await expect(
            root.actionRegistry.dispatch(scene, target.id, { kind: "keyboard", key: "Enter" }),
          ).resolves.toMatchObject({ ok: true });
          expect(child).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({ commandId: "child" }),
          );
          expect(parent).not.toHaveBeenCalled();
          const owner = scene.nodes.find((node) =>
            node.bindings.some((entry) =>
              entry.keyboardRoutes.some((route) => route.keys.includes("p")),
            ),
          );
          if (owner === undefined) throw new Error("missing parent action");
          await expect(
            root.actionRegistry.dispatch(scene, owner.id, { kind: "keyboard", key: "p" }),
          ).resolves.toMatchObject({ ok: true });
          expect(parent).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({ commandId: "parent" }),
          );
        }
      } finally {
        root.unmount();
      }
    },
  );

  it("publishes immutable catalogue binding entries and arrays", async () => {
    const action = vi.fn<UI.UIActionHandler>();
    const root = UI.createRoot();
    try {
      root.render(<UI.Button label="Save" commandId="save" onAction={action} />);
      const button = root.source.element.children[0];
      if (button === undefined) throw new Error("missing button");
      expect(Object.isFrozen(button.props.bindings)).toBe(true);
      expect(Object.isFrozen(Reflect.get(button.props.bindings as object, "0"))).toBe(true);
      expect(() =>
        Reflect.apply(Array.prototype.push, button.props.bindings, [{ commandId: "injected" }]),
      ).toThrow(TypeError);
      const scene = project(root.source.element);
      const target = scene.nodes.find((node) => node.semantics?.name === "Save");
      if (target === undefined) throw new Error("missing action");
      await expect(
        root.actionRegistry.dispatch(scene, target.id, { kind: "keyboard", key: "Enter" }),
      ).resolves.toMatchObject({ ok: true });
      expect(action).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ commandId: "save" }),
      );
    } finally {
      root.unmount();
    }
  });

  it.each(["Table", "Tabs"] as const)(
    "retains id-less keyed %s focus targets across commits and reorder",
    (name) => {
      const root = UI.createRoot();
      const render = (reverse: boolean): void => {
        const entries = [
          { id: "a", label: "Alpha" },
          { id: "b", label: "Beta" },
        ];
        if (reverse) entries.reverse();
        const content =
          name === "Tabs" ? (
            <UI.Tabs key="retained" items={entries} />
          ) : (
            <UI.Table
              key="retained"
              columns={[{ id: "name", label: "Name" }]}
              rows={entries.map((entry) => ({ id: entry.id, cells: [entry.label] }))}
            />
          );
        root.render(
          <StrictMode>
            {reverse ? [<UI.Box key="other" />, content] : [content, <UI.Box key="other" />]}
          </StrictMode>,
        );
      };
      try {
        render(false);
        const first = project(root.source.element);
        const label = name === "Tabs" ? "Alpha" : "row a";
        const target = first.nodes.find(
          (node) => node.semantics?.name === label && node.bindings.length > 0,
        );
        if (target === undefined) throw new Error("missing focus target");
        for (const reverse of [false, true]) {
          render(reverse);
          for (const width of [20, 80]) {
            const after = project(root.source.element, width, target.id);
            expect(after.nodes.find((node) => node.id === target.id)?.semantics?.name).toBe(label);
          }
        }
      } finally {
        root.unmount();
      }
    },
  );

  it.each(["List", "Menu", "Tabs", "Table"] as const)(
    "restores authored %s item commands in both callback contexts",
    async (name) => {
      const select = vi.fn<UI.CollectionSelectionHandler>();
      const action = vi.fn<UI.UIActionHandler>();
      const shared = { onSelect: select, onAction: action };
      const entries = [{ id: "a", label: "Save", commandId: "save" }];
      const root = UI.createRoot();
      try {
        root.render(
          name === "Table" ? (
            <UI.Table
              {...shared}
              columns={[{ id: "name", label: "Name" }]}
              rows={[{ id: "a", commandId: "save", cells: ["Save"] }]}
            />
          ) : name === "Tabs" ? (
            <UI.Tabs {...shared} items={entries} />
          ) : name === "Menu" ? (
            <UI.Menu {...shared} items={entries} />
          ) : (
            <UI.List {...shared} items={entries} />
          ),
        );
        const scene = project(root.source.element);
        const target = scene.nodes.find(
          (node) =>
            node.semantics?.name === (name === "Table" ? "row a" : "Save") &&
            node.bindings.length > 0,
        );
        if (target === undefined) throw new Error("missing selection action");
        await expect(
          root.actionRegistry.dispatch(scene, target.id, { kind: "keyboard", key: "Enter" }),
        ).resolves.toMatchObject({ ok: true });
        expect(select).toHaveBeenCalledExactlyOnceWith(
          "a",
          expect.objectContaining({ commandId: "save" }),
        );
        expect(action).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ commandId: "save" }),
        );
      } finally {
        root.unmount();
      }
    },
  );

  it.each(["DataGrid", "VirtualizedList"] as const)(
    "keeps %s prepared output immutable, keyed and independently callback-owned",
    async (name) => {
      const parent = vi.fn<UI.UIActionHandler>();
      const child = vi.fn<UI.UIActionHandler>();
      const root = UI.createRoot();
      const style = { paint: { opacity: 0.5 } };
      const render = (reverse: boolean): void => {
        const content = (
          <UI.FormField label="Cell" onAction={parent}>
            <UI.Button label="Child" commandId="child" onAction={child} />
          </UI.FormField>
        );
        const shared = {
          onAction: parent,
          style,
          bindings: [{ commandId: "authored", keyboardRoutes: [{ keys: ["p"] }] }],
        };
        const collection =
          name === "DataGrid" ? (
            <UI.DataGrid
              key="collection"
              {...shared}
              columns={[{ id: "name", label: "Name" }]}
              rows={[{ id: "a", cells: ["Alpha"], commandId: "save" }]}
              renderCell={() => content}
            />
          ) : (
            <UI.VirtualizedList
              key="collection"
              {...shared}
              source={{ count: 1, getKey: () => "a", getItem: () => "Alpha" }}
              viewport={{ columns: 80, rows: 4 }}
              renderItem={() => content}
            />
          );
        root.render(
          reverse ? [<UI.Box key="other" />, collection] : [collection, <UI.Box key="other" />],
        );
      };
      try {
        render(false);
        const first = project(root.source.element);
        const target = first.nodes.find((node) => node.semantics?.name === "Child");
        if (target === undefined) throw new Error("missing prepared child");
        const published = root.source.element;
        style.paint.opacity = 1;
        const snapshot = descendants(published).find((entry) => {
          const paint = entry.props.style;
          return (
            typeof paint === "object" && paint !== null && !Array.isArray(paint) && "paint" in paint
          );
        });
        expect(snapshot?.props.style).toMatchObject({ paint: { opacity: 0.5 } });
        for (const reverse of [false, true]) {
          render(reverse);
          for (const width of [20, 80]) {
            const scene = project(root.source.element, width, target.id);
            expect(scene.nodes.find((node) => node.id === target.id)?.semantics?.name).toBe(
              "Child",
            );
            parent.mockClear();
            child.mockClear();
            await expect(
              root.actionRegistry.dispatch(scene, target.id, { kind: "keyboard", key: "Enter" }),
            ).resolves.toMatchObject({ ok: true });
            expect(child).toHaveBeenCalledExactlyOnceWith(
              expect.objectContaining({ commandId: "child" }),
            );
            expect(parent).not.toHaveBeenCalled();
            const owner = scene.nodes.find((node) =>
              node.bindings.some((binding) =>
                binding.keyboardRoutes.some((route) => route.keys.includes("p")),
              ),
            );
            if (owner === undefined) throw new Error("missing prepared parent binding");
            await expect(
              root.actionRegistry.dispatch(scene, owner.id, { kind: "keyboard", key: "p" }),
            ).resolves.toMatchObject({ ok: true });
            expect(parent).toHaveBeenCalledExactlyOnceWith(
              expect.objectContaining({ commandId: "authored" }),
            );
            const resolved = resolveViewportTree(root.source.element, {
              viewport: { columns: width, rows: 24 },
            });
            for (const entry of descendants(resolved)) {
              if (!Array.isArray(entry.props.bindings)) continue;
              expect(Object.isFrozen(entry.props.bindings)).toBe(true);
              expect(entry.props.bindings.every(Object.isFrozen)).toBe(true);
            }
          }
        }
      } finally {
        root.unmount();
      }
    },
  );

  it("matches native drawer-only CompactActions without a list controller", () => {
    const drawer = new DialogController();
    const items = [{ id: "save", label: "Save", commandId: "save" }];
    const root = UI.createRoot();
    try {
      root.render(<UI.CompactActions items={items} drawerController={drawer} expanded />);
      const native = createElement(
        "fragment",
        {},
        Native.CompactActions({ items, drawerController: drawer, expanded: true }),
      );
      for (const width of [20, 80]) {
        expect(normalized(root.source.element, width)).toEqual(normalized(native, width));
      }
    } finally {
      root.unmount();
    }
  });
});
