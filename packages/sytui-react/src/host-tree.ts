import { MAX_CHILDREN, MAX_DEPTH, ReactHostError } from "./host-props.ts";
import type { ReactHostNode, ReactHostParent, ReactHostRoot } from "./host-types.ts";

interface TreeValidationFrame {
  readonly node: ReactHostNode;
  readonly parent: ReactHostParent;
  readonly exit: boolean;
}

/** Validate detached subtrees after React's bottom-up construction. */
function validateTree(root: ReactHostRoot): void {
  if (root.children.length > MAX_CHILDREN) {
    throw new ReactHostError("child count exceeds the adapter limit");
  }
  const heights = new Map<ReactHostNode, number>();
  const seen = new Set<ReactHostNode>();
  const active = new Set<ReactHostNode>();
  const stack: TreeValidationFrame[] = [];
  for (let index = root.children.length - 1; index >= 0; index -= 1) {
    const node = root.children[index];
    if (node === undefined) continue;
    stack.push({ node, parent: root, exit: false });
  }

  while (stack.length > 0) {
    const frame = stack.pop();
    if (frame === undefined) continue;
    const { node, parent, exit } = frame;
    if (exit) {
      active.delete(node);
      let height = node.kind === "element" ? 1 : 0;
      if (node.kind === "element") {
        for (const child of node.children) {
          const childHeight = heights.get(child);
          if (childHeight === undefined) throw new ReactHostError("tree validation is incomplete");
          height = Math.max(height, childHeight + 1);
        }
      }
      heights.set(node, height);
      continue;
    }
    if (node.parent !== parent) throw new ReactHostError("tree parent links are inconsistent");
    if (active.has(node)) throw new ReactHostError("tree contains a cycle");
    if (seen.has(node)) throw new ReactHostError("tree contains a duplicate node");
    seen.add(node);
    active.add(node);
    stack.push({ node, parent, exit: true });
    if (node.kind !== "element") continue;
    if (node.children.length > MAX_CHILDREN) {
      throw new ReactHostError("child count exceeds the adapter limit");
    }
    for (let index = node.children.length - 1; index >= 0; index -= 1) {
      const child = node.children[index];
      if (child === undefined) continue;
      stack.push({ node: child, parent: node, exit: false });
    }
  }

  const ancestry: Array<{ readonly node: ReactHostNode; readonly depth: number }> = [];
  for (let index = root.children.length - 1; index >= 0; index -= 1) {
    const node = root.children[index];
    if (node !== undefined) ancestry.push({ node, depth: 0 });
  }
  while (ancestry.length > 0) {
    const entry = ancestry.pop();
    if (entry === undefined) continue;
    const { node, depth } = entry;
    const nextDepth = depth + (node.kind === "element" ? 1 : 0);
    const height = heights.get(node);
    if (height === undefined || nextDepth > MAX_DEPTH || depth + height > MAX_DEPTH) {
      throw new ReactHostError("tree depth exceeds the adapter limit");
    }
    if (node.kind !== "element") continue;
    for (let index = node.children.length - 1; index >= 0; index -= 1) {
      const child = node.children[index];
      if (child !== undefined) ancestry.push({ node: child, depth: nextDepth });
    }
  }
}

export { validateTree };
