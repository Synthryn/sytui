import { describe, expect, it } from "vitest";

import { ToastQueueController, type ToastQueueItem } from "@sytui/controllers";
import type { InputInteractionReceipt } from "@sytui/host-node";
import { createComponentTestRenderer, type ComponentTestResult } from "@sytui/testing";
import {
  Button,
  Stack,
  Toast,
  ToastStack,
  dispatchControllerAction,
  MAX_TOAST_STACK_ITEMS,
} from "../src/index.ts";
import { childAt, projectUi, renderNative } from "./helpers.ts";
import type { UIElement } from "@sytui/jsx";

const items: readonly ToastQueueItem[] = [
  { id: "sync", title: "sync", message: "changes uploaded", tone: "success" },
  { id: "warning", message: "offline", tone: "warning", dismissible: false },
];

function findCommand(element: UIElement, commandId: string): UIElement | undefined {
  if (element.props.bindings !== undefined) {
    const bindings = element.props.bindings;
    if (Array.isArray(bindings) && bindings.some((binding) => hasCommand(binding, commandId))) {
      return element;
    }
  }
  for (const child of element.children) {
    if (typeof child !== "object" || child === null || Array.isArray(child)) continue;
    const match = findCommand(child, commandId);
    if (match !== undefined) return match;
  }
  return undefined;
}

