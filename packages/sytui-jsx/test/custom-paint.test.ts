import { afterEach, describe, expect, it } from "vitest";

import {
  CustomPaint,
  HostIdentityReconciler,
  View,
  createCustomPaintReference,
  createElement,
  clearCustomPaintReferences,
  customPaintReferenceFor,
  customPaintValueForReference,
  hideNativeOverlayRoots,
  MAX_CUSTOM_PAINT_REFERENCES,
  releaseCustomPaintReference,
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

function requiredCustomPaintReference(element: UIElement) {
  const reference = customPaintReferenceFor(element);
  if (reference === null) throw new Error("custom paint reference missing");
  return reference;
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

function jsonReference(value: string): { readonly id: string; readonly revision: string } {
  const match = /\{"id":"([A-Za-z0-9._:/-]+)","revision":"(0|[1-9]\d*)\.(0|[1-9]\d*)"\}/u.exec(
    value,
  );
  if (
    match === null ||
    match[1] === undefined ||
    match[2] === undefined ||
    match[3] === undefined
  ) {
    throw new Error("invalid custom paint reference JSON");
  }
  return { id: match[1], revision: `${match[2]}.${match[3]}` };
}

describe("JSX CustomPaint projection", () => {
  afterEach(() => clearCustomPaintReferences());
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
      id: "charts.sparkline.updated",
      clip: { x: 0, y: 0, width: 3, height: 2 },
      damage: { x: 0, y: 0, width: 3, height: 2 },
    });
    const second = reconciler.reconcile(rootWith(jsx(CustomPaint, { node: secondNode }, "paint")));
    expect(second.handles.get("root/key:paint")).toEqual(first.handles.get("root/key:paint"));
    expect(hasPaintDamage(second.batch.operations, secondNode.damage.width)).toBe(true);
  });

  it("updates a stable reference with the next immutable snapshot", () => {
    const reconciler = new HostIdentityReconciler();
    const first = reconciler.reconcile(
      rootWith(jsx(CustomPaint, { node: node({ id: "charts.dynamic" }) }, "paint")),
    );
    const secondNode = node({
      id: "charts.dynamic",
      clip: { x: 0, y: 0, width: 2, height: 2 },
      damage: { x: 0, y: 0, width: 2, height: 2 },
    });

    const second = reconciler.reconcile(rootWith(jsx(CustomPaint, { node: secondNode }, "paint")));

    expect(second.handles.get("root/key:paint")).toEqual(first.handles.get("root/key:paint"));
    expect(requiredPaintOperation(second.batch.operations).value?.damage).toEqual(
      secondNode.damage,
    );
  });

  it("keeps structural clones current while retaining prior rendered snapshots", () => {
    const firstNode = node({ id: "charts.clone" });
    const firstReference = createCustomPaintReference(firstNode);
    const reconciler = new HostIdentityReconciler();
    reconciler.reconcile(rootWith(CustomPaint({ reference: firstReference }, "paint")));

    const secondNode = node({
      id: "charts.clone",
      clip: { x: 0, y: 0, width: 2, height: 2 },
      damage: { x: 0, y: 0, width: 2, height: 2 },
    });
    const secondElement = jsx(CustomPaint, { node: secondNode }, "paint");
    const structuralClone = structuredClone(firstReference);

    expect(customPaintValueForReference(structuralClone)?.damage).toEqual(secondNode.damage);
    const second = reconciler.reconcile(rootWith(secondElement));

    expect(requiredPaintOperation(second.batch.operations).value?.damage).toEqual(
      secondNode.damage,
    );
  });

  it("does not let a cloned stale release remove a replacement", () => {
    const firstReference = createCustomPaintReference(node({ id: "charts.release" }));
    const staleClone = structuredClone(firstReference);
    const reconciler = new HostIdentityReconciler();
    reconciler.reconcile(rootWith(CustomPaint({ reference: firstReference }, "paint")));

    const secondNode = node({
      id: "charts.release",
      clip: { x: 0, y: 0, width: 2, height: 2 },
      damage: { x: 0, y: 0, width: 2, height: 2 },
    });
    const secondElement = jsx(CustomPaint, { node: secondNode }, "paint");

    expect(releaseCustomPaintReference(staleClone)).toBe(false);
    expect(releaseCustomPaintReference(firstReference)).toBe(true);
    expect(customPaintValueForReference({ id: "charts.release", revision: "0.1" })).not.toBeNull();
    const second = reconciler.reconcile(rootWith(secondElement));

    expect(requiredPaintOperation(second.batch.operations).value?.damage).toEqual(
      secondNode.damage,
    );
  });

  it("pairs an element reference with its pinned generation for release", () => {
    const reconciler = new HostIdentityReconciler();
    const firstElement = jsx(CustomPaint, { node: node({ id: "charts.paired" }) }, "paint");
    reconciler.reconcile(rootWith(firstElement));
    const firstReference = requiredCustomPaintReference(firstElement);

    const secondNode = node({
      id: "charts.paired",
      clip: { x: 0, y: 0, width: 2, height: 2 },
      damage: { x: 0, y: 0, width: 2, height: 2 },
    });
    const second = reconciler.reconcile(rootWith(jsx(CustomPaint, { node: secondNode }, "paint")));

    expect(releaseCustomPaintReference(firstReference)).toBe(true);
    expect(customPaintValueForReference({ id: "charts.paired", revision: "0.1" })).not.toBeNull();
    expect(requiredPaintOperation(second.batch.operations).value?.damage).toEqual(
      secondNode.damage,
    );
  });

  it("does not let references from older generations retire the latest snapshot", () => {
    const reconciler = new HostIdentityReconciler();
    const firstElement = jsx(CustomPaint, { node: node({ id: "charts.generations" }) }, "paint");
    reconciler.reconcile(rootWith(firstElement));
    const firstReference = requiredCustomPaintReference(firstElement);

    const secondNode = node({
      id: "charts.generations",
      clip: { x: 0, y: 0, width: 2, height: 2 },
      damage: { x: 0, y: 0, width: 2, height: 2 },
    });
    const secondElement = jsx(CustomPaint, { node: secondNode }, "paint");
    reconciler.reconcile(rootWith(secondElement));
    const secondReference = requiredCustomPaintReference(secondElement);

    const thirdNode = node({
      id: "charts.generations",
      clip: { x: 0, y: 0, width: 3, height: 2 },
      damage: { x: 0, y: 0, width: 3, height: 2 },
    });
    reconciler.reconcile(rootWith(jsx(CustomPaint, { node: thirdNode }, "paint")));

    expect(releaseCustomPaintReference(firstReference)).toBe(true);
    expect(releaseCustomPaintReference(secondReference)).toBe(true);
    expect(
      customPaintValueForReference({ id: "charts.generations", revision: "0.1" }),
    ).toMatchObject({ damage: thirdNode.damage });
  });

  it("updates every owner from the same stable custom-paint identity", () => {
    const reconciler = new HostIdentityReconciler();
    const firstNode = node({ id: "charts.shared" });
    reconciler.reconcile(
      rootWith(
        View({
          children: [
            jsx(CustomPaint, { node: firstNode }, "first"),
            jsx(CustomPaint, { node: firstNode }, "second"),
          ],
        }),
      ),
    );

    const secondNode = node({
      id: "charts.shared",
      clip: { x: 0, y: 0, width: 2, height: 2 },
      damage: { x: 0, y: 0, width: 2, height: 2 },
    });
    const second = reconciler.reconcile(
      rootWith(
        View({
          children: [
            jsx(CustomPaint, { node: secondNode }, "first"),
            jsx(CustomPaint, { node: secondNode }, "second"),
          ],
        }),
      ),
    );

    expect(second.batch.operations.filter(({ kind }) => kind === "set-custom-paint")).toHaveLength(
      2,
    );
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
    expect(operation.value?.payload).toMatchObject({
      kind: "path",
      commands,
    });
  });

  it("resolves structurally cloned references and preserves exact value identity", () => {
    const reference = createCustomPaintReference(node());
    const jsonRoundTrip = jsonReference(JSON.stringify(reference));
    const cloned = structuredClone(reference);
    expect(customPaintValueForReference(jsonRoundTrip)).not.toBeNull();
    expect(customPaintValueForReference(cloned)).not.toBeNull();
    const element = CustomPaint({ reference: cloned });
    expect(customPaintReferenceFor(element)).toEqual(reference);
    const clonedElement = structuredClone(CustomPaint({ reference: cloned }));
    const result = new HostIdentityReconciler().reconcile(rootWith(clonedElement));
    expect(result.batch.operations.some((operation) => operation.kind === "set-custom-paint")).toBe(
      true,
    );
  });

  it("rejects structural collisions and stale lifecycle references", () => {
    createCustomPaintReference(node());
    expect(() =>
      createCustomPaintReference(
        node({ payload: { kind: "solid", color: { red: 4, green: 5, blue: 6 } } }),
      ),
    ).toThrow(/collides/u);
    const stale = createCustomPaintReference(node({ id: "charts.stale" }));
    expect(releaseCustomPaintReference(structuredClone(stale))).toBe(false);
    expect(releaseCustomPaintReference(stale)).toBe(true);
    expect(customPaintValueForReference(stale)).toBeNull();
    expect(() => CustomPaint({ reference: structuredClone(stale) })).toThrow(/stale|retained/u);
  });

  it("bounds retained references and permits lifecycle cleanup", () => {
    for (let index = 0; index < MAX_CUSTOM_PAINT_REFERENCES; index += 1) {
      createCustomPaintReference(node({ id: `charts.paint-${String(index)}` }));
    }
    expect(() => createCustomPaintReference(node({ id: "charts.overflow" }))).toThrow(/full/u);
    clearCustomPaintReferences();
    expect(customPaintValueForReference(createCustomPaintReference(node()))).not.toBeNull();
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

  it("resolves paint after renderer-owned overlay hiding clones the tree", () => {
    const source = View({
      children: jsx(
        "overlay",
        { children: jsx(CustomPaint, { node: node() }, "paint") },
        "overlay",
      ),
    });
    const hidden = hideNativeOverlayRoots(source);
    const result = new HostIdentityReconciler().reconcile(hidden);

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
