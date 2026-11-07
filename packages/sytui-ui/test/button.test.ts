import { describe, expect, it } from "vitest";

import { createStyleStateSnapshot } from "@sytui/core";
import {
  createActionRegistry,
  createViewportElement,
  View,
  type UIChild,
  type UIElement,
} from "@sytui/jsx";
import { resolveViewportTree } from "@sytui/jsx/_internal/semantic-projection";
import { createComponentTestRenderer } from "@sytui/testing";
import { Button, Icon, Row, Text } from "../src/index.ts";
import {
  dispatchPair,
  getElementByText,
  isBorderLine,
  nodeForCommand,
  projectUi,
  renderNative,
  requireRender,
  type NativeRendered,
} from "./helpers.ts";

function renderButton(element: UIElement, columns: number, rows = 2): NativeRendered {
  return requireRender(
    renderNative(element, {
      baseRevision: null,
      revision: 1n,
      sessionGeneration: 1n,
      viewport: { columns, rows },
    }),
  );
}

function assertBounded(rendered: NativeRendered, columns: number): void {
  for (const placement of rendered.result.layout.placements) {
    const clippedRect = placement.clippedRect ?? { x: 0, y: 0, width: 0, height: 0 };
    expect(clippedRect.x).toBeGreaterThanOrEqual(0);
    expect(clippedRect.x + clippedRect.width).toBeLessThanOrEqual(columns);
  }
}

function backgrounds(rendered: NativeRendered): string[] {
  return rendered.cellFrame.styles.map((style) => style.background);
}

/** The button under test, after a link that takes the initial focus. */
function unfocused(button: UIElement): NativeRendered {
  return renderButton(
    View({
      style: { layout: { direction: "column" } },
      children: [
        Button({
          label: "First",
          variant: "ghost",
          className: "p-0",
          children: Text({ text: "x" }),
        }),
        button,
      ],
    }),
    20,
    5,
  );
}

async function clickCentreHit(
  element: UIElement,
  commandId: string,
  viewport: { columns: number; rows: number },
): Promise<{ hit: unknown; button: unknown }> {
  const renderer = createComponentTestRenderer(element, {
    actions: { [commandId]: () => undefined },
    viewport,
  });
  try {
    const node = nodeForCommand(renderer.scene, commandId);
    const region = renderer.output.interaction.hitRegions.find(
      (candidate) => candidate.targetId === BigInt(node.id),
    );
    if (region === undefined) throw new Error("button has no hit region");
    const result = await renderer.user.click(
      region.rect.column + Math.floor(region.rect.width / 2),
      region.rect.row + Math.floor(region.rect.height / 2),
    );
    if (!result.ok) throw new Error("click was not handled");
    return { hit: String(result.value.targetId), button: node.id };
  } finally {
    expect(renderer.dispose().ok).toBe(true);
  }
}

