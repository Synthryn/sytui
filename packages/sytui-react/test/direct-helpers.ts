import { decodeSliceMutationCommit, type SliceHandle, type SliceMutation } from "@sytui/jsx";
import {
  createDirectRoot,
  type ClassPolicy,
  type DirectCommit,
  type DirectRoot,
  type InteractionGraph,
  type LegacyUsage,
} from "@sytui/react";

export interface DirectHarness {
  readonly root: DirectRoot;
  readonly errors: unknown[];
  /** Takes the pending commit; null when React changed nothing. */
  take(): DirectCommit | null;
  /** Readable op lines; nodes are named n1, n2, ... by first appearance, stable across commits. */
  lines(commit: DirectCommit | null): string[];
}

export function createHarness(
  options: {
    classPolicy?: ClassPolicy;
    interactionGraph?: InteractionGraph;
    legacyUsage?: LegacyUsage;
  } = {},
): DirectHarness {
  let node = 1n;
  let transaction = 1n;
  const errors: unknown[] = [];
  const root = createDirectRoot({
    nodeAllocator: { next: (): SliceHandle => ({ session: 1n, node: node++, generation: 1n }) },
    transactionAllocator: { allocate: (): bigint => transaction++ },
    onError: (error) => errors.push(error),
    ...options,
  });
  const names = new Map<bigint, string>();
  const name = (handle: SliceHandle): string => {
    let label = names.get(handle.node);
    if (label === undefined) {
      label = `n${String(names.size + 1)}`;
      names.set(handle.node, label);
    }
    return label;
  };
  return {
    root,
    errors,
    take: () => {
      const commit = root.take({ viewport: { columns: 80, rows: 24 } });
      // Name nodes when they are created, so later commits read the same labels.
      if (commit !== null) {
        for (const op of decode(commit)) {
          if (op.kind === "create-root" || op.kind === "create-view" || op.kind === "create-text") {
            name(op.handle);
          }
        }
      }
      return commit;
    },
    lines: (commit) => describe(decode(commit), name),
  };
}

export function decode(commit: DirectCommit | null): readonly SliceMutation[] {
  if (commit === null) throw new Error("expected a commit");
  return decodeSliceMutationCommit(commit.encoded).operations;
}

function mirrorNode(handle: SliceHandle): string {
  return `#${String(handle.node)}`;
}

function value(property: Extract<SliceMutation, { kind: "set-property" }>["value"]): string {
  switch (property.kind) {
    case "bool":
    case "integer":
    case "text":
      return String(property.value);
    case "bytes":
    case "gradient":
    case "shadow":
      return property.kind;
  }
}

/** One readable line per operation, so op streams can be pinned as plain text. */
export function describe(
  operations: readonly SliceMutation[],
  node: (handle: SliceHandle) => string,
): string[] {
  return operations.map((op) => {
    switch (op.kind) {
      case "create-root":
        return `create-root ${node(op.handle)}`;
      case "create-view":
        return `create-view ${node(op.handle)} in ${node(op.parent)}`;
      case "create-text":
        return `create-text ${node(op.handle)} in ${node(op.parent)} ${JSON.stringify(op.text)}`;
      case "set-text":
        return `set-text ${node(op.handle)} ${JSON.stringify(op.text)}`;
      case "set-style-classes":
        return `classes ${node(op.handle)} ${JSON.stringify(op.source)}`;
      case "set-property":
        return `prop ${node(op.handle)} ${op.name}=${value(op.value)}`;
      case "remove-property":
        return `unprop ${node(op.handle)} ${op.name}`;
      case "append":
        return `append ${node(op.child)} to ${node(op.parent)}`;
      case "insert-before":
        return `insert ${node(op.child)} in ${node(op.parent)} before ${node(op.before)}`;
      case "remove":
        return `remove ${node(op.child)} from ${node(op.parent)}`;
      case "delete":
        return `delete ${node(op.handle)}`;
      case "commit":
        return `commit ${String(op.transaction)}`;
      case "callback-token":
      case "delete-text":
      case "insert-text":
      case "remove-style":
      case "set-custom-paint":
      case "set-style":
      case "set-style-authoring":
      case "set-style-authoring-theme":
      case "set-style-parameter":
        return op.kind;
    }
  });
}

