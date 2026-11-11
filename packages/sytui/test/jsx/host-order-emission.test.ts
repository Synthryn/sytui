import { describe, expect, it } from "vitest";

import { createElement } from "../../src/jsx/elements.ts";
import { HostIdentityReconciler } from "../../src/jsx/host-identity.ts";
import type { SliceHandle, SliceMutation } from "../../src/jsx/mutation-slice.ts";
import type { UIElement } from "../../src/jsx/types.ts";

const handleId = (handle: SliceHandle): string =>
  `${String(handle.node)}:${String(handle.generation)}`;

/** Applies mutations with the native tree's child semantics (see crates/sytui-engine tree/traversal.rs). */
class NativeChildOrder {
  readonly children = new Map<string, string[]>();
  readonly parents = new Map<string, string>();
  readonly #texts = new Map<string, string>();

  list(parent: string): string[] {
    let children = this.children.get(parent);
    if (children === undefined) {
      children = [];
      this.children.set(parent, children);
    }
    return children;
  }

  text(handle: string): string {
    return this.#texts.get(handle) ?? "";
  }

  apply(operations: readonly SliceMutation[]): void {
    for (const operation of operations) this.#apply(operation);
  }

  #detach(child: string): void {
    const parent = this.parents.get(child);
    if (parent === undefined) return;
    const siblings = this.list(parent);
    siblings.splice(siblings.indexOf(child), 1);
    this.parents.delete(child);
  }

  #attach(parent: string, child: string, before?: string): void {
    this.#detach(child);
    const siblings = this.list(parent);
    const index = before === undefined ? siblings.length : siblings.indexOf(before);
    if (index < 0) throw new Error("before node is not attached to parent");
    siblings.splice(index, 0, child);
    this.parents.set(child, parent);
  }

  #apply(operation: SliceMutation): void {
    if (operation.kind === "create-text") {
      this.#texts.set(handleId(operation.handle), operation.text);
      this.#attach(handleId(operation.parent), handleId(operation.handle));
    } else if (operation.kind === "create-view") {
      this.#attach(handleId(operation.parent), handleId(operation.handle));
    } else if (operation.kind === "append") {
      this.#attach(handleId(operation.parent), handleId(operation.child));
    } else if (operation.kind === "insert-before") {
      this.#attach(
        handleId(operation.parent),
        handleId(operation.child),
        handleId(operation.before),
      );
    } else if (operation.kind === "remove") {
      this.#detach(handleId(operation.child));
    } else if (operation.kind === "delete") {
      this.#detach(handleId(operation.handle));
    }
  }
}

function keyed(key: string): UIElement {
  return createElement("text", { text: key }, undefined, key);
}

function row(keys: readonly string[]): UIElement {
  return createElement("view", {}, keys.map(keyed));
}

function subsetsInAnyOrder(keys: readonly string[]): string[][] {
  const result: string[][] = [[]];
  const extend = (prefix: string[], remaining: readonly string[]): void => {
    for (const key of remaining) {
      const next = [...prefix, key];
      result.push(next);
      extend(
        next,
        remaining.filter((candidate) => candidate !== key),
      );
    }
  };
  extend([], keys);
  return result;
}

function renderedOrder(native: NativeChildOrder, root: string): string[] {
  return native.list(root).map((child) => native.text(child));
}

describe("retained child order emission", () => {
  it("places siblings inserted ahead of retained siblings in element order", () => {
    const reconciler = new HostIdentityReconciler({ session: 3n });
    const native = new NativeChildOrder();
    const first = reconciler.reconcile(row(["Workspace", "Always"]));
    native.apply(first.batch.operations);
    const root = handleId(requiredRoot(first.handles));

    const second = reconciler.reconcile(row(["Deny", "Allow Once", "Workspace", "Always"]));
    native.apply(second.batch.operations);

    expect(renderedOrder(native, root)).toEqual(["Deny", "Allow Once", "Workspace", "Always"]);
  });

  it("matches element order for every keyed transition over four keys", () => {
    const sequences = subsetsInAnyOrder(["a", "b", "c", "d"]);
    for (const from of sequences) {
      for (const to of sequences) {
        const reconciler = new HostIdentityReconciler({ session: 5n });
        const native = new NativeChildOrder();
        const initial = reconciler.reconcile(row(from));
        native.apply(initial.batch.operations);
        const root = handleId(requiredRoot(initial.handles));
        native.apply(reconciler.reconcile(row(to)).batch.operations);
        expect(renderedOrder(native, root), `${from.join("")} -> ${to.join("")}`).toEqual(to);
      }
    }
  });
});

function requiredRoot(handles: ReadonlyMap<string, SliceHandle>): SliceHandle {
  const root = handles.get("root");
  if (root === undefined) throw new Error("missing root handle");
  return root;
}
