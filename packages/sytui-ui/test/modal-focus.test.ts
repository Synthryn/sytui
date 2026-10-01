import { describe, expect, it } from "vitest";

import { createComponentTestRenderer, type ComponentTestRenderer } from "@sytui/testing";
import { DialogController } from "@sytui/controllers";
import { FocusManager } from "@sytui/core";
import {
  jsx,
  lowerSemanticTreeWithMetadata,
  Portal,
  semanticArtifactsForScene,
  View,
} from "@sytui/jsx";
import { Button, CommandPalette, Dialog, Popover, Stack, type UIElement } from "../src/index.ts";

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

function focusRoot(invokerId: string, overlay?: UIElement, includeInvoker = true): UIElement {
  const children = [Button({ id: 11, label: "previous focus" })];
  if (includeInvoker) children.push(Button({ id: invokerId, label: "explicit invoker" }));
  if (overlay !== undefined) children.push(overlay);
  return View({ children });
}

function focusArtifactsFor(element: UIElement, revision: bigint, focusedNodeId?: bigint) {
  const projection = lowerSemanticTreeWithMetadata(element, {
    baseRevision: null,
    revision,
    sessionGeneration: 1n,
    viewport: VIEWPORT,
    ...(focusedNodeId === undefined ? {} : { focusedNodeId }),
  });
  if (!projection.ok) throw new Error(projection.error.code);
  const artifacts = semanticArtifactsForScene(
    projection.value.scene,
    focusedNodeId,
    projection.value.syntheticNodeIds,
    projection.value.overlayInvokers,
  );
  if (!artifacts.ok) throw new Error(artifacts.error.code);
  return { artifacts: artifacts.value, projection: projection.value };
}

function required<Value>(value: Value | null | undefined, label: string): Value {
  if (value === undefined || value === null) throw new Error(`${label} is missing`);
  return value;
}

