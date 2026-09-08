import { SelectionController } from "@sytui/controllers";
import { createCellSurface, type CellSurface } from "@sytui/core";
import { contractErrorContext, contractFailure } from "@sytui/spec";
import {
  createElement,
  HostIdentityReconciler,
  jsx,
  lowerSemanticTree,
  projectNativeTree,
  resolveViewportElement,
  type UIElement,
} from "@sytui/jsx";
import { describe, expect, it } from "vitest";

import {
  MAX_TERMINAL_SURFACE_POINTER_CAPTURES,
  TERMINAL_SURFACE_DISCLOSURE,
  TerminalSurface,
  TerminalSurfaceController,
  type TerminalSurfaceFrame,
} from "../src/terminal-surface.ts";

const DIGEST = "0".repeat(64);

function frame(): TerminalSurfaceFrame {
  return {
    cells: [
      { kind: "head", spanId: "10" },
      { kind: "head", spanId: "11" },
      { kind: "empty", linkId: null, styleId: "1" },
      { kind: "empty", linkId: null, styleId: "1" },
      { kind: "head", spanId: "12" },
      { kind: "head", spanId: "13" },
      { kind: "empty", linkId: null, styleId: "1" },
      { kind: "empty", linkId: null, styleId: "1" },
    ],
    columns: 4,
    cursor: { column: 1, row: 1, shape: "bar", visible: true },
    frameHash: DIGEST,
    frameId: "1",
    links: [],
    rows: 2,
    sceneRevision: "1",
    spans: [
      {
        id: "10",
        linkId: null,
        row: 0,
        semanticOwner: "2",
        sourceEnd: null,
        sourceStart: null,
        startColumn: 0,
        styleId: "1",
        text: "A",
        width: 1,
        hitOwner: "9",
      },
      {
        id: "11",
        linkId: null,
        row: 0,
        semanticOwner: "2",
        sourceEnd: null,
        sourceStart: null,
        startColumn: 1,
        styleId: "1",
        text: "B",
        width: 1,
        hitOwner: null,
      },
      {
        id: "12",
        linkId: null,
        row: 1,
        semanticOwner: "3",
        sourceEnd: null,
        sourceStart: null,
        startColumn: 0,
        styleId: "1",
        text: "C",
        width: 1,
        hitOwner: null,
      },
      {
        id: "13",
        linkId: null,
        row: 1,
        semanticOwner: "3",
        sourceEnd: null,
        sourceStart: null,
        startColumn: 1,
        styleId: "1",
        text: "D",
        width: 1,
        hitOwner: null,
      },
    ],
    spec: { contractId: "CellFrame", revision: "0.2" },
    styles: [{ attributes: ["bold"], background: "default", foreground: "cyan", id: "1" }],
    themeProfileHash: DIGEST,
    unicodeProfileHash: DIGEST,
  };
}

function unicodeFrame(): TerminalSurfaceFrame {
  return {
    ...frame(),
    cells: [
      { kind: "head", spanId: "20" },
      { kind: "continuation", spanId: "20", headOffset: 1 },
      { kind: "head", spanId: "21" },
      { kind: "head", spanId: "22" },
      { kind: "continuation", spanId: "22", headOffset: 1 },
      { kind: "head", spanId: "23" },
      { kind: "continuation", spanId: "23", headOffset: 1 },
    ],
    columns: 7,
    cursor: null,
    rows: 1,
    spans: [
      {
        id: "20",
        linkId: null,
        row: 0,
        semanticOwner: "2",
        sourceEnd: null,
        sourceStart: null,
        startColumn: 0,
        styleId: "1",
        text: "😀",
        width: 2,
        hitOwner: null,
      },
      {
        id: "21",
        linkId: null,
        row: 0,
        semanticOwner: "2",
        sourceEnd: null,
        sourceStart: null,
        startColumn: 2,
        styleId: "1",
        text: "e\u0301",
        width: 1,
        hitOwner: null,
      },
      {
        id: "22",
        linkId: null,
        row: 0,
        semanticOwner: "2",
        sourceEnd: null,
        sourceStart: null,
        startColumn: 3,
        styleId: "1",
        text: "界",
        width: 2,
        hitOwner: null,
      },
      {
        id: "23",
        linkId: null,
        row: 0,
        semanticOwner: "2",
        sourceEnd: null,
        sourceStart: null,
        startColumn: 5,
        styleId: "1",
        text: "·",
        width: 2,
        hitOwner: null,
      },
    ],
  };
}

function admittedFrame(): TerminalSurfaceFrame {
  return { ...frame(), cursor: null };
}

