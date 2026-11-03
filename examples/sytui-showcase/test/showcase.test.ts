import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { captureFrameText, testRender } from "@sytui/testing";
import {
  countScreenErases,
  createTerminalModel,
  frameRows,
  frameText,
  type TerminalModelCellObservation,
} from "./terminal-model.mjs";
import {
  createShowcaseApp,
  createShowcaseModel,
  SHOWCASE_LIGHT_THEME,
  SHOWCASE_NO_COLOR_THEME,
  SHOWCASE_THEME,
} from "../src/index.ts";
import type {
  SytuiHitRegion,
  SytuiAccessibilityNode,
  SytuiInputStream,
  SytuiInteractionArtifacts,
  SytuiOutputStream,
  UIActionContext,
} from "sytui";
import manifestFile from "../sytui.manifest.json" with { type: "json" };

const VIEWPORTS = Object.freeze([
  Object.freeze({ columns: 20, rows: 16 }),
  Object.freeze({ columns: 40, rows: 16 }),
  Object.freeze({ columns: 80, rows: 24 }),
  Object.freeze({ columns: 103, rows: 24 }),
  Object.freeze({ columns: 120, rows: 32 }),
]);
const VISUAL_VIEWPORTS = Object.freeze([
  Object.freeze({ columns: 120, rows: 32 }),
  Object.freeze({ columns: 103, rows: 32 }),
  Object.freeze({ columns: 80, rows: 24 }),
  Object.freeze({ columns: 40, rows: 16 }),
  Object.freeze({ columns: 20, rows: 16 }),
]);

function effectiveStyleForText(frame: Parameters<typeof captureFrameText>[0], text: string) {
  const lines = captureFrameText(frame).split("\n");
  const row = lines.findIndex((line) => line.includes(text));
  if (row < 0) throw new Error(`showcase frame is missing ${text}`);
  const line = lines[row];
  if (line === undefined) throw new Error(`showcase frame row ${row} is missing`);
  const startColumn = line.indexOf(text);
  const span = frame.spans.find((entry) => entry.row === row && entry.startColumn === startColumn);
  if (span === undefined) throw new Error(`showcase frame has no cell for ${text}`);
  const style = frame.styles.find((entry) => entry.id === span.styleId);
  if (style === undefined) throw new Error(`showcase frame has no style for ${text}`);
  return style;
}