describe("@sytui/ui Button", () => {
  // Default theme: surface is black, accent cyan, danger red.
  it.each([
    ["secondary", "black"],
    ["primary", "cyan"],
    ["danger", "red"],
  ] as const)("paints the %s variant on its theme surface", (variant, background) => {
    const rendered = unfocused(Button({ label: "Run", variant, children: Text({ text: "Run" }) }));
    expect(backgrounds(rendered)).toContain(background);
  });

  it.each(["primary", "secondary", "ghost", "danger"] as const)(
    "outlines the %s variant on cells with a rounded one-cell border",
    (variant) => {
      const rendered = renderButton(
        Button({ label: "Run", variant, children: Text({ text: "Run" }) }),
        12,
        3,
      );
      const rows = Array.from({ length: 3 }, (_, row) =>
        rendered.cellFrame.spans
          .filter((span) => span.row === row)
          .toSorted((left, right) => left.startColumn - right.startColumn)
          .map((span) => span.text)
          .join(""),
      );
      expect(rows[0]).toMatch(/^╭─+╮$/u);
      expect(rows[1]).toMatch(/^│.*│$/u);
      expect(rows[2]).toMatch(/^╰─+╯$/u);
      expect(rendered.cellFrame.spans.filter(isBorderLine)).not.toHaveLength(0);
    },
  );

  it("emphasizes the primary label and leaves a ghost button without a surface", () => {
    const primary = unfocused(
      Button({ label: "Run", variant: "primary", children: Text({ text: "Run" }) }),
    );
    expect(
      primary.cellFrame.styles
        .filter((style) => style.background === "cyan")
        .flatMap((style) => style.attributes),
    ).toContain("bold");
    // The label takes the surface colour: the default light text is unreadable on the accent fill.
    // (The accent border is drawn cyan on cyan, so look at every style on the fill.)
    expect(
      primary.cellFrame.styles
        .filter((style) => style.background === "cyan")
        .map((style) => style.foreground),
    ).toContain("black");
    const ghost = unfocused(
      Button({ label: "Run", variant: "ghost", children: Text({ text: "Run" }) }),
    );
    expect(backgrounds(ghost)).not.toContain("black");
    // A caller's class still wins over the variant.
    const overridden = unfocused(
      Button({
        label: "Run",
        variant: "primary",
        className: "bg-success",
        children: Text({ text: "Run" }),
      }),
    );
    expect(backgrounds(overridden)).toContain("green");
    expect(backgrounds(overridden)).not.toContain("cyan");
  });

  it.each(["row", "column"] as const)(
    "keeps the default fill while allowing an active focus width utility to win in a %s layout",
    (direction) => {
      const renderer = createComponentTestRenderer(
        View({
          style: { layout: { direction, width: { kind: "fraction", weight: 1 } } },
          children: [
            Text({ text: "x" }),
            Button({
              id: 100n,
              className: "focus:w-8",
              label: "Save",
              commandId: "document.save",
              children: Text({ text: "Save" }),
            }),
          ],
        }),
        {
          actionPolicy: "allow-unmanaged",
          focusedNodeId: 100n,
          viewport: { columns: 40, rows: 2 },
        },
      );

      try {
        const node = nodeForCommand(renderer.scene, "document.save");
        expect(renderer.semantic.focusedNodeId).toBe(node.id);
        expect(node.style.layout.width).toEqual({ kind: "cells", value: 8 });
        expect(
          renderer.output.interaction.hitRegions.find(
            (region) => region.targetId === BigInt(node.id),
          )?.rect.width,
        ).toBe(8);
        expect(
          renderer.native.geometry?.hitRegions?.find((region) => region.target.node === node.id)
            ?.rect.width,
        ).toBe(8);
      } finally {
        expect(renderer.dispose().ok).toBe(true);
      }
    },
  );

  it.each(["row", "column"] as const)(
    "keeps an active responsive width utility ahead of the implicit fill in a %s layout",
    (direction) => {
      const renderer = createComponentTestRenderer(
        View({
          style: { layout: { direction, width: { kind: "fraction", weight: 1 } } },
          children: [
            Text({ text: "x" }),
            Button({
              id: "save",
              className: "sm:w-8",
              label: "Save",
              commandId: "document.save",
              children: Text({ text: "Save" }),
            }),
          ],
        }),
        {
          actionPolicy: "allow-unmanaged",
          styleEnvironment: { viewportWidth: 40, breakpoints: { sm: 40 } },
          viewport: { columns: 40, rows: 2 },
        },
      );

      try {
        const node = nodeForCommand(renderer.scene, "document.save");
        expect(node.style.layout.width).toEqual({ kind: "cells", value: 8 });
        expect(
          renderer.output.interaction.hitRegions.find(
            (region) => region.targetId === BigInt(node.id),
          )?.rect.width,
        ).toBe(8);
      } finally {
        expect(renderer.dispose().ok).toBe(true);
      }
    },
  );

  it.each(
    (["row", "column"] as const).flatMap((direction) =>
      [120, 40, 20].map((columns) => [direction, columns] as const),
    ),
  )(
    "uses className width for layout and pointer targeting in a %s layout at %i columns",
    async (direction, columns) => {
      const activations: string[] = [];
      const button = Button({
        id: "save",
        className: "w-8",
        label: "Save",
        commandId: "document.save",
        children: Text({ text: "Save" }),
      });
      const renderer = createComponentTestRenderer(
        View({
          style: { layout: { direction, width: { kind: "fraction", weight: 1 } } },
          children: [Text({ text: "x" }), button],
        }),
        {
          actions: { "document.save": () => undefined },
          onCommand: ({ commandId, inputRoute }) => {
            activations.push(`${commandId}:${inputRoute}`);
          },
          viewport: { columns, rows: 2 },
        },
      );

      try {
        const node = nodeForCommand(renderer.scene, "document.save");
        expect(node.style.layout.width).toEqual({ kind: "cells", value: 8 });
        const placement = renderer.output.rendered.layout.placements.find(
          (candidate) => candidate.id === node.id,
        );
        expect(placement?.rect.width).toBe(8);

        const target = renderer.native.geometry?.hitRegions?.find(
          (region) => region.target.node === node.id,
        );
        expect(target?.rect.width).toBe(8);
        const semanticHitRegion = renderer.output.interaction.hitRegions.find(
          (region) => region.targetId === BigInt(node.id),
        );
        expect(semanticHitRegion?.rect.width).toBe(8);
        const semanticTarget = renderer.screen.getByRole("button", { name: "Save" });
        expect(semanticTarget.node?.bounds?.width).toBe(8);
        expect(await renderer.user.keyboard("Tab")).toMatchObject({ ok: true });
        expect(renderer.semantic.focusedNodeId).toBe(node.id);
        expect(await renderer.user.keyboard("Enter")).toMatchObject({ ok: true });
        expect(await renderer.user.clickTarget(semanticTarget)).toMatchObject({
          ok: true,
        });
        expect(activations).toEqual(["document.save:keyboard", "document.save:pointer"]);
      } finally {
        expect(renderer.dispose().ok).toBe(true);
      }
    },
  );

  it.each(
    (["row", "column"] as const).flatMap((direction) =>
      [120, 40, 20].map((columns) => [direction, columns] as const),
    ),
  )("keeps the default Button stretched in a %s layout at %i columns", (direction, columns) => {
    const rendered = renderButton(
      Button({ label: "Run", style: { layout: { direction } } }),
      columns,
    );
    const node = nodeForCommand(rendered.scene, "button.activate");
    const placement = rendered.result.layout.placements.find(
      (candidate) => candidate.id === node.id,
    );

    expect(node.style.layout.width).toEqual({ kind: "fraction", weight: 1 });
    expect(placement?.rect.width).toBe(columns);
  });

  it.each([
    ["primary", "cyan"],
    ["danger", "red"],
  ] as const)(
    "drops the %s fill while the button is disabled so its muted label stays readable",
    (variant, fill) => {
      const enabled = unfocused(Button({ label: "Run", variant, children: Text({ text: "Run" }) }));
      const disabled = unfocused(
        Button({ label: "Run", variant, disabled: true, children: Text({ text: "Run" }) }),
      );
      expect(backgrounds(enabled)).toContain(fill);
      expect(backgrounds(disabled)).not.toContain(fill);
    },
  );

  it.each(["row", "column"] as const)(
    "keeps an authored w-auto intrinsic in a %s layout",
    (direction) => {
      const rendered = renderButton(
        Button({
          label: "Run",
          className: "w-auto",
          style: { layout: { direction } },
          children: Text({ text: "Run" }),
        }),
        40,
      );
      const node = nodeForCommand(rendered.scene, "button.activate");
      const placement = rendered.result.layout.placements.find(
        (candidate) => candidate.id === node.id,
      );

      expect(node.style.layout.width).toEqual({ kind: "auto" });
      expect(placement?.rect.width).toBeGreaterThan(0);
      expect(placement?.rect.width).toBeLessThan(40);
    },
  );

  it.each(["row", "column"] as const)(
    "keeps an active focus:w-auto intrinsic in a %s layout",
    (direction) => {
      const renderer = createComponentTestRenderer(
        Button({
          id: 100n,
          label: "Run",
          className: "focus:w-auto",
          style: { layout: { direction } },
          children: Text({ text: "Run" }),
        }),
        { focusedNodeId: 100n, viewport: { columns: 40, rows: 2 } },
      );

      try {
        const node = nodeForCommand(renderer.scene, "button.activate");
        const placement = renderer.output.rendered.layout.placements.find(
          (candidate) => candidate.id === node.id,
        );
        expect(node.style.layout.width).toEqual({ kind: "auto" });
        expect(placement?.rect.width).toBeGreaterThan(0);
        expect(placement?.rect.width).toBeLessThan(40);
      } finally {
        expect(renderer.dispose().ok).toBe(true);
      }
    },
  );

  it("keeps an explicit typed width ahead of className width", () => {
    const rendered = renderButton(
      Button({
        label: "Run",
        className: "w-8",
        style: { layout: { width: { kind: "cells", value: 4 } } },
      }),
      40,
    );
    const node = nodeForCommand(rendered.scene, "button.activate");
    const placement = rendered.result.layout.placements.find(
      (candidate) => candidate.id === node.id,
    );

    expect(node.style.layout.width).toEqual({ kind: "cells", value: 4 });
    expect(placement?.rect.width).toBe(4);
  });

  it("keeps an explicit typed auto width ahead of the implicit fill", () => {
    const rendered = renderButton(
      Button({ label: "Run", style: { layout: { width: { kind: "auto" } } } }),
      40,
    );
    const node = nodeForCommand(rendered.scene, "button.activate");

    expect(node.style.layout.width).toEqual({ kind: "auto" });
  });

  it("pairs Enter and Space with primary-pointer activation", async () => {
    const button = Button({ id: "save", label: "Save", commandId: "document.save" });

    expect(button.props).toMatchObject({
      label: "Save",
      semantics: { role: "button", name: "Save", state: { disabled: false } },
      style: {
        layout: { direction: "row", overflow: "clip" },
        interaction: { disabled: false, focusable: true },
        variant: { layout: { width: { kind: "fraction", weight: 1 } } },
      },
      bindings: [
        {
          commandId: "document.save",
          keyboardRoutes: [{ keys: ["Enter"] }, { keys: [" "] }],
          pointerRoutes: [{ gesture: "activate", button: "primary" }],
        },
      ],
    });

    const registry = createActionRegistry();
    expect(registry.register("document.save", () => undefined)).toMatchObject({ ok: true });
    const scene = projectUi(button);
    await dispatchPair(registry, scene, "document.save", "Enter", "activate", "primary");
  });

  it("suppresses activation from every authored disabled source", () => {
    const binding = {
      commandId: "document.save",
      keyboardRoutes: [{ keys: ["Enter"] }],
      pointerRoutes: [{ gesture: "activate" as const, button: "primary" as const }],
    };

    for (const button of [
      Button({ disabled: true, bindings: [binding] }),
      Button({ style: { interaction: { disabled: true } }, bindings: [binding] }),
      Button({ semantics: { role: "button", state: { disabled: true } }, bindings: [binding] }),
    ]) {
      expect(button.props).toMatchObject({
        style: { interaction: { disabled: true, focusable: true } },
        semantics: { role: "button", state: { disabled: true } },
        bindings: [{ commandId: "document.save", disabled: true }],
      });
      const scene = projectUi(button);
      const node = nodeForCommand(scene, "document.save");
      expect(node.style.interaction.disabled).toBe(true);
      expect(node.bindings[0]?.disabled).toBe(true);
    }
  });

  it("projects focus state while allowing recipes and named parts to replace paint", () => {
    const button = Button({
      id: "run",
      label: "Run",
      style: { paint: { foreground: "yellow" } },
      partStyles: {
        root: { className: "bg-danger" },
        content: { className: "underline" },
      },
      children: Text({ text: "Run" }),
    });
    expect(button.props.className).toContain("bg-danger");
    expect(button.props.style).toMatchObject({
      paint: { foreground: "yellow" },
      interaction: { disabled: false, focusable: true },
    });
    expect(getElementByText(button, "Run").props.className).toContain("underline");

    const baseline = renderButton(button, 20, 3);
    const focusedNode = nodeForCommand(baseline.scene, "button.activate");
    const styleState = createStyleStateSnapshot({
      interaction: baseline.interaction,
      focusedNodeId: BigInt(focusedNode.id),
    });
    const focusedRender = requireRender(
      renderNative(button, {
        baseRevision: null,
        revision: 2n,
        sessionGeneration: 1n,
        viewport: { columns: 20, rows: 3 },
        focusedNodeId: BigInt(focusedNode.id),
        styleState,
      }),
    );

    expect(
      baseline.scene.nodes.find((node) => node.id === focusedNode.id)?.style.interaction,
    ).toMatchObject({ focusable: true, disabled: false });
    // The bordered button paints a plain border style and the label style in the
    // same colours; the focus emphasis lands on the label.
    const focusedAttributes = focusedRender.cellFrame.styles
      .filter((style) => `${style.foreground}/${style.background}` === "yellow/red")
      .flatMap((style) => style.attributes);
    expect(focusedAttributes).toContain("inverse");
    expect(focusedAttributes).toContain("underline");
  });

  // Default theme: accent is cyan, danger red. `inverse` would swap the label's
  // colours and leave the surface colour, not the fill, under the label cells.
  it.each([
    ["primary", "cyan"],
    ["danger", "red"],
  ] as const)("keeps the %s fill under a focused one-row label", (variant, fill) => {
    const button = Button({
      id: "run",
      label: "Deny",
      variant,
      className: "p-0",
      children: Text({ text: "Deny" }),
    });
    const options = {
      baseRevision: null,
      revision: 1n,
      sessionGeneration: 1n,
      viewport: { columns: 20, rows: 1 },
    };
    const baseline = requireRender(renderNative(button, options));
    const focusedNode = nodeForCommand(baseline.scene, "button.activate");
    const focused = requireRender(
      renderNative(button, {
        ...options,
        revision: 2n,
        focusedNodeId: BigInt(focusedNode.id),
        styleState: createStyleStateSnapshot({
          interaction: baseline.interaction,
          focusedNodeId: BigInt(focusedNode.id),
        }),
      }),
    );

    const labelStyles = focused.cellFrame.styles.filter((style) => style.foreground !== "default");
    expect(labelStyles.length).toBeGreaterThan(0);
    for (const style of labelStyles) {
      expect(style.background).toBe(fill);
      expect(style.attributes).not.toContain("inverse");
      expect(style.attributes).toContain("underline");
    }
  });

  it("projects a visible active press cue with selection and focus tokens", () => {
    const button = Button({ id: "run", label: "Run", children: Text({ text: "Run" }) });
    const baseline = renderButton(button, 20, 3);
    const buttonNode = nodeForCommand(baseline.scene, "button.activate");
    const activeState = createStyleStateSnapshot({
      interaction: baseline.interaction,
      activeNodeIds: [BigInt(buttonNode.id)],
    });
    const activeRender = requireRender(
      renderNative(button, {
        baseRevision: null,
        revision: 2n,
        sessionGeneration: 1n,
        viewport: { columns: 20, rows: 3 },
        styleState: activeState,
      }),
    );

    expect(activeRender.cellFrame.styles).toContainEqual(
      expect.objectContaining({ background: "blue", attributes: ["underline", "inverse"] }),
    );
  });

  it.each([1, 8, 20])("stays bounded in a %i-column forced-cell viewport", (columns) => {
    const button = Button({
      label: "A very long button label",
      style: { layout: { width: { kind: "cells", value: 1 } } },
      children: "A very long button label",
    });
    const rendered = renderButton(button, columns);

    expect(button.props.style).toMatchObject({
      layout: { width: { kind: "cells", value: 1 }, overflow: "clip" },
    });
    expect(rendered.cellFrame.columns).toBe(columns);
    expect(rendered.cellFrame.cells).toHaveLength(columns * 2);
    assertBounded(rendered, columns);
  });

  it.each<readonly [string, () => UIChild]>([
    ["a plain string", () => "Save"],
    ["a Row of Text", () => Row({ children: Text({ text: "Save" }) })],
    [
      "an Icon and Text",
      () => Row({ children: [Icon({ name: "check", label: "ok" }), Text({ text: "Save" })] }),
    ],
  ])("targets the button when its centre lands on %s", async (_name, label) => {
    const { hit, button } = await clickCentreHit(
      Button({ label: "Save", commandId: "document.save", children: label() }),
      "document.save",
      { columns: 20, rows: 3 },
    );
    expect(hit).toBe(button);
  });

  it("preserves factory label interaction without nested children", () => {
    const interactive = [
      Text({ text: "Pointer", style: { interaction: { pointerEvents: "auto" } } }),
      Text({ text: "Bound", bindings: [{ commandId: "label.activate" }] }),
    ];
    const plain = Text({ text: "Plain" });
    const labels = [...interactive, plain].map((resolved) =>
      createViewportElement(() => resolved, undefined, undefined, Text({ text: "Fallback" })),
    );
    const button = resolveViewportTree(Button({ label: "Save", children: labels }), {
      viewport: { columns: 20, rows: 4 },
    });
    expect(button.children[0]?.props.style).toMatchObject({
      interaction: { pointerEvents: "auto" },
    });
    expect(button.children[1]?.props.bindings).toEqual(interactive[1]?.props.bindings);
    expect(button.children[1]?.props.style).not.toMatchObject({
      interaction: { pointerEvents: "none" },
    });
    expect(button.children[2]?.props.style).toMatchObject({
      interaction: { pointerEvents: "none" },
    });
  });

  it("preserves factory label interaction with nested children", () => {
    const interactive = [
      Text({ text: "Pointer", style: { interaction: { pointerEvents: "auto" } } }),
      Text({ text: "Bound", bindings: [{ commandId: "label.activate" }] }),
    ];
    const plain = Text({ text: "Plain" });
    const labels = [...interactive, plain].map((resolved) =>
      createViewportElement(
        () => View({ ...resolved.props, children: plain }),
        undefined,
        undefined,
        View({ children: plain }),
      ),
    );
    const button = resolveViewportTree(Button({ label: "Save", children: labels }), {
      viewport: { columns: 20, rows: 4 },
    });
    expect(button.children[0]?.props.style).toMatchObject({
      interaction: { pointerEvents: "auto" },
    });
    expect(button.children[1]?.props.bindings).toEqual(interactive[1]?.props.bindings);
    expect(button.children[1]?.props.style).not.toMatchObject({
      interaction: { pointerEvents: "none" },
    });
    expect(button.children[2]?.props.style).toMatchObject({
      interaction: { pointerEvents: "none" },
    });
    expect(button.children[0]?.children[0]?.props).toEqual(plain.props);
    expect(button.children[1]?.children[0]?.props).toEqual(plain.props);
    expect(button.children[2]?.children[0]?.props.style).toMatchObject({
      interaction: { pointerEvents: "none" },
    });
  });

  it("keeps an authored pointerEvents on a label child", () => {
    const authored = Text({ text: "Save", style: { interaction: { pointerEvents: "auto" } } });
    const plain = Text({ text: "Plain" });
    const button = Button({
      label: "Save",
      commandId: "document.save",
      children: [authored, plain],
    });
    expect(button.children.map((child) => child.props.style)).toMatchObject([
      { interaction: { pointerEvents: "auto" } },
      { interaction: { pointerEvents: "none" } },
    ]);
  });
});
