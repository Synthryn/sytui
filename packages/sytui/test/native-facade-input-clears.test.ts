import { describe, expect, it } from "vitest";

import { TextInputController } from "@sytui/controllers";
import { CommandRegistry, EventDispatcher, FocusManager, HitTester } from "@sytui/core";
import {
  createNativeSession,
  InputInteractionHost,
  type NativeSessionHandle,
} from "@sytui/host-node";
import {
  FakeNativeSession,
  nativeOutputReceipt,
  renderContext,
  sourceFixture,
} from "./native-facade-fixtures.ts";
import { decodeSliceMutationBatch, Overlay, Text, View, type UIElement } from "@sytui/jsx";
import { Input } from "@sytui/ui";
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
    expect(session.contexts[1]?.fullFrame).toBe(true);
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
    expect(session.contexts[1]?.fullFrame).toBe(true);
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
      const renderRoot = createSytuiRenderRoot({ defaultViewport: viewport });
      const tracked = trackNativeRoot(renderRoot);
      const sessions: NativeSessionHandle[] = [];
      const writes: Uint8Array[] = [];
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
        inputIngressHost: {
          attachNativeInputIngress: () => () => undefined,
        },
        sessionFactory: () => {
          const session = createNativeSession({ headless: true });
          sessions.push(session);
          return session;
        },
        onOutput: (bytes) => {
          writes.push(new Uint8Array(bytes));
          return nativeOutputReceipt(bytes, writes.length);
        },
      });
      const render = (
        value: string,
        finish: (output: ReturnType<typeof tracked.renderRoot>) => void = (output) =>
          output.onCommit?.(),
      ): ReturnType<typeof tracked.renderRoot> => {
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
              children: [
                Text({ text: "", stacking: "backdrop" }),
                Input({
                  id: 101n,
                  value,
                  style: {
                    layout: {
                      width: { kind: "fraction", weight: 1 },
                      height: { kind: "cells", value: 1 },
                    },
                  },
                }),
              ],
            }),
          }),
          renderContextForInput(),
        );
        output.onPrepare?.();
        finish(output);
        return output;
      };

      const initialOutput = render("", () => undefined);
      expect(interaction.replaceArtifacts(requireNativeArtifacts(initialOutput))).toMatchObject({
        ok: true,
      });
      initialOutput.onCommit?.();
      await bridge.start();
      const initialWriteCount = writes.length;
      render("a");
      await bridge.whenIdle();

      expect(writes).toHaveLength(initialWriteCount + 1);
      const patch = new TextDecoder().decode(writes.at(-1));
      const escape = String.fromCodePoint(0x1b);
      expect(patch).not.toContain(`${escape}[2J`);
      expect(patch).not.toContain(`${escape}[3J`);
      expect(patch).not.toContain(`${escape}[?1049h`);
      expect(patch).not.toContain(`${escape}[?1049l`);
      expect(writes.at(-1)?.byteLength).toBeLessThan(2048);
      await bridge.dispose();
      expect(sessions[0]?.isDisposed()).toBe(true);
    },
  );

  it.each([
    {
      name: "empty to content",
      initial: "",
      next: "a",
      root: (value: string): UIElement =>
        View({ children: Overlay({ layer: "modal", children: Input({ id: 101n, value }) }) }),
    },
    {
      name: "wide unicode content",
      initial: "a",
      next: "界",
      root: (value: string): UIElement =>
        View({ children: Overlay({ layer: "modal", children: Input({ id: 101n, value }) }) }),
    },
    {
      name: "multiline line count",
      initial: "a",
      next: "a\nb",
      root: (value: string): UIElement =>
        View({
          children: Overlay({
            layer: "modal",
            children: Input({
              id: 101n,
              value,
              multiline: true,
              style: {
                layout: { width: { kind: "cells", value: 8 }, height: { kind: "cells", value: 3 } },
              },
            }),
          }),
        }),
    },
    {
      name: "containing geometry",
      initial: "a",
      next: "ab",
      root: (value: string): UIElement =>
        View({
          children: Overlay({
            layer: "modal",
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
      next: "b",
      root: (value: string): UIElement =>
        View({
          children: Overlay({
            layer: "modal",
            style: {
              layout: {
                direction: "row",
                width: { kind: "percent", basisPoints: 10_000 },
                height: { kind: "cells", value: 1 },
              },
            },
            children: [
              Input({
                id: 101n,
                value,
                style: {
                  layout: {
                    width: { kind: "fraction", weight: 1 },
                    height: { kind: "cells", value: 1 },
                  },
                },
              }),
              Input({
                id: 102n,
                value: "stable",
                style: {
                  layout: {
                    width: { kind: "fraction", weight: 1 },
                    height: { kind: "cells", value: 1 },
                  },
                },
              }),
            ],
          }),
        }),
    },
  ])("fails closed for $name input geometry changes", async ({ initial, next, root }) => {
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
      const output = tracked.renderRoot(root(value), {
        ...renderContext,
        interaction: { ...renderContext.interaction, viewport },
      });
      output.onPrepare?.();
      output.onCommit?.();
    };

    render(initial);
    await bridge.start();
    render(next);
    await bridge.whenIdle();

    expect(session.contexts).toHaveLength(4);
    expect(session.contexts[2]?.fullFrame).not.toBe(true);
    expect(session.contexts[3]?.fullFrame).toBe(true);
    const updateBatch = decodeSliceMutationBatch(session.commits[2]);
    expect(updateBatch.operations).toContainEqual(
      expect.objectContaining({ kind: "set-text", text: next }),
    );
    await bridge.dispose();
  });
});
