import { describe, expect, it } from "vitest";
import {
  CellFallback,
  HostIdentityReconciler,
  Text,
  View,
  lowerSemanticTreeWithMetadata,
  projectNativeTree,
} from "../src/index.ts";

describe("CellFallback", () => {
  it("emits an ordinary marked child View through existing host properties", () => {
    const fallback = CellFallback({ children: Text({ text: "cell label" }) });
    const root = View({ children: [Text({ text: "rich label" }), fallback] });
    const reconciler = new HostIdentityReconciler();
    const result = reconciler.reconcile(projectNativeTree(root));
    expect(result.batch.operations).toContainEqual(
      expect.objectContaining({
        kind: "set-property",
        name: "cellFallback",
        value: { kind: "bool", value: true },
      }),
    );
    expect(
      result.batch.operations.filter((operation) => operation.kind === "create-text"),
    ).toHaveLength(2);
  });

  it("keeps fallback content in the native tree through semantic projection", () => {
    const root = View({
      children: [
        Text({ text: "rich label" }),
        CellFallback({
          children: Text({
            text: "cell duplicate",
            semantics: { role: "status", name: "cell duplicate" },
          }),
        }),
      ],
    });
    const result = lowerSemanticTreeWithMetadata(root, {
      baseRevision: null,
      revision: 1n,
      sessionGeneration: 1n,
      viewport: { columns: 20, rows: 4 },
    });
    expect(requiredProjection(result).nativeRoot.children[1]).toMatchObject({
      kind: "view",
      props: { cellFallback: true },
      children: [{ kind: "text", props: { text: "cell duplicate" } }],
    });
  });
});

function requiredProjection(result: ReturnType<typeof lowerSemanticTreeWithMetadata>) {
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.value;
}
