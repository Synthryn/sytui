import { afterEach, describe, expect, it } from "vitest";

import { TextInputController } from "@sytui/controllers";
import {
  CustomPaint,
  HostIdentityReconciler,
  Input,
  clearCustomPaintReferences,
  lowerSemanticTreeWithMetadata,
  retainInputController,
  type UIElement,
} from "@sytui/jsx";
import type { CustomPaintNode } from "@sytui/core";

import { createInputRef } from "../src/index.ts";

const color = Object.freeze({ red: 1, green: 2, blue: 3 });

function paintNode(): CustomPaintNode {
  return {
    kind: "custom-paint",
    contractId: "sytui.custom-paint",
    id: "nested.paint",
    revision: "0.1",
    payloadKind: "solid",
    payload: { kind: "solid", color },
    bounds: { x: 0, y: 0, width: 4, height: 2 },
    clip: { x: 0, y: 0, width: 4, height: 2 },
    damage: { x: 0, y: 0, width: 4, height: 2 },
    visibleBounds: { x: 0, y: 0, width: 4, height: 2 },
    semantics: { role: "graphic", label: "nested paint" },
    fallback: { kind: "cell", cell: { kind: "solid", color } },
    requiredCapability: null,
    registered: true,
    usage: { payloadBytes: 4, pathCommands: 0, textBytes: 0, semanticBytes: 12 },
  };
}

function requiredProjection(element: UIElement): UIElement {
  const result = lowerSemanticTreeWithMetadata(element, {
    baseRevision: null,
    revision: 1n,
    sessionGeneration: 1n,
    viewport: { columns: 20, rows: 4 },
  });
  if (!result.ok) throw new Error(result.error.code);
  return result.value.nativeRoot;
}

describe("CustomPaint facade clone boundaries", () => {
  afterEach(() => clearCustomPaintReferences());

  it("keeps tag-19 paint through nested input attachment replacement", () => {
    const controller = new TextInputController({ maxLength: 32 });
    try {
      const input = retainInputController(Input({ value: "query" }), controller);
      const source = CustomPaint({ node: paintNode(), children: input });
      const attached = createInputRef(controller).attach(source);
      const reconciler = new HostIdentityReconciler();
      const result = reconciler.reconcile(requiredProjection(attached));

      expect(
        result.batch.operations.some((operation) => operation.kind === "set-custom-paint"),
      ).toBe(true);
    } finally {
      controller.dispose();
    }
  });
});
