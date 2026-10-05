import { describe, expect, it } from "vitest";

import { createActionRegistry, type UIElement } from "@sytui/jsx";
import { Composer, type ComposerPartStyles } from "../src/index.ts";
import { projectUi, renderNative, requireRender, type NativeRendered } from "./helpers.ts";

const actionPartStyles: ComposerPartStyles = {
  submit: {
    style: {
      paint: { foreground: "white", background: "red" },
      layout: { width: { kind: "cells", value: 0 } },
      interaction: { disabled: true, focusable: true, pointerEvents: "none" },
    },
    className: "disabled focusable pointer-events-none",
  },
  cancel: {
    style: {
      paint: { foreground: "yellow", background: "blue" },
      layout: { width: { kind: "cells", value: 0 } },
      interaction: { disabled: true, focusable: true, pointerEvents: "none" },
    },
    className: "disabled focusable pointer-events-none",
  },
};

function childAt(element: UIElement, index: number): UIElement {
  const child = element.children[index];
  if (child === undefined || typeof child !== "object" || !("kind" in child)) {
    throw new Error(`missing element child ${index}`);
  }
  return child;
}

function actionButton(composer: UIElement, index: number): UIElement {
  return childAt(childAt(composer, 1), index);
}

function buttonNodeForCommand(scene: ReturnType<typeof projectUi>, commandId: string) {
  const node = scene.nodes.find(
    (candidate) =>
      candidate.semantics?.role === "button" &&
      candidate.bindings.some((binding) => binding.commandId === commandId),
  );
  if (node === undefined) throw new Error(`missing button ${commandId}`);
  return node;
}

function expectActionPolicyUtilitiesOmitted(button: UIElement): void {
  const tokens =
    typeof button.props.className === "string" ? button.props.className.split(/\s+/u) : [];
  expect(tokens).not.toContain("disabled");
  expect(tokens).not.toContain("focusable");
  expect(tokens).not.toContain("pointer-events-none");
}

function renderComposer(composer: UIElement): NativeRendered {
  return requireRender(
    renderNative(composer, {
      sessionGeneration: 1n,
      revision: 1n,
      baseRevision: null,
      viewport: { columns: 80, rows: 8 },
    }),
  );
}

function required<Value>(value: Value | undefined, label: string): Value {
  if (value === undefined) throw new Error(`missing ${label}`);
  return value;
}

function frameStylesForCommand(
  rendered: NativeRendered,
  commandId: string,
): readonly NativeRendered["cellFrame"]["styles"][number][] {
  const node = buttonNodeForCommand(rendered.scene, commandId);
  const placement = required(
    rendered.result.layout.placements.find((candidate) => candidate.id === node.id),
    `placement for ${commandId}`,
  );
  const bounds = placement.clippedRect;
  if (!placement.visible || bounds === null) throw new Error(`button ${commandId} is not visible`);

  const styleIds = new Set<string>();
  for (let row = bounds.y; row < bounds.y + bounds.height; row += 1) {
    for (let column = bounds.x; column < bounds.x + bounds.width; column += 1) {
      const cell = rendered.cellFrame.cells[row * rendered.cellFrame.columns + column];
      if (cell === undefined) continue;
      if (cell.kind === "empty") {
        styleIds.add(cell.styleId);
      } else {
        const span = rendered.cellFrame.spans.find((candidate) => candidate.id === cell.spanId);
        if (span !== undefined) styleIds.add(span.styleId);
      }
    }
  }
  return [...styleIds].map((styleId) =>
    required(
      rendered.cellFrame.styles.find((style) => style.id === styleId),
      `native style ${styleId}`,
    ),
  );
}

describe("@sytui/ui Composer submit and cancel parts", () => {
  it("forwards control visuals without changing command, disabled, focus, or pointer policy", async () => {
    const baseline = Composer({ columns: 80, submitLabel: "Send" });
    expect(Composer({ columns: 80, submitLabel: "Send", partStyles: {} })).toEqual(baseline);

    const ready = Composer({
      columns: 80,
      submitLabel: "Send",
      submitCommandId: "message.send",
      cancelCommandId: "message.cancel",
      partStyles: actionPartStyles,
    });
    const send = actionButton(ready, 0);
    expect(send.props.style).toMatchObject({
      layout: { width: { kind: "fraction", weight: 2 } },
      paint: { foreground: "white", background: "red" },
      interaction: { disabled: false, focusable: false },
    });
    expectActionPolicyUtilitiesOmitted(send);
    expect(send.props.bindings).toMatchObject([{ commandId: "message.send", disabled: false }]);

    const loading = Composer({
      columns: 80,
      loading: true,
      submitLabel: "Send",
      cancelLabel: "Cancel",
      submitCommandId: "message.send",
      cancelCommandId: "message.cancel",
      partStyles: actionPartStyles,
    });
    const loadingSend = actionButton(loading, 0);
    const cancel = actionButton(loading, 1);
    expect(loadingSend.props.style).toMatchObject({
      paint: { foreground: "white", background: "red" },
      interaction: { disabled: true, focusable: false },
    });
    expect(loadingSend.props.bindings).toMatchObject([
      { commandId: "message.send", disabled: true },
    ]);
    expect(cancel.props.style).toMatchObject({
      layout: { width: { kind: "fraction", weight: 1 } },
      paint: { foreground: "yellow", background: "blue" },
      interaction: { disabled: false, focusable: false },
    });
    expectActionPolicyUtilitiesOmitted(cancel);
    expect(cancel.props.bindings).toMatchObject([
      {
        commandId: "message.cancel",
        disabled: false,
        keyboardRoutes: [{ keys: ["Escape"] }],
        pointerRoutes: [{ gesture: "activate", button: "primary" }],
      },
    ]);

    const registry = createActionRegistry();
    const activated: string[] = [];
    expect(
      registry.register("message.send", () => {
        activated.push("send");
      }),
    ).toMatchObject({ ok: true });
    expect(
      registry.register("message.cancel", () => {
        activated.push("cancel");
      }),
    ).toMatchObject({ ok: true });
    const readyScene = projectUi(ready);
    const loadingScene = projectUi(loading);
    await expect(
      registry.dispatch(readyScene, buttonNodeForCommand(readyScene, "message.send").id, {
        kind: "pointer",
        gesture: "activate",
        button: "primary",
      }),
    ).resolves.toMatchObject({ ok: true, value: { commandId: "message.send" } });
    await expect(
      registry.dispatch(loadingScene, buttonNodeForCommand(loadingScene, "message.cancel").id, {
        kind: "pointer",
        gesture: "activate",
        button: "primary",
      }),
    ).resolves.toMatchObject({ ok: true, value: { commandId: "message.cancel" } });
    expect(activated).toEqual(["send", "cancel"]);

    const sendFrame = renderComposer(ready);
    expect(frameStylesForCommand(sendFrame, "message.send")).toContainEqual(
      expect.objectContaining({ foreground: "white", background: "red" }),
    );
    const cancelFrame = renderComposer(loading);
    expect(frameStylesForCommand(cancelFrame, "message.cancel")).toContainEqual(
      expect.objectContaining({ foreground: "yellow", background: "blue" }),
    );
  });
});
