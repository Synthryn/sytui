import type { SceneSnapshot } from "@sytui/spec";
import type { ReactElement } from "react";
import { describe, expect, it } from "vitest";
import { createElement, lowerSemanticTreeWithMetadata, type UIElement } from "@sytui/jsx";
import { copyElementMetadata } from "@sytui/jsx/_internal/semantic-projection";
import * as Native from "@sytui/ui";
import * as ReactUI from "@sytui/react";
import { DEFAULT_THEME } from "../../sytui-core/src/index.ts";

const items = [
  { id: "home", label: "Home", commandId: "home" },
  { id: "current", label: "Current", current: true },
];
const cases: readonly [string, ReactElement, UIElement][] = [
  [
    "Text",
    <ReactUI.Text text="Ready" tone="muted" />,
    Native.Text({ text: "Ready", tone: "muted" }),
  ],
  [
    "Text children",
    <ReactUI.Text tone="accent">Ready</ReactUI.Text>,
    Native.Text({ tone: "accent", children: "Ready" }),
  ],
  [
    "Text interpolations",
    <ReactUI.Text>{["Count ", 0, null, false, 2n]}</ReactUI.Text>,
    Native.Text({ children: "Count 02" }),
  ],
  [
    "Breadcrumb",
    <ReactUI.Breadcrumb items={items} separator="/" />,
    Native.Breadcrumb({ items, separator: "/" }),
  ],
  ["EmptyState defaults", <ReactUI.EmptyState />, Native.EmptyState({})],
  [
    "FailureState",
    <ReactUI.FailureState message="Offline" description="Reconnect" />,
    Native.FailureState({ message: "Offline", description: "Reconnect" }),
  ],
  ["LoadingState defaults", <ReactUI.LoadingState />, Native.LoadingState({})],
  [
    "StatusState",
    <ReactUI.StatusState kind="failure" partStyles={{ message: { className: "bold" } }} />,
    Native.StatusState({ kind: "failure", partStyles: { message: { className: "bold" } } }),
  ],
  [
    "Spinner",
    <ReactUI.Spinner frame={2} frames="abcd" />,
    Native.Spinner({ frame: 2, frames: "abcd" }),
  ],
  ["Spinner idle", <ReactUI.Spinner active={false} />, Native.Spinner({ active: false })],
  [
    "ThemePreview",
    <ReactUI.ThemePreview
      theme={DEFAULT_THEME}
      maxTokens={2}
      maxGlyphs={1}
      environment={{ noColor: true, ascii: true }}
    />,
    Native.ThemePreview({
      theme: DEFAULT_THEME,
      maxTokens: 2,
      maxGlyphs: 1,
      environment: { noColor: true, ascii: true },
    }),
  ],
  [
    "State children",
    <ReactUI.EmptyState>
      <ReactUI.Text text="Custom content" />
    </ReactUI.EmptyState>,
    Native.EmptyState({ children: Native.Text({ text: "Custom content" }) }),
  ],
];

function lower(element: UIElement, focusedNodeId: bigint | null = null): SceneSnapshot {
  const result = lowerSemanticTreeWithMetadata(element, {
    baseRevision: null,
    focusedNodeId,
    revision: 1n,
    sessionGeneration: 1n,
    viewport: { columns: 80, rows: 24 },
  });
  if (!result.ok) throw new Error(result.error.code);
  return result.value.scene;
}

function content(element: UIElement): unknown {
  return {
    kind: element.kind,
    props: element.props,
    children: element.children.map(content),
  };
}

function expectNoCallbacks(element: UIElement): void {
  expect(element.props).not.toHaveProperty("onAction");
  element.children.forEach(expectNoCallbacks);
}

function withReactKeys(native: UIElement, actual: UIElement): UIElement {
  const children = native.children.map((child, index) => {
    const actualChild = actual.children[index];
    if (actualChild === undefined) throw new Error("missing native child");
    return withReactKeys(child, actualChild);
  });
  return copyElementMetadata(
    native,
    createElement(native.kind, native.props, children, actual.key),
  );
}

describe("React stateless display bindings", () => {
  it.each(cases)("preserves %s native content and scene", (_name, react, native) => {
    const root = ReactUI.createRoot();
    try {
      root.render(react);
      const actual = root.source.element.children[0];
      if (actual === undefined) throw new Error("missing catalogue root");
      expect(content(actual)).toEqual(content(native));
      // Retained React keys are host identity, not a difference in native content.
      const keyedNative = withReactKeys(native, actual);
      expect(lower(root.source.element)).toEqual(lower(createElement("fragment", {}, keyedNative)));
    } finally {
      root.unmount();
    }
  });

  it("rejects non-text children instead of dropping native content", () => {
    const root = ReactUI.createRoot();
    try {
      expect(() =>
        root.render(
          <ReactUI.Text>
            <ReactUI.Box />
          </ReactUI.Text>,
        ),
      ).toThrow(ReactUI.ReactAdapterError);
    } finally {
      root.unmount();
    }
  });

  it("routes generated breadcrumb actions once without leaking callbacks into native props", async () => {
    const root = ReactUI.createRoot();
    const calls: string[] = [];
    const render = (label: string): void =>
      root.render(
        <ReactUI.Breadcrumb
          id={1n}
          items={items}
          onAction={(context) => {
            calls.push(`${label}:${context.commandId}:${context.inputRoute}`);
          }}
        />,
      );
    try {
      render("before");
      const actionNode = lower(root.source.element).nodes.find((node) => node.bindings.length > 0);
      if (actionNode === undefined) throw new Error("missing breadcrumb action identity");
      const id = actionNode.id;
      const scene = lower(root.source.element, BigInt(id));
      render("after");
      await expect(
        root.actionRegistry.dispatch(scene, id, { kind: "keyboard", key: "Enter" }),
      ).resolves.toMatchObject({ ok: true });
      await expect(
        root.actionRegistry.dispatch(lower(root.source.element, BigInt(id)), id, {
          kind: "pointer",
          gesture: "activate",
          button: "primary",
        }),
      ).resolves.toMatchObject({ ok: true });
      expect(calls).toEqual(["after:home:keyboard", "after:home:pointer"]);
      expectNoCallbacks(root.source.element);
    } finally {
      root.unmount();
    }
  });
});
