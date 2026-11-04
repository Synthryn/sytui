import { describe, expect, it } from "vitest";
import { VirtualizationController } from "@sytui/controllers";
import { ScrollArea, Text } from "@sytui/ui";
import { type SytuiMeasuredScroll, type SytuiMeasuredScrollLookup } from "../src/index.ts";
import { registerLoadedNativeSession } from "../../sytui-host-node/src/native.ts";
import { appOptions, TestInput, TestOutput } from "./public-facade-fixtures.tsx";
import { FramedFakeNativeSession } from "./native-facade-fixtures.ts";
import { createSourceApp } from "../src/host-app.ts";
import { createTestFrameSource } from "./support/frame-producer.ts";

interface MeasuredScrollEvidence {
  readonly measured: Array<SytuiMeasuredScroll | null>;
  readonly foreign: Array<SytuiMeasuredScroll | null>;
  readonly lookups: SytuiMeasuredScrollLookup[];
}

function measuredScrollSource(
  controller: VirtualizationController,
  evidence: MeasuredScrollEvidence,
) {
  return createTestFrameSource({
    initialState: { label: "first" },
    render: (state, context) => {
      const lookup = context?.measuredScrollFor ?? (() => null);
      const measured = lookup("211");
      if (measured !== null) evidence.lookups.push(lookup);
      evidence.measured.push(measured);
      evidence.foreign.push(lookup("212"));
      return ScrollArea({
        id: 211n,
        controller,
        measuredScroll: measuredScrollProps(controller, measured),
        children: Text({ text: state.label }),
      });
    },
  });
}

function measuredScrollProps(
  controller: VirtualizationController,
  measured: SytuiMeasuredScroll | null,
): NonNullable<Parameters<typeof ScrollArea>[0]["measuredScroll"]> | undefined {
  if (measured === null) return undefined;
  return { controller, ...measured };
}

function requireMeasured(value: SytuiMeasuredScroll | null | undefined): SytuiMeasuredScroll {
  if (value === null || value === undefined) throw new Error("measured scroll was unavailable");
  return value;
}

function requireLookup(value: SytuiMeasuredScrollLookup | undefined): SytuiMeasuredScrollLookup {
  if (value === undefined) throw new Error("measured scroll lookup was unavailable");
  return value;
}

function requirePlacement(
  commit: SytuiMeasuredScroll["commit"],
): NonNullable<NonNullable<SytuiMeasuredScroll["commit"]["geometry"]>["placements"][number]> {
  const placement = commit.geometry?.placements.find((item) => item.node === "211");
  if (placement === undefined) throw new Error("measured target placement was not retained");
  return placement;
}

describe("public measured scroll render context", () => {
  it("pairs only a current applied witness with its public generation-bound target", async () => {
    const session = new FramedFakeNativeSession();
    registerLoadedNativeSession(session);
    const controller = new VirtualizationController({ itemCount: 20, viewportSize: 4, offset: 9 });
    const evidence: MeasuredScrollEvidence = { measured: [], foreign: [], lookups: [] };
    const source = measuredScrollSource(controller, evidence);
    const app = createSourceApp({
      ...appOptions(new TestInput(), new TestOutput(), { nativeSession: session }),
      source,
    });

    try {
      await app.start();
      await app.whenIdle();
      const commitsBeforeUpdate = session.commits.length;
      source.updateState((state) => ({ label: `${state.label}!` }));
      await app.whenIdle();

      expect(evidence.measured.some((value) => value === null)).toBe(true);
      expect(evidence.foreign).toEqual(evidence.foreign.map(() => null));
      expect(session.commits.length - commitsBeforeUpdate).toBeLessThanOrEqual(2);
      // A lookup kept past its frame follows the latest accepted commit.
      const retained = requireMeasured(requireLookup(evidence.lookups.at(0))("211"));
      expect(retained.commit.transaction).not.toBe(
        requireMeasured(evidence.measured.at(-1)).commit.transaction,
      );
      expect(retained.target.node).toBe("211");

      const measured = requireMeasured(evidence.measured.at(-1));
      const witness = measured.commit.geometry?.witness;
      expect(witness).toMatchObject({
        transaction: measured.commit.transaction,
        sessionGeneration: measured.commit.sessionGeneration,
        sceneRevision: measured.commit.sceneRevision,
        rootEpoch: measured.commit.rootEpoch,
        columns: measured.commit.columns,
        rows: measured.commit.rows,
      });
      const placement = requirePlacement(measured.commit);
      expect(measured.target).toEqual({
        node: placement.node,
        generation: placement.generation,
        nativeNode: placement.nativeNode,
      });
    } finally {
      await app.dispose();
      expect(session.isDisposed()).toBe(false);
      session.dispose();
    }
  });
});
