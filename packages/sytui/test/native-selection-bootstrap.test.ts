import { describe, expect, it } from "vitest";

import {
  InputInteractionHost,
  type NativeAppliedCommit,
  type NativeFrameSnapshot,
} from "../src/host/index.ts";
import { CommandRegistry } from "../src/core/interaction-commands.ts";
import { EventDispatcher } from "../src/core/interaction-events.ts";
import { FocusManager } from "../src/core/interaction-focus.ts";
import { HitTester } from "../src/core/interaction-pointer.ts";
import { TextSelectionController } from "../src/controllers/index.ts";

import { createNativeFacadeBridge, trackNativeRoot } from "../src/native-facade.ts";
import {
  nativeInteractionArtifacts,
  renderContext,
  fakeDirectOutput,
  sourceFixture,
} from "./native-facade-fixtures.ts";
import { element, FakeNativeSession } from "./native-facade-fake-session.ts";

describe("native selection frame bootstrap", () => {
  it("publishes a deferred first native frame to text selection", async () => {
    const artifacts = nontrivialArtifacts();
    const tracked = trackNativeRoot(() => fakeDirectOutput({ artifacts, nativeFrameId: "1" }));
    const output = tracked.renderRoot(element, renderContext);
    const interaction = new InputInteractionHost({
      commands: new CommandRegistry(),
      dispatcher: new EventDispatcher(),
      focus: new FocusManager(),
      hitTester: new HitTester(),
    });
    const session = new FakeNativeSession();
    const frame = nativeSelectionFrame();
    session.nativeFrameFactory = () => frame;
    const controller = new TextSelectionController();
    const selectionFrames: (NativeFrameSnapshot | null)[] = [];
    const bridge = createNativeFacadeBridge({
      source: sourceFixture({ current: null }),
      viewport: { columns: 5, rows: 1 },
      rootCommitSource: tracked,
      interaction,
      routeGeneration: "1",
      sessionFactory: () => session,
      selectionFrame: (next) => {
        selectionFrames.push(next);
        controller.setFrame(next);
      },
      motionAuthoring: {
        compile: () => ({
          policy: "full",
          transitions: [],
          keyframes: [],
          animations: [],
          diagnostics: [],
        }),
      },
    });

    output.onPrepare?.();
    await bridge.start();
    expect(controller.frame).toBeNull();

    expect(interaction.replaceArtifacts(artifacts)).toEqual({ ok: true, value: true });
    output.onCommit?.();
    await bridge.whenIdle();

    const applied = requireNativeSelectionCommit(session.lastAppliedCommit());
    expect(applied.sceneRevision).toBe("17");
    expect(applied.nativeFrame).toBe(frame);
    expect(selectionFrames).toEqual([frame]);
    expect(controller.frame).not.toBeNull();
    expect(controller.frame?.spans.map((span) => span.text)).toEqual(["·", "界", " ", "é"]);

    controller.select({ column: 0, row: 0 });
    expect(controller.copy()).toBe("·");

    const secondOutput = tracked.renderRoot(
      Object.freeze({ ...element, key: "second" }),
      renderContext,
    );
    session.nativeFrameFactory = null;
    secondOutput.onPrepare?.();
    await bridge.whenIdle();
    expect(selectionFrames).toEqual([frame, null]);
    expect(controller.frame).toBeNull();
    expect(controller.copy()).toBe("");
    expect(controller.snapshot.hasSelection).toBe(false);

    secondOutput.onAbort?.();
    await bridge.whenIdle();
    expect(selectionFrames).toEqual([frame, null]);
    await bridge.dispose();
    expect(selectionFrames).toEqual([frame, null]);
    expect(controller.copy()).toBe("");
    expect(controller.snapshot.hasSelection).toBe(false);
  });
});

function nontrivialArtifacts(): ReturnType<typeof nativeInteractionArtifacts> {
  const artifacts = nativeInteractionArtifacts();
  return {
    ...artifacts,
    accessibility: { ...artifacts.accessibility, revision: "17" },
    sceneRevision: "17",
  };
}

function requireNativeSelectionCommit(commit: NativeAppliedCommit | null): NativeAppliedCommit & {
  readonly nativeFrame: NativeFrameSnapshot;
} {
  if (commit === null || commit.nativeFrame === undefined) {
    throw new Error("native frame publication did not retain its applied witness");
  }
  return { ...commit, nativeFrame: commit.nativeFrame };
}

function nativeSelectionFrame(): NativeFrameSnapshot {
  const spans = [
    { id: "1", row: 0, column: 0, width: 1, text: "·" },
    { id: "2", row: 0, column: 1, width: 2, text: "界" },
    { id: "3", row: 0, column: 3, width: 1, text: " " },
    { id: "4", row: 0, column: 4, width: 1, text: "é" },
  ].map((span) => ({
    ...span,
    selectable: true,
    selected: false,
    sourceEnd: null,
    sourceNode: null,
    sourceStart: null,
    styleId: "0",
  }));
  const cells = Array.from({ length: 5 }, (_, index) => {
    const selected = spans.find((span) => index >= span.column && index < span.column + span.width);
    if (selected === undefined) {
      return { kind: "empty" as const, spanId: null, headOffset: null, styleId: "0" };
    }
    const offset = index - selected.column;
    return {
      kind: offset === 0 ? ("head" as const) : ("continuation" as const),
      spanId: selected.id,
      headOffset: offset === 0 ? null : offset,
      selectable: true,
      selected: false,
      styleId: "0",
    };
  });
  return {
    frameHash: "1",
    unicodeProfile: "sytui-unicode-17-narrow-v1",
    columns: 5,
    rows: 1,
    spans,
    cells,
    cursor: null,
  };
}
