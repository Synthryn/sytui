import { useState, type ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Button, Card, type DirectCommit, type DirectInstance } from "@sytui/react";
import { createNativeTestHarness, type NativeTestHarness } from "../../sytui-testing/src/index.ts";
import {
  COLUMNS,
  ROWS,
  VIEWPORT,
  createBridgeHarness,
  decode,
  touched,
  wrapperOf,
} from "./bridge-helpers.ts";
import { MirrorTree } from "./direct-helpers.ts";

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

/** The native node standing for a mounted bridge wrapper. */
function nativeOf(wrapper: DirectInstance): bigint {
  if (wrapper.native === null) throw new Error("the bridge is not mounted");
  return wrapper.native.node;
}

const screen = (label: string, withButton = true): ReactElement => (
  <view>
    <text>head</text>
    {withButton ? <Button id={7n} label={label} commandId="go" onAction={onGo} /> : null}
    <Card label="info">body</Card>
    <text>tail</text>
  </view>
);
const screenWithLeaf = (text: string): ReactElement => (
  <view>
    <Button label="Idle" />
    <Card label="info">body</Card>
    <text>{text}</text>
  </view>
);

describe("legacy bridge under the direct root", () => {
  it("mounts catalogue subtrees in place in one coherent native commit", async () => {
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
      step.rowOf(nativeOf(instance)),
    );
    expect(rows).toEqual(rows.toSorted((left, right) => left - right));
    expect(new Set(rows).size).toBe(4);

    // A wrapper has no node of its own: each subtree root is a direct child of the wrapper's parent.
    const parents = new Map<bigint, bigint>();
    for (const op of operations) {
      if (op.kind === "create-view" || op.kind === "create-text")
        parents.set(op.handle.node, op.parent.node);
    }
    for (const wrapper of [buttonWrapper, cardWrapper]) {
      expect(created.has(wrapper.handle.node)).toBe(false);
      expect(parents.get(nativeOf(wrapper))).toBe(wrapper.parent?.handle.node);
    }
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
    expect(created.has(wrapper.handle.node)).toBe(false);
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
    // Fresh wrapper props with equal values do not re-lower the unchanged Card.
    expect(h.lowered.mock.calls.length).toBe(before + 1);
    const { all, created } = touched(operations);
    // Only the Button's nodes are touched; the Card, siblings and outer view see no operation.
    const subtree = new Set<bigint>();
    const parents = new Map<bigint, bigint>();
    for (const op of decode(mount)) {
      if (op.kind === "create-view" || op.kind === "create-text")
        parents.set(op.handle.node, op.parent.node);
    }
    for (const node of mounted.created) {
      for (let at: bigint | undefined = node; at !== undefined; at = parents.get(at)) {
        if (at === nativeOf(button)) subtree.add(node);
      }
    }
    for (const node of all) expect(subtree.has(node) || created.has(node)).toBe(true);
    expect(operations.some((op) => op.kind === "set-text" && op.text === "Run")).toBe(true);
    expect(update?.bridgeArtifacts.size).toBe(1);
    expect(update?.bridgeArtifacts.has(button)).toBe(true);
    const step = await apply(update);
    expect(step.output).toContain("Run");

    // Same props again: nothing changes, nothing is sent.
    h.root.render(screen("Run"));
    expect(h.take()).toBeNull();

    // The Card mounts once; only the Button's changed label causes an update.
    expect(h.usage.snapshot).toEqual({
      bridgeMounts: 2,
      bridgeUpdates: 1,
      rootFallbacks: 0,
      styleProps: 0,
      byComponent: { Button: 2, Card: 1 },
    });
  });

  it("does not lower unchanged wrappers when an unrelated intrinsic leaf updates", () => {
    const h = createBridgeHarness();
    h.root.render(screenWithLeaf("before"));
    h.take();
    h.lowered.mockClear();
    h.root.render(screenWithLeaf("after"));
    const update = h.take();
    expect(h.lowered).not.toHaveBeenCalled();
    expect(decode(update).some((op) => op.kind === "set-text" && op.text === "after")).toBe(true);
    expect(update?.bridgeArtifacts.size).toBe(0);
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

  it("deletes the native subtree when the catalogue component unmounts", async () => {
    const h = createBridgeHarness();
    h.root.render(screen("Go"));
    const mount = h.take();
    const mounted = await apply(mount);
    const { created } = touched(decode(mount));
    const button = wrapperOf(h, "Button");
    const parentNode = button.parent?.handle.node;
    const buttonRoot = nativeOf(button);
    let subtreeSize = 0;
    const parents = new Map<bigint, bigint>();
    for (const op of decode(mount)) {
      if (op.kind === "create-view" || op.kind === "create-text")
        parents.set(op.handle.node, op.parent.node);
    }
    for (const node of created) {
      for (let at: bigint | undefined = node; at !== undefined; at = parents.get(at)) {
        if (at === buttonRoot) {
          subtreeSize += 1;
          break;
        }
      }
    }

    h.root.render(screen("Go", false));
    const unmount = h.take();
    const operations = decode(unmount);
    expect(operations.map((op) => op.kind)).toEqual(["remove", "delete", "commit"]);
    expect(operations[1]).toMatchObject({ kind: "delete", handle: { node: buttonRoot } });
    expect(operations[0]).toMatchObject({ kind: "remove", parent: { node: parentNode } });
    expect(unmount?.bridgeArtifacts.size).toBe(0);
    expect(h.root.bridges.size).toBe(1);
    const step = await apply(unmount);
    expect(step.nodeCount).toBe(mounted.nodeCount - subtreeSize);
    expect(step.output).not.toContain("Go");
    expect(subtreeSize).toBeGreaterThan(0);
  });

  it("places a catalogue subtree mounted later at its position among the siblings", async () => {
    const h = createBridgeHarness();
    h.root.render(screen("Go", false));
    await apply(h.take());
    h.root.render(screen("Go"));
    const step = await apply(h.take());
    const button = wrapperOf(h, "Button");
    const card = wrapperOf(h, "Card");
    const children = button.parent?.children ?? [];
    expect(children.map((child) => child.type)).toEqual(["text", button.type, card.type, "text"]);
    const [head, , , tail] = children;
    if (head === undefined || tail === undefined) throw new Error("missing siblings");
    const rows = [head.handle.node, nativeOf(button), nativeOf(card), tail.handle.node].map(
      (node) => step.rowOf(node),
    );
    expect(rows).toEqual(rows.toSorted((left, right) => left - right));
    expect(new Set(rows).size).toBe(4);
  });

  it("disposes the whole tree, wrappers included", async () => {
    const h = createBridgeHarness();
    h.root.render(screen("Go"));
    await apply(h.take());
    const step = await apply(h.root.dispose());
    expect(step.nodeCount).toBe(0);
  });

  it("lowers a catalogue subtree again with its hover, pressed and focus state", async () => {
    const h = createBridgeHarness();
    h.root.render(
      <view>
        <Card label="a">
          <view id={9n} style={{ recipe: "stateful", interaction: { focusable: true } }}>
            <text>hi</text>
          </view>
        </Card>
        <Card label="b">body</Card>
      </view>,
    );
    const first = h.take();
    await apply(first);
    const [wrapper, other] = [...h.root.bridges];
    if (wrapper === undefined || other === undefined) throw new Error("expected two bridges");
    // The only focusable node of the first card is its stateful view.
    const target = first?.bridgeArtifacts.get(wrapper)?.interaction.focusOrder[0];
    if (target === undefined) throw new Error("no focusable target");
    const stateOf = (): ReturnType<typeof lastRequest>["styleState"] => lastRequest().styleState;
    const lastRequest = () => {
      const request = h.lowered.mock.calls.at(-1)?.[1];
      if (request === undefined) throw new Error("nothing was lowered");
      return request;
    };
    expect(stateOf()).toBeUndefined();

    // Nothing moved: nothing is lowered or sent.
    const before = h.lowered.mock.calls.length;
    expect(h.take()).toBeNull();
    expect(h.lowered.mock.calls.length).toBe(before);

    // Hovering restyles the owning card, and only it.
    const hover = h.take({ hoveredNode: target });
    expect(h.lowered.mock.calls.length).toBe(before + 1);
    expect(lastRequest().wrapper).toBe(wrapper);
    expect(stateOf()?.states["9"]?.hover).toBe(true);
    expect(decode(hover).some((op) => op.kind === "set-style")).toBe(true);
    await apply(hover);

    // Pressing and focusing reach the same subtree.
    h.take({ hoveredNode: target, activeNode: target });
    expect(stateOf()?.states["9"]?.active).toBe(true);
    h.take({ focusedNode: target });
    expect(stateOf()?.states["9"]?.focus).toBe(true);

    // Leaving restores the base style.
    const left = h.take({});
    expect(lastRequest().wrapper).toBe(wrapper);
    expect(stateOf()?.states["9"]?.focus).toBe(false);
    expect(decode(left).some((op) => op.kind === "set-style")).toBe(true);
    expect(h.lowered.mock.calls.slice(before).every((call) => call[1].wrapper === wrapper)).toBe(
      true,
    );
  });
});
