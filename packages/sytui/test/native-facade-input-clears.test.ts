import { describe, expect, it } from "vitest";

import { TextInputController } from "@sytui/controllers";
import { CommandRegistry, EventDispatcher, FocusManager, HitTester } from "@sytui/core";
import {
  createNativeSession,
  InputInteractionHost,
  type NativeSessionHandle,
  type NativeAppliedCommit,
} from "@sytui/host-node";
import {
  FakeNativeSession,
  nativeOutputReceipt,
  renderContext,
  sourceFixture,
} from "./native-facade-fixtures.ts";
import {
  decodeSliceMutationBatch,
  Input as PrimitiveInput,
  Overlay,
  Text,
  View,
  type UIElement,
} from "@sytui/jsx";
import { Dialog, Input } from "@sytui/ui";
import { createNativeFacadeBridge, trackNativeRoot } from "../src/native-facade.ts";
import { createSytuiRenderRoot } from "../src/index.ts";

const viewport = { columns: 20, rows: 4 };
const NATIVE_RUNTIME_SUPPORTED = /^2[2-4]\./u.test(process.versions.node);

function fixedInput(controller: TextInputController): UIElement {
  return Input({
    id: 101n,
    value: controller.snapshot.value,
    style: {
      layout: {
        width: { kind: "cells", value: 8 },
        height: { kind: "cells", value: 3 },
      },
    },
  });
}

function renderContextForInput() {
  return {
    ...renderContext,
    interaction: { ...renderContext.interaction, focusedNodeId: 101n, viewport },
  };
}

function requireNativeArtifacts<Value>(output: { readonly artifacts?: Value }): Value {
  const artifacts = output.artifacts;
  if (artifacts === undefined) throw new Error("native artifacts are missing");
  return artifacts;
}

async function nativeInputUpdate(
  initial: string,
  next: string,
  scene: (value: string) => UIElement,
): Promise<{
  readonly bytes: Uint8Array;
  readonly text: string;
  readonly screenText: string;
  readonly commits: readonly NativeAppliedCommit[];
}> {
  const renderRoot = createSytuiRenderRoot({ defaultViewport: viewport });
  const tracked = trackNativeRoot(renderRoot);
  const sessions: NativeSessionHandle[] = [];
  const writes: Uint8Array[] = [];
  const commits: NativeAppliedCommit[] = [];
  const interaction = new InputInteractionHost({
    commands: new CommandRegistry(),
    dispatcher: new EventDispatcher(),
    focus: new FocusManager(),
    hitTester: new HitTester(),
  });
  const bridge = createNativeFacadeBridge({
    source: sourceFixture({ current: null }),
    viewport,
    rootProvider: tracked.rootProvider,
    rootCommitSource: tracked,
    interaction,
    profile: { kind: "ansi", colorDepth: "truecolor", noColor: false, osc8: false },
    inputIngressHost: { attachNativeInputIngress: () => () => undefined },
    sessionFactory: () => {
      const session = createNativeSession({ headless: true });
      sessions.push(session);
      return session;
    },
    onAcceptedAppliedCommit: (commit) => {
      if (commit !== null) commits.push(commit);
    },
    onOutput: (bytes) => {
      writes.push(new Uint8Array(bytes));
      return nativeOutputReceipt(bytes, writes.length);
    },
  });
  const render = (value: string): ReturnType<typeof tracked.renderRoot> => {
    const output = tracked.renderRoot(scene(value), renderContextForInput());
    output.onPrepare?.();
    return output;
  };
  let bytes: Uint8Array;
  try {
    const initialOutput = render(initial);
    expect(interaction.replaceArtifacts(requireNativeArtifacts(initialOutput))).toMatchObject({
      ok: true,
    });
    initialOutput.onCommit?.();
    await bridge.start();
    expect(writes.map((chunk) => new TextDecoder().decode(chunk)).join("")).toContain("\u001b[");
    const initialWriteCount = writes.length;
    render(next).onCommit?.();
    await bridge.whenIdle();
    expect(writes).toHaveLength(initialWriteCount + 1);
    const last = writes.at(-1);
    if (last === undefined) throw new Error("native input update did not publish output");
    bytes = last;
  } finally {
    await bridge.dispose();
  }
  expect(sessions).toHaveLength(1);
  expect(sessions[0]?.isDisposed()).toBe(true);
  const frame = commits.at(-1)?.nativeFrame;
  if (frame === undefined) throw new Error("accepted native input frame is missing");
  const screenText = frame.spans
    .toSorted((left, right) => left.row - right.row || left.column - right.column)
    .map((span) => span.text)
    .join("");
  return { bytes, text: new TextDecoder().decode(bytes), screenText, commits };
}

