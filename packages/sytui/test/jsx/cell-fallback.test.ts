import { describe, expect, it } from "vitest";
import { CellFallback, HostIdentityReconciler, Text, View } from "../../src/jsx/index.ts";

describe("CellFallback", () => {
  it("emits an ordinary marked child View through existing host properties", () => {
    const fallback = CellFallback({ children: Text({ text: "cell label" }) });
    const root = View({ children: [Text({ text: "rich label" }), fallback] });
    const reconciler = new HostIdentityReconciler();
    const result = reconciler.reconcile(root);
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
});
