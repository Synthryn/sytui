import type { ReactElement } from "react";
import { describe, expect, it } from "vitest";
import { createElement, lowerSemanticTreeWithMetadata, type UIElement } from "@sytui/jsx";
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

function lower(element: UIElement): unknown {
  const result = lowerSemanticTreeWithMetadata(element, {
    baseRevision: null,
    focusedNodeId: null,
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

describe("React stateless display bindings", () => {
  it.each(cases)("preserves %s native content and scene", (_name, react, native) => {
    const root = ReactUI.createRoot();
    try {
      root.render(react);
      const actual = root.source.element.children[0];
      if (actual === undefined) throw new Error("missing catalogue root");
      expect(content(actual)).toEqual(content(native));
      // Retained React keys are host identity, not a difference in native content.
      const keyedNative = createElement(native.kind, native.props, native.children, actual.key);
      expect(lower(root.source.element)).toEqual(lower(createElement("fragment", {}, keyedNative)));
    } finally {
      root.unmount();
    }
  });
});
