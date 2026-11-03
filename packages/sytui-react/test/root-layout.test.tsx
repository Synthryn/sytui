import type { ReactElement } from "react";
import { expect, it } from "vitest";
import { createRoot } from "@sytui/react";
import { createElement, type AppSource } from "../../sytui/src/index.ts";
import { testRender } from "../../sytui-testing/src/index.ts";

const viewport = { columns: 20, rows: 8 } as const;
const body = { layout: { height: { kind: "fraction", weight: 1 } } } as const;

function shellElement() {
  return createElement("view", { className: "col" }, [
    createElement("text", { text: "head" }),
    createElement("view", { className: "col", style: body }, [
      createElement("text", { text: "body" }),
    ]),
    createElement("text", { text: "foot" }),
  ]);
}

function plainSource(element: ReturnType<typeof createElement>): AppSource<null> {
  return {
    getSnapshot: () => null,
    subscribe: () => () => undefined,
    render: () => element,
    dispose: () => undefined,
  };
}

function Shell(): ReactElement {
  return (
    <view className="col">
      <text>head</text>
      <view className="col" style={body}>
        <text>body</text>
      </view>
      <text>foot</text>
    </view>
  );
}

function frameOf(source: AppSource<null>): string {
  const renderer = testRender(source, { viewport });
  try {
    return renderer.screen.captureText();
  } finally {
    renderer.dispose();
  }
}

it("lays out an unsized top-level shell like the plain source root", () => {
  const root = createRoot();
  root.render(<Shell />);
  try {
    const react = frameOf(root.source);
    expect(react).toBe(frameOf(plainSource(shellElement())));
    // The fractional body must take the viewport remainder, pushing the footer to the last row.
    expect(react.split("\n")[viewport.rows - 1]).toBe("foot");
  } finally {
    root.unmount();
  }
});

it("lays out multiple top-level elements as a full-size column", () => {
  const root = createRoot();
  root.render(
    <>
      <text>head</text>
      <view style={body}>
        <text>body</text>
      </view>
      <text>foot</text>
    </>,
  );
  try {
    expect(frameOf(root.source).split("\n")[viewport.rows - 1]).toBe("foot");
  } finally {
    root.unmount();
  }
});
