import { describe, expect, it } from "vitest";

import { createComponentTestRenderer, type ComponentTestRenderer } from "@sytui/testing";
import { Button, CommandPalette, Dialog, Popover, type UIElement } from "../src/index.ts";

const VIEWPORT = { columns: 60, rows: 16 } as const;

function modalControls(): readonly UIElement[] {
  return [
    Button({ id: "first", label: "first" }),
    Button({ id: "disabled", label: "disabled", disabled: true }),
    Button({
      id: "non-focusable",
      label: "non-focusable",
      style: { interaction: { focusable: false } },
    }),
    Button({ id: "last", label: "last" }),
  ];
}

function semanticNodeId(renderer: ComponentTestRenderer, name: string): string {
  const node = renderer.output.scene.nodes.find((candidate) => candidate.semantics?.name === name);
  if (node === undefined) throw new Error(`missing semantic node ${name}`);
  return node.id;
}

async function assertModalFocusLifecycle(
  element: UIElement,
  skippedNames: readonly string[] = ["disabled", "non-focusable"],
): Promise<void> {
  const renderer = createComponentTestRenderer(element, {
    actionPolicy: "allow-unmanaged",
    viewport: VIEWPORT,
  });
  try {
    const focusOrder = renderer.output.interaction.focusOrder.map(String);
    expect(renderer.output.interaction.focusScopes.some((scope) => scope.modal === true)).toBe(
      true,
    );
    expect(focusOrder.length).toBeGreaterThan(1);
    expect(renderer.output.semantic.focusedNodeId).toBe(focusOrder[0]);
    for (const name of skippedNames) {
      expect(focusOrder).not.toContain(semanticNodeId(renderer, name));
    }

    for (const expected of focusOrder.slice(1)) {
      await expect(renderer.user.keyboard("Tab")).resolves.toMatchObject({ ok: true });
      expect(renderer.output.semantic.focusedNodeId).toBe(expected);
    }
    await expect(renderer.user.keyboard("Tab")).resolves.toMatchObject({ ok: true });
    expect(renderer.output.semantic.focusedNodeId).toBe(focusOrder[0]);

    for (const expected of focusOrder.slice(1).toReversed()) {
      await expect(
        renderer.user.keyboard({ key: "Tab", modifiers: ["shift"] }),
      ).resolves.toMatchObject({ ok: true });
      expect(renderer.output.semantic.focusedNodeId).toBe(expected);
    }
    await expect(
      renderer.user.keyboard({ key: "Tab", modifiers: ["shift"] }),
    ).resolves.toMatchObject({ ok: true });
    expect(renderer.output.semantic.focusedNodeId).toBe(focusOrder[0]);
  } finally {
    expect(renderer.dispose().ok).toBe(true);
  }
}

describe("@sytui/ui modal focus lifecycle", () => {
  it("uses the native modal scope for Dialog focus wrapping and skipped controls", async () => {
    expect.hasAssertions();
    await assertModalFocusLifecycle(
      Dialog({ columns: VIEWPORT.columns, open: true, children: modalControls() }),
    );
  });

  it("uses the native modal scope for Popover focus wrapping and skipped controls", async () => {
    expect.hasAssertions();
    await assertModalFocusLifecycle(
      Popover({
        columns: VIEWPORT.columns,
        open: true,
        layer: "modal",
        children: modalControls(),
      }),
    );
  });

  it("uses the native modal scope for CommandPalette focus wrapping and skipped controls", async () => {
    expect.hasAssertions();
    await assertModalFocusLifecycle(
      CommandPalette({
        columns: VIEWPORT.columns,
        open: true,
        items: [
          { id: "first", label: "first" },
          { id: "disabled", label: "disabled", disabled: true },
          { id: "last", label: "last" },
        ],
        children: Button({
          id: "non-focusable",
          label: "non-focusable",
          style: { interaction: { focusable: false } },
        }),
      }),
      ["disabled", "last", "non-focusable"],
    );
  });
});
