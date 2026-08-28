import { fail } from "node:assert/strict";

import { expect } from "vitest";

import { renderElement, type RenderedElement, type UIElement } from "@sytui/jsx";
import type { AccessibilityNode, SceneNode } from "@sytui/spec";
import {
  Button,
  CATALOGUE,
  Checkbox,
  createExtensionScope,
  Input,
  Radio,
  SecretInput,
  Switch,
} from "../src/index.ts";
import { requireRender } from "./helpers.ts";

export function assertCatalogueViewport(columns: number, rows: number): number {
  let accessibilityCoverage = 0;
  for (const entry of CATALOGUE) {
    const example = entry.examples[0] ?? fail(`missing example for ${entry.name}`);
    const rendered = renderExample(example.render(), columns, rows);

    expect(rendered.cellFrame.columns, entry.name).toBe(columns);
    expect(rendered.cellFrame.rows, entry.name).toBe(rows);
    expect(rendered.cellFrame.cells, entry.name).toHaveLength(columns * rows);

    for (const placement of rendered.result.layout.placements) {
      expect(placement.clippedRect === null, `${entry.name} clipping`).toBe(!placement.visible);
      expect(placement.clippedRect?.x ?? 0, `${entry.name} x`).toBeGreaterThanOrEqual(0);
      expect(placement.clippedRect?.y ?? 0, `${entry.name} y`).toBeGreaterThanOrEqual(0);
      expect(
        (placement.clippedRect?.x ?? 0) + (placement.clippedRect?.width ?? 0),
        `${entry.name} right`,
      ).toBeLessThanOrEqual(columns);
      expect(
        (placement.clippedRect?.y ?? 0) + (placement.clippedRect?.height ?? 0),
        `${entry.name} bottom`,
      ).toBeLessThanOrEqual(rows);
    }

    const focusOrder = new Set(rendered.interaction.focusOrder.map((nodeId) => nodeId.toString()));
    const expectedNodes = rendered.scene.nodes.filter(hasSemantics);
    const accessibilityNodes = rendered.result.accessibility.nodes;
    expect(accessibilityNodes.length, `${entry.name} accessibility coverage`).toBe(
      expectedNodes.length,
    );
    expect(
      new Set(accessibilityNodes.map((node) => node.id)),
      `${entry.name} accessibility node IDs`,
    ).toEqual(new Set(expectedNodes.map((node) => node.id)));
    accessibilityCoverage += expectedNodes.length;

    for (const source of expectedNodes) {
      const node =
        accessibilityNodes.find((candidate) => candidate.id === source.id) ??
        fail(`${entry.name} accessibility node for ${source.id}`);
      const semantics = source.semantics;
      expect(node.name.trim().length, `${entry.name} accessibility name`).toBeGreaterThan(0);
      expect(node.role, `${entry.name} accessibility role for ${source.id}`).toBe(semantics.role);
      expect(node.name, `${entry.name} accessibility name for ${source.id}`).toBe(semantics.name);
      expect(node.state, `${entry.name} accessibility state for ${source.id}`).toEqual({
        checked: semantics.state.checked,
        disabled: semantics.state.disabled || source.style.interaction.disabled,
        expanded: semantics.state.expanded,
        selected: semantics.state.selected,
      });
      const placement = rendered.result.layout.placements.find(
        (candidate) => candidate.id === source.id,
      );
      expect(node.actions, `${entry.name} accessibility actions for ${source.id}`).toEqual(
        expectedAccessibilityActions(source),
      );
      expect(node.bounds, `${entry.name} accessibility bounds for ${source.id}`).toEqual(
        accessibilityBounds(placement),
      );
      expect(focusOrder.has(node.id), `${entry.name} focus order for ${source.id}`).toBe(
        node.actions.includes("focus") && placement?.visible === true,
      );
    }
  }
  return accessibilityCoverage;
}