function requireSemanticFailure(element: UIElement) {
  const result = lowerSemanticTreeWithMetadata(element, {
    baseRevision: null,
    revision: 1n,
    sessionGeneration: 1n,
    viewport: VIEWPORT,
  });
  if (result.ok) throw new Error("expected authored missing relationship to fail validation");
  return result.error;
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
  it.each([
    [
      "Dialog",
      (invokerId: string) =>
        jsx(
          Dialog,
          {
            open: true,
            invokerId,
            children: Button({ id: "modal-action", label: "modal action" }),
          },
          "dialog-jsx-key",
        ),
    ],
    [
      "modal Popover",
      (invokerId: string) =>
        jsx(
          Popover,
          {
            open: true,
            layer: "modal",
            invokerId,
            children: Button({ id: "modal-action", label: "modal action" }),
          },
          "popover-jsx-key",
        ),
    ],
  ])("restores the explicit authored invoker for %s", (_name, createOverlay) => {
    expect.hasAssertions();
    const invokerId = "trigger:second";
    const focus = new FocusManager();
    const previous = focusArtifactsFor(focusRoot(invokerId), 1n);
    expect(focus.replaceScopes(previous.artifacts.interaction.focusScopes).ok).toBe(true);
    expect(focus.focus(11n).ok).toBe(true);

    const opened = focusArtifactsFor(focusRoot(invokerId, createOverlay(invokerId)), 2n, 11n);
    const invokerNode = required(
      opened.projection.scene.nodes.find((node) => node.semantics?.name === "explicit invoker"),
      "explicit invoker node",
    );
    const modalScope = required(
      opened.artifacts.interaction.focusScopes.find((scope) => scope.modal),
      "modal focus scope",
    );
    const modalInvokerId = required(modalScope.invokerId, "modal invoker");
    expect(modalInvokerId).toBe(BigInt(invokerNode.id));
    expect(modalInvokerId).not.toBe(11n);
    expect(focus.replaceScopes(opened.artifacts.interaction.focusScopes).ok).toBe(true);
    expect(focus.pushModal(modalScope.id, modalInvokerId).ok).toBe(true);

    const closed = focusArtifactsFor(focusRoot(invokerId), 3n, 11n);
    expect(focus.replaceScopes(closed.artifacts.interaction.focusScopes).ok).toBe(true);
    expect(focus.state.focusedNodeId).toBe(BigInt(invokerNode.id));
  });

  it("falls back to the first current parent target when the invoker disappears while open", () => {
    const invokerId = "trigger:secondary";
    const focus = new FocusManager();
    const previous = focusArtifactsFor(focusRoot(invokerId), 1n);
    expect(focus.replaceScopes(previous.artifacts.interaction.focusScopes).ok).toBe(true);
    expect(focus.focus(11n).ok).toBe(true);

    const opened = focusArtifactsFor(
      focusRoot(
        invokerId,
        Dialog({ columns: VIEWPORT.columns, invokerId, children: Button({ id: "action" }) }),
      ),
      2n,
      11n,
    );
    const modalScope = required(
      opened.artifacts.interaction.focusScopes.find((scope) => scope.modal),
      "modal focus scope",
    );
    const modalInvokerId = required(modalScope.invokerId, "modal invoker");
    expect(focus.replaceScopes(opened.artifacts.interaction.focusScopes).ok).toBe(true);
    expect(focus.pushModal(modalScope.id, modalInvokerId).ok).toBe(true);

    const afterRemoval = focusArtifactsFor(
      focusRoot(
        invokerId,
        Dialog({ columns: VIEWPORT.columns, invokerId, children: Button({ id: "action" }) }),
        false,
      ),
      3n,
    );
    expect(
      afterRemoval.artifacts.interaction.focusScopes.find((scope) => scope.modal)?.invokerId,
    ).toBeUndefined();
    const overlay = afterRemoval.projection.scene.nodes.find(
      (node) => node.props.kind === "overlay",
    );
    expect(overlay?.semantics?.relationships).toEqual([]);
    expect(focus.replaceScopes(afterRemoval.artifacts.interaction.focusScopes).ok).toBe(true);

    const closed = focusArtifactsFor(focusRoot(invokerId, undefined, false), 4n);
    expect(focus.replaceScopes(closed.artifacts.interaction.focusScopes).ok).toBe(true);
    expect(focus.state.focusedNodeId).toBe(11n);
  });

  it.each([
    [
      "Dialog",
      (invokerId: string) =>
        jsx(
          Dialog,
          {
            open: true,
            invokerId,
            children: Button({ id: "modal-action", label: "modal action" }),
          },
          "dialog-jsx-key",
        ),
    ],
    [
      "modal Popover",
      (invokerId: string) =>
        jsx(
          Popover,
          {
            open: true,
            layer: "modal",
            invokerId,
            children: Button({ id: "modal-action", label: "modal action" }),
          },
          "popover-jsx-key",
        ),
    ],
  ])("projects the explicit authored ID into the %s scope", (_name, createOverlay) => {
    const invokerId = "trigger:second";
    const projected = focusArtifactsFor(
      View({
        children: [
          Button({ id: 11, label: "previous focus" }),
          Button({ id: invokerId, label: "explicit invoker" }),
          createOverlay(invokerId),
        ],
      }),
      1n,
      11n,
    );
    const invokerNode = required(
      projected.projection.scene.nodes.find((node) => node.semantics?.name === "explicit invoker"),
      "explicit invoker node",
    );
    const modalScope = required(
      projected.artifacts.interaction.focusScopes.find((scope) => scope.modal === true),
      "modal focus scope",
    );
    expect(modalScope.invokerId).toBe(BigInt(invokerNode.id));
    expect(modalScope.invokerId).not.toBe(11n);
  });

  it("uses the resolved controller invoker instead of stale responsive fallback metadata", () => {
    const controller = new DialogController({ invokerId: "22", open: true });
    const element = View({
      children: [
        Button({ id: 22, label: "first trigger" }),
        Button({ id: 33, label: "second trigger" }),
        Dialog({ controller, children: Button({ id: "modal-action", label: "modal action" }) }),
      ],
    });

    expect(
      focusArtifactsFor(element, 1n).artifacts.interaction.focusScopes.find((scope) => scope.modal)
        ?.invokerId,
    ).toBe(22n);
    expect(controller.close().ok).toBe(true);
    expect(controller.open("33").ok).toBe(true);

    const reopened = focusArtifactsFor(element, 2n);
    const dialog = required(
      reopened.projection.scene.nodes.find((node) => node.props.kind === "overlay"),
      "resolved dialog",
    );
    const modalScope = required(
      reopened.artifacts.interaction.focusScopes.find((scope) => scope.modal),
      "reopened modal scope",
    );
    expect(dialog.semantics?.relationships).toContain("33");
    expect(modalScope.invokerId).toBe(33n);
  });

  it("does not restore a responsive fallback invoker after the controller clears it", () => {
    const controller = new DialogController({ invokerId: "22", open: true });
    const element = View({
      children: [
        Button({ id: 22, label: "first trigger" }),
        Dialog({ controller, children: Button({ id: "modal-action", label: "modal action" }) }),
      ],
    });

    expect(
      focusArtifactsFor(element, 1n).artifacts.interaction.focusScopes.find((scope) => scope.modal)
        ?.invokerId,
    ).toBe(22n);
    expect(controller.close().ok).toBe(true);
    expect(controller.open(null).ok).toBe(true);

    const cleared = focusArtifactsFor(element, 2n);
    const dialog = required(
      cleared.projection.scene.nodes.find((node) => node.props.kind === "overlay"),
      "resolved dialog",
    );
    const modalScope = required(
      cleared.artifacts.interaction.focusScopes.find((scope) => scope.modal),
      "resolved modal scope",
    );
    expect(dialog.semantics?.relationships).toBeUndefined();
    expect(modalScope).not.toHaveProperty("invokerId");
  });

  it("keeps invoker metadata through Stack content-part styling", () => {
    const invokerId = 22;
    const projected = focusArtifactsFor(
      View({
        children: [
          Button({ id: invokerId, label: "stack trigger" }),
          Stack({
            children: Dialog({
              columns: VIEWPORT.columns,
              invokerId,
              children: Button({ id: "modal-action", label: "modal action" }),
            }),
            partStyles: { content: { className: "bg-surface" } },
          }),
        ],
      }),
      1n,
    );
    const trigger = required(
      projected.projection.scene.nodes.find((node) => node.semantics?.name === "stack trigger"),
      "stack trigger",
    );
    const modalScope = required(
      projected.artifacts.interaction.focusScopes.find((scope) => scope.modal),
      "stack modal scope",
    );

    expect(modalScope.invokerId).toBe(BigInt(trigger.id));
  });

  it("prunes only stale generated invoker relationships before scene validation", () => {
    const missingId = "missing-trigger";
    const generated = focusArtifactsFor(
      Dialog({
        columns: VIEWPORT.columns,
        id: "generated-dialog",
        invokerId: missingId,
        children: Button({ id: "modal-action", label: "modal action" }),
      }),
      1n,
    );

    const overlay = required(
      generated.projection.scene.nodes.find((node) => node.props.kind === "overlay"),
      "generated dialog",
    );
    expect(overlay?.semantics?.relationships).toEqual([]);
    const modalScope = required(
      generated.artifacts.interaction.focusScopes.find((scope) => scope.modal),
      "generated modal scope",
    );
    expect(modalScope.invokerId).toBeUndefined();

    const authoredError = requireSemanticFailure(
      Dialog({
        columns: VIEWPORT.columns,
        id: "authored-dialog",
        invokerId: missingId,
        semantics: { role: "dialog", relationships: [missingId] },
        children: Button({ id: "modal-action", label: "modal action" }),
      }),
    );
    expect(authoredError.code).toBe("SYTUI_CROSS_REFERENCE_INVALID");
  });

  it.each([
    ["disabled", { disabled: true }],
    ["non-focusable", { style: { interaction: { focusable: false } } }],
  ])("omits a %s explicit invoker without removing its valid relationship", (_state, props) => {
    const invokerId = "trigger:ineligible";
    const projected = focusArtifactsFor(
      View({
        children: [
          Button({ id: invokerId, label: "ineligible trigger", ...props }),
          Dialog({
            columns: VIEWPORT.columns,
            invokerId,
            children: Button({ id: "modal-action", label: "modal action" }),
          }),
        ],
      }),
      1n,
    );
    const trigger = required(
      projected.projection.scene.nodes.find(
        (node) => node.semantics?.name === "ineligible trigger",
      ),
      "ineligible trigger",
    );
    const overlay = required(
      projected.projection.scene.nodes.find((node) => node.props.kind === "overlay"),
      "dialog overlay",
    );
    const modalScope = required(
      projected.artifacts.interaction.focusScopes.find((scope) => scope.modal),
      "modal focus scope",
    );

    expect(trigger).toBeDefined();
    expect(overlay?.semantics?.relationships).toContain(trigger?.id);
    expect(modalScope.invokerId).toBeUndefined();
  });

  it("nests modal scopes by overlay containment and refuses portal reparenting", () => {
    const nested = focusArtifactsFor(
      View({
        children: [
          Button({ id: "root-trigger", label: "root trigger" }),
          Dialog({
            columns: VIEWPORT.columns,
            id: "outer-dialog",
            label: "outer dialog",
            children: [
              Button({ id: "outer-trigger", label: "outer trigger" }),
              Dialog({
                columns: VIEWPORT.columns,
                id: "inner-dialog",
                invokerId: "outer-trigger",
                label: "inner dialog",
                children: Button({ id: "inner-action", label: "inner action" }),
              }),
            ],
          }),
        ],
      }),
      1n,
    );
    const inner = required(
      nested.projection.scene.nodes.find((node) => node.semantics?.name === "inner dialog"),
      "inner dialog",
    );
    const outerTrigger = required(
      nested.projection.scene.nodes.find((node) => node.semantics?.name === "outer trigger"),
      "outer trigger",
    );
    const outerScope = required(
      nested.artifacts.interaction.focusScopes.find((scope) => scope.id === "modal"),
      "outer focus scope",
    );
    const innerScope = required(
      nested.artifacts.interaction.focusScopes.find((scope) => scope.id === `modal:${inner.id}`),
      "inner focus scope",
    );
    expect(innerScope?.parentId).toBe(outerScope?.id);
    expect(innerScope.invokerId).toBe(BigInt(outerTrigger.id));

    const portaled = focusArtifactsFor(
      View({
        children: [
          Button({ id: "outer-trigger", label: "outer trigger" }),
          Dialog({
            columns: VIEWPORT.columns,
            label: "outer dialog",
            children: Portal({
              target: "main",
              children: Dialog({
                columns: VIEWPORT.columns,
                id: "portaled-inner-dialog",
                invokerId: "outer-trigger",
                label: "portaled inner dialog",
                children: Button({ id: "inner-action", label: "inner action" }),
              }),
            }),
          }),
        ],
      }),
      1n,
    );
    const portalInner = required(
      portaled.projection.scene.nodes.find(
        (node) => node.semantics?.name === "portaled inner dialog",
      ),
      "portaled inner dialog",
    );
    const portalInnerScope = required(
      portaled.artifacts.interaction.focusScopes.find(
        (scope) => scope.id === `modal:${portalInner.id}`,
      ),
      "portaled focus scope",
    );
    expect(portalInnerScope?.parentId).toBe("root");
    expect(portalInnerScope?.invokerId).toBeUndefined();
  });

  it.each([
    ["root", "root-trigger"],
    ["self", "inner-dialog"],
    ["descendant", "inner-action"],
    ["foreign modal", "foreign-trigger"],
  ])("keeps nested modal containment for a %s invoker", (_kind, invokerId) => {
    const projection = focusArtifactsFor(
      View({
        children: [
          Button({ id: "root-trigger", label: "root trigger" }),
          Dialog({
            columns: VIEWPORT.columns,
            id: "outer-dialog",
            label: "outer dialog",
            children: [
              Dialog({
                columns: VIEWPORT.columns,
                id: "foreign-dialog",
                label: "foreign dialog",
                children: Button({ id: "foreign-trigger", label: "foreign trigger" }),
              }),
              Dialog({
                columns: VIEWPORT.columns,
                id: "inner-dialog",
                invokerId,
                label: "inner dialog",
                children: Button({ id: "inner-action", label: "inner action" }),
              }),
            ],
          }),
        ],
      }),
      1n,
    );
    const inner = required(
      projection.projection.scene.nodes.find((node) => node.semantics?.name === "inner dialog"),
      "inner dialog",
    );
    const scope = required(
      projection.artifacts.interaction.focusScopes.find(
        (candidate) => candidate.id === `modal:${inner.id}`,
      ),
      "inner focus scope",
    );
    expect(scope?.parentId).toBe("modal");
    expect(scope?.invokerId).toBeUndefined();
  });

  it.each([
    [
      "default Popover",
      (invokerId: string) =>
        Popover({
          open: true,
          invokerId,
          children: Button({ id: "popover-action", label: "popover action" }),
        }),
    ],
    [
      "non-modal Dialog",
      (invokerId: string) =>
        Dialog({
          open: true,
          modal: false,
          invokerId,
          children: Button({ id: "dialog-action", label: "dialog action" }),
        }),
    ],
  ])("keeps focus unchanged for %s", (_name, createOverlay) => {
    const invokerId = "trigger:second";
    const focus = new FocusManager();
    const previous = focusArtifactsFor(focusRoot(invokerId), 1n);
    expect(focus.replaceScopes(previous.artifacts.interaction.focusScopes).ok).toBe(true);
    expect(focus.focus(11n).ok).toBe(true);
    const rendered = focusArtifactsFor(focusRoot(invokerId, createOverlay(invokerId)), 2n, 11n);
    expect(rendered.artifacts.interaction.focusScopes.some((scope) => scope.modal === true)).toBe(
      false,
    );
    expect(focus.replaceScopes(rendered.artifacts.interaction.focusScopes).ok).toBe(true);
    expect(focus.state.focusedNodeId).toBe(11n);
  });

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
