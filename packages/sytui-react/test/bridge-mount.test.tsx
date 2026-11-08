import { useState, type ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import {
  decodeSliceMutationCommit,
  lowerSemanticTreeWithMetadata,
  projectNativeTree,
  semanticArtifactsForScene,
  type SliceHandle,
  type SliceMutation,
} from "@sytui/jsx";
import {
  Button,
  Card,
  createBridgeMounter,
  createDirectRoot,
  createLegacyUsage,
  type BridgeLower,
  type DirectCommit,
  type DirectInstance,
  type DirectRoot,
  type LegacyUsage,
} from "@sytui/react";
import { createNativeTestHarness, type NativeTestHarness } from "../../sytui-testing/src/index.ts";
import { MirrorTree } from "./direct-helpers.ts";

const COLUMNS = 40;
const ROWS = 14;
const VIEWPORT = { columns: COLUMNS, rows: ROWS };

const lower: BridgeLower = (element, request) => {
  const projected = lowerSemanticTreeWithMetadata(element, {
    baseRevision: request.baseRevision,
    focusedNodeId: request.focusedNodeId,
    revision: request.revision,
    sessionGeneration: 1n,
    viewport: request.viewport,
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
    nativeRoot: projectNativeTree(projected.value.nativeRoot, undefined, {}, request.viewport),
  };
};

interface Harness {
  readonly root: DirectRoot;
  readonly usage: LegacyUsage;
  readonly lowered: Mock<BridgeLower>;
  take(): DirectCommit | null;
}

function createBridgeHarness(): Harness {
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
    legacyUsage: usage,
    onError: (error) => errors.push(error),
  });
  return {
    root,
    usage,
    lowered,
    take: () => {
      const commit = root.take({ viewport: VIEWPORT });
      expect(errors).toEqual([]);
      return commit;
    },
  };
}

function decode(commit: DirectCommit | null): readonly SliceMutation[] {
  if (commit === null) throw new Error("expected a commit");
  return decodeSliceMutationCommit(commit.encoded).operations;
}

