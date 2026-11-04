import type { ReactElement } from "react";
import { expect, it } from "vitest";
import { createRoot, NativeSource } from "@sytui/react";
import { createElement, type NativeScreenSource } from "../../sytui/src/index.ts";
import { testRender } from "../../sytui-testing/src/index.ts";
import { reactRootFrameSource } from "../../sytui/src/react-root-source.ts";

const viewport = { columns: 12, rows: 6 } as const;

function lines(count: number): NativeScreenSource<null> {
  const element = createElement(
    "view",
    { className: "col" },
    Array.from({ length: count }, (_, index) =>
      createElement("text", { text: `n${String(index + 1)}` }),
    ),
  );
  return {
    getSnapshot: () => null,
    subscribe: () => () => undefined,
    render: () => element,
    dispose: () => undefined,
  };
}

function rows(element: ReactElement): string[] {
  const root = createRoot();
  root.render(element);
  const renderer = testRender(reactRootFrameSource(root), { viewport });
  try {
    return renderer.screen.captureText().split("\n");
  } finally {
    renderer.dispose();
    root.unmount();
  }
}

const marker = (
  <view className="h-1">
    <text>mark</text>
  </view>
);
const big = (
  <view className="col h-full">
    {["b1", "b2", "b3", "b4", "b5", "b6", "b7"].map((label) => (
      <text key={label}>{label}</text>
    ))}
  </view>
);

it("adds no layout wrapper around a NativeSource; a React view around it sizes it", () => {
  const source = lines(4);
  expect(
    rows(
      <view className="col">
        <NativeSource source={source} />
        <text>foot</text>
      </view>,
    ),
  ).toEqual(["n1", "n2", "n3", "n4", "foot"]);
  expect(
    rows(
      <view className="col">
        <view className="col h-2 overflow-hidden">
          <NativeSource source={source} />
        </view>
        <text>foot</text>
      </view>,
    ),
  ).toEqual(["n1", "n2", "foot"]);
});

it("keeps fixed siblings visible next to an h-full child: the h-full child shrinks (CSS flex-shrink)", () => {
  expect(
    rows(
      <view className="col">
        {marker}
        {big}
      </view>,
    ),
  ).toEqual(["mark", "b1", "b2", "b3", "b4", "b5"]);
  // The h-full child is 6 rows in a 6-row viewport; the marker after it takes
  // one row back, so the child keeps 5 and the marker sits on the last row.
  expect(
    rows(
      <view className="col">
        {big}
        {marker}
      </view>,
    ),
  ).toEqual(["b1", "b2", "b3", "b4", "b5", "mark"]);
  expect(
    rows(
      <view className="col">
        <view className="h-1 min-h-1">
          <text>mark</text>
        </view>
        {big}
      </view>,
    ),
  ).toEqual(["mark", "b1", "b2", "b3", "b4", "b5"]);
});

it("keeps fixed siblings on both sides of a grow child", () => {
  expect(
    rows(
      <view className="col">
        {marker}
        <view className="col grow">
          {["b1", "b2", "b3", "b4", "b5", "b6", "b7"].map((label) => (
            <text key={label}>{label}</text>
          ))}
        </view>
        <view className="h-1">
          <text>foot</text>
        </view>
      </view>,
    ),
  ).toEqual(["mark", "b1", "b2", "b3", "b4", "foot"]);
});
