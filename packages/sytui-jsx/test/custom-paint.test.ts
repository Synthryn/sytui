import { describe, expect, it } from "vitest";

import {
  CustomPaint,
  HostIdentityReconciler,
  View,
  createCustomPaintReference,
  createElement,
  jsx,
  lowerSemanticTreeWithMetadata,
  projectNativeTree,
  type SliceMutation,
  type UIElement,
} from "../src/index.ts";
import type { CustomPaintNode } from "@sytui/core";

const color = Object.freeze({ red: 1, green: 2, blue: 3 });

function node(overrides: Partial<CustomPaintNode> = {}): CustomPaintNode {
  return {
    kind: "custom-paint",
    contractId: "sytui.custom-paint",
    id: "charts.sparkline",
    revision: "0.1",
    payloadKind: "solid",
    payload: { kind: "solid", color },
    bounds: { x: 0, y: 0, width: 4, height: 2 },
    clip: { x: 0, y: 0, width: 4, height: 2 },
    damage: { x: 0, y: 0, width: 4, height: 2 },
    visibleBounds: { x: 0, y: 0, width: 4, height: 2 },
    semantics: { role: "graphic", label: "sparkline" },
    fallback: { kind: "cell", cell: { kind: "solid", color } },
    requiredCapability: null,
    registered: true,
    usage: { payloadBytes: 4, pathCommands: 0, textBytes: 0, semanticBytes: 9 },
    ...overrides,
  };
}

function rootWith(child: UIElement): UIElement {
  return View({ children: child });
}