describe("SyTUI showcase consumer", () => {
  it("uses only the public runtime roots", () => {
    expect(manifestFile.publicImports).toEqual(["@sytui/testing", "sytui", "sytui/ui"]);
  });

  it("renders the catalogue at every supported showcase width", async () => {
    const model = createShowcaseModel();
    const renderer = testRender(model.source, {
      viewport: VIEWPORTS[0],
      actions: model.actions,
      theme: SHOWCASE_THEME,
    });
    try {
      for (const viewport of VIEWPORTS) {
        const resized = await renderer.user.resize(viewport);
        expect(resized.ok).toBe(true);
        expect(renderer.frame.columns).toBe(viewport.columns);
        expect(renderer.frame.rows).toBe(viewport.rows);
        expect(renderer.native.applied.nativeFrame).toMatchObject(viewport);
      }
      expect(renderer.screen.getByRole("chart", { name: "runtime chart" })).toBeDefined();
      expect(renderer.screen.getByRole("grid", { name: "job table" })).toBeDefined();
      expect(renderer.screen.getByRole("log", { name: "runtime log" })).toBeDefined();
      expect(renderer.screen.getByRole("progressbar", { name: "release progress" })).toBeDefined();
      expect(renderer.screen.getByRole("document", { name: "styled status line" })).toBeDefined();
      expect(renderer.screen.getByRole("status", { name: "generic status preview" })).toBeDefined();
      expect(captureFrameText(renderer.frame)).toContain("surfaces");
      expect(
        renderer.native.applied.nativeFrame?.spans.map((span) => span.text).join(""),
      ).toContain("surfaces");
    } finally {
      expect(renderer.dispose().ok).toBe(true);
      model.dispose();
    }
  });

  it("keeps rich style intent and cell lowering observable", async () => {
    for (const styleEnvironment of [
      undefined,
      { colorDepth: "monochrome" as const, noColor: true, ascii: true },
    ]) {
      const model = createShowcaseModel();
      const renderer = testRender(model.source, {
        viewport: { columns: 20, rows: 100 },
        actions: model.actions,
        styleEnvironment,
        theme: SHOWCASE_THEME,
      });
      try {
        expect(
          renderer.screen.getByRole("region", { name: "rich style composition" }),
        ).toBeDefined();
        const routeStatus = renderer.screen.getByRole("status", { name: "style route status" });
        const routeStatusNode = renderer.output.accessibility.nodes.find(
          (node) => node.id === routeStatus.nodeId,
        );
        expect(routeStatusNode).toMatchObject({
          role: "status",
          value: "rich intent",
          description: "lowered to cells when required",
        });
        expect(renderer.screen.getByRole("button", { name: "toggle style intent" })).toBeDefined();
        expect(renderer.screen.text).toContain("rich intent");

        const toggle = renderer.screen.getByRole("button", { name: "toggle style intent" });
        expect((await renderer.user.clickTarget(toggle)).ok).toBe(true);
        await renderer.user.idle();
        expect(model.source.getSnapshot().styleIntent).toBe("cell-safe");
        const cellStatus = renderer.screen.getByRole("status", { name: "style route status" });
        const cellStatusNode = renderer.output.accessibility.nodes.find(
          (node) => node.id === cellStatus.nodeId,
        );
        expect(cellStatusNode).toMatchObject({
          role: "status",
          value: "cell-safe intent",
          description: "explicit terminal-safe paint",
        });

        expect((await renderer.user.keyboard("Enter")).ok).toBe(true);
        await renderer.user.idle();
        expect(model.source.getSnapshot().styleIntent).toBe("rich");
        expect(renderer.frame.columns).toBe(20);
      } finally {
        expect(renderer.dispose().ok).toBe(true);
        model.dispose();
      }
    }
  });

  it("matches the final visible native frame at every responsive width", () => {
    for (const viewport of VISUAL_VIEWPORTS) {
      const model = createShowcaseModel();
      const renderer = testRender(model.source, {
        viewport,
        actions: model.actions,
        theme: SHOWCASE_THEME,
      });
      try {
        const frame = requireNativeFrame(renderer);
        const terminal = createTerminalModel(viewport.columns, viewport.rows);
        terminal.replay(renderer.native.output);

        expect(frame.columns).toBe(viewport.columns);
        expect(frame.rows).toBe(viewport.rows);
        expect(terminal.snapshot()).toEqual(frameRows(frame));
        expect(frameText(frame)).toContain("SyTUI showcase");
        expect(anchor(frame, "SyTUI showcase")).toMatchObject({ row: 0, column: 0 });
        for (const span of frame.spans) {
          expect(span.row).toBeGreaterThanOrEqual(0);
          expect(span.column + span.width).toBeLessThanOrEqual(viewport.columns);
          expect(span.row).toBeLessThan(viewport.rows);
        }
        // From 56 content columns (80 columns and wider) the release dashboard
        // heads the overview and pushes the theme panel below the fold; narrower
        // viewports keep the theme panel as the first content anchor.
        const dashboardVisible = viewport.columns >= 80;
        const responsiveAnchors =
          viewport.columns >= 40
            ? [
                "surfaces",
                dashboardVisible ? "Release 2.4" : "themes",
                `${String(viewport.columns)} columns`,
              ]
            : ["palette"];
        for (const responsiveAnchor of responsiveAnchors) {
          expect(frameText(frame)).toContain(responsiveAnchor);
        }
        const titleStyle = ansiStyleForText(
          frame,
          renderer.native.applied.ansiSpans,
          renderer.native.output,
          "SyTUI showcase",
        );
        expect(titleStyle).toContain("38;5;6");
        expect(titleStyle).toContain("48;5;8");
      } finally {
        expect(renderer.dispose().ok).toBe(true);
        model.dispose();
      }
    }
  });

  it("keeps responsive example copy separated at supported widths", () => {
    for (const columns of [103, 80, 40, 20]) {
      const model = createShowcaseModel();
      const renderer = testRender(model.source, {
        viewport: { columns, rows: 16 },
        actions: model.actions,
        theme: SHOWCASE_THEME,
      });
      try {
        const text = captureFrameText(renderer.frame);
        expect(text).not.toContain("rairesponsive");
        expect(text).not.toContain("responsive content");
        const expectedAnchor = columns < 40 ? "open nav" : `${String(columns)} columns`;
        expect(text).toContain(expectedAnchor);
      } finally {
        expect(renderer.dispose().ok).toBe(true);
        model.dispose();
      }
    }
  });

  it("keeps the palette visible and hit-testable across wide viewports", () => {
    for (const columns of [40, 80, 103]) {
      const model = createShowcaseModel();
      const renderer = testRender(model.source, {
        viewport: { columns, rows: 16 },
        actions: model.actions,
        theme: SHOWCASE_THEME,
      });
      try {
        const palette = renderer.screen.getByRole("button", { name: "open command palette" });
        expect(palette).toBeDefined();
        const region = regionForRole(renderer, "button", "open command palette");
        expect(region.column + region.width).toBeLessThanOrEqual(columns);
        expect(captureFrameText(renderer.frame)).toContain("palette");
      } finally {
        expect(renderer.dispose().ok).toBe(true);
        model.dispose();
      }
    }
  });

  it("keeps the compact palette reachable from pointer and keyboard routes", async () => {
    const model = createShowcaseModel();
    const renderer = testRender(model.source, {
      viewport: { columns: 20, rows: 16 },
      actions: model.actions,
      theme: SHOWCASE_THEME,
    });
    try {
      const paletteButton = renderer.screen.getByRole("button", {
        name: "open command palette",
      });
      expect((await renderer.user.clickTarget(paletteButton)).ok).toBe(true);
      await renderer.user.idle();
      expect(model.source.getSnapshot().paletteOpen).toBe(true);
      expect(
        renderer.screen.getByRole("dialog", { name: "showcase command palette" }),
      ).toMatchObject({
        role: "dialog",
        name: "showcase command palette",
      });
      expect(captureFrameText(renderer.frame)).toContain("show toast");

      expect((await renderer.user.keyboard("Escape")).ok).toBe(true);
      await renderer.user.idle();
      expect(model.source.getSnapshot().paletteOpen).toBe(false);

      expect((await renderer.user.keyboard("Control+K")).ok).toBe(true);
      expect((await renderer.user.keyboard("P")).ok).toBe(true);
      await renderer.user.idle();
      expect(model.source.getSnapshot().paletteOpen).toBe(true);
      expect(
        renderer.screen.getByRole("dialog", { name: "showcase command palette" }),
      ).toBeDefined();
      expect(captureFrameText(renderer.frame)).toContain("show toast");

      expect((await renderer.user.keyboard("Escape")).ok).toBe(true);
      await renderer.user.idle();
      expect(model.source.getSnapshot().paletteOpen).toBe(false);
    } finally {
      expect(renderer.dispose().ok).toBe(true);
      model.dispose();
    }
  });

  it("shows compact shortcuts beside readable 20x24 primary actions", async () => {
    const model = createShowcaseModel();
    const renderer = testRender(model.source, {
      viewport: { columns: 20, rows: 24 },
      actions: model.actions,
      theme: SHOWCASE_THEME,
    });
    try {
      expect(renderer.screen.getByRole("list", { name: "showcase shortcuts" })).toBeDefined();
      expect(renderer.screen.getByRole("listitem", { name: "tabs" }).node).toMatchObject({
        value: "Left/Right",
      });
      expect(renderer.screen.getByRole("listitem", { name: "palette" }).node).toMatchObject({
        value: "Ctrl+K P",
      });
      expect(renderer.screen.getByRole("listitem", { name: "activate" }).node).toMatchObject({
        value: "Enter",
      });
      expect(renderer.screen.getByRole("listitem", { name: "close" }).node).toMatchObject({
        value: "Escape",
      });
      expect(renderer.screen.getByRole("tab", { name: "overview" })).toBeDefined();
      const progressButton = renderer.screen.getByRole("button", { name: "advance progress" });
      expect(progressButton).toBeDefined();

      const frame = requireNativeFrame(renderer);
      const text = frameText(frame);
      expect(text).toContain("Left/Right  tabs");
      expect(text).toContain("Ctrl+K P  palette");
      expect(text).toContain("Enter  activate");
      expect(text).toContain("Escape  close");
      expect(text).toContain("advance 68%");
      expect(frame.spans.map((span) => span.text).join("")).toContain("advance 68%");
      for (const span of frame.spans) {
        expect(span.column + span.width).toBeLessThanOrEqual(20);
        expect(span.row).toBeLessThan(24);
      }

      const initialProgress = model.source.getSnapshot().progress;
      expect((await renderer.user.clickTarget(progressButton)).ok).toBe(true);
      await renderer.user.idle();
      const progressAfterPointer = model.source.getSnapshot().progress;
      expect(progressAfterPointer).toBeGreaterThan(initialProgress);

      expect((await renderer.user.keyboard("Enter")).ok).toBe(true);
      await renderer.user.idle();
      expect(model.source.getSnapshot().progress).toBeGreaterThan(progressAfterPointer);
    } finally {
      expect(renderer.dispose().ok).toBe(true);
      model.dispose();
    }
  });

  it("keeps the compact composition at true 20-column heights", () => {
    for (const viewport of [
      { columns: 20, rows: 16 },
      { columns: 20, rows: 40 },
    ]) {
      const model = createShowcaseModel();
      const renderer = testRender(model.source, {
        viewport,
        actions: model.actions,
        theme: SHOWCASE_THEME,
      });
      try {
        const text = captureFrameText(renderer.frame);
        expect(text).toContain("theme dark");
        expect(text).toContain("content ready");
        expect(text).toContain("overview");
        expect(text).toContain("act");
        expect(text).toContain("tok");
        expect(text).toContain("ready | 68%");
        expect(renderer.frame.spans.map((span) => span.text).join("")).toContain("ready | 68%");
        for (const span of renderer.frame.spans) {
          expect(span.startColumn + span.width).toBeLessThanOrEqual(viewport.columns);
          expect(span.row).toBeLessThan(viewport.rows);
        }
      } finally {
        expect(renderer.dispose().ok).toBe(true);
        model.dispose();
      }
    }
  });

  it("keeps the narrow responsive recipe labels meaningful", () => {
    const model = createShowcaseModel();
    const renderer = testRender(model.source, {
      viewport: { columns: 20, rows: 100 },
      actions: model.actions,
      theme: SHOWCASE_THEME,
    });
    try {
      const text = captureFrameText(renderer.frame);
      expect(text).toContain("rail");
      expect(text).toContain("content");
    } finally {
      expect(renderer.dispose().ok).toBe(true);
      model.dispose();
    }
  });

  it("keeps same-size publications incremental and non-blank", async () => {
    const model = createShowcaseModel();
    const renderer = testRender(model.source, {
      viewport: { columns: 80, rows: 24 },
      actions: model.actions,
      theme: SHOWCASE_THEME,
    });
    try {
      const initialFrame = requireNativeFrame(renderer);
      const terminal = createTerminalModel(initialFrame.columns, initialFrame.rows);
      terminal.replay(renderer.native.output);
      expect(terminal.snapshot()).toEqual(frameRows(initialFrame));
      expect(terminal.snapshot().some((row) => row.trim().length > 0)).toBe(true);
      terminal.resetBlankScreenCount();

      for (const commandId of [
        "showcase.editor.ime.start",
        "showcase.editor.ime.update",
        "showcase.editor.ime.end",
      ]) {
        await invokeShowcaseAction(model, commandId);
        expect((await renderer.user.idle()).ok).toBe(true);
        const output = renderer.native.output;
        expect(countScreenErases(output)).toBe(0);
        const frame = requireNativeFrame(renderer);
        terminal.replayPublication(output);
        expect(terminal.snapshot()).toEqual(frameRows(frame));
        expect(terminal.snapshot().some((row) => row.trim().length > 0)).toBe(true);
        expect(terminal.blankScreenCount).toBe(0);
      }
    } finally {
      expect(renderer.dispose().ok).toBe(true);
      model.dispose();
    }
  });

  it("allows at most one screen clear while resizing", async () => {
    const model = createShowcaseModel();
    const renderer = testRender(model.source, {
      viewport: VISUAL_VIEWPORTS[0],
      actions: model.actions,
      theme: SHOWCASE_THEME,
    });
    try {
      for (const viewport of VISUAL_VIEWPORTS.slice(1)) {
        expect((await renderer.user.resize(viewport)).ok).toBe(true);
        const output = renderer.native.output;
        expect(countScreenErases(output)).toBeLessThanOrEqual(1);
        const frame = requireNativeFrame(renderer);
        const terminal = createTerminalModel(viewport.columns, viewport.rows);
        terminal.replay(output);
        expect(terminal.snapshot()).toEqual(frameRows(frame));
        expect(terminal.snapshot().some((row) => row.trim().length > 0)).toBe(true);
      }
    } finally {
      expect(renderer.dispose().ok).toBe(true);
      model.dispose();
    }
  });

  it("rejects a blank-then-redraw publication with the same final frame", () => {
    const terminal = createTerminalModel(4, 1);
    terminal.replay("text");
    terminal.resetBlankScreenCount();
    const lineErase = "\u001b[1;1H\u001b[2Ktext";

    expect(countScreenErases(lineErase)).toBe(0);
    terminal.replayPublication(lineErase);
    expect(terminal.blankScreenCount).toBe(1);
    expect(terminal.snapshot()).toEqual(["text"]);
  });

  it("observes per-cell SGR paint across writes and erases", () => {
    const cells: TerminalModelCellObservation[] = [];
    const sgr: (readonly number[])[] = [];
    const terminal = createTerminalModel(4, 1, {
      onCell: (cell) => cells.push(cell),
      onSgr: (parameters) => sgr.push(parameters),
    });

    terminal.replay(
      "\u001b[38;5;6;48;5;8;1mA\u001b[22mB\u001b[49mC\u001b[48;5;4m\u001b[1;1H\u001b[2K",
    );

    expect(sgr).toEqual([[38, 5, 6, 48, 5, 8, 1], [22], [49], [48, 5, 4]]);
    expect(cells.slice(0, 3)).toMatchObject([
      {
        kind: "write",
        column: 0,
        character: "A",
        style: { foreground: "cyan", background: "bright-black", attributes: ["bold"] },
      },
      {
        kind: "write",
        column: 1,
        character: "B",
        style: { foreground: "cyan", background: "bright-black", attributes: [] },
      },
      {
        kind: "write",
        column: 2,
        character: "C",
        style: { foreground: "cyan", background: "default", attributes: [] },
      },
    ]);
    expect(
      cells.slice(3).every((cell) => cell.kind === "erase" && cell.style.background === "blue"),
    ).toBe(true);
  });

  it("rejects unsupported and malformed SGR instead of dropping terminal paint", () => {
    const visible = createTerminalModel(1, 1);
    visible.replay("\u001b[36;100;1mX");
    expect(visible.snapshot()).toEqual(["X"]);

    const concealed = createTerminalModel(1, 1);
    expect(() => concealed.replay("\u001b[36;100;1;8mX")).toThrow(
      /unsupported terminal model SGR parameter: 8/u,
    );
    expect(concealed.snapshot()).toEqual([" "]);
    expect(() => createTerminalModel(1, 1).replay("\u001b[38;5;999mX")).toThrow(
      /malformed terminal model SGR indexed color/u,
    );
    expect(() => createTerminalModel(1, 1).replay("\u001b[38;5mX")).toThrow(
      /malformed terminal model SGR indexed color/u,
    );
    expect(() => createTerminalModel(1, 1).replay("\u001b[36;?mX")).toThrow(
      /malformed terminal model SGR parameter/u,
    );
  });

  it("shares command actions between pointer and keyboard routes", async () => {
    const pointerModel = createShowcaseModel();
    const pointerRenderer = testRender(pointerModel.source, {
      viewport: { columns: 20, rows: 16 },
      actions: pointerModel.actions,
      theme: SHOWCASE_THEME,
    });
    let pointerCommandId: string | null = null;
    let pointerHandled = false;
    try {
      const drawerButton = regionForRole(pointerRenderer, "button", "open nav");
      const pointer = await pointerRenderer.user.click(drawerButton.column, drawerButton.row);
      if (!pointer.ok) throw new Error(pointer.error.remedy);
      pointerCommandId = pointer.value.command?.commandId ?? null;
      pointerHandled = pointer.value.handled;
      expect(pointerCommandId).toBe("showcase.drawer.open");
      expect(pointerHandled).toBe(true);
      await pointerRenderer.user.idle();
      expect(pointerModel.source.getSnapshot().drawerOpen).toBe(true);
    } finally {
      expect(pointerRenderer.dispose().ok).toBe(true);
      pointerModel.dispose();
    }

    const keyboardModel = createShowcaseModel();
    const keyboardRenderer = testRender(keyboardModel.source, {
      viewport: { columns: 20, rows: 16 },
      actions: keyboardModel.actions,
      theme: SHOWCASE_THEME,
    });
    try {
      const focus = await keyboardRenderer.user.keyboard("Tab");
      expect(focus).toMatchObject({ ok: true, value: { handled: true } });
      const keyboard = await keyboardRenderer.user.keyboard("Enter");
      if (!keyboard.ok) throw new Error(keyboard.error.remedy);
      expect(keyboard.value.command?.commandId).toBe(pointerCommandId);
      expect(keyboard.value.handled).toBe(pointerHandled);
      await keyboardRenderer.user.idle();
      expect(keyboardModel.source.getSnapshot().drawerOpen).toBe(true);
    } finally {
      expect(keyboardRenderer.dispose().ok).toBe(true);
      keyboardModel.dispose();
    }
  });

  it("restores the light canvas after an open narrow drawer becomes wide", async () => {
    const model = createShowcaseModel();
    const renderer = testRender(model.source, {
      viewport: { columns: 20, rows: 16 },
      actions: model.actions,
      theme: SHOWCASE_LIGHT_THEME,
    });
    try {
      await invokeShowcaseAction(model, "showcase.drawer.open");
      expect((await renderer.user.idle()).ok).toBe(true);
      expect(model.source.getSnapshot().drawerOpen).toBe(true);
      expect((await renderer.user.resize({ columns: 80, rows: 24 })).ok).toBe(true);
      expect(rootBackground(renderer)).toBe("white");
    } finally {
      expect(renderer.dispose().ok).toBe(true);
      model.dispose();
    }
  });

  it("keeps the light canvas when compact rows remove the open drawer", async () => {
    const model = createShowcaseModel();
    const renderer = testRender(model.source, {
      viewport: { columns: 20, rows: 16 },
      actions: model.actions,
      theme: SHOWCASE_LIGHT_THEME,
    });
    try {
      await invokeShowcaseAction(model, "showcase.drawer.open");
      expect((await renderer.user.idle()).ok).toBe(true);
      expect((await renderer.user.resize({ columns: 20, rows: 2 })).ok).toBe(true);
      expect(rootBackground(renderer)).toBe("white");
    } finally {
      expect(renderer.dispose().ok).toBe(true);
      model.dispose();
    }
  });

  it("demonstrates editor selection, clipboard, and IME command affordances", async () => {
    const model = createShowcaseModel();
    // The release dashboard occupies the first ~30 rows of the overview, so the
    // standalone editor sits below row 80 and needs a taller viewport to be hit-testable.
    const renderer = testRender(model.source, {
      viewport: { columns: 120, rows: 120 },
      actions: model.actions,
      theme: SHOWCASE_THEME,
    });
    try {
      expect(renderer.screen.getByRole("textbox", { name: "standalone editor" })).toBeDefined();
      const selectButton = regionForRole(renderer, "button", "select editor text");
      expect((await renderer.user.click(selectButton.column, selectButton.row)).ok).toBe(true);
      await renderer.user.idle();
      expect(model.controllers.editor.snapshot.selectedText).toBe("Select this");
      expect(model.controllers.editor.snapshot.capabilities).toEqual({
        multiline: true,
        selection: true,
        undoRedo: true,
        paste: "command",
        composition: "command",
      });
      await invokeShowcaseAction(model, "showcase.editor.select");
      await invokeShowcaseAction(model, "showcase.editor.copy");
      expect(model.source.getSnapshot().clipboard).toBe("Select this");
      await invokeShowcaseAction(model, "showcase.editor.cut");
      expect(model.controllers.editor.snapshot.value).not.toContain("Select this");
      await invokeShowcaseAction(model, "showcase.editor.paste");
      expect(model.controllers.editor.snapshot.value).toContain("Select this");
      // Composition belongs to the focused editor: the toolbar click above moved
      // focus to its button, and blurring the editor cancels composition.
      const editor = regionForRole(renderer, "textbox", "standalone editor");
      expect((await renderer.user.click(editor.column, editor.row)).ok).toBe(true);
      await renderer.user.idle();
      await invokeShowcaseAction(model, "showcase.editor.ime.start");
      await invokeShowcaseAction(model, "showcase.editor.ime.update");
      expect(model.controllers.editor.snapshot.composition?.text).toBe("かな文字");
      await invokeShowcaseAction(model, "showcase.editor.ime.end");
      expect(model.controllers.editor.snapshot.composition).toBeNull();
      expect(model.controllers.editor.snapshot.value).toContain("かな文字");
    } finally {
      expect(renderer.dispose().ok).toBe(true);
      model.dispose();
    }
  });

  it("renders dark, light, and no-color themes through the same public app", () => {
    const themeCases = [
      { theme: SHOWCASE_THEME, environment: undefined, noColor: false },
      { theme: SHOWCASE_LIGHT_THEME, environment: undefined, noColor: false },
      {
        theme: SHOWCASE_NO_COLOR_THEME,
        environment: { colorDepth: "monochrome" as const, noColor: true, ascii: true },
        noColor: true,
      },
    ];
    for (const themeCase of themeCases) {
      const model = createShowcaseModel();
      const renderer = testRender(model.source, {
        // The theme modes panel follows the release dashboard, so it is only
        // painted in a viewport tall enough to hold both.
        viewport: { columns: 80, rows: 64 },
        actions: model.actions,
        styleEnvironment: themeCase.environment,
        theme: themeCase.theme,
      });
      try {
        expect(renderer.output.rendered.theme.colorDepth).toBe(themeCase.theme.colorDepth);
        expect(renderer.output.rendered.styleEnvironment.noColor).toBe(themeCase.noColor);
        expect(captureFrameText(renderer.frame)).toContain("no-color");
      } finally {
        expect(renderer.dispose().ok).toBe(true);
        model.dispose();
      }
    }
  });

  it("uses profile-appropriate description and helper paint across color profiles", () => {
    const themeCases = [
      {
        theme: SHOWCASE_THEME,
        environment: undefined,
        mutedForeground: "ansi256:250",
        helperForeground: "cyan",
        background: "black",
        helperBackground: "ansi256:56",
        colorDepth: "ansi256",
        attributes: ["dim"],
      },
      {
        theme: SHOWCASE_LIGHT_THEME,
        environment: undefined,
        mutedForeground: "ansi256:244",
        helperForeground: "blue",
        background: "bright-white",
        helperBackground: "ansi256:56",
        colorDepth: "ansi256",
        attributes: ["dim"],
      },
      {
        theme: SHOWCASE_THEME,
        environment: { colorDepth: "truecolor" as const },
        mutedForeground: "ansi256:250",
        helperForeground: "cyan",
        background: "black",
        helperBackground: "truecolor:432dd7",
        colorDepth: "truecolor",
        attributes: ["dim"],
      },
      {
        theme: SHOWCASE_LIGHT_THEME,
        environment: { colorDepth: "truecolor" as const },
        mutedForeground: "ansi256:244",
        helperForeground: "blue",
        background: "bright-white",
        helperBackground: "truecolor:432dd7",
        colorDepth: "truecolor",
        attributes: ["dim"],
      },
      {
        theme: SHOWCASE_NO_COLOR_THEME,
        environment: { colorDepth: "monochrome" as const, noColor: true, ascii: true },
        mutedForeground: "default",
        helperForeground: "default",
        background: "default",
        helperBackground: "default",
        colorDepth: "monochrome",
        attributes: ["dim", "inverse"],
      },
    ];

    for (const themeCase of themeCases) {
      const model = createShowcaseModel();
      const renderer = testRender(model.source, {
        // The rich style composition panel follows the release dashboard.
        viewport: { columns: 80, rows: 100 },
        actions: model.actions,
        styleEnvironment: themeCase.environment,
        theme: themeCase.theme,
      });
      try {
        expect(effectiveStyleForText(renderer.frame, "renderer and contracts")).toMatchObject({
          foreground: themeCase.mutedForeground,
          background: themeCase.background,
          attributes: themeCase.attributes,
        });
        expect(effectiveStyleForText(renderer.frame, "rounded · border · hover")).toMatchObject({
          foreground: themeCase.helperForeground,
          background: themeCase.helperBackground,
        });
        expect(renderer.output.rendered.styleEnvironment.colorDepth).toBe(themeCase.colorDepth);
        expect(effectiveStyleForText(renderer.frame, "overview").attributes).toContain("inverse");
      } finally {
        expect(renderer.dispose().ok).toBe(true);
        model.dispose();
      }
    }
  });

  it("makes standalone overlay samples reachable and dismissible", async () => {
    const model = createShowcaseModel();
    const renderer = testRender(model.source, {
      viewport: { columns: 120, rows: 80 },
      actions: model.actions,
      theme: SHOWCASE_THEME,
    });
    try {
      await invokeShowcaseAction(model, "showcase.sample-dialog.open");
      await renderer.user.idle();
      expect(
        renderer.screen.getByRole("dialog", { name: "standalone dialog sample" }),
      ).toBeDefined();
      await invokeShowcaseAction(model, "showcase.sample-dialog.close");
      await renderer.user.idle();

      await invokeShowcaseAction(model, "showcase.sample-drawer.open");
      await renderer.user.idle();
      expect(renderer.screen.getByRole("menu", { name: "standalone drawer sample" })).toBeDefined();
      await invokeShowcaseAction(model, "showcase.sample-drawer.close");
      await renderer.user.idle();
    } finally {
      expect(renderer.dispose().ok).toBe(true);
      model.dispose();
    }
  });

  it("discovers an attached public input without numeric IDs or manual bindings", async () => {
    const showcase = createShowcaseApp({
      advanced: {
        environment: {
          // The display-name input sits below the ~30-row release dashboard and
          // the other overview panels, so the default 80x64 viewport clips it.
          dimensions: { columns: 80, rows: 160 },
          inputIsTTY: true,
          outputIsTTY: true,
          platform: "linux",
          rawModeAvailable: true,
          term: "xterm-256color",
        },
        input: new TestInput(),
        output: new TestOutput(),
      },
    });
    try {
      await showcase.app.start();
      const inputRegion = displayNameRegion(showcase.app.interaction.artifacts);
      for (const action of ["press", "release"] as const) {
        await expect(
          showcase.app.interaction.dispatchAsync({
            action,
            button: "primary",
            column: inputRegion.rect.column,
            delta: 0,
            modifiers: [],
            row: inputRegion.rect.row,
            routeGeneration: "1",
            type: "mouse",
          }),
        ).resolves.toMatchObject({ ok: true });
      }
      expect(showcase.model.controllers.displayName.snapshot.focused).toBe(true);
      await expect(
        showcase.app.interaction.dispatchAsync({
          routeGeneration: "1",
          text: " team",
          type: "text",
        }),
      ).resolves.toMatchObject({ ok: true, value: { handled: true } });
      await showcase.app.whenIdle();
      expect(showcase.model.controllers.displayName.snapshot.value).toContain("team");
    } finally {
      await showcase.close();
    }
  });
});

