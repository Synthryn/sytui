import { SelectionController } from "@sytui/controllers";
import { lowerSemanticTree, type UIElement } from "@sytui/jsx";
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
        hitOwner: null,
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

function textOf(element: UIElement): string {
  const own = typeof element.props.text === "string" ? element.props.text : "";
  return own + element.children.map(textOf).join("");
}

function requireRoot(element: UIElement) {
  if (element.kind !== "scroll-area") throw new Error("expected a scroll surface");
  return element;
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

function firstInput(inputs: readonly Uint8Array[]): Uint8Array {
  const input = inputs.at(0);
  if (input === undefined) throw new Error("missing child input");
  return input;
}

describe("TerminalSurfaceController", () => {
  it("keeps viewport, scrollback, selection, copy, focus, input, resize, and cursor isolated", () => {
    const inputs: Uint8Array[] = [];
    const sizes: { readonly columns: number; readonly rows: number }[] = [];
    let cleanups = 0;
    const controller = new TerminalSurfaceController({
      frame: frame(),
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
      scrollback: [],
      focused: false,
      capturedPointerIds: [],
    });
    expect(cleanups).toBe(1);
    expect(() => controller.input("late")).toThrow(/closed/u);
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
    const surface = requireRoot(
      TerminalSurface({
        frame: frame(),
        scrollback: ["old"],
        columns: 2,
        rows: 2,
        focused: true,
        selection,
      }),
    );
    expect(surface.children).toHaveLength(3);
    expect(textOf(surface)).toContain("oldAB  CD");
    expect(surface.children[1]?.children[0]?.props.style).toMatchObject({
      paint: { foreground: "cyan", background: "default", emphasis: ["bold"] },
    });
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
      TerminalSurface({ state: "exited", frame: frame(), columns: 1, rows: 1 }),
    );
    expect(textOf(exited)).toContain("AB  CD");
    expect(exited.props.style).toMatchObject({ interaction: { disabled: false, focusable: true } });
    const forced = requireRoot(
      TerminalSurface({ frame: frame(), columns: 1, rows: 1, forceCell: true }),
    );
    expect(forced.children.length).toBeGreaterThan(0);
    expect(forced.props.style).toMatchObject({ layout: { height: { kind: "cells", value: 1 } } });
  });
});
