import { describe, expect, it } from "vitest";

import { DEFAULT_THEME, createStyleCompiler, type StyleTheme } from "@sytui/core";
import { createActionRegistry, type UIElement } from "@sytui/jsx";
import { Composer, type ComposerPartStyles } from "../src/index.ts";
import { renderNative, requireRender, type NativeRendered } from "./helpers.ts";

const POLICY_ALIAS_THEME: StyleTheme = {
  ...DEFAULT_THEME,
  utilityAliases: {
    ...DEFAULT_THEME.utilityAliases,
    "action-blocker": "[pointer-events:none]",
  },
};

const actionPartStyles: ComposerPartStyles = {
  submit: { className: "bg-red fg-white action-blocker [min-width:100c]" },
  cancel: { style: { paint: { foreground: "#ffff00", background: "#0000ff" } } },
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

function buttonNodeForCommand(scene: NativeRendered["scene"], commandId: string) {
  const node = scene.nodes.find(
    (candidate) =>
      candidate.semantics?.role === "button" &&
      candidate.bindings.some((binding) => binding.commandId === commandId),
  );
  if (node === undefined) throw new Error(`missing button ${commandId}`);
  return node;
}

function renderComposer(composer: UIElement): NativeRendered {
  return requireRender(
    renderNative(composer, {
      sessionGeneration: 1n,
      revision: 1n,
      baseRevision: null,
      viewport: { columns: 80, rows: 8 },
      theme: POLICY_ALIAS_THEME,
    }),
  );
}

function required<Value>(value: Value | undefined, label: string): Value {
  if (value === undefined) throw new Error(`missing ${label}`);
  return value;
}

function buttonGlyphsForCommand(
  rendered: NativeRendered,
  commandId: string,
): Readonly<{
  readonly text: string;
  readonly width: number;
  readonly styles: readonly NativeRendered["cellFrame"]["styles"][number][];
}> {
  const node = buttonNodeForCommand(rendered.scene, commandId);
  const placement = required(
    rendered.result.layout.placements.find((candidate) => candidate.id === node.id),
    `placement for ${commandId}`,
  );
  const bounds = placement.clippedRect;
  if (!placement.visible || bounds === null) throw new Error(`button ${commandId} is not visible`);

  const spans = rendered.cellFrame.spans
    .filter(
      (span) =>
        span.semanticOwner === node.id &&
        span.row >= bounds.y &&
        span.row < bounds.y + bounds.height &&
        span.startColumn >= bounds.x &&
        span.startColumn + span.width <= bounds.x + bounds.width,
    )
    .toSorted((left, right) => left.row - right.row || left.startColumn - right.startColumn);
  return {
    text: spans.map((span) => span.text).join(""),
    width: placement.rect.width,
    styles: spans.map((span) =>
      required(
        rendered.cellFrame.styles.find((style) => style.id === span.styleId),
        `native style for ${commandId}`,
      ),
    ),
  };
}

function targetForCommand(rendered: NativeRendered, commandId: string) {
  const node = buttonNodeForCommand(rendered.scene, commandId);
  return required(
    rendered.interaction.targets.find((target) => target.nodeId === BigInt(node.id)),
    `native interaction target for ${commandId}`,
  );
}

describe("@sytui/ui Composer submit and cancel parts", () => {
  it("styles bound button glyphs without changing command, disabled, focus, or pointer policy", async () => {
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
      layout: { width: { kind: "fraction", weight: 2 }, minWidth: 0 },
      interaction: { disabled: false, focusable: false, pointerEvents: "auto" },
    });
    expect(send.props.className).toContain("bg-red fg-white");
    expect(send.props.className).toContain("action-blocker");
    expect(send.props.className).toContain("[min-width:100c]");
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
      layout: { minWidth: 0 },
      interaction: { disabled: true, focusable: false, pointerEvents: "auto" },
    });
    expect(loadingSend.props.bindings).toMatchObject([
      { commandId: "message.send", disabled: true },
    ]);
    expect(cancel.props.style).toMatchObject({
      layout: { width: { kind: "fraction", weight: 1 } },
      paint: { foreground: "#ffff00", background: "#0000ff" },
      interaction: { disabled: false, focusable: false },
    });
    expect(cancel.props.bindings).toMatchObject([
      {
        commandId: "message.cancel",
        disabled: false,
        keyboardRoutes: [{ keys: ["Escape"] }],
        pointerRoutes: [{ gesture: "activate", button: "primary" }],
      },
    ]);

    const sendFrame = renderComposer(ready);
    const sendGlyphs = buttonGlyphsForCommand(sendFrame, "message.send");
    expect(sendGlyphs.text).toBe("Send");
    expect(sendGlyphs.styles).toContainEqual(
      expect.objectContaining({ foreground: "white", background: "truecolor:ff0000" }),
    );
    expect(targetForCommand(sendFrame, "message.send")).toMatchObject({
      disabled: false,
      focusable: false,
    });
    expect(
      sendFrame.interaction.hitRegions.some(
        (region) =>
          region.targetId === BigInt(buttonNodeForCommand(sendFrame.scene, "message.send").id),
      ),
    ).toBe(true);

    const cancelFrame = renderComposer(loading);
    const loadingSendGlyphs = buttonGlyphsForCommand(cancelFrame, "message.send");
    const cancelGlyphs = buttonGlyphsForCommand(cancelFrame, "message.cancel");
    expect(loadingSendGlyphs.text).toBe("Send");
    expect(loadingSendGlyphs.width).toBeLessThan(80);
    expect(cancelGlyphs.text).toBe("Cancel");
    expect(cancelGlyphs.styles).toContainEqual(
      expect.objectContaining({
        foreground: "truecolor:ffff00",
        background: "truecolor:0000ff",
      }),
    );
    expect(targetForCommand(cancelFrame, "message.send")).toMatchObject({
      disabled: true,
      focusable: false,
    });
    expect(targetForCommand(cancelFrame, "message.cancel")).toMatchObject({
      disabled: false,
      focusable: false,
    });
    expect(
      cancelFrame.interaction.hitRegions.some(
        (region) =>
          region.targetId === BigInt(buttonNodeForCommand(cancelFrame.scene, "message.cancel").id),
      ),
    ).toBe(true);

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
    await expect(
      registry.dispatch(sendFrame.scene, buttonNodeForCommand(sendFrame.scene, "message.send").id, {
        kind: "pointer",
        gesture: "activate",
        button: "primary",
      }),
    ).resolves.toMatchObject({ ok: true, value: { commandId: "message.send" } });
    await expect(
      registry.dispatch(
        cancelFrame.scene,
        buttonNodeForCommand(cancelFrame.scene, "message.cancel").id,
        {
          kind: "pointer",
          gesture: "activate",
          button: "primary",
        },
      ),
    ).resolves.toMatchObject({ ok: true, value: { commandId: "message.cancel" } });
    expect(activated).toEqual(["send", "cancel"]);
  });

  it("preserves caller class utilities and rejects direct interaction style overrides", () => {
    for (const className of ["[min-width:100c]", "min-w-[100c]", "action-blocker"]) {
      const composer = Composer({ columns: 80, partStyles: { submit: { className } } });
      expect(actionButton(composer, 0).props.className).toContain(className);
    }

    const compiledAlias = createStyleCompiler({ theme: POLICY_ALIAS_THEME }).compile({
      classUtilities: "action-blocker",
    });
    expect(compiledAlias).toMatchObject({
      ok: true,
      value: { style: { interaction: { pointerEvents: "none" } } },
    });

    const unsafeSubmitStyle: NonNullable<ComposerPartStyles["submit"]> = {};
    Object.defineProperty(unsafeSubmitStyle, "style", {
      value: { interaction: { pointerEvents: "none" } },
    });
    const unsafePartStyles = {
      submit: unsafeSubmitStyle,
    } satisfies ComposerPartStyles;
    expect(() => Composer({ columns: 80, partStyles: unsafePartStyles })).toThrow(
      /style accepts paint and glyphProfile only/u,
    );
  });
});
