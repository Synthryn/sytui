import { describe, expect, it } from "vitest";
import { TextInputController } from "@sytui/controllers";
import { Input, type UIElement } from "@sytui/jsx";

import { ComponentTestRendererException, testRender } from "../src/index.ts";

function inputSurface(controller: TextInputController): UIElement {
  const snapshot = controller.snapshot;
  return Input({
    bindings: [
      {
        actionId: 1n,
        commandId: "input.focus",
        keyboardRoutes: [{ keys: ["Enter"] }],
        pointerRoutes: [{ button: "primary", gesture: "drag" }],
        title: "focus input",
      },
    ],
    id: 1n,
    semantics: { name: "query", role: "textbox", value: snapshot.value },
    style: {
      interaction: { focusable: true, pointerEvents: "auto" },
      layout: {
        height: { kind: "cells", value: 1 },
        width: { kind: "cells", value: 12 },
      },
    },
    value: snapshot.value,
  });
}

describe("component-test authored keymaps", () => {
  it("merges a pending Escape chord and pointer route onto the same focused Input action", async () => {
    const controller = new TextInputController();
    const calls: string[] = [];
    const renderer = testRender(() => inputSurface(controller), {
      actions: {
        "input.focus": ({ inputRoute }) => {
          calls.push(inputRoute);
        },
      },
      focusedNodeId: 1n,
      inputBindings: [{ controller, nodeId: 1n }],
      keymap: [
        {
          id: "input.focus",
          keys: ["Ctrl+K Ctrl+N", "Ctrl+N"],
          pointerRoutes: [{ button: "primary", gesture: "activate" }],
          source: "application",
          title: "focus input",
        },
      ],
      keymapOptions: { timeoutMs: 1_000 },
    });

    try {
      expect(renderer.output.interaction.bindings[0]?.keyboardRoutes).toHaveLength(3);
      expect(renderer.output.interaction.bindings[0]?.pointerRoutes).toHaveLength(2);
      await expect(
        renderer.user.keyboard({ key: "k", modifiers: ["ctrl"] }),
      ).resolves.toMatchObject({
        ok: true,
        value: { handled: true, keyboard: { command: null } },
      });
      await expect(renderer.user.keyboard("Escape")).resolves.toMatchObject({
        ok: true,
        value: { handled: false, keyboard: { command: null } },
      });
      await expect(
        renderer.user.keyboard({ key: "n", modifiers: ["ctrl"] }),
      ).resolves.toMatchObject({
        ok: true,
        value: {
          command: { commandId: "input.focus", inputRoute: "keyboard" },
          handled: true,
        },
      });

      await expect(
        renderer.user.clickTarget(renderer.screen.getByRole("textbox", { name: "query" })),
      ).resolves.toMatchObject({ ok: true });

      expect(calls).toEqual(["keyboard", "pointer"]);
    } finally {
      expect(renderer.dispose().ok).toBe(true);
    }
  });

  it("rejects malformed authored routes at construction without publishing input", () => {
    expect(() =>
      testRender(Input({ value: "" }), {
        keymap: [
          {
            id: "invalid",
            keys: "ctrl+unknown-modifier+n",
            source: "application",
            title: "invalid",
          },
        ],
      }),
    ).toThrowError(ComponentTestRendererException);
  });
});
