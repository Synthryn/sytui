import { describe, expect, it } from "vitest";
import { createRoot } from "@sytui/react";
import { testRender } from "@sytui/testing";
import { createAgentProductModel } from "../src/index.ts";

describe("agent product packed fixture", () => {
  it("renders the stream and approval queue through one public action", async () => {
    const model = createAgentProductModel();
    const root = createRoot({ actions: model.actions });
    root.render(model.element);
    const renderer = testRender(root, {
      actionRegistry: root.actionRegistry,
      viewport: { columns: 80, rows: 24 },
    });

    expect(renderer.screen.text).toContain("Inspecting the repository");
    expect(renderer.screen.getByRole("list", { name: "approval queue" }).nodeId).not.toBeNull();

    const approval = renderer.screen.getByRole("button", { name: "approve" });
    const result = await renderer.user.clickTarget(approval);

    expect(result.ok).toBe(true);
    expect(model.approvals.snapshot.pending).toHaveLength(0);
    expect(model.approvals.snapshot.history.at(-1)).toMatchObject({
      id: "approval-1",
      decision: "approved",
    });
    expect(renderer.dispose().ok).toBe(true);
    root.unmount();
    model.dispose();
  });
});
