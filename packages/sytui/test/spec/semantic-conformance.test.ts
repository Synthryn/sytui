import { describe, expect, it } from "vitest";

import {
  SEMANTIC_CONFORMANCE_ARTIFACT,
  SEMANTIC_CONFORMANCE_FIXTURES,
  SEMANTIC_CONTRACT_REVISION,
  SEMANTIC_ROLE_SEMANTICS,
  SEMANTIC_ROLE_VALUES,
  validateContractValue,
} from "../../src/spec/index.ts";

describe("semantic disclosure artifact", () => {
  it("keeps the Rust-owned role policy and all projections aligned", () => {
    expect(SEMANTIC_CONTRACT_REVISION).toBe("0.8");
    expect(SEMANTIC_CONFORMANCE_ARTIFACT.authority.owner).toBe("sytui-protocol");
    expect(Object.keys(SEMANTIC_ROLE_SEMANTICS).toSorted()).toEqual(
      [...SEMANTIC_ROLE_VALUES].toSorted(),
    );
    expect(SEMANTIC_CONFORMANCE_FIXTURES.length).toBeGreaterThanOrEqual(10);

    const fixturesById = new Map(
      SEMANTIC_CONFORMANCE_FIXTURES.map((fixture) => [fixture.id, fixture]),
    );
    for (const [id, key] of [
      ["checkbox-cache", "checked"],
      ["radio-fast", "checked"],
      ["switch-notifications", "checked"],
      ["option-production", "selected"],
      ["row-build", "selected"],
      ["cell-build-status", "selected"],
      ["treeitem-src", "selected"],
    ] as const) {
      expect(fixturesById.get(id)?.semantic.state[key], id).not.toBeNull();
    }

    for (const fixture of SEMANTIC_CONFORMANCE_FIXTURES) {
      const policy = SEMANTIC_ROLE_SEMANTICS[fixture.semantic.role];
      expect(fixture.semantic.name.trim(), fixture.id).not.toBe("");
      expect(policy.role, fixture.id).toBe(fixture.semantic.role);
      expect(fixture.disclosure.cell, fixture.id).toBe(true);
      expect(fixture.disclosure.nativeText, fixture.id).toBe(true);
      expect(fixture.disclosure.raster, fixture.id).toBe(true);
    }
  });

  it("adapts representative metadata to the closed accessibility snapshot", () => {
    const ids = new Map(
      SEMANTIC_CONFORMANCE_FIXTURES.map((fixture, index) => [fixture.id, String(index + 1)]),
    );
    const snapshot = {
      spec: { contractId: "accessibility" as const, revision: "0.8" as const },
      sessionGeneration: "1",
      revision: "1",
      focusedNodeId: "1",
      nodes: SEMANTIC_CONFORMANCE_FIXTURES.map((fixture, index) => ({
        id: String(index + 1),
        parentId: null,
        role: fixture.semantic.role,
        name: fixture.semantic.name,
        description: fixture.semantic.description,
        value: fixture.semantic.value,
        state: fixture.semantic.state,
        relationships: fixture.semantic.relationships.map((id) => requiredId(ids, id)),
        actions: [],
        textRange: null,
        bounds: null,
        redacted: fixture.semantic.sensitive,
      })),
      textualProjection: SEMANTIC_CONFORMANCE_FIXTURES.map((fixture, index) => ({
        nodeId: String(index + 1),
        order: index,
        text: fixture.disclosure.semanticText,
      })),
      liveUpdates: [],
      fullResync: true,
    };
    expect(validateContractValue("AccessibilitySnapshot", snapshot)).toMatchObject({ ok: true });
  });
});

function requiredId(ids: ReadonlyMap<string, string>, id: string): string {
  const value = ids.get(id);
  if (value === undefined) throw new Error(`missing fixture ID ${id}`);
  return value;
}
