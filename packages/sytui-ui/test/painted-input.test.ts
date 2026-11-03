import { describe, expect, it } from "vitest";

import { TextInputController } from "@sytui/controllers";
import type { AppSource } from "@sytui/jsx";
import { createComponentTestRenderer } from "@sytui/testing";
import { Button, Input, Panel } from "../src/index.ts";
import { isBorderLine, renderNative, requireRender, type NativeRendered } from "./helpers.ts";

interface Bounds {
  readonly column: number;
  readonly row: number;
  readonly width: number;
  readonly height: number;
}

function requiredBounds(value: Bounds | null | undefined): Bounds {
  if (value === undefined || value === null) throw new Error("input bounds missing");
  return value;
}

function requiredNodeId(value: string | null): string {
  if (value === null) throw new Error("input node ID missing");
  return value;
}

function inputSpans(
  frame: NativeRendered["cellFrame"],
  bounds: Bounds,
  nodeId: string,
): NativeRendered["cellFrame"]["spans"] {
  return frame.spans.filter(
    (span) =>
      span.semanticOwner === nodeId &&
      !isBorderLine(span) &&
      span.row >= bounds.row &&
      span.row < bounds.row + bounds.height &&
      span.startColumn >= bounds.column &&
      span.startColumn < bounds.column + bounds.width,
  );
}

function inputText(frame: NativeRendered["cellFrame"], bounds: Bounds, nodeId: string): string {
  return inputSpans(frame, bounds, nodeId)
    .toSorted((left, right) => left.row - right.row || left.startColumn - right.startColumn)
    .map((span) => span.text)
    .join("");
}

function inputStyles(
  frame: NativeRendered["cellFrame"],
  bounds: Bounds,
  nodeId: string,
): readonly NativeRendered["cellFrame"]["styles"][number][] {
  return spanStyles(frame, inputSpans(frame, bounds, nodeId));
}

function spanStyles(
  frame: NativeRendered["cellFrame"],
  spans: readonly NativeRendered["cellFrame"]["spans"][number][],
): readonly NativeRendered["cellFrame"]["styles"][number][] {
  return spans.map((span) => {
    const style = frame.styles.find((candidate) => candidate.id === span.styleId);
    if (style === undefined) throw new Error(`missing style ${span.styleId}`);
    return style;
  });
}

function selectedInputSpan(span: NativeRendered["cellFrame"]["spans"][number]): boolean {
  return (
    span.sourceStart !== null &&
    span.sourceEnd !== null &&
    span.sourceStart < 2 &&
    span.sourceEnd > 0
  );
}

function unselectedInputSpan(span: NativeRendered["cellFrame"]["spans"][number]): boolean {
  return span.sourceStart !== null && span.sourceStart >= 2;
}

function hasAttribute(
  styles: readonly NativeRendered["cellFrame"]["styles"][number][],
  attribute: "inverse",
): boolean {
  return styles.some((style) => style.attributes.includes(attribute));
}

function roleBounds(
  rendered: NativeRendered,
  role: "region" | "textbox",
): {
  readonly nodeId: string;
  readonly bounds: Bounds;
} {
  const node = rendered.scene.nodes.find((candidate) => candidate.semantics?.role === role);
  if (node === undefined) throw new Error(`${role} node missing`);
  const placement = rendered.result.layout.placements.find((candidate) => candidate.id === node.id);
  if (placement === undefined) throw new Error(`${role} placement missing`);
  return {
    nodeId: node.id,
    bounds: {
      column: placement.rect.x,
      row: placement.rect.y,
      width: placement.rect.width,
      height: placement.rect.height,
    },
  };
}

function textboxBounds(rendered: NativeRendered): {
  readonly nodeId: string;
  readonly bounds: Bounds;
} {
  return roleBounds(rendered, "textbox");
}

function emptyCellBackgrounds(
  frame: NativeRendered["cellFrame"],
  bounds: Bounds,
): readonly string[] {
  const backgrounds: string[] = [];
  for (let row = bounds.row; row < bounds.row + bounds.height; row += 1) {
    for (let column = bounds.column; column < bounds.column + bounds.width; column += 1) {
      const cell = frame.cells[row * frame.columns + column];
      if (cell?.kind !== "empty") continue;
      const style = frame.styles.find((candidate) => candidate.id === cell.styleId);
      if (style === undefined) throw new Error(`missing style ${cell.styleId}`);
      backgrounds.push(style.background);
    }
  }
  return backgrounds;
}

function surface(controller: TextInputController) {
  return Panel({
    id: "painted-surface",
    className: "col p-1 bg-surface border-border",
    style: { paint: { background: "blue" } },
    children: [
      Input({ className: "h-4", label: "Query", controller, multiline: true }),
      Button({ label: "Submit", commandId: "surface.submit", children: "Submit" }),
    ],
  });
}

