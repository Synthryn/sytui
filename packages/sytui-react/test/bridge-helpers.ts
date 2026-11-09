import { vi, expect, type Mock } from "vitest";
import { DEFAULT_THEME } from "@sytui/core";
import {
  decodeSliceMutationCommit,
  lowerSemanticTreeWithMetadata,
  projectNativeTree,
  semanticArtifactsForScene,
  type SliceHandle,
  type SliceMutation,
} from "@sytui/jsx";
import {
  createBridgeMounter,
  createDirectRoot,
  createLegacyUsage,
  type BridgeLower,
  type BridgeMounter,
  type ClassPolicy,
  type DirectCommit,
  type DirectInstance,
  type DirectRoot,
  type LegacyUsage,
} from "@sytui/react";

export const COLUMNS = 40;
export const ROWS = 14;
export const VIEWPORT = { columns: COLUMNS, rows: ROWS };

/** A recipe whose paint changes on hover, focus and press, for state-dependent lowering. */
const THEME = {
  ...DEFAULT_THEME,
  id: "bridge-test",
  recipes: {
    ...DEFAULT_THEME.recipes,
    stateful: {
      base: { paint: { foreground: "white" } },
      variants: [
        { when: { state: { hover: true } }, style: { paint: { foreground: "red" } } },
        { when: { state: { active: true } }, style: { paint: { foreground: "yellow" } } },
        { when: { state: { focus: true } }, style: { paint: { foreground: "green" } } },
      ],
    },
  },
};

export const lower: BridgeLower = (element, request) => {
  const projected = lowerSemanticTreeWithMetadata(element, {
    baseRevision: request.baseRevision,
    focusedNodeId: request.focusedNodeId,
    revision: request.revision,
    sessionGeneration: 1n,
    theme: THEME,
    viewport: request.viewport,
    ...(request.styleState === undefined ? {} : { styleState: request.styleState }),
  });
  if (!projected.ok) throw new Error(projected.error.code);
  const semantic = semanticArtifactsForScene(
    projected.value.scene,
    request.focusedNodeId,
    projected.value.syntheticNodeIds,
    projected.value.overlayInvokers,
    projected.value.pointerFocusOptOuts,
  );
  if (!semantic.ok) throw new Error(semantic.error.code);
  return {
    projection: projected.value,
    artifacts: semantic.value,
    nativeRoot: projectNativeTree(projected.value.nativeRoot, THEME, {}, request.viewport),
  };
};

/** Native node ids of the committed host style state. */
export interface HostStyleNodes {
  readonly focusedNode?: bigint | null;
  readonly hoveredNode?: bigint | null;
  readonly activeNode?: bigint | null;
}

export interface Harness {
  readonly root: DirectRoot;
  readonly usage: LegacyUsage;
  readonly lowered: Mock<BridgeLower>;
  readonly mounter: BridgeMounter;
  take(state?: HostStyleNodes): DirectCommit | null;
}

export function createBridgeHarness(classPolicy?: ClassPolicy): Harness {
  let node = 1n;
  let transaction = 1n;
  const nodeAllocator = {
    next: (): SliceHandle => ({ session: 1n, node: node++, generation: 1n }),
  };
  const transactionAllocator = { allocate: (): bigint => transaction++ };
  const usage = createLegacyUsage();
  const errors: unknown[] = [];
  const lowered = vi.fn<BridgeLower>(lower);
  const commands = new WeakMap<object, string>();
  const bridgeMounter = createBridgeMounter({
    nodeAllocator,
    transactionAllocator,
    lower: lowered,
    // One command per action owner, as the host's registry does.
    resolveAction: (owner) => {
      let id = commands.get(owner);
      if (id === undefined) {
        id = `test/action/${String(transaction++)}`;
        commands.set(owner, id);
      }
      return id;
    },
    legacyUsage: usage,
  });
  const root = createDirectRoot({
    nodeAllocator,
    transactionAllocator,
    bridgeMounter,
    classPolicy,
    legacyUsage: usage,
    onError: (error) => errors.push(error),
  });
  return {
    root,
    mounter: bridgeMounter,
    usage,
    lowered,
    take: (state = {}) => {
      const commit = root.take({ viewport: VIEWPORT, ...state });
      expect(errors).toEqual([]);
      return commit;
    },
  };
}

export function decode(commit: DirectCommit | null): readonly SliceMutation[] {
  if (commit === null) throw new Error("expected a commit");
  return decodeSliceMutationCommit(commit.encoded).operations;
}

/** Node ids the operations reference, and those they create. */
export function touched(operations: readonly SliceMutation[]): {
  all: Set<bigint>;
  created: Set<bigint>;
} {
  const all = new Set<bigint>();
  const created = new Set<bigint>();
  for (const op of operations) {
    if ("handle" in op) all.add(op.handle.node);
    if ("parent" in op) all.add(op.parent.node);
    if ("child" in op) all.add(op.child.node);
    if (op.kind === "create-root" || op.kind === "create-view" || op.kind === "create-text") {
      created.add(op.handle.node);
    }
  }
  return { all, created };
}

export function wrapperOf(harness: Harness, name: string): DirectInstance {
  const found = [...harness.root.bridges].find((wrapper) => wrapper.props.componentName === name);
  if (found === undefined) throw new Error(`no ${name} bridge`);
  return found;
}
