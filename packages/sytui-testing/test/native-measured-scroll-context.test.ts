import { describe, expect, it } from "vitest";
import type { ContractResult } from "@sytui/spec";
import type { NativeAppliedCommit, NativeGeometryTarget } from "@sytui/host-node";
import { ScrollArea, Text } from "@sytui/ui";
import type { AppSource, RenderContext, UIActionContext, UIElement } from "@sytui/jsx";

import {
  prepareComponentRender,
  type PreparedComponentRender,
} from "../src/component-renderer-commit.ts";
import { componentTestMeasuredScrollFor } from "../src/component-renderer-measured-scroll.ts";
import { testRender } from "../src/index.ts";

const SCROLL_NODE_ID = "211";
const FOREIGN_NODE_ID = "212";
const ROW_COUNT = 100;
const VIEWPORT_ROWS = 10;
const MODEL_ITEM_COUNT = 120;
const REQUESTED_MAX_OFFSET = MODEL_ITEM_COUNT - VIEWPORT_ROWS;

interface ScrollState {
  readonly offset: number;
}

interface MeasuredScroll {
  readonly commit: NativeAppliedCommit;
  readonly target: NativeGeometryTarget;
}

type MeasuredScrollLookup = (publicNodeId: string) => MeasuredScroll | null;

type MeasuredRenderContext = RenderContext &
  Readonly<{ readonly measuredScrollFor?: MeasuredScrollLookup }>;

interface RenderObservation {
  readonly foreign: MeasuredScroll | null;
  readonly lookup: MeasuredScrollLookup | undefined;
  readonly measured: MeasuredScroll | null;
  readonly viewport: RenderContext["viewport"];
}

interface ScrollSourceHarness {
  readonly actionsSeen: UIActionContext[];
  readonly actions: Readonly<Record<string, (context: UIActionContext) => void>>;
  readonly observations: RenderObservation[];
  readonly source: AppSource<ScrollState>;
  readonly invalidate: () => void;
}