function requiredProjection(element: UIElement) {
  const result = lowerSemanticTreeWithMetadata(element, {
    baseRevision: null,
    revision: 1n,
    sessionGeneration: 1n,
    viewport: { columns: 20, rows: 4 },
  });
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function hasPaintDamage(operations: readonly SliceMutation[], width: number): boolean {
  return operations.some(
    (operation) =>
      operation.kind === "set-custom-paint" &&
      operation.value !== null &&
      operation.value.damage.width === width,
  );
}

function requiredPaintOperation(
  operations: readonly SliceMutation[],
): Extract<SliceMutation, { readonly kind: "set-custom-paint" }> {
  const operation = operations.find((candidate) => candidate.kind === "set-custom-paint");
  if (operation === undefined || operation.value === null) {
    throw new Error("custom paint operation missing");
  }
  return operation;
}

describe("JSX CustomPaint projection", () => {
  it("keeps a serializable reference in props and emits tag-19 operations", () => {
    const firstNode = node();
    const firstElement = jsx(CustomPaint, { node: firstNode }, "paint");
    expect(firstElement.props).toEqual({
      forceCell: false,
      reference: { id: firstNode.id, revision: firstNode.revision },
    });
    expect("node" in firstElement.props).toBe(false);

    const reconciler = new HostIdentityReconciler({ session: 7n });
    const first = reconciler.reconcile(rootWith(firstElement));
    const paint = first.batch.operations.find((operation) => operation.kind === "set-custom-paint");
    expect(paint).toMatchObject({ kind: "set-custom-paint", value: { id: firstNode.id } });

    const secondNode = node({
      clip: { x: 0, y: 0, width: 3, height: 2 },
      damage: { x: 0, y: 0, width: 3, height: 2 },
    });
    const second = reconciler.reconcile(rootWith(jsx(CustomPaint, { node: secondNode }, "paint")));
    expect(second.handles.get("root/key:paint")).toEqual(first.handles.get("root/key:paint"));
    expect(hasPaintDamage(second.batch.operations, secondNode.damage.width)).toBe(true);
  });

  it("projects path geometry, clipping, damage, semantics, and fallback fields", () => {
    const commands = [
      { kind: "move-to" as const, point: { x: 0, y: 1 } },
      { kind: "line-to" as const, point: { x: 3, y: 1 } },
    ];
    const rich = node({
      clip: { x: 1, y: 0, width: 3, height: 2 },
      damage: { x: 0, y: 0, width: 4, height: 2 },
      payload: {
        kind: "path",
        commands,
        fill: color,
      },
      payloadKind: "path",
      semantics: { role: "graphic", label: "sparkline", value: "42", description: "trend" },
      fallback: {
        kind: "cell",
        cell: {
          kind: "text",
          text: "chart",
          foreground: color,
          background: { red: 4, green: 5, blue: 6 },
        },
      },
    });
    const result = new HostIdentityReconciler().reconcile(
      rootWith(jsx(CustomPaint, { node: rich }, "paint")),
    );
    const operation = requiredPaintOperation(result.batch.operations);
    expect(operation.value).toMatchObject({
      bounds: rich.bounds,
      clip: rich.clip,
      damage: rich.damage,
      fallback: rich.fallback,
      semantics: { description: "trend", label: "sparkline", value: "42" },
    });
    expect(operation.value.payload).toMatchObject({
      kind: "path",
      commands,
    });
  });

  it("removes retained paint without replacing the keyed host node", () => {
    const reconciler = new HostIdentityReconciler();
    const first = reconciler.reconcile(rootWith(jsx(CustomPaint, { node: node() }, "paint")));
    const handle = first.handles.get("root/key:paint");
    const removed = reconciler.reconcile(rootWith(jsx(CustomPaint, { node: null }, "paint")));

    expect(removed.handles.get("root/key:paint")).toEqual(handle);
    expect(removed.batch.operations).toEqual(
      expect.arrayContaining([{ kind: "set-custom-paint", handle, value: null }]),
    );
  });

  it("rejects malformed nodes before a native batch can be created", () => {
    expect(() => CustomPaint({ node: node({ id: "invalid id" }) })).toThrow(
      /custom paint node is invalid/u,
    );
    const malformed = node();
    Reflect.set(malformed, "fallback", null);
    expect(() => CustomPaint({ node: malformed })).toThrow(/custom paint node is invalid/u);
    expect(() => CustomPaint({ reference: { id: "charts.sparkline", revision: "0.1" } })).toThrow(
      /scene reference is not retained/u,
    );
  });

  it("uses the declared cell fallback when rich output is forced off", () => {
    const forced = jsx(CustomPaint, { node: node(), forceCell: true }, "paint");
    expect(forced.children).toMatchObject([{ kind: "text", props: { text: " " } }]);

    const reconciler = new HostIdentityReconciler();
    const result = reconciler.reconcile(rootWith(forced));
    expect(result.batch.operations.some((operation) => operation.kind === "set-custom-paint")).toBe(
      false,
    );
    expect(result.batch.operations).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: "create-text", text: " " })]),
    );
  });

  it("retains paint metadata across native tree projection", () => {
    const source = rootWith(jsx(CustomPaint, { node: node() }, "paint"));
    const projected = projectNativeTree(source);
    const result = new HostIdentityReconciler().reconcile(projected);

    expect(result.batch.operations.some((operation) => operation.kind === "set-custom-paint")).toBe(
      true,
    );
  });

  it("retains references passed through the intrinsic factory", () => {
    const reference = createCustomPaintReference(node());
    const element = createElement("custom-paint", { reference });
    const result = new HostIdentityReconciler().reconcile(rootWith(element));

    expect(result.batch.operations.some((operation) => operation.kind === "set-custom-paint")).toBe(
      true,
    );
  });

  it("keeps the scene contract on existing View nodes", () => {
    const reference = createCustomPaintReference(node());
    const element = CustomPaint({ reference });
    const paint = requiredProjection(rootWith(element)).scene.nodes[1];
    expect(paint?.kind).toBe("View");
    expect(paint?.props).toEqual({ kind: "view", label: null });
    expect(paint?.semantics).toMatchObject({
      description: null,
      name: "sparkline",
      role: "chart",
      value: null,
    });
  });
});
