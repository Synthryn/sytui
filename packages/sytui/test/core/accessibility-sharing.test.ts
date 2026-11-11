import { describe, expect, it } from "vitest";

import {
  createAccessibilitySnapshot,
  type AccessibilityProjectionInput,
  type AccessibilitySourceNode,
} from "../../src/core/accessibility.ts";

const STATE = Object.freeze({ checked: null, disabled: false, expanded: null, selected: false });

function node(id: bigint, name: string): AccessibilitySourceNode {
  return { id, name, parentId: null, role: "button", state: STATE };
}

function project(
  names: readonly string[],
  revision: bigint,
  previousSnapshot?: AccessibilityProjectionInput["previousSnapshot"],
) {
  const result = createAccessibilitySnapshot({
    focusedNodeId: null,
    fullResync: true,
    nodes: names.map((name, index) => node(BigInt(index + 1), name)),
    ...(previousSnapshot === undefined ? {} : { previousSnapshot }),
    revision,
    sessionGeneration: 1n,
  });
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

describe("accessibility snapshot sharing", () => {
  it("equals the snapshot built without a previous one and reuses equal records", () => {
    const first = project(["a", "b", "c"], 1n);
    const shared = project(["a", "x", "c"], 2n, first);

    expect(shared).toEqual(project(["a", "x", "c"], 2n));
    expect(shared.nodes[0]).toBe(first.nodes[0]);
    expect(shared.nodes[1]).not.toBe(first.nodes[1]);
    expect(shared.nodes[2]).toBe(first.nodes[2]);
    expect(shared.textualProjection[2]).toBe(first.textualProjection[2]);
    expect(Object.isFrozen(shared.nodes)).toBe(true);
  });

  it("reuses whole arrays when nothing changed but the revision", () => {
    const first = project(["a", "b"], 1n);
    const again = project(["a", "b"], 2n, first);

    expect(again.nodes).toBe(first.nodes);
    expect(again.textualProjection).toBe(first.textualProjection);
    expect(again.revision).toBe("2");
  });
});