function scrollSource(initialOffset: number): ScrollSourceHarness {
  let state: ScrollState = Object.freeze({ offset: initialOffset });
  let measuredNodeId: string | null = null;
  let measuredMaxOffset: number | null = null;
  const listeners = new Set<() => void>();
  const observations: RenderObservation[] = [];
  const actionsSeen: UIActionContext[] = [];
  const children = Text({
    text: Array.from({ length: ROW_COUNT }, (_, index) => `row ${index}`).join("\n"),
  });

  const render = (snapshot: ScrollState, context?: MeasuredRenderContext): UIElement => {
    const lookup = context?.measuredScrollFor;
    const measured = lookup?.(SCROLL_NODE_ID) ?? null;
    const placement = measured?.commit.geometry?.placements.find(
      (candidate) => candidate.node === SCROLL_NODE_ID,
    );
    measuredNodeId = placement === undefined ? null : SCROLL_NODE_ID;
    measuredMaxOffset =
      placement === undefined
        ? null
        : Math.max(0, placement.scrollExtent.height - placement.contentRect.height);
    observations.push({
      foreign: lookup?.(FOREIGN_NODE_ID) ?? null,
      lookup,
      measured,
      viewport: context?.viewport ?? { columns: 40, rows: 20 },
    });
    return ScrollArea({
      children,
      id: BigInt(SCROLL_NODE_ID),
      label: "measured scroll",
      offsetRow: snapshot.offset,
      style: { layout: { height: { kind: "cells", value: VIEWPORT_ROWS } } },
    });
  };
  const source: AppSource<ScrollState> = {
    dispose: () => listeners.clear(),
    getSnapshot: () => state,
    render,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const invalidate = (): void => {
    for (const listener of listeners) listener();
  };
  const updateOffset = (offset: number): void => {
    state = Object.freeze({ offset });
    invalidate();
  };
  const actions = Object.freeze({
    "virtualization.scroll": (context: UIActionContext): void => {
      actionsSeen.push(context);
      const { key, nodeId } = context;
      if (nodeId !== SCROLL_NODE_ID || (key !== "down" && key !== "up")) return;
      const measured = measuredNodeId === nodeId ? measuredMaxOffset : null;
      const maximum = measured ?? REQUESTED_MAX_OFFSET;
      const current = measured === null ? state.offset : Math.min(state.offset, measured);
      updateOffset(key === "down" ? Math.min(maximum, current + 1) : Math.max(0, current - 1));
    },
  });
  return { actionsSeen, actions, observations, source, invalidate };
}

function placementFor(commit: NativeAppliedCommit) {
  const placement = commit.geometry?.placements.find(
    (candidate) => candidate.node === SCROLL_NODE_ID,
  );
  if (placement === undefined) throw new Error("native scroll geometry was unavailable");
  return placement;
}

function requirePrepared(result: ContractResult<PreparedComponentRender>): PreparedComponentRender {
  if (!result.ok) throw new Error("mismatched-generation source did not prepare");
  return result.value;
}

describe("native measured scroll render context", () => {
  it("exposes only the prior accepted target for a matching viewport and session", async () => {
    const harness = scrollSource(0);
    const renderer = testRender(harness.source, {
      sessionGeneration: 17n,
      viewport: { columns: 40, rows: 20 },
    });

    try {
      const initial = harness.observations[0];
      expect(initial?.lookup).toBeTypeOf("function");
      expect(initial?.measured).toBeNull();
      expect(initial?.foreign).toBeNull();
      const initialCommit = renderer.native.applied;
      expect(renderer.native.acknowledgement.accepted).toBe(true);
      expect(renderer.frame.frameId).toBe(initialCommit.nativeFrame?.frameHash);

      harness.invalidate();
      await expect(renderer.user.idle()).resolves.toMatchObject({ ok: true });
      const matching = harness.observations.at(-1);
      expect(matching?.measured?.commit).toBe(initialCommit);
      expect(matching?.measured?.target).toEqual({
        node: SCROLL_NODE_ID,
        generation: placementFor(initialCommit).generation,
        nativeNode: placementFor(initialCommit).nativeNode,
      });
      expect(matching?.measured?.commit.sessionGeneration).toBe("17");
      expect(matching?.measured?.commit.geometry?.witness).toEqual({
        transaction: initialCommit.transaction,
        sessionGeneration: initialCommit.sessionGeneration,
        sceneRevision: initialCommit.sceneRevision,
        rootEpoch: initialCommit.rootEpoch,
        columns: initialCommit.columns,
        rows: initialCommit.rows,
      });
      expect(matching?.foreign).toBeNull();
      expect(initial?.lookup?.(SCROLL_NODE_ID)).toBeNull();

      const staleLookup = matching?.lookup;
      harness.invalidate();
      await expect(renderer.user.idle()).resolves.toMatchObject({ ok: true });
      expect(staleLookup?.(SCROLL_NODE_ID)).toBeNull();

      await expect(renderer.user.resize({ columns: 41, rows: 20 })).resolves.toMatchObject({
        ok: true,
      });
      const resized = harness.observations.at(-1);
      expect(resized?.lookup).toBeTypeOf("function");
      expect(resized?.viewport).toEqual({ columns: 41, rows: 20 });
      expect(resized?.measured).toBeNull();

      harness.invalidate();
      await expect(renderer.user.idle()).resolves.toMatchObject({ ok: true });
      const current = harness.observations.at(-1)?.measured?.commit;
      expect(current?.columns).toBe(41);
      expect(current?.rows).toBe(20);
      expect(current?.sessionGeneration).toBe("17");
    } finally {
      renderer.dispose();
    }
  });

  it("rejects applied geometry paired with artifacts from another session generation", () => {
    const harness = scrollSource(0);
    const viewport = { columns: 40, rows: 20 };
    const renderer = testRender(harness.source, { sessionGeneration: 17n, viewport });

    try {
      const prepared = prepareComponentRender({
        element: harness.source.render(harness.source.getSnapshot(), { viewport }),
        baseRevision: null,
        focusedNodeId: null,
        inputSelection: undefined,
        revision: 1n,
        sessionGeneration: 18n,
        styleEnvironment: undefined,
        styleState: undefined,
        theme: undefined,
        themeProfileHash: undefined,
        unicodeProfile: undefined,
        viewport,
      });
      const lookup = componentTestMeasuredScrollFor(
        renderer.native.applied,
        requirePrepared(prepared).artifacts,
        viewport,
        () => true,
      );
      expect(lookup(SCROLL_NODE_ID)).toBeNull();
    } finally {
      renderer.dispose();
    }
  });

  it("reverses after repeated down input reaches the native bottom", async () => {
    const harness = scrollSource(ROW_COUNT - VIEWPORT_ROWS - 1);
    const renderer = testRender(harness.source, {
      actions: harness.actions,
      focusedNodeId: BigInt(SCROLL_NODE_ID),
      sessionGeneration: 18n,
      viewport: { columns: 40, rows: 20 },
    });

    try {
      expect(renderer.output.interaction.commandTargets).toContainEqual(
        expect.objectContaining({ commandId: "virtualization.scroll" }),
      );
      for (let index = 0; index < 4; index += 1) {
        await expect(renderer.user.keyboard("ArrowDown")).resolves.toMatchObject({
          ok: true,
          value: { handled: true },
        });
        await expect(renderer.user.idle()).resolves.toMatchObject({ ok: true });
      }
      expect(harness.actionsSeen.map(({ key, nodeId }) => [key, nodeId])).toEqual([
        ["down", SCROLL_NODE_ID],
        ["down", SCROLL_NODE_ID],
        ["down", SCROLL_NODE_ID],
        ["down", SCROLL_NODE_ID],
      ]);
      const bottom = placementFor(renderer.native.applied);
      const bottomCommit = renderer.native.applied;
      expect(renderer.native.acknowledgement.accepted).toBe(true);
      expect(renderer.frame.frameId).toBe(bottomCommit.nativeFrame?.frameHash);
      expect(bottom.scrollOffset.rows).toBe(
        Math.max(0, bottom.scrollExtent.height - bottom.contentRect.height),
      );

      await expect(renderer.user.keyboard("ArrowUp")).resolves.toMatchObject({
        ok: true,
        value: { handled: true },
      });
      await expect(renderer.user.idle()).resolves.toMatchObject({ ok: true });
      expect(harness.actionsSeen.at(-1)).toMatchObject({ key: "up", nodeId: SCROLL_NODE_ID });
      const reversedCommit = renderer.native.applied;
      expect(placementFor(reversedCommit).scrollOffset.rows).toBe(bottom.scrollOffset.rows - 1);
      expect(reversedCommit.geometry?.witness).toMatchObject({
        transaction: reversedCommit.transaction,
        sessionGeneration: reversedCommit.sessionGeneration,
        sceneRevision: reversedCommit.sceneRevision,
        rootEpoch: reversedCommit.rootEpoch,
        columns: reversedCommit.columns,
        rows: reversedCommit.rows,
      });
      expect(renderer.frame.frameId).toBe(reversedCommit.nativeFrame?.frameHash);
    } finally {
      renderer.dispose();
    }
  });
});
