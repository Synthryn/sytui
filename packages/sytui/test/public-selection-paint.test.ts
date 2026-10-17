import { registerLoadedNativeSession } from "../../sytui-host-node/src/native.ts";
import { TextSelectionController } from "@sytui/controllers";
import { describe, expect, it } from "vitest";
import { Text } from "@sytui/ui";
import type { NativeTextSelection } from "@sytui/host-node";
import { createApp, createAppSource, type SytuiApp } from "../src/index.ts";
import { createNativeFacadeBridge } from "../src/native-facade.ts";
import { TestInput, TestOutput, appOptions } from "./public-facade-fixtures.tsx";
import { FramedFakeNativeSession, sourceFixture } from "./native-facade-fixtures.ts";

async function pointer<State>(
  app: SytuiApp<State>,
  action: "press" | "move" | "release",
  column: number,
): Promise<void> {
  const result = await app.interaction.dispatchAsync({
    type: "mouse",
    action,
    button: "primary",
    column,
    row: 0,
    modifiers: [],
    routeGeneration: app.capabilities.snapshot.routeGeneration,
  });
  expect(result.ok).toBe(true);
  await app.whenIdle();
}

describe("ordinary application selection presentation", () => {
  it("keeps native content selection across idle without a semantic source publication", async () => {
    let renders = 0;
    const source = createAppSource({
      initialState: { text: "CopyProbe" },
      render: (state) => {
        renders += 1;
        return Text({ text: state.text, selectable: true });
      },
    });
    const app = createApp({ ...appOptions(new TestInput(), new TestOutput()), source });
    try {
      await app.start();
      const before = renders;
      const revision = app.interaction.artifacts?.sceneRevision;
      await pointer(app, "press", 0);
      expect(app.textSelection.snapshot.dragging).toBe(true);
      await pointer(app, "move", 8);
      expect(app.textSelection.copy()).toBe("CopyProbe");
      expect(app.textSelection.snapshot.dragging).toBe(true);
      await pointer(app, "release", 8);
      expect(app.textSelection.snapshot.dragging).toBe(false);
      expect(app.textSelection.copy()).toBe("CopyProbe");
      expect(renders).toBe(before);
      expect(app.interaction.artifacts?.sceneRevision).toBe(revision);
      expect(
        app.textSelection.frame?.spans
          .filter((span) => span.rendererSelected)
          .map((span) => span.text)
          .join(""),
      ).toBe("CopyProbe");
      expect(app.textSelection.frame?.cells?.filter((cell) => cell.rendererSelected)).toHaveLength(
        9,
      );
    } finally {
      await app.close();
    }
  });

  it("does not preserve a drag across an actual same-looking source update", async () => {
    const source = createAppSource({
      initialState: { text: "CopyProbe", version: 0 },
      render: (state) => Text({ text: state.text, selectable: true }),
    });
    const app = createApp({ ...appOptions(new TestInput(), new TestOutput()), source });
    try {
      await app.start();
      await pointer(app, "press", 0);
      expect(app.textSelection.snapshot.dragging).toBe(true);
      const revision = app.interaction.artifacts?.sceneRevision;
      source.setState({ text: "CopyProbe", version: 1 });
      await app.whenIdle();
      expect(app.interaction.artifacts?.sceneRevision).not.toBe(revision);
      expect(app.textSelection.snapshot.dragging).toBe(false);
    } finally {
      await app.close();
    }
  });
});

describe("native-owned initial presentation availability", () => {
  it("does not turn normal startup frame installation into an unavailable paint request", async () => {
    const session = new FramedFakeNativeSession();
    registerLoadedNativeSession(session);
    const controller = new TextSelectionController();
    const app = createApp({
      ...appOptions(new TestInput(), new TestOutput(), { nativeSession: session }),
      textSelection: controller,
    });
    let installations = 0;
    const unsubscribe = controller.subscribe(() => {
      installations += 1;
    });
    try {
      await app.start();
      const committed = session.commits.length;
      expect(committed).toBeGreaterThan(0);
      expect(installations).toBeGreaterThan(0);
      await app.whenIdle();
      expect(app.lastError).toBeNull();
      expect(session.commits).toHaveLength(committed);
      expect(controller.snapshot.selection).toBeNull();
    } finally {
      unsubscribe();
      await app.close();
      session.dispose();
      controller.dispose();
    }
  });

  it("keeps startup/no-op decisions separate from an unavailable real range change", async () => {
    const session = new FramedFakeNativeSession();
    let factories = 0;
    let selection: NativeTextSelection | undefined;
    const bridge = createNativeFacadeBridge({
      source: sourceFixture({ current: null }),
      viewport: { columns: 20, rows: 4 },
      nativeOutputOwnership: "native",
      sessionOwnership: "caller",
      sessionFactory: () => {
        factories += 1;
        return session;
      },
      selection: () => selection,
    });
    const event = { type: "key" as const, key: "ArrowRight", modifiers: [], routeGeneration: "1" };
    try {
      bridge.requestSelectionPaint({ event, handled: true, changed: false });
      expect(bridge.lastError).toBeNull();
      expect(factories).toBe(0);
      expect(session.commits).toEqual([]);
      selection = { anchor: { row: 0, column: 0 }, extent: { row: 0, column: 1 } };
      bridge.requestSelectionPaint({ event: { ...event }, handled: true, changed: true });
      expect(bridge.lastError).toMatchObject({ code: "SYTUI_APP_INVALID_STATE" });
      expect(factories).toBe(0);
      expect(session.commits).toEqual([]);
      await expect(bridge.whenIdle()).rejects.toMatchObject({ code: "SYTUI_APP_INVALID_STATE" });
    } finally {
      await bridge.dispose();
      session.dispose();
    }
  });
});
