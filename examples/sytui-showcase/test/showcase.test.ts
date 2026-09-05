import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { captureFrameText, testRender } from "@sytui/testing";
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
  Object.freeze({ columns: 120, rows: 32 }),
]);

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
      const drawerButton = regionForRole(pointerRenderer, "button", "open catalogue navigation");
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
    const renderer = testRender(model.source, {
      viewport: { columns: 120, rows: 80 },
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
        viewport: { columns: 80, rows: 32 },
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
): { readonly column: number; readonly row: number } {
  const node = renderer.screen.getByRole(role, { name });
  const nodeId = BigInt(requireNodeId(node.nodeId, `${role} ${name}`));
  const region = renderer.output.interaction.hitRegions.find(
    (candidate) => candidate.targetId === nodeId || candidate.ownerId === nodeId,
  );
  if (region === undefined) throw new Error(`missing hit region for ${role} ${name}`);
  return { column: region.rect.column, row: region.rect.row };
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
