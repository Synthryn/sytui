import { describe, expect, it } from "vitest";

import { TextInputController } from "@sytui/controllers";
import { ComponentTestRendererException, renderComponent } from "../src/index.ts";
import { Button, Dialog, Input } from "@sytui/ui";
import { jsx, View } from "@sytui/jsx";
import type { SceneNode } from "@sytui/spec";
import { prepareComponentRender } from "../src/component-renderer-commit.ts";
import { semanticProjectionMutation } from "../src/localization-cases.ts";

function requireValue<Value>(value: Value | null | undefined, label: string): Value {
  if (value === undefined || value === null) throw new Error(`${label} is missing`);
  return value;
}

function requirePrepared(result: ReturnType<typeof prepareComponentRender>) {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function isResponsiveAction(node: SceneNode): boolean {
  return node.props.kind === "view" && node.props.label === "responsive action";
}

describe("component semantic overlay invokers", () => {
  it("prunes only generated absent invokers through automatic input attachment", () => {
    const renderer = renderComponent(
      Dialog({
        invokerId: 999n,
        children: Input({ controller: new TextInputController() }),
      }),
    );
    try {
      const modal = renderer.output.interaction.focusScopes.find((scope) => scope.modal);
      expect(modal).toMatchObject({ parentId: "root" });
      expect(modal?.invokerId).toBeUndefined();
    } finally {
      expect(renderer.dispose().ok).toBe(true);
    }
    expect(() =>
      renderComponent(
        Dialog({
          invokerId: 999n,
          semantics: { role: "dialog", relationships: [999n] },
          children: Input({ controller: new TextInputController() }),
        }),
      ),
    ).toThrow(ComponentTestRendererException);
  });

  it("retains invoker metadata while discovering and editing automatic modal input", async () => {
    const controller = new TextInputController();
    const renderer = renderComponent(
      {
        getSnapshot: () => controller.snapshot,
        subscribe: (listener) => controller.subscribe(listener),
        dispose: () => undefined,
        render: () =>
          View({
            children: [
              Button({ id: 22n, label: "invoker" }),
              Dialog({
                id: 33n,
                invokerId: 22n,
                style: {
                  layout: {
                    width: { kind: "cells", value: 30 },
                    height: { kind: "cells", value: 8 },
                  },
                },
                children: Input({ controller, label: "draft" }),
              }),
            ],
          }),
      },
      { viewport: { columns: 40, rows: 12 } },
    );
    try {
      expect(renderer.output.interaction.focusScopes.find((scope) => scope.modal)).toMatchObject({
        invokerId: 22n,
        parentId: "root",
      });
      expect(
        (await renderer.user.clickTarget(renderer.screen.getByRole("textbox", { name: "draft" })))
          .ok,
      ).toBe(true);
      expect((await renderer.user.fill("edited")).ok).toBe(true);
      expect(controller.snapshot.value).toBe("edited");
      expect(renderer.screen.text).toContain("edited");
    } finally {
      expect(renderer.dispose().ok).toBe(true);
    }
  });
  it("survives responsive resolution, keyed JSX, child clones, and localization projection", () => {
    const invokerId = "trigger:secondary";
    const prepared = prepareComponentRender({
      element: View({
        children: [
          Button({ id: 11, label: "previous focus" }),
          Button({ id: invokerId, label: "explicit invoker" }),
          jsx(
            Dialog,
            {
              invokerId,
              open: true,
              children: jsx("view", {
                id: "responsive-action",
                label: "action",
                responsive: { wideLabel: "responsive action" },
              }),
            },
            "dialog-jsx-key",
          ),
        ],
      }),
      baseRevision: null,
      focusedNodeId: 11n,
      inputSelection: null,
      revision: 1n,
      sessionGeneration: 1n,
      styleEnvironment: undefined,
      styleState: undefined,
      theme: undefined,
      themeProfileHash: undefined,
      unicodeProfile: undefined,
      viewport: { columns: 60, rows: 16 },
    });

    const semantic = requirePrepared(prepared).semantic;
    const trigger = requireValue(
      semantic.scene.nodes.find((node) => node.semantics?.name === "explicit invoker"),
      "explicit invoker",
    );
    const modal = requireValue(
      semantic.interaction.focusScopes.find((scope) => scope.modal === true),
      "modal scope",
    );
    expect(modal.invokerId).toBe(BigInt(trigger.id));
    expect(semantic.scene.nodes.some(isResponsiveAction)).toBe(true);

    const mutation = requireValue(semanticProjectionMutation(semantic, "revision"), "mutation");
    const mutatedScope = requireValue(
      mutation.artifacts.focusScopes.find((scope) => scope.modal),
      "mutated modal scope",
    );
    expect(mutatedScope.invokerId).toBe(BigInt(trigger.id));
  });
});