export function assertControlStateMatrix(): number {
  const controls = [
    {
      create: (disabled: boolean): UIElement =>
        Button({ id: "button", label: "button", disabled, children: "button" }),
      role: "button",
    },
    {
      create: (disabled: boolean): UIElement => Checkbox({ id: "checkbox", disabled }),
      role: "checkbox",
    },
    {
      create: (disabled: boolean): UIElement => Input({ id: "input", disabled, value: "draft" }),
      role: "textbox",
    },
    {
      create: (disabled: boolean): UIElement => Radio({ id: "radio", disabled, columns: 20 }),
      role: "radio",
    },
    {
      create: (disabled: boolean): UIElement => SecretInput({ id: "secret", disabled }),
      role: "textbox",
    },
    {
      create: (disabled: boolean): UIElement => Switch({ id: "switch", disabled, columns: 20 }),
      role: "switch",
    },
  ] as const;

  for (const control of controls) {
    for (const disabled of [false, true]) {
      const rendered = renderExample(control.create(disabled), 20, 8);
      const node =
        rendered.result.accessibility.nodes.find((candidate) => candidate.role === control.role) ??
        fail(`${control.role} semantic node`);
      const source =
        rendered.scene.nodes.find((candidate) => candidate.id === node.id) ??
        fail(`${control.role} source node`);

      expect(node.state.disabled, `${control.role} disabled state`).toBe(disabled);
      expect(source.style.interaction.disabled, `${control.role} interaction state`).toBe(disabled);
      expect(node.actions.includes("activate"), `${control.role} actions`).toBe(!disabled);
      expect(
        source.bindings.some(
          (binding) =>
            !binding.disabled &&
            binding.keyboardRoutes.length > 0 &&
            binding.pointerRoutes.length > 0,
        ),
        `${control.role} keyboard/pointer parity`,
      ).toBe(!disabled);
      expect(
        source.bindings.every((binding) => binding.disabled),
        `${control.role} routes`,
      ).toBe(disabled);
      expect(rendered.interaction.focusOrder.includes(BigInt(node.id))).toBe(!disabled);
      expect(node.bounds, `${control.role} bounds`).not.toBeNull();
    }
  }
  return controls.length * 2;
}

export function assertCustomSurfaceMatrix(): string {
  const scope = createExtensionScope({ viewport: { columns: 20, rows: 8 } });
  const cell = scope.customCell<{ readonly value: string }>(
    "status",
    (value) => `status: ${value.value}`,
  );
  const rendered = renderExample(
    cell({ value: { value: "ready" }, label: "build status", maxWidth: 20 }),
    20,
    8,
  );
  const node =
    rendered.result.accessibility.nodes.find(
      (candidate) => candidate.role === "cell" && candidate.name === "build status",
    ) ?? fail("missing custom surface semantic node");

  expect(node).toMatchObject({ role: "cell", name: "build status" });
  expect(node.bounds).not.toBeNull();
  const text = rendered.cellFrame.spans.map((span) => span.text).join("");
  expect(text).toContain("status: ready");
  scope.dispose();
  return text;
}

function renderExample(element: UIElement, columns: number, rows: number): RenderedElement {
  return requireRender(
    renderElement(element, {
      baseRevision: null,
      revision: 1n,
      sessionGeneration: 1n,
      viewport: { columns, rows },
    }),
  );
}

type SemanticSceneNode = SceneNode & {
  readonly semantics: NonNullable<SceneNode["semantics"]>;
};

function hasSemantics(node: SceneNode): node is SemanticSceneNode {
  return node.semantics !== null;
}

function expectedAccessibilityActions(node: SemanticSceneNode): AccessibilityNode["actions"] {
  if (node.semantics.state.disabled || node.style.interaction.disabled) return [];

  const actions: AccessibilityNode["actions"][number][] = [];
  if (
    node.bindings.some(
      (binding) =>
        !binding.disabled &&
        (binding.keyboardRoutes.length > 0 || binding.pointerRoutes.length > 0),
    )
  ) {
    actions.push("activate");
  }
  if (node.style.interaction.focusable) actions.push("focus");
  if (node.props.kind === "input") actions.push("set-value");
  return actions;
}

function accessibilityBounds(
  placement: RenderedElement["result"]["layout"]["placements"][number] | undefined,
): AccessibilityNode["bounds"] {
  const clippedRect = placement?.clippedRect;
  if (clippedRect === null || clippedRect === undefined) return null;
  return {
    column: clippedRect.x,
    coordinateSpace: "surface-cells",
    height: clippedRect.height,
    row: clippedRect.y,
    width: clippedRect.width,
  };
}
