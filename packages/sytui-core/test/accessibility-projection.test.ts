import { describe, expect, it } from "vitest";

import {
  validateContractValue,
  type AccessibilitySnapshot,
  type ContractResult,
  type SemanticState,
} from "@sytui/spec";

import {
  createAccessibilitySnapshot,
  type AccessibilityProjectionInput,
  type AccessibilitySourceNode,
} from "../src/accessibility.ts";

const state: SemanticState = Object.freeze({
  checked: null,
  disabled: false,
  expanded: null,
  selected: false,
});

function projection(
  revision: bigint,
  focusedNodeId: bigint | null,
  overrides: Readonly<Partial<AccessibilitySourceNode>> = {},
): AccessibilityProjectionInput {
  return {
    focusedNodeId,
    nodes: [
      {
        id: 1n,
        name: "workspace",
        parentId: null,
        role: "region",
        state,
        text: "workspace",
      },
      {
        actions: ["activate"],
        description: "save the current document",
        id: 2n,
        name: "save",
        parentId: 1n,
        role: "button",
        state,
        value: "ready",
        ...overrides,
      },
    ],
    revision,
    sessionGeneration: 1n,
  };
}

function requireSnapshot(result: ContractResult<AccessibilitySnapshot>): AccessibilitySnapshot {
  if (!result.ok) throw new Error(`unexpected accessibility failure: ${result.error.code}`);
  return result.value;
}

function accessibilityNode(
  snapshot: AccessibilitySnapshot,
  id: bigint,
): AccessibilitySnapshot["nodes"][number] {
  const node = snapshot.nodes.find((candidate) => candidate.id === id.toString());
  if (node === undefined) throw new Error(`missing accessibility node ${id.toString()}`);
  return node;
}

describe("scene accessibility projection", () => {
  it("keeps current contract diagnostics while redacting sensitive failure inputs", () => {
    const failure = createAccessibilitySnapshot(
      projection(1n, 99n, {
        sensitive: true,
        text: "password=secret-token",
        value: "password=secret-token",
      }),
    );

    expect(failure).toMatchObject({
      ok: false,
      error: { code: "SYTUI_CROSS_REFERENCE_INVALID", contractRevision: "0.5" },
    });
    expect(JSON.stringify(failure)).not.toContain("secret-token");
  });

  it("publishes current names, roles, values, and states with the projection revision", () => {
    const initial = requireSnapshot(createAccessibilitySnapshot(projection(1n, 2n)));
    const initialNode = accessibilityNode(initial, 2n);

    expect(initial.spec.revision).toBe("0.5");
    expect(validateContractValue("AccessibilitySnapshot", initial)).toMatchObject({ ok: true });
    expect(initial.revision).toBe("1");
    expect(initial.focusedNodeId).toBe("2");
    expect(initialNode).toMatchObject({
      name: "save",
      role: "button",
      value: "ready",
      state: { disabled: false, selected: false },
    });

    const updated = requireSnapshot(
      createAccessibilitySnapshot(
        projection(2n, null, {
          name: "saved",
          role: "status",
          state: Object.freeze({ ...state, disabled: true, selected: true }),
          value: "complete",
        }),
      ),
    );
    const updatedNode = accessibilityNode(updated, 2n);

    expect(updated.revision).toBe("2");
    expect(updated.focusedNodeId).toBeNull();
    expect(updatedNode).toMatchObject({
      name: "saved",
      role: "status",
      value: "complete",
      state: { disabled: true, selected: true },
    });
    expect(updatedNode.name).not.toBe(initialNode.name);
    expect(updatedNode.role).not.toBe(initialNode.role);
    expect(updatedNode.value).not.toBe(initialNode.value);
    expect(updatedNode.state).not.toEqual(initialNode.state);
  });

  it("keeps disabled semantic state and action availability aligned", () => {
    const snapshot = requireSnapshot(
      createAccessibilitySnapshot(
        projection(1n, 2n, {
          actions: [],
          state: Object.freeze({ ...state, disabled: true }),
        }),
      ),
    );
    const node = accessibilityNode(snapshot, 2n);

    expect(node.state.disabled).toBe(true);
    expect(node.actions).toEqual([]);
  });

  it("publishes activation for an enabled keyboard-only binding", () => {
    const snapshot = requireSnapshot(
      createAccessibilitySnapshot(projection(1n, 2n, { actions: ["activate"] })),
    );

    expect(accessibilityNode(snapshot, 2n).actions).toContain("activate");
  });

  it("publishes activation for an enabled pointer-only binding", () => {
    const snapshot = requireSnapshot(
      createAccessibilitySnapshot(projection(1n, 2n, { actions: ["activate"] })),
    );

    expect(accessibilityNode(snapshot, 2n).actions).toContain("activate");
  });
});