/** Node ids the operations reference, and those they create. */
function touched(operations: readonly SliceMutation[]): { all: Set<bigint>; created: Set<bigint> } {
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

function wrapperOf(harness: Harness, name: string): DirectInstance {
  const found = [...harness.root.bridges].find((wrapper) => wrapper.props.componentName === name);
  if (found === undefined) throw new Error(`no ${name} bridge`);
  return found;
}

let native: NativeTestHarness;
let mirror: MirrorTree;
let frame = 0;

beforeEach(() => {
  native = createNativeTestHarness({ viewport: VIEWPORT });
  mirror = new MirrorTree();
  frame = 0;
});

afterEach(() => {
  native.dispose();
});

async function apply(commit: DirectCommit | null): Promise<{
  readonly nodeCount: number;
  readonly output: string;
  readonly rowOf: (node: bigint) => number;
}> {
  if (commit === null) throw new Error("expected a commit");
  frame += 1;
  const acknowledgement = native.commit({
    bytes: commit.encoded,
    context: {
      sessionGeneration: "1",
      sceneRevision: String(commit.revision),
      rootEpoch: "1",
      columns: COLUMNS,
      rows: ROWS,
      frame: `bridge-${String(frame)}`,
      colorDepth: "ansi16",
      noColor: true,
    },
  });
  expect(acknowledgement.accepted).toBe(true);
  mirror.apply(decode(commit));
  const drain = await native.flush();
  const applied = drain.commits[0]?.applied;
  const nodeCount = drain.commits[0]?.nodeCount;
  if (applied === undefined || nodeCount === undefined) throw new Error("native did not apply");
  return {
    nodeCount,
    output: new TextDecoder().decode(drain.output),
    rowOf(node) {
      const placement = applied.geometry?.placements.find(
        (candidate) => candidate.node === String(node),
      );
      if (placement === undefined) throw new Error(`no native placement for node ${String(node)}`);
      return placement.rect.row;
    },
  };
}

const onGo = vi.fn<() => void>();

const screen = (label: string, withButton = true): ReactElement => (
  <view>
    <text>head</text>
    {withButton ? <Button id={7n} label={label} commandId="go" onAction={onGo} /> : null}
    <Card label="info">body</Card>
    <text>tail</text>
  </view>
);

describe("legacy bridge under the direct root", () => {
  it("mounts catalogue subtrees under wrapper views in one coherent native commit", async () => {
    const h = createBridgeHarness();
    h.root.render(screen("Go"));
    const commit = h.take();
    const operations = decode(commit);
    const { created } = touched(operations);

    // One commit: creates precede the final commit op, and every parent exists by then.
    expect(operations.at(-1)?.kind).toBe("commit");
    expect(operations.filter((op) => op.kind === "commit")).toHaveLength(1);
    expect(operations.filter((op) => op.kind === "create-root")).toHaveLength(1);
    const step = await apply(commit);
    expect(step.nodeCount).toBe(created.size);
    expect(step.output).toContain("head");
    expect(step.output).toContain("Go");
    expect(step.output).toContain("body");
    expect(step.output).toContain("tail");

    // Document order: head, button, card, tail.
    const buttonWrapper = wrapperOf(h, "Button");
    const cardWrapper = wrapperOf(h, "Card");
    const head = [...h.root.bridges][0]?.parent?.children[0];
    const tail = buttonWrapper.parent?.children.at(-1);
    if (head === undefined || tail === undefined) throw new Error("missing siblings");
    expect(buttonWrapper.parent?.children.map((child) => child.type)).toEqual([
      "text",
      buttonWrapper.type,
      cardWrapper.type,
      "text",
    ]);
    const rows = [head, buttonWrapper, cardWrapper, tail].map((instance) =>
      step.rowOf(instance.handle.node),
    );
    expect(rows).toEqual(rows.toSorted((left, right) => left - right));
    expect(new Set(rows).size).toBe(4);

    // The subtrees hang under their wrappers in the shared id space.
    const parents = new Map<bigint, bigint>();
    for (const op of operations) {
      if (op.kind === "create-view" || op.kind === "create-text")
        parents.set(op.handle.node, op.parent.node);
    }
    const under = (wrapper: DirectInstance): number =>
      [...created].filter((node) => {
        for (let at = parents.get(node); at !== undefined; at = parents.get(at)) {
          if (at === wrapper.handle.node) return true;
        }
        return false;
      }).length;
    expect(under(buttonWrapper)).toBeGreaterThan(0);
    expect(under(cardWrapper)).toBeGreaterThan(0);
    expect(h.root.bridges.size).toBe(2);
  });

  it("emits a command target for the Button on its native node id", () => {
    const h = createBridgeHarness();
    h.root.render(screen("Go"));
    const commit = h.take();
    const { created } = touched(decode(commit));
    const wrapper = wrapperOf(h, "Button");
    const artifacts = commit?.bridgeArtifacts.get(wrapper);
    if (artifacts === undefined) throw new Error("no Button artifacts");

    const [target] = artifacts.interaction.commandTargets;
    if (target === undefined) throw new Error("no command target");
    expect(created.has(target.nodeId)).toBe(true);
    expect(target.nodeId).not.toBe(wrapper.handle.node);
    expect(artifacts.interaction.targets.some((entry) => entry.nodeId === target.nodeId)).toBe(
      true,
    );
    expect(artifacts.interaction.focusOrder).toContain(target.nodeId);
    for (const entry of artifacts.interaction.targets) expect(created.has(entry.nodeId)).toBe(true);
    for (const accessible of artifacts.accessibility.nodes) {
      expect(created.has(BigInt(accessible.id))).toBe(true);
    }
    expect(artifacts.accessibility.nodes.some((node) => node.role === "button")).toBe(true);
    // The Card has no commands but still publishes its own subtree.
    expect(commit?.bridgeArtifacts.size).toBe(2);
    expect(commit?.interaction?.updated).toBe(2);
  });

  it("sends only the changed subtree's operations when a catalogue prop changes", async () => {
    const h = createBridgeHarness();
    h.root.render(screen("Go"));
    const mount = h.take();
    const mounted = touched(decode(mount));
    await apply(mount);
    const button = wrapperOf(h, "Button");
    const before = h.lowered.mock.calls.length;

    h.root.render(screen("Run"));
    const update = h.take();
    const operations = decode(update);
    // React hands every catalogue wrapper fresh props, so both subtrees lower again...
    expect(h.lowered.mock.calls.length).toBe(before + 2);
    const { all, created } = touched(operations);
    // ...but only the Button's nodes are touched; the Card, siblings and outer view see no operation.
    const subtree = new Set<bigint>();
    const parents = new Map<bigint, bigint>();
    for (const op of decode(mount)) {
      if (op.kind === "create-view" || op.kind === "create-text")
        parents.set(op.handle.node, op.parent.node);
    }
    for (const node of mounted.created) {
      for (let at: bigint | undefined = node; at !== undefined; at = parents.get(at)) {
        if (at === button.handle.node) subtree.add(node);
      }
    }
    subtree.delete(button.handle.node);
    for (const node of all) expect(subtree.has(node) || created.has(node)).toBe(true);
    expect(operations.some((op) => op.kind === "set-text" && op.text === "Run")).toBe(true);
    expect(update?.bridgeArtifacts.size).toBe(1);
    expect(update?.bridgeArtifacts.has(button)).toBe(true);
    const step = await apply(update);
    expect(step.output).toContain("Run");

    // Same props again: nothing changes, nothing is sent.
    h.root.render(screen("Run"));
    expect(h.take()).toBeNull();

    // Two wrappers mounted, then lowered again by each of the two later renders.
    expect(h.usage.snapshot).toEqual({
      bridgeMounts: 2,
      bridgeUpdates: 4,
      rootFallbacks: 0,
      styleProps: 0,
      byComponent: { Button: 3, Card: 3 },
    });
  });

  it("relowers only the owning wrapper when an intrinsic leaf inside a catalogue component changes", () => {
    const h = createBridgeHarness();
    const counter: { set: (count: number) => void } = { set: () => undefined };
    function Counter(): ReactElement {
      const [count, set] = useState(0);
      counter.set = set;
      return <text>{`count ${String(count)}`}</text>;
    }
    h.root.render(
      <view>
        <Button label="Idle" />
        <Card label="counter">
          <Counter />
        </Card>
      </view>,
    );
    const mount = h.take();
    expect(decode(mount).some((op) => op.kind === "create-text" && op.text === "count 0")).toBe(
      true,
    );
    const calls = h.lowered.mock.calls.length;
    h.root.flushSync(() => counter.set(1));
    const update = h.take();
    expect(h.lowered.mock.calls.length).toBe(calls + 1);
    expect(h.lowered.mock.calls.at(-1)?.[1].wrapper).toBe(wrapperOf(h, "Card"));
    const operations = decode(update);
    expect(operations.map((op) => op.kind)).toEqual(["set-text", "commit"]);
    expect(operations[0]).toMatchObject({ kind: "set-text", text: "count 1" });
    // The leaf is not an interaction change, so nothing is republished.
    expect(update?.bridgeArtifacts.size).toBe(0);
  });

  it("deletes the wrapper's whole native subtree when the catalogue component unmounts", async () => {
    const h = createBridgeHarness();
    h.root.render(screen("Go"));
    const mount = h.take();
    const mounted = await apply(mount);
    const { created } = touched(decode(mount));
    const button = wrapperOf(h, "Button");
    const parentNode = button.parent?.handle.node;
    let subtreeSize = 0;
    const parents = new Map<bigint, bigint>();
    for (const op of decode(mount)) {
      if (op.kind === "create-view" || op.kind === "create-text")
        parents.set(op.handle.node, op.parent.node);
    }
    for (const node of created) {
      for (let at: bigint | undefined = node; at !== undefined; at = parents.get(at)) {
        if (at === button.handle.node) {
          subtreeSize += 1;
          break;
        }
      }
    }

    h.root.render(screen("Go", false));
    const unmount = h.take();
    const operations = decode(unmount);
    expect(operations.map((op) => op.kind)).toEqual(["remove", "delete", "commit"]);
    expect(operations[1]).toMatchObject({ kind: "delete", handle: button.handle });
    expect(operations[0]).toMatchObject({ kind: "remove", parent: { node: parentNode } });
    expect(unmount?.bridgeArtifacts.size).toBe(0);
    expect(h.root.bridges.size).toBe(1);
    const step = await apply(unmount);
    expect(step.nodeCount).toBe(mounted.nodeCount - subtreeSize);
    expect(step.output).not.toContain("Go");
    expect(subtreeSize).toBeGreaterThan(1);
  });

  it("disposes the whole tree, wrappers included", async () => {
    const h = createBridgeHarness();
    h.root.render(screen("Go"));
    await apply(h.take());
    const step = await apply(h.root.dispose());
    expect(step.nodeCount).toBe(0);
  });
});
