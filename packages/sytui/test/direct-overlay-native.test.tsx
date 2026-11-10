/** @jsxImportSource @sytui/react */
import { describe, expect, it } from "vitest";
import { CommandPalette } from "@sytui/react";
import {
  decodeSliceMutationCommit,
  encodeSliceMutationCommit,
  normalizeNativeOverlayGeometry,
  SLICE_PROTOCOL_REVISION,
} from "@sytui/jsx";
import { createNativeTestHarness } from "../../sytui-testing/src/index.ts";
import { createBridgeHarness, VIEWPORT } from "../../sytui-react/test/bridge-helpers.ts";
import { buildSnapshot } from "../src/direct-interaction-snapshot.ts";
import { directOverlayFollowup } from "../src/direct-overlay-followup.ts";
import { nativeEvidence } from "../src/native-input-boundary.ts";

function required<Value>(value: Value | null | undefined): Value {
  if (value === null || value === undefined) throw new Error("missing native overlay evidence");
  return value;
}

async function overlayEvidence(rootOverlay: boolean) {
  const native = createNativeTestHarness({ viewport: VIEWPORT });
  const h = createBridgeHarness();
  try {
    const palettes = (
      <>
        <CommandPalette open label="Commands" items={[{ id: "run", label: "Run command" }]} />
        <CommandPalette
          open
          label="Other commands"
          items={[{ id: "other", label: "Other command" }]}
        />
      </>
    );
    h.root.render(
      rootOverlay ? (
        palettes
      ) : (
        <view>
          <text>direct sibling</text>
          {palettes}
        </view>
      ),
    );
    const commit = required(h.take());
    let container = required([...commit.bridgeArtifacts.keys()][0]?.parent);
    while (container.parent !== null) container = container.parent;
    const artifacts = buildSnapshot(
      {
        top: container.children,
        mounted: (instance) => instance.emitted,
        bridges: commit.bridgeArtifacts,
        focused: null,
      },
      1n,
      1n,
    );
    const generations = new Map(
      decodeSliceMutationCommit(commit.encoded).operations.flatMap((op) =>
        op.kind === "create-root" || op.kind === "create-view" || op.kind === "create-text"
          ? [[op.handle.node, op.handle.generation.toString(10)] as const]
          : [],
      ),
    );
    const context = {
      sessionGeneration: "1",
      sceneRevision: "1",
      rootEpoch: "1",
      ...VIEWPORT,
      frame: "overlay",
      targetBindings: artifacts.targets.map(({ nodeId }) => ({
        publicNode: nodeId.toString(10),
        nativeNode: nodeId.toString(10),
        generation: required(generations.get(nodeId)),
      })),
      colorDepth: "ansi16" as const,
      noColor: true,
    };
    expect(native.commit({ bytes: commit.encoded, context }).accepted).toBe(true);
    const natural = required((await native.flush()).commits[0]?.applied);
    const followup = required(
      directOverlayFollowup({
        overlays: h.mounter.overlays().map((overlay) => ({ kind: "bridge" as const, overlay })),
        context,
        artifacts,
        emptyCommit: () =>
          encodeSliceMutationCommit({
            revision: SLICE_PROTOCOL_REVISION,
            operations: [{ kind: "commit", transaction: 1000n }],
          }),
        remember: () => undefined,
      })(natural),
    );
    expect(native.commit({ bytes: followup.bytes, context: followup.context }).accepted).toBe(true);
    const applied = required((await native.flush()).commits[0]?.applied);
    const geometry = normalizeNativeOverlayGeometry(
      required(applied.geometry),
      required(followup.nativeOverlayPlan),
    );
    const evidence = nativeEvidence(
      {
        acknowledged: true,
        transaction: applied.transaction,
        sessionGeneration: "1",
        sceneRevision: "1",
        rootEpoch: "1",
        viewport: VIEWPORT,
      },
      artifacts,
      geometry,
    );
    return { artifacts, hitRegions: required(evidence.hitRegions) };
  } finally {
    h.root.unmount();
    native.dispose();
  }
}

describe("direct bridge overlay interaction", () => {
  it.each([false, true])(
    "publishes native identities for every solved overlay target and owner (root=%s)",
    async (rootOverlay) => {
      const { artifacts, hitRegions } = await overlayEvidence(rootOverlay);
      const ids = new Set(artifacts.targets.map((target) => target.nodeId));
      expect(hitRegions.length).toBeGreaterThan(0);
      for (const region of hitRegions) {
        expect(ids.has(region.target.node)).toBe(true);
        expect(ids.has(region.owner.node)).toBe(true);
      }
      for (const name of ["Run command", "Other command"]) {
        const button = required(artifacts.accessibility.nodes.find((node) => node.name === name));
        expect(artifacts.focusOrder).toContain(BigInt(button.id));
        expect(hitRegions.some((region) => region.target.node === BigInt(button.id))).toBe(true);
      }
    },
  );
});