function hasCommand(value: unknown, commandId: string): boolean {
  return isRecord(value) && value.commandId === commandId;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireReceiptCommand(
  result: ComponentTestResult<InputInteractionReceipt>,
): NonNullable<InputInteractionReceipt["command"]> {
  if (!result.ok) throw new Error("toast action was not handled");
  const command = result.value.command;
  if (command === null) throw new Error("toast action did not produce a command");
  return command;
}

function requireDefined<Value>(value: Value | undefined): Value {
  if (value === undefined) throw new Error("toast geometry is missing");
  return value;
}

describe("ToastStack", () => {
  it("renders a useful empty state without creating overlay noise", () => {
    const stack = ToastStack({ id: "notices", items: [] });

    expect(stack).toMatchObject({
      kind: "view",
      props: {
        semantics: { role: "region", name: "notifications" },
        style: { interaction: { focusable: false } },
      },
    });
    expect(childAt(stack, 0).props).toMatchObject({
      semantics: { role: "status", value: "no notifications" },
    });
  });

  it("keeps item identities stable and makes dismissal keyboard/pointer reachable", () => {
    const stack = ToastStack({ id: "notices", columns: 20, items });

    expect(stack.props).toMatchObject({
      semantics: {
        role: "region",
        relationships: ["notices:toast:key-sync", "notices:toast:key-warning"],
      },
      style: { layout: { width: { kind: "percent", basisPoints: 10_000 } } },
    });
    expect(stack.kind).toBe("overlay");
    expect(stack.props.layer).toBe("system");
    const first = childAt(stack, 0);
    expect(first).toMatchObject({
      kind: "view",
      props: { id: "notices:toast:key-sync" },
    });
    const dismiss = findCommand(first, "toast-queue.dismiss");
    expect(dismiss).toBeDefined();
    expect(dismiss?.props).toMatchObject({
      bindings: [
        {
          actionId: "sync",
          commandId: "toast-queue.dismiss",
          keyboardRoutes: [{ keys: ["Enter"] }, { keys: [" "] }, { keys: ["Escape"] }],
          pointerRoutes: [
            { gesture: "activate", button: "primary" },
            { gesture: "context", button: "secondary" },
          ],
        },
      ],
    });
    expect(findCommand(childAt(stack, 1), "toast-queue.dismiss")).toBeUndefined();
  });

  it("uses a wide top-right inset and keeps narrow stacks full width", () => {
    const wide = ToastStack({ id: "notices", columns: 80, items });
    const narrow = ToastStack({ id: "notices", columns: 20, items });

    expect(wide.props).toMatchObject({ placementRight: 1, placementRow: 1 });
    expect(narrow.props).not.toHaveProperty("placementRight");
    expect(narrow.props).not.toHaveProperty("placementRow");
    expect(narrow.props.style).toMatchObject({
      layout: { width: { kind: "percent", basisPoints: 10_000 } },
    });
  });

  it("forwards explicit trailing placement through Toast", () => {
    const toast = Toast({
      columns: 80,
      message: "saved",
      placementRight: 2,
      placementBottom: 3,
    });

    expect(toast.props).toMatchObject({ placementRight: 2, placementBottom: 3 });
  });

  it.each([
    [20, [0, 10]],
    [80, [1, 11]],
  ] as const)(
    "renders each queued body at distinct positions on %d columns",
    (columns, expectedPositions) => {
      const rendered = renderNative(ToastStack({ id: "notices", items, columns }), {
        viewport: { columns, rows: 24 },
      }).value;
      const output = rendered.result;
      const text = output.frame.spans.map((span) => span.text).join("");
      expect(text).toContain("sync");
      expect(text).toContain("offline");
      const root = requireDefined(
        rendered.scene.nodes.find((node) => node.id === rendered.scene.roots[0]?.nodeId),
      );
      const bodyPositions = root.children.map((childId) => {
        const placement = output.layout.placements.find(({ id }) => id === childId);
        expect(placement?.visible).toBe(true);
        return placement?.rect.y;
      });
      expect(bodyPositions).toEqual(expectedPositions);
    },
  );

  it("keeps four compact notices distinct and bounds overflow", () => {
    const compactItems = Array.from({ length: 4 }, (_, index) => ({
      id: `notice-${index}`,
      message: `message-${index}`,
    }));
    for (const columns of [20, 80]) {
      const rendered = renderNative(ToastStack({ id: "notices", items: compactItems, columns }), {
        viewport: { columns, rows: 24 },
      }).value;
      const root = requireDefined(
        rendered.scene.nodes.find((node) => node.id === rendered.scene.roots[0]?.nodeId),
      );
      const placements = root.children.map((childId) =>
        rendered.result.layout.placements.find(({ id }) => id === childId),
      );
      const positions = placements.map((placement) => placement?.rect.y);
      expect(positions).toHaveLength(4);
      expect(new Set(positions).size).toBe(4);
      expect(placements.every((placement) => placement?.visible === true)).toBe(true);
      const text = rendered.result.frame.spans.map((span) => span.text).join("");
      for (const item of compactItems) expect(text).toContain(item.message);
    }
    const overflow = ToastStack({
      id: "notices",
      columns: 20,
      items: Array.from({ length: MAX_TOAST_STACK_ITEMS + 8 }, (_, index) => ({
        id: `overflow-${index}`,
        message: `message-${index}`,
      })),
    });
    expect(overflow.children).toHaveLength(MAX_TOAST_STACK_ITEMS);
  });

  it("keeps compact bodies visible when the caller increases the stack gap", () => {
    const rendered = renderNative(
      ToastStack({
        id: "notices",
        columns: 20,
        items: Array.from({ length: 4 }, (_, index) => ({
          id: `notice-${index}`,
          message: `message-${index}`,
        })),
        style: { layout: { gap: 2 } },
      }),
      { viewport: { columns: 20, rows: 24 } },
    ).value;
    const root = requireDefined(
      rendered.scene.nodes.find((node) => node.id === rendered.scene.roots[0]?.nodeId),
    );
    const placements = root.children.map((childId) =>
      rendered.result.layout.placements.find(({ id }) => id === childId),
    );
    expect(placements.map((placement) => placement?.rect.y)).toEqual([0, 6, 12, 18]);
    expect(placements.every((placement) => placement?.visible === true)).toBe(true);
  });

  it("keeps keyboard and pointer dismissal on the same stable item action", async () => {
    for (const columns of [20, 80]) {
      const handled: string[] = [];
      const renderer = createComponentTestRenderer(ToastStack({ id: "notices", items, columns }), {
        viewport: { columns, rows: 24 },
        actions: {
          "toast-queue.dismiss": ({ actionId, inputRoute }) => {
            handled.push(`${actionId}:${inputRoute}`);
          },
        },
      });
      const firstAction = renderer.scene.nodes.find((node) =>
        node.bindings.some((binding) => binding.commandId === "toast-queue.dismiss"),
      );
      expect(firstAction).toBeDefined();
      const firstRegion = renderer.native.geometry?.hitRegions?.find(
        (region) => region.target.node === firstAction?.id,
      );
      expect(firstRegion).toBeDefined();
      const keyboard = requireReceiptCommand(await renderer.user.keyboard("Escape"));
      expect(keyboard).toMatchObject({
        commandId: "toast-queue.dismiss",
        inputRoute: "keyboard",
      });
      const actionId = keyboard.actionId;
      expect(actionId).toBeDefined();
      const region = requireDefined(firstRegion);
      const pointer = await renderer.user.click(region.rect.column, region.rect.row);
      const pointerCommand = requireReceiptCommand(pointer);
      expect(pointerCommand).toMatchObject({
        actionId,
        commandId: "toast-queue.dismiss",
        inputRoute: "pointer",
      });
      expect(handled).toEqual([`${actionId}:keyboard`, `${actionId}:pointer`]);
      expect(renderer.dispose().ok).toBe(true);
    }
  });

  it("passes pointer clicks through transparent stack gaps at both viewport widths", async () => {
    for (const columns of [20, 80]) {
      const handled: string[] = [];
      const renderer = createComponentTestRenderer(
        Stack({
          children: [
            Button({
              id: "underlay",
              label: "underlay",
              commandId: "underlay.activate",
              style: {
                layout: {
                  width: { kind: "cells", value: columns },
                  height: { kind: "cells", value: 24 },
                },
              },
            }),
            ToastStack({ id: "notices", items, columns }),
          ],
        }),
        {
          viewport: { columns, rows: 24 },
          actions: {
            "underlay.activate": ({ actionId, inputRoute }) => {
              handled.push(`${actionId}:${inputRoute}`);
            },
          },
        },
      );
      const root = renderer.scene.nodes.find((node) => node.semantics?.name === "notifications");
      expect(root?.style.interaction.pointerEvents).toBe("none");
      const underlay = renderer.scene.nodes.find((node) => node.semantics?.name === "underlay");
      const underlayAction = underlay?.bindings.find(
        (binding) => binding.commandId === "underlay.activate",
      )?.actionId;
      expect(underlayAction).toBeDefined();
      const gap = await renderer.user.click(0, 20);
      const command = requireReceiptCommand(gap);
      expect(command).toMatchObject({
        actionId: underlayAction,
        commandId: "underlay.activate",
        inputRoute: "pointer",
      });
      expect(handled).toEqual([`${underlayAction}:pointer`]);
      expect(renderer.dispose().ok).toBe(true);
    }
  });

  it("uses queue snapshots and routes action identities through the controller bridge", () => {
    const controller = new ToastQueueController({ items });
    const stack = ToastStack({ id: "notices", controller });

    expect(stack.children).toHaveLength(2);
    const result = dispatchControllerAction(controller, {
      nodeId: "notices:toast:0:sync",
      actionId: "sync",
      commandId: "toast-queue.dismiss",
      inputRoute: "programmatic",
    });
    expect(result).toMatchObject({ ok: true, value: { snapshot: { items: [{ id: "warning" }] } } });

    const keyboard = dispatchControllerAction(controller, {
      nodeId: "notices:toast:1:warning",
      actionId: "warning",
      commandId: "toast-queue.dismiss",
      inputRoute: "keyboard",
      key: "Escape",
    });
    expect(keyboard).toMatchObject({ ok: true, value: { snapshot: { items: [] } } });
  });

  it("projects one stable action identity per toast while retaining pointer parity", () => {
    const controller = new ToastQueueController({ items });
    const scene = projectUi(ToastStack({ id: "notices", controller }));
    const dismissActions = scene.nodes.flatMap((node) =>
      node.bindings.filter((binding) => binding.commandId === "toast-queue.dismiss"),
    );

    expect(dismissActions).toHaveLength(1);
    const actionId = dismissActions[0]?.actionId;
    expect(actionId).toBeDefined();
    expect(
      dispatchControllerAction(controller, {
        nodeId: "notices:toast-0:dismiss",
        actionId,
        commandId: "toast-queue.dismiss",
        inputRoute: "pointer",
        gesture: "context",
        button: "secondary",
      }),
    ).toMatchObject({ ok: true, value: { snapshot: { items: [{ id: "warning" }] } } });
  });

  it("bounds the rendered collection and ignores duplicate static identities", () => {
    const many = Array.from({ length: MAX_TOAST_STACK_ITEMS + 4 }, (_, index) => ({
      id: `notice-${index}`,
      message: `message ${index}`,
    }));
    const stack = ToastStack({
      id: "notices",
      items: [...many, { id: "notice-0", message: "duplicate" }],
    });

    expect(stack.children).toHaveLength(MAX_TOAST_STACK_ITEMS);
    expect(childAt(stack, 0).props.id).toBe("notices:toast:key-notice-0");
    expect(childAt(stack, MAX_TOAST_STACK_ITEMS - 1).props.id).toBe("notices:toast:key-notice-63");
  });

  it("allows stack and generated item parts to be replaced independently", () => {
    const stack = ToastStack({
      id: "notices",
      items: [{ id: "saved", message: "saved" }],
      partStyles: {
        root: { className: "bg-surface", style: { layout: { padding: 2 } } },
        item: { className: "fg-accent" },
        dismiss: { className: "underline" },
      },
    });

    expect(stack.props.className).toBe("bg-surface");
    expect(stack.props.style).toMatchObject({ layout: { padding: 2 } });
    expect(childAt(stack, 0).props.className).toContain("fg-accent");
    expect(findCommand(childAt(stack, 0), "toast-queue.dismiss")?.props.className).toContain(
      "underline",
    );
  });
});