async function invokeShowcaseAction(
  model: ReturnType<typeof createShowcaseModel>,
  commandId: string,
): Promise<void> {
  const action = model.actions[commandId];
  if (action === undefined) throw new Error(`missing showcase action ${commandId}`);
  const context: UIActionContext = {
    actionId: commandId,
    commandId,
    inputRoute: "programmatic",
    nodeId: "showcase-test",
  };
  await action(context);
}

class TestInput extends EventEmitter implements SytuiInputStream {
  readonly columns = 80;
  readonly isTTY = true;
  readonly rows = 64;
  isRaw = false;

  pause(): this {
    return this;
  }

  resume(): this {
    return this;
  }

  setRawMode(enabled: boolean): this {
    this.isRaw = enabled;
    return this;
  }
}

function displayNameRegion(artifacts: SytuiInteractionArtifacts | null): SytuiHitRegion {
  if (artifacts === null) throw new Error("showcase did not publish interaction artifacts");
  const inputNode = artifacts.accessibility.nodes.find(
    (node) => node.role === "textbox" && node.name === "display name",
  );
  if (inputNode?.id === undefined) throw new Error("attached input was not projected");
  const inputId = BigInt(inputNode.id);
  const inputRegion = artifacts.hitRegions.find((region) => region.targetId === inputId);
  if (inputRegion === undefined) throw new Error("attached input was not hit-testable");
  return inputRegion;
}

