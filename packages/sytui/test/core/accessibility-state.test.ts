import { describe, expect, it } from "vitest";

import {
  createAccessibilitySnapshot,
  type AccessibilitySourceNode,
} from "../../src/core/accessibility.ts";

function project(state: AccessibilitySourceNode["state"]) {
  const result = createAccessibilitySnapshot({
    sessionGeneration: 1n,
    revision: 1n,
    focusedNodeId: null,
    nodes: [{ id: 1n, parentId: null, role: "checkbox", name: "All", state }],
  });
  if (!result.ok) throw new Error(result.error.code);
  return result.value.nodes[0]?.state;
}

describe("accessibility 0.7 state projection", () => {
  it("publishes mixed checked and the true-only flags", () => {
    expect(
      project({
        checked: "mixed",
        disabled: false,
        expanded: null,
        invalid: true,
        readOnly: true,
        required: true,
        selected: false,
      }),
    ).toEqual({
      checked: "mixed",
      disabled: false,
      expanded: null,
      invalid: true,
      readOnly: true,
      required: true,
      selected: false,
    });
  });

  it("omits false flags and a null pressed state so one canonical form remains", () => {
    expect(
      project({
        checked: false,
        disabled: false,
        expanded: null,
        invalid: false,
        pressed: null,
        readOnly: false,
        required: false,
        selected: false,
      }),
    ).toEqual({ checked: false, disabled: false, expanded: null, selected: false });
    expect(
      project({
        checked: null,
        disabled: false,
        expanded: null,
        pressed: "mixed",
        selected: false,
      }),
    ).toMatchObject({ pressed: "mixed" });
  });
});
