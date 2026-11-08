import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { captureFrameText, type testRender } from "@sytui/testing";
import { renderModel } from "./render-model.ts";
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
  PAGES,
  SHOWCASE_KEYMAP,
  SHOWCASE_LIGHT_THEME,
  SHOWCASE_NO_COLOR_THEME,
  SHOWCASE_THEME,
} from "../src/index.tsx";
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
  Object.freeze({ columns: 103, rows: 32 }),
  Object.freeze({ columns: 140, rows: 44 }),
]);

describe("SyTUI showcase consumer", () => {
  it("uses only the public runtime roots", () => {
    expect(manifestFile.publicImports).toEqual([
      "@sytui/react",
      "@sytui/testing",
      "sytui",
      "sytui/ui",
    ]);
  });

  it("renders every page at every supported width without clipping or key warnings", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      for (const viewport of VIEWPORTS) {
        const model = createShowcaseModel();
        const renderer = renderModel(model, { viewport, theme: SHOWCASE_THEME });
        try {
          for (const page of PAGES) {
            await invokeShowcaseAction(model, `showcase.page.${page}`);
            expect((await renderer.user.idle()).ok).toBe(true);
            expect(model.store.getState().page).toBe(page);
            expect(renderer.frame.columns).toBe(viewport.columns);
            expect(renderer.frame.rows).toBe(viewport.rows);
            const frame = requireNativeFrame(renderer);
            for (const span of frame.spans) {
              expect(span.column + span.width).toBeLessThanOrEqual(viewport.columns);
              expect(span.row).toBeLessThan(viewport.rows);
            }
            expect(captureFrameText(renderer.frame).trim().length).toBeGreaterThan(0);
          }
        } finally {
          expect(renderer.dispose().ok).toBe(true);
          model.dispose();
        }
      }
    } finally {
      const keyWarnings = errors.mock.calls.filter((call) => String(call[0]).includes("unique"));
      errors.mockRestore();
      expect(keyWarnings).toEqual([]);
    }
  });

  it("composes the dashboard from the viewport: sessions from 80 and inspector from 112 page columns", () => {
    const seen: Record<number, string> = {};
    for (const columns of [60, 110, 140]) {
      const model = createShowcaseModel();
      const renderer = renderModel(model, {
        viewport: { columns, rows: 44 },
        theme: SHOWCASE_THEME,
      });
      try {
        seen[columns] = captureFrameText(renderer.frame);
      } finally {
        renderer.dispose();
        model.dispose();
      }
    }
    expect(seen[60]).toContain("SYPI");
    expect(seen[60]).not.toContain("Sessions");
    expect(seen[110]).toContain("Sessions");
    expect(seen[110]).not.toContain("Inspector");
    // The widest layout shows the whole inspector text: the right-edge card must not clip.
    expect(seen[140]).toContain("Inspector");
    expect(seen[140]).toContain("Add profile draft persistence");
    expect(seen[140]).toContain("Add profile switch tests");
    expect(seen[140]).toContain("+12");
  });

  it("navigates pages by pointer and routes component commands to state", async () => {
    const model = createShowcaseModel();
    const renderer = renderModel(model, {
      viewport: { columns: 140, rows: 44 },
      theme: SHOWCASE_THEME,
    });
    try {
      const nav = regionForRole(renderer, "button", "Forms");
      expect((await renderer.user.click(nav.column, nav.row)).ok).toBe(true);
      await renderer.user.idle();
      expect(model.store.getState().page).toBe("forms");

      const increase = renderer.screen.getByRole("button", { name: "increase font size" });
      await renderer.user.clickTarget(increase);
      await renderer.user.idle();
      expect(model.store.getState().fontSize).toBe(15);

      const violet = renderer.screen.getByRole("radio", { name: "Violet" });
      await renderer.user.clickTarget(violet);
      await renderer.user.idle();
      expect(model.store.getState().swatch).toBe("violet");

      const paper = renderer.screen.getByRole("radio", { name: "Paper" });
      await renderer.user.clickTarget(paper);
      await renderer.user.idle();
      expect(model.store.getState().theme).toBe("paper");

      await invokeShowcaseAction(model, "showcase.page.actions");
      await renderer.user.idle();
      const bold = renderer.screen.getByRole("button", { name: "Bold" });
      await renderer.user.clickTarget(bold);
      await renderer.user.idle();
      expect(model.store.getState().bold).toBe(false);
    } finally {
      expect(renderer.dispose().ok).toBe(true);
      model.dispose();
    }
  });

  it("refuses to step past the stepper bounds", async () => {
    const model = createShowcaseModel();
    const renderer = renderModel(model, {
      viewport: { columns: 140, rows: 44 },
      theme: SHOWCASE_THEME,
    });
    try {
      await invokeShowcaseAction(model, "showcase.page.forms");
      for (let i = 0; i < 20; i += 1)
        await invokeShowcaseAction(model, "showcase.font-size.increment");
      await renderer.user.idle();
      expect(model.store.getState().fontSize).toBe(24);
      // The disabled increment button must not reach its command; the value stays put.
      await renderer.user.clickTarget(
        renderer.screen.getByRole("button", { name: "increase font size" }),
      );
      await renderer.user.idle();
      expect(model.store.getState().fontSize).toBe(24);
    } finally {
      expect(renderer.dispose().ok).toBe(true);
      model.dispose();
    }
  });

  it("restyles through className and builds a rating from primitives", async () => {
    const model = createShowcaseModel();
    const renderer = renderModel(model, {
      viewport: { columns: 140, rows: 44 },
      theme: SHOWCASE_THEME,
    });
    try {
      await invokeShowcaseAction(model, "showcase.page.customize");
      await renderer.user.idle();
      const before = captureFrameText(renderer.frame);
      expect(before).toContain("Restyled button");
      expect(before).toContain("3 of 5");
      await renderer.user.clickTarget(renderer.screen.getByRole("tab", { name: /danger/ }));
      await renderer.user.idle();
      expect(model.store.getState().tone).toBe("danger");
      await renderer.user.clickTarget(renderer.screen.getByRole("button", { name: "5 stars" }));
      await renderer.user.idle();
      expect(model.store.getState().rating).toBe(5);
      expect(captureFrameText(renderer.frame)).toContain("5 of 5");
    } finally {
      expect(renderer.dispose().ok).toBe(true);
      model.dispose();
    }
  });

  it("matches the final visible native frame at every responsive width", () => {
    for (const viewport of VIEWPORTS) {
      const model = createShowcaseModel();
      const renderer = renderModel(model, { viewport, theme: SHOWCASE_THEME });
      try {
        const frame = requireNativeFrame(renderer);
        const terminal = createTerminalModel(viewport.columns, viewport.rows);
        terminal.replay(renderer.native.output);
        expect(terminal.snapshot()).toEqual(frameRows(frame));
        expect(frameText(frame)).toContain("SyTUI");
        expect(frameRows(frame)[0]).toContain("◆ SyTUI");
      } finally {
        expect(renderer.dispose().ok).toBe(true);
        model.dispose();
      }
    }
  });

  it("keeps the palette reachable from pointer and keyboard routes", async () => {
    for (const columns of [20, 140]) {
      const model = createShowcaseModel();
      const renderer = renderModel(model, {
        viewport: { columns, rows: columns === 20 ? 16 : 44 },
        theme: SHOWCASE_THEME,
      });
      try {
        const button = regionForRole(renderer, "button", "open command palette");
        expect(button.column + button.width).toBeLessThanOrEqual(columns);
        expect((await renderer.user.click(button.column, button.row)).ok).toBe(true);
        await renderer.user.idle();
        expect(model.store.getState().paletteOpen).toBe(true);
        expect(captureFrameText(renderer.frame)).toContain("show toast");
        await renderer.user.keyboard("Escape");
        await renderer.user.idle();
        expect(model.store.getState().paletteOpen).toBe(false);
        await renderer.user.keyboard("Control+K");
        await renderer.user.keyboard("P");
        await renderer.user.idle();
        expect(model.store.getState().paletteOpen).toBe(true);
      } finally {
        expect(renderer.dispose().ok).toBe(true);
        model.dispose();
      }
    }
  });

  it("drives the open palette from the keyboard: Down moves, Enter runs the active command", async () => {
    const model = createShowcaseModel();
    const renderer = renderModel(model, {
      viewport: { columns: 140, rows: 44 },
      theme: SHOWCASE_THEME,
    });
    try {
      model.store.update((state) => ({ ...state, paletteOpen: true }));
      await renderer.user.idle();
      await renderer.user.keyboard("ArrowDown");
      await renderer.user.idle();
      await renderer.user.keyboard("Enter");
      await renderer.user.idle();
      expect(model.store.getState()).toMatchObject({ paletteOpen: false, dialogOpen: true });
    } finally {
      expect(renderer.dispose().ok).toBe(true);
      model.dispose();
    }
  });

  it("advertises Ctrl+K and Ctrl+N through an application keymap", () => {
    expect(SHOWCASE_KEYMAP.map((entry) => [entry.id, entry.keys])).toEqual([
      ["showcase.palette.open", "ctrl+k"],
      ["showcase.session.new", "ctrl+n"],
    ]);
    const model = createShowcaseModel();
    try {
      expect(Object.keys(model.actions)).toEqual(
        expect.arrayContaining(SHOWCASE_KEYMAP.map((entry) => entry.id)),
      );
    } finally {
      model.dispose();
    }
  });

  it("keeps same-size publications incremental and non-blank", async () => {
    const model = createShowcaseModel();
    const renderer = renderModel(model, {
      viewport: { columns: 140, rows: 44 },
      theme: SHOWCASE_THEME,
    });
    try {
      await invokeShowcaseAction(model, "showcase.page.actions");
      await renderer.user.idle();
      const initialFrame = requireNativeFrame(renderer);
      const terminal = createTerminalModel(initialFrame.columns, initialFrame.rows);
      terminal.replay(renderer.native.output);
      terminal.resetBlankScreenCount();
      for (const commandId of [
        "showcase.bold.toggle",
        "showcase.italic.toggle",
        "showcase.progress",
      ]) {
        await invokeShowcaseAction(model, commandId);
        expect((await renderer.user.idle()).ok).toBe(true);
        const output = renderer.native.output;
        expect(countScreenErases(output)).toBe(0);
        terminal.replayPublication(output);
        expect(terminal.snapshot()).toEqual(frameRows(requireNativeFrame(renderer)));
        expect(terminal.blankScreenCount).toBe(0);
      }
    } finally {
      expect(renderer.dispose().ok).toBe(true);
      model.dispose();
    }
  });

  it("allows at most one screen clear while resizing", async () => {
    const model = createShowcaseModel();
    const renderer = renderModel(model, { viewport: VIEWPORTS[4], theme: SHOWCASE_THEME });
    try {
      for (const viewport of [VIEWPORTS[3], VIEWPORTS[2], VIEWPORTS[1], VIEWPORTS[0]]) {
        expect((await renderer.user.resize(viewport)).ok).toBe(true);
        const output = renderer.native.output;
        expect(countScreenErases(output)).toBeLessThanOrEqual(1);
        const terminal = createTerminalModel(viewport.columns, viewport.rows);
        terminal.replay(output);
        expect(terminal.snapshot()).toEqual(frameRows(requireNativeFrame(renderer)));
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
    const pointerRenderer = renderModel(pointerModel, {
      viewport: { columns: 20, rows: 16 },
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
      expect(pointerModel.store.getState().drawerOpen).toBe(true);
    } finally {
      expect(pointerRenderer.dispose().ok).toBe(true);
      pointerModel.dispose();
    }

    const keyboardModel = createShowcaseModel();
    const keyboardRenderer = renderModel(keyboardModel, {
      viewport: { columns: 20, rows: 16 },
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
      expect(keyboardModel.store.getState().drawerOpen).toBe(true);
    } finally {
      expect(keyboardRenderer.dispose().ok).toBe(true);
      keyboardModel.dispose();
    }
  });

  it("restores the light canvas after an open narrow drawer becomes wide", async () => {
    const reference = createShowcaseModel();
    const referenceRenderer = renderModel(reference, {
      viewport: { columns: 80, rows: 24 },
      theme: SHOWCASE_LIGHT_THEME,
    });
    const expected = rootBackground(referenceRenderer);
    referenceRenderer.dispose();
    reference.dispose();
    const model = createShowcaseModel();
    const renderer = renderModel(model, {
      viewport: { columns: 20, rows: 16 },
      theme: SHOWCASE_LIGHT_THEME,
    });
    try {
      await invokeShowcaseAction(model, "showcase.drawer.open");
      expect((await renderer.user.idle()).ok).toBe(true);
      expect((await renderer.user.resize({ columns: 80, rows: 24 })).ok).toBe(true);
      expect(rootBackground(renderer)).toBe(expected);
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
      const renderer = renderModel(model, {
        viewport: { columns: 140, rows: 44 },
        styleEnvironment: themeCase.environment,
        theme: themeCase.theme,
      });
      try {
        expect(renderer.output.rendered.theme.colorDepth).toBe(themeCase.theme.colorDepth);
        expect(renderer.output.rendered.styleEnvironment.noColor).toBe(themeCase.noColor);
        expect(captureFrameText(renderer.frame)).toContain("Inspector");
      } finally {
        expect(renderer.dispose().ok).toBe(true);
        model.dispose();
      }
    }
  });

  it("makes overlay samples reachable and dismissible from the feedback page", async () => {
    const model = createShowcaseModel();
    const renderer = renderModel(model, {
      viewport: { columns: 140, rows: 44 },
      theme: SHOWCASE_THEME,
    });
    try {
      await invokeShowcaseAction(model, "showcase.page.feedback");
      await invokeShowcaseAction(model, "showcase.sample-dialog.open");
      await renderer.user.idle();
      expect(
        renderer.screen.getByRole("dialog", { name: "standalone dialog sample" }),
      ).toBeDefined();
      await invokeShowcaseAction(model, "showcase.sample-dialog.close");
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
          dimensions: { columns: 140, rows: 44 },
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
      await showcase.model.actions["showcase.page.forms"]?.({
        actionId: "forms",
        commandId: "showcase.page.forms",
        inputRoute: "programmatic",
        nodeId: "showcase-test",
      });
      await showcase.app.whenIdle();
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
  readonly columns = 140;
  readonly isTTY = true;
  readonly rows = 44;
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
  readonly columns = 140;
  readonly isTTY = true;
  readonly rows = 44;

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

function requireNativeFrame(renderer: ShowcaseRenderer): NativeFrame {
  const frame = renderer.native.applied.nativeFrame;
  if (frame === undefined) throw new Error("showcase native frame is missing");
  return frame;
}
