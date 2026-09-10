import { describe, expect, it } from "vitest";

import {
  InputInteractionHost,
  type NativeAppliedCommit,
  type NativeCommitContext,
} from "@sytui/host-node";
import { CommandRegistry, EventDispatcher, FocusManager, HitTester } from "@sytui/core";
import { Overlay, Text, View } from "@sytui/jsx";
import { createNativeFacadeBridge, trackNativeRoot } from "../src/native-facade.ts";
import { createSytuiRenderRoot } from "../src/index.ts";
import type { SytuiRenderContext } from "../src/facade-types.ts";
import {
  FakeNativeSession,
  nativeOutputReceipt,
  renderContext,
  sourceFixture,
} from "./native-facade-fixtures.ts";

function movingTrailingCommit(
  transaction: string,
  commitContext: NativeCommitContext,
): NativeAppliedCommit {
  const bindings = commitContext.targetBindings ?? [];
  if (bindings.length < 3) throw new Error("trailing overlay fixture is missing scene bindings");
  const shifted = Number(transaction) >= 3;
  const ownerRect = {
    column: shifted ? 7 : 2,
    row: 1,
    width: shifted ? 12 : 8,
    height: 5,
  };
  const overlayRect = { column: 0, row: 0, width: 3, height: 2 };
  const placements = bindings.map((binding, index) => {
    const rect = index === 0 ? ownerRect : overlayRect;
    const owner = index === 0 ? null : (bindings[index - 1] ?? null);
    return {
      node: binding.nativeNode,
      generation: binding.generation,
      owner: owner?.nativeNode ?? null,
      nativeNode: binding.nativeNode,
      nativeOwner: owner?.nativeNode ?? null,
      rect,
      contentRect: rect,
      clippedRect: rect,
      scrollExtent: { width: rect.width, height: rect.height },
      scrollOffset: { columns: 0, rows: 0 },
      visible: true,
      isOverlay: index > 0,
      zIndex: index > 0 ? 3 : 0,
      sourceOrder: index,
    };
  });
  const owner = bindings[0];
  if (owner === undefined) throw new Error("trailing overlay owner binding is missing");
  const target = {
    node: owner.nativeNode,
    generation: owner.generation,
    nativeNode: owner.nativeNode,
  };
  const witness = {
    transaction,
    sessionGeneration: commitContext.sessionGeneration,
    sceneRevision: commitContext.sceneRevision,
    rootEpoch: commitContext.rootEpoch,
    columns: commitContext.columns,
    rows: commitContext.rows,
  };
  return {
    transaction,
    sessionGeneration: commitContext.sessionGeneration,
    sceneRevision: commitContext.sceneRevision,
    rootEpoch: commitContext.rootEpoch,
    columns: commitContext.columns,
    rows: commitContext.rows,
    frame: commitContext.frame ?? `native-${transaction}`,
    geometry: {
      geometryHash: `owner-${shifted ? "shifted" : "initial"}`,
      witness,
      placements,
      hitRegions: [
        {
          target,
          owner: target,
          rect: ownerRect,
          clipRect: ownerRect,
          ownerSpan: ownerRect,
          scrollOffset: { columns: 0, rows: 0 },
          visible: true,
          paintOrder: 0,
        },
      ],
    },
  };
}

function renderTrailingOwner(
  tracked: ReturnType<typeof trackNativeRoot>,
  context: SytuiRenderContext,
  interaction: InputInteractionHost,
  ownerWidth: number,
): void {
  const output = tracked.renderRoot(
    View({
      style: {
        layout: {
          width: { kind: "cells", value: ownerWidth },
          height: { kind: "cells", value: 5 },
        },
      },
      children: [
        Overlay({
          layer: "system",
          placementRight: 1,
          placementBottom: 0,
          children: Text({ text: "overlay" }),
        }),
      ],
    }),
    context,
  );
  const artifacts = output.artifacts;
  if (artifacts === undefined) throw new Error("trailing overlay artifacts missing");
  const replaced = interaction.replaceArtifacts(artifacts);
  if (!replaced.ok) throw new Error(replaced.error.code);
  output.onPrepare?.();
  output.onCommit?.();
}

describe("native facade trailing overlay reuse", () => {
  it("rebuilds geometry when the owner moves while the trailing overlay stays stable", async () => {
    const renderRoot = createSytuiRenderRoot({ defaultViewport: { columns: 20, rows: 8 } });
    const tracked = trackNativeRoot(renderRoot);
    const context = {
      ...renderContext,
      interaction: {
        ...renderContext.interaction,
        viewport: { columns: 20, rows: 8 },
      },
    };
    const session = new FakeNativeSession();
    session.appliedCommitFactory = movingTrailingCommit;
    let outputSequence = 0;
    const hitTester = new HitTester();
    const interaction = new InputInteractionHost({
      commands: new CommandRegistry(),
      dispatcher: new EventDispatcher(),
      focus: new FocusManager(),
      hitTester,
    });
    const bridge = createNativeFacadeBridge({
      source: sourceFixture({ current: null }),
      viewport: { columns: 20, rows: 8 },
      rootProvider: tracked.rootProvider,
      rootCommitSource: tracked,
      interaction,
      routeGeneration: "native-trailing-overlay",
      sessionFactory: () => session,
      onOutput: (bytes) => nativeOutputReceipt(bytes, ++outputSequence),
    });

    renderTrailingOwner(tracked, context, interaction, 8);
    await bridge.start();
    expect(session.contexts).toHaveLength(2);
    const initialOverlay = session.contexts[1]?.overlays?.[0];
    expect(initialOverlay).toMatchObject({ x: 6, y: 4, width: 3, height: 2 });

    renderTrailingOwner(tracked, context, interaction, 12);
    await bridge.whenIdle();

    expect(session.contexts).toHaveLength(4);
    const shiftedOverlay = session.contexts[3]?.overlays?.[0];
    expect(shiftedOverlay).toMatchObject({ x: 15, y: 4, width: 3, height: 2 });
    expect(shiftedOverlay).not.toEqual(initialOverlay);
    expect(hitTester.hitTest(7, 1)).toMatchObject({
      ok: true,
      value: { visibleRect: { column: 7, row: 1, width: 12, height: 5 } },
    });
    expect(hitTester.hitTest(2, 1)).toMatchObject({ ok: true, value: null });
    await bridge.dispose();
  });
});