function renderSurface(columns: number): NativeRendered {
  return requireRender(
    renderNative(surface(new TextInputController({ value: "query", multiline: true })), {
      baseRevision: null,
      revision: 1n,
      sessionGeneration: 1n,
      viewport: { columns, rows: 12 },
    }),
  );
}

describe("painted input surface", () => {
  it.each([120, 20])("renders the input over its painted ancestor at %i columns", (columns) => {
    const rendered = renderSurface(columns);
    const { nodeId, bounds } = textboxBounds(rendered);
    const { bounds: panelBounds } = roleBounds(rendered, "region");
    expect(inputText(rendered.cellFrame, bounds, nodeId)).toBe("query");
    expect(emptyCellBackgrounds(rendered.cellFrame, panelBounds)).toEqual(
      expect.arrayContaining(["blue"]),
    );
    expect(emptyCellBackgrounds(rendered.cellFrame, bounds)).toEqual(
      expect.arrayContaining(["black"]),
    );
    expect(inputStyles(rendered.cellFrame, bounds, nodeId)).toEqual(
      expect.arrayContaining([expect.objectContaining({ background: "black" })]),
    );
  });

  it("keeps a painted input interactive", async () => {
    const controller = new TextInputController({ value: "query", multiline: true });
    let submits = 0;
    const source: AppSource<null> = {
      getSnapshot: () => null,
      render: () => surface(controller),
      subscribe: (listener) => controller.subscribe(listener),
      dispose: () => undefined,
    };
    const renderer = createComponentTestRenderer(source, {
      viewport: { columns: 20, rows: 12 },
      actions: {
        "surface.submit": () => {
          submits += 1;
        },
      },
    });
    try {
      const input = renderer.screen.getByRole("textbox", { name: "Query" });
      const bounds = requiredBounds(input.node?.bounds);
      const inputNodeId = requiredNodeId(input.nodeId);
      const textAtBounds = (): string => inputText(renderer.cellFrame, bounds, inputNodeId);
      const stylesAtBounds = (): readonly NativeRendered["cellFrame"]["styles"][number][] =>
        inputStyles(renderer.cellFrame, bounds, inputNodeId);
      expect(textAtBounds()).toBe("query");
      expect(
        (
          await renderer.user.pointer({
            action: "move",
            column: bounds.column + Math.floor(bounds.width / 2),
            row: bounds.row + Math.floor(bounds.height / 2),
          })
        ).ok,
      ).toBe(true);
      expect(textAtBounds()).toBe("query");
      expect(hasAttribute(stylesAtBounds(), "inverse")).toBe(true);
      expect((await renderer.user.clickTarget(input)).ok).toBe(true);
      expect(renderer.screen.queryFocused()).toBe(input.nodeId);
      expect(renderer.cellFrame.cursor).toEqual(
        expect.objectContaining({ visible: true, shape: "bar" }),
      );
      expect((await renderer.user.fill("query!")).ok).toBe(true);
      expect(controller.snapshot.value).toBe("query!");
      expect((await renderer.user.idle()).ok).toBe(true);
      expect(textAtBounds()).toBe("query!");
      expect((await renderer.user.pointer({ action: "move", column: 0, row: 0 })).ok).toBe(true);
      expect(controller.setSelection(0, 2).ok).toBe(true);
      expect((await renderer.user.idle()).ok).toBe(true);
      expect(controller.snapshot.selectedText).toBe("qu");
      expect(textAtBounds()).toBe("query!");
      const inputSpansAfterSelection = inputSpans(renderer.cellFrame, bounds, inputNodeId);
      const selectedSpans = inputSpansAfterSelection.filter(selectedInputSpan);
      const unselectedSpans = inputSpansAfterSelection.filter(unselectedInputSpan);
      expect(selectedSpans.map((span) => span.text).join("")).toBe("qu");
      expect(unselectedSpans.map((span) => span.text).join("")).toBe("ery!");
      expect(
        spanStyles(renderer.cellFrame, selectedSpans).every((style) => style.background === "blue"),
      ).toBe(true);
      expect(
        spanStyles(renderer.cellFrame, unselectedSpans).every(
          (style) => style.background !== "blue",
        ),
      ).toBe(true);
      const submit = renderer.screen.getByRole("button", { name: "Submit" });
      expect((await renderer.user.clickTarget(submit)).ok).toBe(true);
      expect(submits).toBe(1);
      expect(textAtBounds()).toBe("query!");
      expect(controller.snapshot.selectedText).toBe("qu");
      expect((await renderer.user.keyboard("Enter")).ok).toBe(true);
      expect(submits).toBe(2);
      expect(textAtBounds()).toBe("query!");
      expect(controller.snapshot.selectedText).toBe("qu");
    } finally {
      expect(renderer.dispose().ok).toBe(true);
      controller.dispose();
    }
  });
});
