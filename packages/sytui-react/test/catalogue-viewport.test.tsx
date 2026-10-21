import { StrictMode, useEffect, type ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { createElement, lowerSemanticTreeWithMetadata, type UIElement } from "@sytui/jsx";
import * as Native from "@sytui/ui";
import * as UI from "@sytui/react";

function lower(element: UIElement, columns: number, focusedNodeId: bigint | null = null) {
  const result = lowerSemanticTreeWithMetadata(element, {
    baseRevision: null,
    focusedNodeId,
    revision: 1n,
    sessionGeneration: 1n,
    viewport: { columns, rows: 24 },
  });
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.value.scene;
}

function scene(element: UIElement, columns: number): unknown {
  const snapshot = lower(element, columns);
  const ids = new Map(snapshot.nodes.map((node, index) => [node.id, index]));
  // Action IDs are derived from retained node IDs; compare their binding topology.
  return snapshot.nodes.map(({ id, children, bindings, ...node }) => ({
    ...node,
    children: children.map((childId) => ids.get(childId)),
    bindings: bindings.map(({ actionId, ...binding }, index) => {
      expect(actionId).not.toBe("");
      return { ...binding, actionId: `${String(ids.get(id))}:${String(index)}` };
    }),
  }));
}

function visit(element: UIElement): void {
  expect(element.props).not.toHaveProperty("onAction");
  element.children.forEach(visit);
}

const blocks: readonly Native.RichTextBlock[] = [
  { kind: "paragraph", text: "A long paragraph that wraps on a narrow terminal." },
];
const highlighter: Native.CodeHighlighter = (line) => [{ kind: "keyword", text: line }];
const replacement: Native.CodeHighlighter = (line) => [{ kind: "string", text: line }];
const cases: readonly [string, ReactElement, UIElement][] = [
  [
    "Alert",
    <UI.Alert title="Notice" message="A long message that wraps in a narrow viewport." />,
    Native.Alert({ title: "Notice", message: "A long message that wraps in a narrow viewport." }),
  ],
  ["AsciiHeading", <UI.AsciiHeading text="SyTUI" />, Native.AsciiHeading({ text: "SyTUI" })],
  [
    "Badge",
    <UI.Badge label="Build" count={120n} icon={<text>!</text>} />,
    Native.Badge({ label: "Build", count: 120n, icon: createElement("text", { text: "!" }) }),
  ],
  [
    "CodeBlock",
    <UI.CodeBlock code="const value = 12345678901234567890" wrap highlighter={highlighter} />,
    Native.CodeBlock({ code: "const value = 12345678901234567890", wrap: true, highlighter }),
  ],
  [
    "Diff",
    <UI.Diff before="old line" after="a new line with a longer replacement" />,
    Native.Diff({ before: "old line", after: "a new line with a longer replacement" }),
  ],
  ["Divider", <UI.Divider label="Details" />, Native.Divider({ label: "Details" })],
  ["Gauge", <UI.Gauge value={[20, 60]} />, Native.Gauge({ value: [20, 60] })],
  ["KeyHint", <UI.KeyHint available={false} />, Native.KeyHint({ available: false })],
  ["KeyboardLegend", <UI.KeyboardLegend items={[]} />, Native.KeyboardLegend({ items: [] })],
  [
    "Markdown",
    <UI.Markdown
      source={"# Heading\n\n```ts\nconst value = 12345678901234567890\n```"}
      highlighter={highlighter}
    />,
    Native.Markdown({
      source: "# Heading\n\n```ts\nconst value = 12345678901234567890\n```",
      highlighter,
    }),
  ],
  [
    "Meter",
    <UI.Meter value={40} min={10} max={90} />,
    Native.Meter({ value: 40, min: 10, max: 90 }),
  ],
  ["Progress", <UI.Progress value={40} />, Native.Progress({ value: 40 })],
  ["QRCode", <UI.QRCode content="sytui" />, Native.QRCode({ content: "sytui" })],
  ["RichText", <UI.RichText blocks={blocks} />, Native.RichText({ blocks })],
  [
    "RichTextBlocks",
    <UI.RichTextBlocks blocks={blocks} search="paragraph" />,
    Native.RichTextBlocks({ blocks, search: "paragraph" }),
  ],
  [
    "StatusBar",
    <UI.StatusBar
      items={[{ id: "status", label: "Build", value: "Ready" }]}
      left={<text>Left</text>}
      center={<text>Center</text>}
      right={<text>Right</text>}
    />,
    Native.StatusBar({
      items: [{ id: "status", label: "Build", value: "Ready" }],
      left: createElement("text", { text: "Left" }),
      center: createElement("text", { text: "Center" }),
      right: createElement("text", { text: "Right" }),
    }),
  ],
];

describe("React viewport display catalogue", () => {
  it.each(cases)("matches %s native output through live resize", (_name, react, native) => {
    const root = UI.createRoot();
    try {
      root.render(react);
      for (const columns of [20, 40, 80, 120, 20]) {
        expect(scene(root.source.element, columns)).toEqual(
          scene(createElement("fragment", {}, native), columns),
        );
      }
    } finally {
      root.unmount();
    }
  });

  it("preserves explicit column overrides", () => {
    const root = UI.createRoot();
    try {
      root.render(<UI.CodeBlock code="a long line that must wrap" wrap columns={10} />);
      const native = Native.CodeBlock({
        code: "a long line that must wrap",
        wrap: true,
        columns: 10,
      });
      for (const columns of [20, 80]) {
        expect(scene(root.source.element, columns)).toEqual(
          scene(createElement("fragment", {}, native), columns),
        );
      }
    } finally {
      root.unmount();
    }
  });

  it("retains the native highlighter reference and replaces committed providers", () => {
    const root = UI.createRoot();
    const provider = vi.fn<Native.CodeHighlighter>(highlighter);
    try {
      root.render(<UI.CodeBlock code="source" highlighter={provider} />);
      lower(root.source.element, 20);
      expect(provider).toHaveBeenCalled();
      expect(provider.mock.calls[0]?.[0]).toBe("source");
      root.render(<UI.CodeBlock code="source" highlighter={replacement} />);
      expect(scene(root.source.element, 20)).toEqual(
        scene(
          createElement(
            "fragment",
            {},
            Native.CodeBlock({ code: "source", highlighter: replacement }),
          ),
          20,
        ),
      );
    } finally {
      root.unmount();
    }
  });

  it.each([
    "Alert",
    "Badge",
    "CodeBlock",
    "Diff",
    "StatusBar",
    "RichText",
    "RichTextBlocks",
    "Markdown",
  ] as const)("dispatches %s once per route after StrictMode keyed reorder", async (name) => {
    const root = UI.createRoot();
    const calls: string[] = [];
    const mounts = vi.fn<(key: string) => void>();
    const renderItem = (key: string): ReactElement => {
      const props = {
        id: key === "first" ? 100n : 200n,
        bindings: [
          {
            commandId: key,
            keyboardRoutes: [{ keys: ["Enter"] }],
            pointerRoutes: [{ gesture: "activate" as const, button: "primary" as const }],
          },
        ],
        onAction: (context: UI.UIActionContext) => {
          calls.push(`${context.commandId}:${context.inputRoute}`);
        },
      };
      switch (name) {
        case "Alert":
          return <UI.Alert {...props} />;
        case "Badge":
          return <UI.Badge {...props} />;
        case "CodeBlock":
          return <UI.CodeBlock {...props} code="source" />;
        case "Diff":
          return <UI.Diff {...props} before="old" after="new" />;
        case "StatusBar":
          return <UI.StatusBar {...props} />;
        case "RichText":
          return <UI.RichText {...props} spans={[{ text: "text" }]} />;
        case "RichTextBlocks":
          return <UI.RichTextBlocks {...props} blocks={blocks} />;
        case "Markdown":
          return <UI.Markdown {...props} source="text" />;
      }
    };
    function Item({ itemKey }: { readonly itemKey: string }): ReactElement {
      useEffect(() => {
        mounts(itemKey);
      }, [itemKey]);
      return renderItem(itemKey);
    }
    const render = (keys: readonly string[]): void =>
      root.render(
        <StrictMode>
          {keys.map((key) => (
            <Item key={key} itemKey={key} />
          ))}
        </StrictMode>,
      );
    try {
      render(["first", "second"]);
      const mounted = mounts.mock.calls.length;
      const initial = lower(root.source.element, 20, 100n).nodes.find((node) => node.id === "100");
      expect(initial).toBeDefined();
      render(["second", "first"]);
      expect(mounts).toHaveBeenCalledTimes(mounted);
      const current = lower(root.source.element, 80, 100n);
      const target = current.nodes.find((node) => node.id === "100");
      expect(target?.id).toBe(initial?.id);
      await expect(
        root.actionRegistry.dispatch(current, "100", { kind: "keyboard", key: "Enter" }),
      ).resolves.toMatchObject({ ok: true });
      await expect(
        root.actionRegistry.dispatch(current, "100", {
          kind: "pointer",
          gesture: "activate",
          button: "primary",
        }),
      ).resolves.toMatchObject({ ok: true });
      expect(calls).toEqual(["first:keyboard", "first:pointer"]);
      visit(root.source.element);
    } finally {
      root.unmount();
    }
  });

  it("retains Markdown controller identity and streaming state across keyed reorder", () => {
    const root = UI.createRoot();
    const controller = new Native.MarkdownController();
    controller.append("First paragraph.\n\n");
    const render = (reverse: boolean): void => {
      const markdown = <UI.Markdown key="document" id={300n} controller={controller} />;
      const sibling = <UI.Text key="sibling" text="Sibling" />;
      root.render(<StrictMode>{reverse ? [sibling, markdown] : [markdown, sibling]}</StrictMode>);
    };
    try {
      render(false);
      const before = controller.snapshot;
      render(true);
      expect(controller.snapshot).toBe(before);
      controller.append("Second paragraph.\n\n");
      render(true);
      expect(controller.snapshot.source).toBe("First paragraph.\n\nSecond paragraph.\n\n");
      expect(controller.snapshot.metrics.resets).toBe(before.metrics.resets);
      const native = Native.Markdown({ id: 300n, controller });
      const projected = root.source.element.children.find((element) => element.props.id === 300n);
      if (projected === undefined) throw new Error("missing retained document");
      for (const columns of [20, 80]) {
        expect(scene(projected, columns)).toEqual(scene(native, columns));
      }
    } finally {
      root.unmount();
    }
  });

  it.each([
    "Alert",
    "Badge",
    "CodeBlock",
    "Diff",
    "StatusBar",
    "RichText",
    "RichTextBlocks",
    "Markdown",
  ] as const)("commits generated %s actions without duplicate dispatch", async (name) => {
    const root = UI.createRoot();
    const calls: string[] = [];
    const onAction: UI.UIActionHandler = (context) => {
      calls.push(context.inputRoute);
    };
    const spans: readonly Native.RichTextSpan[] = [{ text: "Link", href: "https://example.com" }];
    let element: ReactElement;
    switch (name) {
      case "Alert":
        element = <UI.Alert dismissible onAction={onAction} />;
        break;
      case "Badge":
        element = <UI.Badge removable onAction={onAction} />;
        break;
      case "CodeBlock":
        element = <UI.CodeBlock code="source" onAction={onAction} />;
        break;
      case "Diff":
        element = <UI.Diff before="old" after="new" onAction={onAction} />;
        break;
      case "StatusBar":
        element = (
          <UI.StatusBar
            items={[{ id: "item", label: "Action", commandId: "status.action" }]}
            onAction={onAction}
          />
        );
        break;
      case "RichText":
        element = <UI.RichText spans={spans} onAction={onAction} />;
        break;
      case "RichTextBlocks":
        element = <UI.RichTextBlocks blocks={[{ kind: "paragraph", spans }]} onAction={onAction} />;
        break;
      case "Markdown":
        element = <UI.Markdown source="[Link](https://example.com)" onAction={onAction} />;
        break;
    }
    try {
      root.render(<StrictMode>{element}</StrictMode>);
      const initial = lower(root.source.element, 20);
      const target = initial.nodes.find((node) =>
        node.bindings.some(
          (binding) =>
            binding.keyboardRoutes.some((route) => route.keys.includes("Enter")) &&
            binding.pointerRoutes.some(
              (route) => route.gesture === "activate" && route.button === "primary",
            ),
        ),
      );
      if (target === undefined) throw new Error("missing generated action target");
      const current = lower(root.source.element, 20, BigInt(target.id));
      const keyboard = await root.actionRegistry.dispatch(current, target.id, {
        kind: "keyboard",
        key: "Enter",
      });
      if (!keyboard.ok) throw new Error(JSON.stringify(keyboard.error));
      expect(keyboard).toMatchObject({ ok: true });
      await expect(
        root.actionRegistry.dispatch(current, target.id, {
          kind: "pointer",
          gesture: "activate",
          button: "primary",
        }),
      ).resolves.toMatchObject({ ok: true });
      expect(calls).toEqual(["keyboard", "pointer"]);
      root.unmount();
      await expect(
        root.actionRegistry.dispatch(current, target.id, { kind: "keyboard", key: "Enter" }),
      ).resolves.toMatchObject({ ok: false });
      expect(calls).toHaveLength(2);
    } finally {
      root.unmount();
    }
  });
});
