import { describe, expect, it } from "vitest";

import { TextInputController } from "@sytui/controllers";
import { createComponentTestRenderer } from "@sytui/testing";
import { Button, Input, Panel } from "../src/index.ts";
import { renderNative, requireRender, type NativeRendered } from "./helpers.ts";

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

function surface(controller: TextInputController) {
  return Panel({
    id: "painted-surface",
    className: "col p-1 bg-surface border-border",
    style: { paint: { background: "blue" } },
    children: [
      Input({ className: "h-2", label: "Query", controller, multiline: true }),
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
    expect(rendered.scene.nodes.some((node) => node.semantics?.role === "textbox")).toBe(true);
    expect(rendered.cellFrame.styles.map((style) => style.background)).toEqual(
      expect.arrayContaining(["blue", "black"]),
    );
  });

  it("keeps a painted input interactive", async () => {
    const controller = new TextInputController({ value: "query", multiline: true });
    let submits = 0;
    const renderer = createComponentTestRenderer(surface(controller), {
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
      expect(
        (
          await renderer.user.pointer({
            action: "move",
            column: bounds.column + Math.floor(bounds.width / 2),
            row: bounds.row + Math.floor(bounds.height / 2),
          })
        ).ok,
      ).toBe(true);
      expect((await renderer.user.clickTarget(input)).ok).toBe(true);
      expect(renderer.screen.queryFocused()).toBe(input.nodeId);
      expect((await renderer.user.fill("query!")).ok).toBe(true);
      expect(controller.snapshot.value).toBe("query!");
      expect(controller.setSelection(0, 2).ok).toBe(true);
      expect((await renderer.user.idle()).ok).toBe(true);
      expect(controller.snapshot.selectedText).toBe("qu");
      const submit = renderer.screen.getByRole("button", { name: "Submit" });
      expect((await renderer.user.clickTarget(submit)).ok).toBe(true);
      expect(submits).toBe(1);
      expect((await renderer.user.keyboard("Enter")).ok).toBe(true);
      expect(submits).toBe(2);
    } finally {
      expect(renderer.dispose().ok).toBe(true);
      controller.dispose();
    }
  });
});
