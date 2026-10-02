import { describe, expect, it } from "vitest";

import { Button, Dialog } from "@sytui/ui";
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