describe("native facade input overlay clearing", () => {
  it("keeps a focused single-line input edit incremental with exact mutation and geometry", async () => {
    const renderRoot = createSytuiRenderRoot({ defaultViewport: viewport });
    const tracked = trackNativeRoot(renderRoot);
    const context = renderContextForInput();
    const controller = new TextInputController();
    const session = new FakeNativeSession();
    const bridge = createNativeFacadeBridge({
      source: sourceFixture({ current: null }),
      viewport,
      rootProvider: tracked.rootProvider,
      rootCommitSource: tracked,
      sessionFactory: () => session,
    });
    const render = (): ReturnType<typeof tracked.renderRoot> => {
      const output = tracked.renderRoot(
        View({
          children: [
            Text({ text: "background" }),
            Overlay({ layer: "modal", children: fixedInput(controller) }),
          ],
        }),
        context,
      );
      output.onPrepare?.();
      output.onCommit?.();
      return output;
    };

    render();
    await bridge.start();
    const inserted = controller.dispatch({ kind: "command", commandId: "input.insert", text: "a" });
    expect(inserted).toMatchObject({ ok: true });
    const finalOutput = render();
    await bridge.whenIdle();

    expect(session.contexts).toHaveLength(3);
    expect(session.contexts[1]?.fullFrame).not.toBe(true);
    expect(session.contexts[2]?.fullFrame).not.toBe(true);
    expect(session.contexts[2]?.overlays).toEqual(session.contexts[1]?.overlays);
    expect(session.commits).toHaveLength(3);
    const updateBatch = decodeSliceMutationBatch(session.commits[2]);
    expect(updateBatch.operations).toContainEqual(
      expect.objectContaining({ kind: "set-text", text: "a" }),
    );
    expect(finalOutput.nativeRoot?.children[1]?.children[0]?.props).toMatchObject({
      value: "a",
      text: "a",
      style: {
        layout: { width: { kind: "cells", value: 8 }, height: { kind: "cells", value: 3 } },
      },
    });
    await bridge.dispose();
  });

  it.each([
    {
      name: "full-width",
      inputStyle: { width: { kind: "percent" as const, basisPoints: 10_000 } },
    },
    {
      name: "fraction",
      inputStyle: { width: { kind: "fraction" as const, weight: 1 } },
    },
  ])("reuses a resolved $name single-line input geometry", async ({ inputStyle }) => {
    const renderRoot = createSytuiRenderRoot({ defaultViewport: viewport });
    const tracked = trackNativeRoot(renderRoot);
    const session = new FakeNativeSession();
    const bridge = createNativeFacadeBridge({
      source: sourceFixture({ current: null }),
      viewport,
      rootProvider: tracked.rootProvider,
      rootCommitSource: tracked,
      sessionFactory: () => session,
    });
    const render = (value: string): void => {
      const output = tracked.renderRoot(
        View({
          children: Overlay({
            layer: "modal",
            style: {
              layout: {
                width: { kind: "percent", basisPoints: 10_000 },
                height: { kind: "cells", value: 3 },
              },
            },
            children: Input({
              id: 101n,
              value,
              style: { layout: { ...inputStyle, height: { kind: "cells", value: 1 } } },
            }),
          }),
        }),
        renderContextForInput(),
      );
      output.onPrepare?.();
      output.onCommit?.();
    };

    render("");
    await bridge.start();
    render("a");
    await bridge.whenIdle();

    expect(session.contexts).toHaveLength(3);
    expect(session.contexts[1]?.fullFrame).not.toBe(true);
    expect(session.contexts[2]?.fullFrame).not.toBe(true);
    expect(session.contexts[2]?.overlays).toEqual(session.contexts[1]?.overlays);
    const updateBatch = decodeSliceMutationBatch(session.commits[2]);
    expect(updateBatch.operations).toContainEqual(
      expect.objectContaining({ kind: "set-text", text: "a" }),
    );
    await bridge.dispose();
  });

  it.skipIf(!NATIVE_RUNTIME_SUPPORTED)(
    "keeps a real native output patch free of terminal clears",
    async () => {
      const patch = await nativeInputUpdate("", "a", (value) =>
        View({
          children: Overlay({
            layer: "modal",
            style: {
              layout: {
                width: { kind: "percent", basisPoints: 10_000 },
                height: { kind: "cells", value: 3 },
              },
            },
            children: [
              Text({ text: "", stacking: "backdrop" }),
              Input({
                id: 101n,
                value,
                style: {
                  layout: {
                    width: { kind: "fraction", weight: 1 },
                    height: { kind: "cells", value: 3 },
                  },
                },
              }),
            ],
          }),
        }),
      );
      const escape = String.fromCodePoint(0x1b);
      expect(patch.screenText).toContain("a");
      expect(patch.text).not.toContain(`${escape}[2J`);
      expect(patch.text).not.toContain(`${escape}[3J`);
      expect(patch.text).not.toContain(`${escape}[?1049h`);
      expect(patch.text).not.toContain(`${escape}[?1049l`);
      expect(patch.bytes.byteLength).toBeLessThan(2048);
    },
  );

  it.each([
    {
      name: "intrinsic input",
      initial: "",
      next: "a",
      scene: (value: string): UIElement =>
        View({ children: Dialog({ children: Input({ id: 101n, value }) }) }),
    },
    {
      name: "wide Unicode input",
      initial: "a",
      next: "界",
      scene: (value: string): UIElement =>
        View({ children: Dialog({ children: Input({ id: 101n, value }) }) }),
    },
    {
      name: "nested containing geometry",
      initial: "a",
      next: "bc",
      scene: (value: string): UIElement =>
        View({
          children: Dialog({
            children: View({
              style: {
                layout: {
                  width: { kind: "percent", basisPoints: 10_000 },
                  height: { kind: "cells", value: 3 },
                },
              },
              children: Input({
                id: 101n,
                value,
                style: {
                  layout: {
                    width: { kind: "cells", value: 8 },
                    height: { kind: "cells", value: 3 },
                  },
                },
              }),
            }),
          }),
        }),
    },
    {
      name: "fraction sibling flow",
      initial: "a",
      next: "bc",
      scene: (value: string): UIElement =>
        View({
          children: Dialog({
            children: View({
              style: {
                layout: {
                  direction: "row",
                  width: { kind: "percent", basisPoints: 10_000 },
                  height: { kind: "cells", value: 3 },
                },
              },
              children: [
                Input({
                  id: 101n,
                  value,
                  style: {
                    layout: {
                      width: { kind: "fraction", weight: 1 },
                      height: { kind: "cells", value: 3 },
                    },
                  },
                }),
                Input({
                  id: 102n,
                  value: "stable",
                  style: {
                    layout: {
                      width: { kind: "fraction", weight: 1 },
                      height: { kind: "cells", value: 3 },
                    },
                  },
                }),
              ],
            }),
          }),
        }),
    },
  ])("publishes fresh $name geometry without terminal resets", async ({ initial, next, scene }) => {
    const patch = await nativeInputUpdate(initial, next, scene);
    const escape = String.fromCodePoint(0x1b);
    expect(patch.screenText).toContain(next);
    expect(patch.text).not.toContain(`${escape}[2J`);
    expect(patch.text).not.toContain(`${escape}[3J`);
    expect(patch.text).not.toContain(`${escape}[?1049h`);
    expect(patch.text).not.toContain(`${escape}[?1049l`);
    // Dialog and Input draw rounded borders now. This headless profile cannot position
    // the cursor, so the changed rows are re-emitted whole at ~25 bytes per bordered
    // truecolor cell (SGR + glyph + reset): a 20x4 viewport costs about 2.8 KiB, where
    // the borderless layout this once bounded at 2 KiB cost less.
    expect(patch.bytes.byteLength).toBeLessThan(4096);
  });

  it("repositions a nested trailing overlay after its intrinsic owner grows", async () => {
    const patch = await nativeInputUpdate("ab", "abcd", (value) =>
      View({
        children: Overlay({
          layer: "modal",
          style: {
            layout: {
              width: { kind: "cells", value: 10 },
              height: { kind: "cells", value: 3 },
              align: "start",
            },
          },
          children: [
            Text({ text: "", stacking: "backdrop" }),
            View({
              children: [
                PrimitiveInput({
                  id: 101n,
                  value,
                  style: { layout: { height: { kind: "cells", value: 1 } } },
                }),
                Overlay({
                  id: 103n,
                  layer: "popover",
                  placementRight: 0,
                  style: {
                    layout: {
                      width: { kind: "cells", value: 1 },
                      height: { kind: "cells", value: 1 },
                    },
                  },
                  children: Text({ text: "*" }),
                }),
              ],
            }),
          ],
        }),
      }),
    );
    expect(
      patch.commits.at(-1)?.geometry?.placements.find((entry) => entry.node === "103"),
    ).toMatchObject({ rect: { column: 3, width: 1 } });
  });

  it("publishes a multiline geometry change through one final output", async () => {
    const patch = await nativeInputUpdate("a", "a\nb", (value) =>
      View({
        children: Dialog({
          children: Input({
            id: 101n,
            value,
            multiline: true,
            style: {
              layout: { width: { kind: "cells", value: 8 }, height: { kind: "cells", value: 4 } },
            },
          }),
        }),
      }),
    );
    expect(patch.screenText).toContain("b");
    expect(patch.bytes.byteLength).toBeLessThan(2048);
  });
});