class TestOutput extends EventEmitter implements SytuiOutputStream {
  readonly columns = 80;
  readonly isTTY = true;
  readonly rows = 64;

  write(_bytes: Uint8Array): boolean {
    return true;
  }
}

function regionForRole(
  renderer: ReturnType<typeof testRender>,
  role: SytuiAccessibilityNode["role"],
  name: string,
): { readonly column: number; readonly row: number; readonly width: number } {
  const node = renderer.screen.getByRole(role, { name });
  const nodeId = BigInt(requireNodeId(node.nodeId, `${role} ${name}`));
  const region = renderer.output.interaction.hitRegions.find(
    (candidate) => candidate.targetId === nodeId || candidate.ownerId === nodeId,
  );
  if (region === undefined) throw new Error(`missing hit region for ${role} ${name}`);
  return { column: region.rect.column, row: region.rect.row, width: region.rect.width };
}

function requireNodeId(value: string | null | undefined, label: string): string {
  if (value === null || value === undefined) throw new Error(`missing node ID for ${label}`);
  return value;
}

function rootBackground(renderer: ReturnType<typeof testRender>): string {
  const scene = renderer.output.scene;
  const rootId = scene.roots[0]?.nodeId;
  const root = scene.nodes.find((node) => node.id === rootId);
  if (root === undefined) throw new Error("showcase scene root is missing");
  return root.style.paint.background;
}

