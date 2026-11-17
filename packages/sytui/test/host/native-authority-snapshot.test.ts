import { describe, expect, it } from "vitest";
import { ACCESSIBILITY_REVISION } from "../../src/spec/index.ts";

import { nativeAuthoritySnapshot } from "../../src/host/native-authority-snapshot.ts";

const invalidArtifact = (message: string, artifactPath: string): Error =>
  new TypeError(`${artifactPath}: ${message}`);

function snapshot(value: string | null = null, specRevision = "0.8") {
  return {
    scene: {
      root_id: "1",
      nodes: [
        { id: "1", kind: "view", children: ["2"] },
        { id: "2", kind: "text", children: [], text: "secret" },
      ],
    },
    style: { classes: [] },
    focus: { focused_node_id: null, order: [], scope: "root" },
    semantic_snapshot: {
      spec_contract_id: "accessibility",
      spec_revision: specRevision,
      session_generation: "1",
      revision: "1",
      focused_node_id: null,
      nodes: [
        {
          actions: [],
          bounds: null,
          description: null,
          id: "2",
          name: "textbox",
          parent_id: null,
          redacted: true,
          relationships: [],
          role: "textbox",
          state: { checked: null, disabled: false, expanded: null, selected: false },
          text_range: null,
          value,
        },
      ],
      textual_projection: [{ node_id: "2", order: 0, text: "" }],
      live_updates: [],
      full_resync: true,
    },
    input: null,
    events: [],
  };
}

describe("native authority accessibility snapshots", () => {
  it("preserves canonical sensitive redaction", () => {
    const parsed = nativeAuthoritySnapshot(snapshot(), "/native.node", invalidArtifact);

    expect(parsed?.semanticSnapshot.nodes[0]).toMatchObject({
      redacted: true,
      textRange: null,
      value: null,
    });
    expect(parsed?.semanticSnapshot.spec.revision).toBe(ACCESSIBILITY_REVISION);
    expect(parsed?.semanticSnapshot.textualProjection[0]?.text).toBe("");
    expect(JSON.stringify(parsed?.semanticSnapshot)).not.toContain("secret");
  });

  it("rejects a sensitive value through the canonical AccessibilitySnapshot validator", () => {
    expect(() =>
      nativeAuthoritySnapshot(snapshot("secret"), "/native.node", invalidArtifact),
    ).toThrow(/SYTUI_CROSS_REFERENCE_INVALID/u);
  });

  it.each(["0.4", "0.7"])("rejects unsupported native revision %s", (specRevision) => {
    expect(() =>
      nativeAuthoritySnapshot(snapshot(null, specRevision), "/native.node", invalidArtifact),
    ).toThrow(/unsupported AccessibilitySnapshot contract revision/u);
  });
});
