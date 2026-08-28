import { fail } from "node:assert/strict";

import { expect } from "vitest";

import { renderElement, type RenderedElement, type UIElement } from "@sytui/jsx";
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
    for (const node of rendered.result.accessibility.nodes) {
      expect(node.name.trim().length, `${entry.name} accessibility name`).toBeGreaterThan(0);
      const source =
        rendered.scene.nodes.find((candidate) => candidate.id === node.id) ??
        fail(`${entry.name} source for ${node.id}`);
      const placement = rendered.result.layout.placements.find(
        (candidate) => candidate.id === node.id,
      );
      expect(
        node.state.disabled || !source.style.interaction.disabled,
        `${entry.name} disabled state`,
      ).toBe(true);
      expect(node.actions.includes("focus"), `${entry.name} focusable action`).toBe(
        source.style.interaction.focusable && !node.state.disabled,
      );
      expect(node.bounds === null, `${entry.name} accessibility bounds`).toBe(
        placement?.visible !== true,
      );
      expect(focusOrder.has(node.id), `${entry.name} focus order`).toBe(
        node.actions.includes("focus") && placement?.visible === true,
      );
    }
  }
  return CATALOGUE.length;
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
