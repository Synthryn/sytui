import { describe, expect, it } from "vitest";
import { componentThemeCss } from "sytui";
import { render } from "sytui/testing";
import { createAgentProductModel } from "../src/index.ts";

describe("agent product packed fixture", () => {
  it("renders the stream and approval queue through one public action", async () => {
    const model = createAgentProductModel();
    const rendered = await render(model.element, {
      columns: 80,
      rows: 24,
      tailwind: { theme: componentThemeCss() },
    });

    expect(rendered.frame()).toContain("Inspecting the repository");
    expect(rendered.screen.getByRole("grid", { name: "approval queue" }).nodeId).not.toBeNull();

    await rendered.user.press(rendered.screen.getByRole("button", { name: "approve" }));

    expect(model.store.getState().pending).toHaveLength(0);
    expect(model.store.getState().history.at(-1)).toMatchObject({
      id: "approval-1",
      decision: "approved",
    });
    expect(rendered.frame()).toContain("no pending approvals");
    expect(rendered.legacyUsage()).toEqual({
      bridgeMounts: 0,
      bridgeUpdates: 0,
      rootFallbacks: 0,
      styleProps: 0,
      byComponent: {},
    });
    await rendered.unmount();
    model.dispose();
  });
});