type ShowcaseRenderer = ReturnType<typeof testRender>;
type NativeFrame = NonNullable<ShowcaseRenderer["native"]["applied"]["nativeFrame"]>;
type NativeAnsiSpans = NonNullable<ShowcaseRenderer["native"]["applied"]["ansiSpans"]>;

function requireNativeFrame(renderer: ShowcaseRenderer): NativeFrame {
  const frame = renderer.native.applied.nativeFrame;
  if (frame === undefined) throw new Error("showcase native frame is missing");
  return frame;
}

function anchor(
  frame: NativeFrame,
  text: string,
): Readonly<{ readonly row: number; readonly column: number }> {
  const rows = frameRows(frame);
  const row = rows.findIndex((candidate) => candidate.includes(text));
  if (row < 0) throw new Error(`showcase frame anchor is missing: ${text}`);
  const column = rows[row]?.indexOf(text) ?? -1;
  if (column < 0) throw new Error(`showcase frame anchor is missing: ${text}`);
  return { row, column };
}

function ansiStyleForText(
  frame: NativeFrame,
  ansiSpans: NativeAnsiSpans | undefined,
  output: Uint8Array,
  text: string,
): string {
  if (ansiSpans === undefined) throw new Error("showcase native ANSI spans are missing");
  const frameAnchor = anchor(frame, text);
  const frameSpan = frame.spans.find(
    (span) =>
      span.row === frameAnchor.row &&
      span.column <= frameAnchor.column &&
      frameAnchor.column < span.column + span.width,
  );
  if (frameSpan === undefined) throw new Error(`showcase frame style anchor is missing: ${text}`);
  const ansiSpan = ansiSpans.find(
    (span) =>
      span.row === frameSpan.row &&
      span.column === frameSpan.column &&
      span.width === frameSpan.width,
  );
  if (ansiSpan === undefined) throw new Error(`showcase ANSI style anchor is missing: ${text}`);
  let styleStart = ansiSpan.start;
  while (styleStart > 0 && output[styleStart - 1] !== 0x1b) styleStart -= 1;
  return new TextDecoder().decode(output.subarray(styleStart, ansiSpan.end));
}