/** A native tree rebuilt from operations, to compare with the React tree. */
export class MirrorTree {
  readonly #nodes = new Map<
    string,
    {
      kind: string;
      text: string | null;
      classes: string;
      children: string[];
      parent: string | null;
    }
  >();
  #root: string | null = null;

  apply(operations: readonly SliceMutation[]): void {
    for (const op of operations) {
      switch (op.kind) {
        case "create-root":
          this.#root = mirrorNode(op.handle);
          this.#nodes.set(this.#root, {
            kind: "root",
            text: null,
            classes: "",
            children: [],
            parent: null,
          });
          break;
        case "create-view":
        case "create-text":
          this.#nodes.set(mirrorNode(op.handle), {
            kind: op.kind === "create-view" ? "view" : "text",
            text: op.kind === "create-text" ? op.text : null,
            classes: "",
            children: [],
            parent: null,
          });
          this.#link(op.parent, op.handle, null);
          break;
        case "set-text":
          this.#get(op.handle).text = op.text;
          break;
        case "set-style-classes":
          this.#get(op.handle).classes = op.source;
          break;
        case "append":
          this.#link(op.parent, op.child, null);
          break;
        case "insert-before":
          this.#link(op.parent, op.child, op.before);
          break;
        case "remove":
          this.#unlink(op.child);
          break;
        case "delete":
          this.#nodes.delete(mirrorNode(op.handle));
          break;
        case "callback-token":
        case "commit":
        case "delete-text":
        case "insert-text":
        case "remove-property":
        case "remove-style":
        case "set-custom-paint":
        case "set-property":
        case "set-style":
        case "set-style-authoring":
        case "set-style-authoring-theme":
        case "set-style-parameter":
          break;
      }
    }
  }

  /** `view{classes}[...]` / `text("...")`, in tree order. */
  dump(): string {
    const walk = (key: string): string => {
      const entry = this.#nodes.get(key);
      if (entry === undefined) throw new Error(`dangling node ${key}`);
      const label = entry.kind === "text" ? `text(${JSON.stringify(entry.text)})` : entry.kind;
      const classes = entry.classes === "" ? "" : `.${entry.classes}`;
      const children = entry.kind === "text" ? "" : `[${entry.children.map(walk).join(",")}]`;
      return `${label}${classes}${children}`;
    };
    if (this.#root === null) throw new Error("no root");
    return walk(this.#root);
  }

  #get(handle: SliceHandle): { text: string | null; classes: string } {
    const entry = this.#nodes.get(mirrorNode(handle));
    if (entry === undefined) throw new Error(`unknown node ${mirrorNode(handle)}`);
    return entry;
  }

  #unlink(handle: SliceHandle): void {
    const key = mirrorNode(handle);
    const entry = this.#nodes.get(key);
    if (entry === undefined) throw new Error(`unknown node ${key}`);
    if (entry.parent === null) return;
    const parent = this.#nodes.get(entry.parent);
    if (parent !== undefined) parent.children = parent.children.filter((child) => child !== key);
    entry.parent = null;
  }

  #link(parent: SliceHandle, child: SliceHandle, before: SliceHandle | null): void {
    this.#unlink(child);
    const parentKey = mirrorNode(parent);
    const target = this.#nodes.get(parentKey);
    const entry = this.#nodes.get(mirrorNode(child));
    if (target === undefined || entry === undefined) throw new Error("link on a missing node");
    const index = before === null ? -1 : target.children.indexOf(mirrorNode(before));
    if (before !== null && index < 0) throw new Error("insert before a node that is not a child");
    if (index < 0) target.children.push(mirrorNode(child));
    else target.children.splice(index, 0, mirrorNode(child));
    entry.parent = parentKey;
  }
}