function requiredSurface(value: TerminalSurfaceFrame, onDispose?: () => void): CellSurface {
  const result = createCellSurface({
    alt: "child",
    frame: value,
    onDispose,
    protocol: "sytui.child-vt/0.1",
  });
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function failFirstCleanup(attempts: { value: number }): void {
  attempts.value += 1;
  if (attempts.value === 1) throw new Error("cleanup failed");
}

function requireError(value: unknown): Error {
  if (!(value instanceof Error)) throw new Error("expected an Error");
  return value;
}

function textOf(element: UIElement): string {
  const own = typeof element.props.text === "string" ? element.props.text : "";
  return own + element.children.map(textOf).join("");
}

function requireRoot(element: UIElement) {
  if (element.kind !== "scroll-area") throw new Error("expected a scroll surface");
  return element;
}

function requireChild(element: UIElement, index: number): UIElement {
  const child = element.children[index];
  if (child === undefined) throw new Error(`missing child ${String(index)}`);
  return child;
}

function requireScene(result: ReturnType<typeof lowerSemanticTree>) {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function stringProperty(value: unknown, key: string): string {
  if (value !== null && typeof value === "object" && key in value) {
    for (const [propertyKey, property] of Object.entries(value)) {
      if (propertyKey === key && typeof property === "string") return property;
    }
  }
  throw new Error(`missing string property: ${key}`);
}

function readProperty(value: unknown, key: string): unknown {
  if (value !== null && typeof value === "object" && key in value) {
    for (const [propertyKey, property] of Object.entries(value)) {
      if (propertyKey === key) return property;
    }
  }
  throw new Error(`missing property: ${key}`);
}

function firstInput(inputs: readonly Uint8Array[]): Uint8Array {
  const input = inputs.at(0);
  if (input === undefined) throw new Error("missing child input");
  return input;
}

function firstStyle(value: TerminalSurfaceFrame): TerminalSurfaceFrame["styles"][number] {
  const style = value.styles.at(0);
  if (style === undefined) throw new Error("missing child style");
  return style;
}

describe("TerminalSurfaceController", () => {
  it.each([
    [1, "😀"],
    [2, "e\u0301"],
    [4, "界"],
  ] as const)(
    "copies the complete grapheme intersecting scrollback cell %i",
    (column, expected) => {
      const controller = new TerminalSurfaceController({
        scrollback: ["😀e\u0301界x"],
        selection: { anchor: { column, row: 0 }, extent: { column, row: 0 } },
      });

      expect(controller.copy()).toBe(expected);
    },
  );

  it("keeps reversed selections whole across scrollback and CellFrame rows", () => {
    const controller = new TerminalSurfaceController({
      frame: unicodeFrame(),
      scrollback: ["😀e\u0301界x"],
      selection: { anchor: { column: 4, row: 1 }, extent: { column: 1, row: 0 } },
    });

    expect(controller.copy()).toBe("😀e\u0301界x\n😀e\u0301界");
  });

  it("uses CellFrame span width for an ambiguous wide grapheme continuation cell", () => {
    const controller = new TerminalSurfaceController({
      frame: unicodeFrame(),
      selection: { anchor: { column: 6, row: 0 }, extent: { column: 6, row: 0 } },
    });

    expect(controller.copy()).toBe("·");
    controller.setSelection({ anchor: { column: 6, row: 0 }, extent: { column: 5, row: 0 } });
    expect(controller.copy()).toBe("·");
  });

  it("keeps viewport, scrollback, selection, copy, focus, input, resize, and cursor isolated", () => {
    const inputs: Uint8Array[] = [];
    const sizes: { readonly columns: number; readonly rows: number }[] = [];
    let cleanups = 0;
    const sourceFrame = frame();
    const controller = new TerminalSurfaceController({
      frame: sourceFrame,
      scrollback: ["old"],
      columns: 2,
      rows: 2,
      focused: true,
      selection: { anchor: { column: 0, row: 1 }, extent: { column: 1, row: 2 } },
      onInput: (bytes) => inputs.push(bytes),
      onResize: (size) => sizes.push(size),
      onCleanup: () => {
        cleanups += 1;
      },
    });

    expect(controller.snapshot.cursor).toMatchObject({ column: 1, row: 1, visible: true });
    expect(Object.isFrozen(controller.snapshot.frame)).toBe(true);
    expect(Object.isFrozen(controller.snapshot.frame?.styles)).toBe(true);
    Reflect.set(firstStyle(sourceFrame), "foreground", "red");
    expect(controller.snapshot.frame?.styles[0]?.foreground).toBe("cyan");
    expect(controller.scrollTo(99, 99).viewport).toMatchObject({
      offsetColumn: 2,
      offsetRow: 1,
    });
    expect(controller.copy()).toBe("AB\nCD");
    expect(controller.input("x")).toBe(1);
    expect(Array.from(firstInput(inputs))).toEqual([120]);

    expect(controller.resize(3, 1).viewport).toMatchObject({
      columns: 3,
      rows: 1,
      offsetColumn: 1,
      offsetRow: 1,
    });
    expect(sizes).toEqual([{ columns: 3, rows: 1 }]);

    controller.capture(7);
    expect(controller.snapshot.capturedPointerIds).toEqual([7]);
    controller.focus(false);
    expect(controller.snapshot.capturedPointerIds).toEqual([]);
    expect(() => controller.input("late")).toThrow(/focus/u);
    expect(controller.focus(true).focused).toBe(true);
    expect(controller.unmount().state).toBe("closed");
    expect(controller.snapshot).toMatchObject({
      frame: null,
      surface: undefined,
      scrollback: [],
      focused: false,
      capturedPointerIds: [],
    });
    expect(cleanups).toBe(1);
    expect(() => controller.input("late")).toThrow(/closed/u);
  });

  it("fails closed for input and resize without authoritative child callbacks", () => {
    const controller = new TerminalSurfaceController({ frame: frame(), focused: true });
    expect(controller.snapshot).toMatchObject({ inputSupported: false, resizeSupported: false });
    expect(() => controller.input("x")).toThrow(/unsupported/u);
    expect(() => controller.resize(4, 2)).toThrow(/unsupported/u);
  });

  it("releases every pointer capture on route changes and enforces the capture bound", () => {
    const controller = new TerminalSurfaceController({ frame: frame(), focused: true });
    for (let pointer = 1; pointer <= MAX_TERMINAL_SURFACE_POINTER_CAPTURES; pointer += 1) {
      controller.capture(pointer);
    }
    expect(() => controller.capture(MAX_TERMINAL_SURFACE_POINTER_CAPTURES + 1)).toThrow(/limit/u);
    controller.cancelCapture(1);
    controller.capture(MAX_TERMINAL_SURFACE_POINTER_CAPTURES + 1);
    controller.focus(false);
    expect(controller.snapshot.capturedPointerIds).toEqual([]);
  });
});

describe("TerminalSurface", () => {
  it("keeps child frame styles/semantics while composing viewport, selection, focus, and copy routes", () => {
    const selection = new SelectionController({
      items: [
        { id: "row-0", label: "row 0" },
        { id: "row-1", label: "row 1" },
        { id: "row-2", label: "row 2" },
      ],
      selectedIds: ["row-1"],
    });
    const descriptors: unknown[] = [];
    const surface = requireRoot(
      TerminalSurface({
        frame: admittedFrame(),
        scrollback: ["old"],
        columns: 2,
        rows: 2,
        focused: true,
        selection,
        profile: "sytui-unicode-17-cjk-wide-v1",
        nativeAdmission: (descriptor) => {
          descriptors.push(descriptor);
          return contractFailure({
            class: "invalid-input",
            code: "SYTUI_BOUNDARY_MALFORMED_VALUE",
            context: contractErrorContext(),
            expected: ["a test native snapshot"],
            operation: "boundary.parse",
            received: ["test"],
            remedy: "use the test fallback",
          });
        },
      }),
    );
    expect(surface.children).toHaveLength(2);
    expect(textOf(surface)).toContain("old");
    const mounted = resolveViewportElement(requireChild(surface, 1), {
      viewport: { columns: 2, rows: 2 },
    });
    expect(mounted.kind).toBe("custom-surface");
    expect(descriptors).toHaveLength(1);
    expect(descriptors[0]).toMatchObject({
      context: {
        profile: "sytui-unicode-17-cjk-wide-v1",
        viewport: { columns: 4, rows: 2 },
      },
    });
    const content = readProperty(descriptors[0], "content");
    expect(readProperty(content, "cells")).toEqual(
      expect.arrayContaining([expect.objectContaining({ hitOwner: "9", text: "A" })]),
    );
    expect(stringProperty(surface.props.semantics, "role")).toBe("region");
    expect(stringProperty(surface.props.semantics, "description")).toContain(
      TERMINAL_SURFACE_DISCLOSURE,
    );
    expect(surface.props.style).toMatchObject({
      layout: { height: { kind: "cells", value: 2 } },
      interaction: { focusable: true, disabled: false },
    });
    const scene = requireScene(
      lowerSemanticTree(surface, {
        baseRevision: null,
        revision: 1n,
        sessionGeneration: 1n,
        viewport: { columns: 2, rows: 2 },
      }),
    );
    expect(scene.nodes.some((node) => node.semantics?.state.selected === true)).toBe(true);
    const commands = scene.nodes.flatMap((node) =>
      node.bindings.map((binding) => binding.commandId),
    );
    expect(commands).toEqual(
      expect.arrayContaining([
        "terminal-surface.scroll",
        "terminal-surface.focus",
        "terminal-surface.copy",
        "terminal-surface.capture",
      ]),
    );
  });

  it.each([
    ["loading", "loading terminal..."],
    ["failed", "terminal unavailable"],
    ["unsupported", "terminal unsupported"],
    ["closed", "terminal closed"],
  ] as const)("renders the %s state without child placement", (state, message) => {
    const surface = requireRoot(TerminalSurface({ state, columns: 1, rows: 1 }));
    expect(textOf(surface)).toContain(message);
    expect(surface.props.style).toMatchObject({
      interaction: { disabled: true, focusable: false },
    });
    expect(stringProperty(surface.props.semantics, "description")).toContain(
      TERMINAL_SURFACE_DISCLOSURE,
    );
  });

  it("keeps an exited frame readable and remains useful in a forced one-cell viewport", () => {
    const exited = requireRoot(
      TerminalSurface({
        state: "exited",
        surface: requiredSurface(admittedFrame()),
        columns: 1,
        rows: 1,
      }),
    );
    expect(exited.children).toHaveLength(1);
    expect(exited.props.style).toMatchObject({ interaction: { disabled: false, focusable: true } });
    const forced = requireRoot(
      TerminalSurface({
        surface: requiredSurface(admittedFrame()),
        columns: 1,
        rows: 1,
        forceCell: true,
      }),
    );
    expect(forced.children.length).toBeGreaterThan(0);
    expect(forced.props.style).toMatchObject({ layout: { height: { kind: "cells", value: 1 } } });
  });

  it("lets the host reconciler clean a rendered removal exactly once", () => {
    let cleanups = 0;
    const childSurface = requiredSurface(admittedFrame());
    const controller = new TerminalSurfaceController({
      surface: childSurface,
      onCleanup: () => {
        cleanups += 1;
      },
    });
    const authored = jsx(TerminalSurface, { controller, columns: 2, rows: 2 }, "terminal");
    const native = projectNativeTree(authored);
    const reconciler = new HostIdentityReconciler();
    reconciler.reconcile(native);
    reconciler.reconcile(createElement("view", {}));
    expect(cleanups).toBe(1);
    expect(controller.snapshot).toMatchObject({ state: "closed", frame: null, surface: undefined });
    expect(childSurface.disposed).toBe(true);
    reconciler.dispose();
    expect(cleanups).toBe(1);
  });

  it("retains a failed controller cleanup for an explicit retry", () => {
    const cleanups = { value: 0 };
    const controller = new TerminalSurfaceController({
      frame: admittedFrame(),
      onCleanup: () => failFirstCleanup(cleanups),
    });

    expect(() => controller.dispose()).toThrow("cleanup failed");
    expect(controller.snapshot.state).toBe("closed");
    expect(() => controller.close()).not.toThrow();
    expect(cleanups.value).toBe(2);
  });

  it("reports a failed child surface disposal and retries its stable error", () => {
    const surface = requiredSurface(admittedFrame(), () => {
      throw new Error("child surface cleanup failed");
    });
    const native = projectNativeTree(TerminalSurface({ surface, columns: 2, rows: 2 }));
    const failures: unknown[] = [];
    const reconciler = new HostIdentityReconciler({
      lifecycle: { onError: (event) => failures.push(event.error) },
    });

    reconciler.reconcile(native);
    reconciler.reconcile(createElement("view", {}));
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatchObject({
      message: "terminal surface child cleanup failed: SYTUI_BOUNDARY_MALFORMED_VALUE",
      cause: { code: "SYTUI_BOUNDARY_MALFORMED_VALUE" },
    });

    reconciler.reconcile(createElement("view", {}));
    expect(failures).toHaveLength(2);
    expect(failures[1]).toMatchObject({
      message: "terminal surface child cleanup failed: SYTUI_BOUNDARY_MALFORMED_VALUE",
    });
    expect(requireError(failures[1]).cause).toBe(requireError(failures[0]).cause);
  });

  it("fails closed instead of reconstructing a cursor-bearing frame in TypeScript", () => {
    const unsupported = requireRoot(TerminalSurface({ frame: frame(), columns: 1, rows: 1 }));
    expect(textOf(unsupported)).toContain("unsupported by the canonical cell-surface boundary");
    expect(unsupported.props.style).toMatchObject({
      interaction: { disabled: true, focusable: false },
    });
  });
});
