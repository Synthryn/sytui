import { StrictMode } from "react";
import { describe, expect, it } from "vitest";
import {
  CustomPaint,
  releaseCustomPaintReference,
  resolveViewportElement,
  type UIElement,
} from "@sytui/jsx";
import { unmountElement } from "../../sytui-jsx/src/element-lifecycle.ts";
import { customPaintValueFor } from "../../sytui-jsx/src/custom-paint.ts";
import { TerminalSurfaceController } from "@sytui/ui";
import * as Native from "@sytui/ui";
import * as UI from "@sytui/react";

function first(element: UIElement): UIElement {
  const child = element.children[0];
  if (child === undefined) throw new Error("missing surface");
  return child;
}

describe("React opaque native surface references", () => {
  it("retains accepted paint references through native lowering and viewport resolution", () => {
    const color = { red: 1, green: 2, blue: 3 };
    const rect = { x: 0, y: 0, width: 2, height: 1 };
    const paint = CustomPaint({
      node: {
        bounds: rect,
        clip: rect,
        damage: rect,
        visibleBounds: rect,
        contractId: "sytui.custom-paint",
        id: "react.surface.paint",
        kind: "custom-paint",
        fallback: { kind: "cell", cell: { kind: "solid", color } },
        payload: { kind: "solid", color },
        payloadKind: "solid",
        requiredCapability: null,
        registered: true,
        revision: "0.1",
        semantics: { label: "sparkline", role: "graphic" },
        usage: { payloadBytes: 4, pathCommands: 0, semanticBytes: 9, textBytes: 0 },
      },
    });
    const root = UI.createRoot();
    try {
      for (const Component of [UI.Sparkline, UI.Chart]) {
        root.render(<Component customPaint={paint} />);
        for (const columns of [20, 80, 40]) {
          const actual = resolveViewportElement(first(root.source.element), {
            viewport: { columns, rows: 8 },
          });
          const child = actual.children.find((entry) => entry.kind === "custom-paint");
          expect(child?.props.reference).toBe(paint.props.reference);
          if (child === undefined) throw new Error("missing native paint");
          expect(customPaintValueFor(child)).toBe(customPaintValueFor(paint));
        }
      }
    } finally {
      root.unmount();
      if (typeof paint.props.reference === "object" && paint.props.reference !== null) {
        releaseCustomPaintReference(paint.props.reference);
      }
    }
  });

  it("keeps terminal cleanup native-owned and preserves its unmount metadata", () => {
    let cleanups = 0;
    const controller = new TerminalSurfaceController({
      onCleanup: () => {
        cleanups += 1;
      },
    });
    const root = UI.createRoot();
    let latest: UIElement | undefined;
    try {
      for (let index = 0; index < 5; index += 1) {
        root.render(
          <StrictMode>
            <UI.TerminalSurface key="terminal" controller={controller} />
          </StrictMode>,
        );
        latest = resolveViewportElement(first(root.source.element), {
          viewport: { columns: 20, rows: 8 },
        });
        expect(cleanups).toBe(0);
        const expected = resolveViewportElement(Native.TerminalSurface({ controller }), {
          viewport: { columns: 20, rows: 8 },
        });
        expect(latest.props).toEqual(expected.props);
      }
      if (latest === undefined) throw new Error("missing terminal surface");
      // The native host invokes this hook, not React's render/StrictMode cycles.
      unmountElement(latest);
      unmountElement(latest);
      expect(cleanups).toBe(1);
      expect(controller.snapshot.state).toBe("closed");
    } finally {
      root.unmount();
    }
    expect(cleanups).toBe(1);
  });

  it("consumes renderer functions and nested controller options without serializing callbacks", () => {
    const root = UI.createRoot();
    const seen: string[] = [];
    try {
      root.render(
        <UI.Transcript
          records={[{ id: "row", text: "source" }]}
          renderRecord={(record) => {
            seen.push(String(record.id));
            return "custom output";
          }}
        />,
      );
      expect(seen.length).toBeGreaterThan(0);
      expect(first(root.source.element).props).not.toHaveProperty("renderRecord");
      root.render(
        <UI.PromptTools
          completion={{ items: [], columns: 20 }}
          history={{ entries: [], columns: 20 }}
        />,
      );
      expect(first(root.source.element).props).not.toHaveProperty("completion");
    } finally {
      root.unmount();
    }
  });
});
