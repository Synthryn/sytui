import { cloneElement, StrictMode, type ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";
import {
  createElement,
  lowerSemanticTreeWithMetadata,
  type UIElement,
  type UIActionHandler,
} from "@sytui/jsx";
import { VirtualizationController } from "@sytui/controllers";
import * as Native from "@sytui/ui";
import {
  createRoot,
  Dialog,
  ConfirmDialog,
  Drawer,
  Sheet,
  Overlay,
  Popover,
  Tooltip,
  Toast,
  ToastStack,
  ScrollArea,
  ScrollBar,
  ScrollBarCorner,
  SplitPane,
  ResizableRegion,
  Button,
} from "@sytui/react";

function project(element: UIElement, columns = 80, rows = 24) {
  const result = lowerSemanticTreeWithMetadata(element, {
    baseRevision: null,
    focusedNodeId: null,
    revision: 1n,
    sessionGeneration: 1n,
    viewport: { columns, rows },
  });
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}
function scene(element: UIElement, columns: number, rows: number): unknown {
  const { scene: projectedScene } = project(element, columns, rows);
  const ids = new Map(projectedScene.nodes.map((node, index) => [node.id, index]));
  return projectedScene.nodes.map(({ id: _id, children, semantics, ...node }) => ({
    ...node,
    children: children.map((id) => ids.get(id)),
    semantics:
      semantics === null
        ? null
        : {
            ...semantics,
            ...(semantics.relationships === undefined
              ? {}
              : {
                  relationships: semantics.relationships.map((id) => ids.get(id)),
                }),
          },
  }));
}
const text = (value: string): UIElement => createElement("text", { text: value });

const cases: readonly [string, ReactElement, UIElement][] = [
  [
    "Dialog",
    <Dialog
      id={10n}
      title={<text>Title</text>}
      descriptionContent={<text>Details</text>}
      dismissible
    >
      <text>Body</text>
    </Dialog>,
    Native.Dialog({
      id: 10n,
      title: text("Title"),
      descriptionContent: text("Details"),
      dismissible: true,
      children: text("Body"),
    }),
  ],
  [
    "ConfirmDialog",
    <ConfirmDialog id={10n} title="Delete" message="Proceed?" severity="destructive" />,
    Native.ConfirmDialog({
      id: 10n,
      title: "Delete",
      message: "Proceed?",
      severity: "destructive",
    }),
  ],
  [
    "Drawer",
    <Drawer id={10n} title={<text>Menu</text>}>
      <text>Body</text>
    </Drawer>,
    Native.Drawer({ id: 10n, title: text("Menu"), children: text("Body") }),
  ],
  [
    "Sheet",
    <Sheet id={10n} side="bottom" size={5}>
      <text>Body</text>
    </Sheet>,
    Native.Sheet({ id: 10n, side: "bottom", size: 5, children: text("Body") }),
  ],
  [
    "Overlay",
    <Overlay id={10n} layer="popover">
      <text>Body</text>
    </Overlay>,
    Native.Overlay({ id: 10n, layer: "popover", children: text("Body") }),
  ],
  [
    "Popover",
    <Popover id={10n} open dismissible>
      <text>Body</text>
    </Popover>,
    Native.Popover({ id: 10n, open: true, dismissible: true, children: text("Body") }),
  ],
  [
    "Tooltip",
    <Tooltip id={10n} content="Help" open>
      <text>Trigger</text>
    </Tooltip>,
    Native.Tooltip({ id: 10n, content: "Help", open: true, children: text("Trigger") }),
  ],
  [
    "Toast",
    <Toast id={10n} message="Saved" dismissible />,
    Native.Toast({ id: 10n, message: "Saved", dismissible: true }),
  ],
  [
    "ToastStack",
    <ToastStack id={10n} items={[{ id: "notice", message: "Saved" }]} />,
    Native.ToastStack({ id: 10n, items: [{ id: "notice", message: "Saved" }] }),
  ],
  [
    "ScrollArea",
    <ScrollArea id={10n} offsetRow={3}>
      <text>Body</text>
    </ScrollArea>,
    Native.ScrollArea({ id: 10n, offsetRow: 3, children: text("Body") }),
  ],
  [
    "ScrollBar",
    <ScrollBar id={10n} contentSize={100} viewportSize={10} offset={20} showCorner />,
    Native.ScrollBar({ id: 10n, contentSize: 100, viewportSize: 10, offset: 20, showCorner: true }),
  ],
  ["ScrollBarCorner", <ScrollBarCorner id={10n} />, Native.ScrollBarCorner({ id: 10n })],
  [
    "SplitPane",
    <SplitPane
      id={10n}
      panes={[<text>A</text>, <text>B</text>]}
      primary={<text>Ignored</text>}
      split={0.4}
    />,
    Native.SplitPane({
      id: 10n,
      panes: [text("A"), text("B")],
      primary: text("Ignored"),
      split: 0.4,
    }),
  ],
  [
    "ResizableRegion",
    <ResizableRegion id={10n} content={<text>Body</text>} size={12} minSize={3} />,
    Native.ResizableRegion({ id: 10n, content: text("Body"), size: 12, minSize: 3 }),
  ],
];

describe("React overlay and scroll catalogue", () => {
  it.each(cases)("matches native %s across live viewports", (_name, react, native) => {
    const root = createRoot();
    try {
      root.render(react);
      for (const columns of [20, 39, 80])
        for (const rows of [8, 24]) {
          expect(scene(root.source.element, columns, rows)).toEqual(
            scene(createElement("fragment", {}, native), columns, rows),
          );
        }
    } finally {
      root.unmount();
    }
  });

  it.each([
    "Dialog",
    "ConfirmDialog",
    "Drawer",
    "Sheet",
    "Popover",
    "Tooltip",
    "Toast",
    "ToastStack",
    "ScrollArea",
    "ScrollBar",
    "SplitPane",
    "ResizableRegion",
  ])(
    "commits %s callbacks once per native keyboard and pointer route in StrictMode",
    async (name) => {
      const entry = cases.find(([candidate]) => candidate === name);
      if (entry === undefined) throw new Error("missing case");
      const action = vi.fn<() => void>();
      const root = createRoot();
      try {
        const lifecycle = [
          "Dialog",
          "ConfirmDialog",
          "Drawer",
          "Sheet",
          "Popover",
          "Tooltip",
          "Toast",
        ].includes(name)
          ? { open: true, dismissible: true }
          : {};
        const element = cloneElement(
          entry[1] as ReactElement<{
            readonly onAction?: UIActionHandler;
            readonly open?: boolean;
            readonly dismissible?: boolean;
          }>,
          { onAction: action, ...lifecycle },
        );
        root.render(<StrictMode>{element}</StrictMode>);
        root.render(<StrictMode>{element}</StrictMode>);
        const projected = project(root.source.element);
        const target = projected.scene.nodes.find((node) =>
          node.bindings.some(
            (binding) => binding.keyboardRoutes.length > 0 && binding.pointerRoutes.length > 0,
          ),
        );
        const binding = target?.bindings.find(
          (candidate) => candidate.keyboardRoutes.length > 0 && candidate.pointerRoutes.length > 0,
        );
        const key = binding?.keyboardRoutes[0]?.keys[0];
        const pointer = binding?.pointerRoutes[0];
        if (target === undefined || key === undefined || pointer === undefined)
          throw new Error(`missing native routes for ${name}`);
        await expect(
          root.actionRegistry.dispatch(projected.scene, target.id, { kind: "keyboard", key }),
        ).resolves.toMatchObject({ ok: true });
        await expect(
          root.actionRegistry.dispatch(projected.scene, target.id, { kind: "pointer", ...pointer }),
        ).resolves.toMatchObject({ ok: true });
        expect(action).toHaveBeenCalledTimes(2);
        expect(action.mock.calls).toEqual([
          [expect.objectContaining({ inputRoute: "keyboard" })],
          [expect.objectContaining({ inputRoute: "pointer" })],
        ]);
      } finally {
        root.unmount();
      }
    },
  );

  it("retains scroll controller offset and keyed anchors across content changes", () => {
    const controller = new VirtualizationController({
      itemCount: 100,
      viewportSize: 5,
      offset: 23,
    });
    const root = createRoot();
    const render = (names: readonly string[]): void =>
      root.render(
        <ScrollArea id={10n} controller={controller}>
          {names.map((name) => (
            <Button key={name} label={name} />
          ))}
        </ScrollArea>,
      );
    try {
      render(["a", "b"]);
      const before = project(root.source.element).scene.nodes;
      render(["new", "b", "a"]);
      const after = project(root.source.element).scene.nodes;
      for (const name of ["a", "b"]) {
        expect(after.find((node) => node.semantics?.name === name)?.id).toBe(
          before.find((node) => node.semantics?.name === name)?.id,
        );
      }
      expect(controller.snapshot.offset).toBe(23);
      expect(after.find((node) => node.id === "10")?.props).toMatchObject({ offsetRow: 23 });
    } finally {
      root.unmount();
      controller.dispose();
    }
  });
  it("preserves opaque scrollbar models and measured-scroll controllers without serializing them", () => {
    const model = Native.createScrollBarModel({ contentSize: 100, viewportSize: 5, offset: 23 });
    const controller = new VirtualizationController({
      itemCount: 100,
      viewportSize: 5,
      offset: 23,
    });
    const measuredScroll = {
      controller,
      commit: {
        transaction: "1",
        sessionGeneration: "1",
        sceneRevision: "1",
        rootEpoch: "1",
        columns: 80,
        rows: 24,
      },
      target: { node: "10", generation: "1", nativeNode: "10" },
    };
    const root = createRoot();
    try {
      const pairs: readonly [ReactElement, UIElement][] = [
        [<ScrollBar id={10n} model={model} />, Native.ScrollBar({ id: 10n, model })],
        [
          <ScrollArea id={10n} scrollbar={model} />,
          Native.ScrollArea({ id: 10n, scrollbar: model }),
        ],
        [
          <ScrollArea id={10n} measuredScroll={measuredScroll} />,
          Native.ScrollArea({ id: 10n, measuredScroll }),
        ],
      ];
      for (const [react, native] of pairs) {
        root.render(react);
        expect(scene(root.source.element, 80, 24)).toEqual(
          scene(createElement("fragment", {}, native), 80, 24),
        );
        expect(root.source.element.children[0]?.props).not.toHaveProperty("controller");
        expect(root.source.element.children[0]?.props).not.toHaveProperty("measuredScroll");
        expect(root.source.element.children[0]?.props).not.toHaveProperty("model");
      }
      expect(controller.snapshot.offset).toBe(23);
    } finally {
      root.unmount();
      controller.dispose();
    }
  });
});
