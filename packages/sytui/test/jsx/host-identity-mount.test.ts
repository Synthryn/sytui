import { describe, expect, it } from "vitest";

import { createElement } from "../../src/jsx/elements.ts";
import { HostIdentityReconciler } from "../../src/jsx/host-identity.ts";
import { decodeSliceMutationCommit } from "../../src/jsx/host-identity-commit.ts";
import type { SliceHandle } from "../../src/jsx/mutation-slice.ts";

function tree(label: string) {
  return createElement("view", {}, [
    createElement("text", { text: label }, undefined, "a"),
    createElement("text", { text: "fixed" }, undefined, "b"),
  ]);
}

function operationsOf(encoded: Uint8Array) {
  return decodeSliceMutationCommit(encoded).operations;
}

type Operation = ReturnType<typeof operationsOf>[number];

function viewHandles(operations: readonly Operation[]): SliceHandle[] {
  return operations.flatMap((op) => (op.kind === "create-view" ? [op.handle] : []));
}

function textParents(operations: readonly Operation[]): SliceHandle[] {
  return operations.flatMap((op) => (op.kind === "create-text" ? [op.parent] : []));
}

describe("HostIdentityReconciler mounted under an existing node", () => {
  const parent: SliceHandle = { session: 7n, node: 41n, generation: 1n };

  it("parents the root record under the mount point and creates no root", () => {
    const reconciler = new HostIdentityReconciler({ mount: { parent } });
    const operations = operationsOf(reconciler.reconcile(tree("one")).encoded);
    expect(operations.some((op) => op.kind === "create-root")).toBe(false);
    expect(operations[0]).toMatchObject({ kind: "create-view", parent });
    const rootHandle = viewHandles(operations)[0];
    expect(textParents(operations)).toEqual([rootHandle, rootHandle]);
  });

  it("updates in place and replaces a root whose kind changed under the same parent", () => {
    const reconciler = new HostIdentityReconciler({ mount: { parent } });
    reconciler.reconcile(tree("one"));
    const update = operationsOf(reconciler.reconcile(tree("two")).encoded);
    expect(update.map((op) => op.kind)).toEqual(["set-text", "commit"]);

    const replaced = operationsOf(
      reconciler.reconcile(createElement("text", { text: "plain" })).encoded,
    );
    expect(replaced.map((op) => op.kind)).toEqual(["delete", "create-text", "commit"]);
    expect(replaced[1]).toMatchObject({ kind: "create-text", parent });
  });

  it("deletes the mounted root, not the mount point, on dispose", () => {
    const reconciler = new HostIdentityReconciler({ mount: { parent } });
    const created = operationsOf(reconciler.reconcile(tree("one")).encoded);
    const rootHandle = viewHandles(created)[0];
    expect(operationsOf(reconciler.dispose().encoded)[0]).toEqual({
      kind: "delete",
      handle: rootHandle,
    });
  });
});

describe("HostIdentityReconciler node allocator", () => {
  it("takes node ids and sessions from the shared allocator and never reuses them", () => {
    let next = 100n;
    const issued: bigint[] = [];
    const nodeAllocator = {
      next: (): SliceHandle => {
        issued.push(next);
        return { session: 9n, node: next++, generation: 1n };
      },
    };
    const reconciler = new HostIdentityReconciler({ nodeAllocator });
    const first = reconciler.reconcile(tree("one"));
    expect([...first.handles.values()].map((handle) => handle.node)).toEqual([100n, 101n, 102n]);
    expect([...first.handles.values()].every((handle) => handle.session === 9n)).toBe(true);

    // Sibling removal then re-add takes a fresh id instead of recycling one.
    reconciler.reconcile(createElement("view", {}, [createElement("text", { text: "x" })]));
    const again = reconciler.reconcile(tree("two"));
    expect(Math.min(...[...again.handles.values()].map((handle) => Number(handle.node)))).toBe(100);
    expect(new Set(issued).size).toBe(issued.length);
  });
});
