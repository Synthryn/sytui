import { describe, expect, it } from "vitest";
import type { CommandInvocation } from "@sytui/core";
import type { UIActionInput } from "@sytui/jsx";

import {
  actionContext,
  actionInput,
  normalizedActionPointer,
} from "../src/component-renderer-actions.ts";

type ActionPointer = NonNullable<ReturnType<typeof normalizedActionPointer>>;
type PointerActionInput = Extract<UIActionInput, { readonly kind: "pointer" }>;

function requireActionPointer(pointer: ActionPointer | undefined): ActionPointer {
  if (pointer === undefined) throw new Error("pointer metadata was not normalized");
  return pointer;
}

function requirePointerInput(input: UIActionInput): PointerActionInput {
  if (input.kind !== "pointer") throw new Error("pointer action input was not created");
  return input;
}

describe("component renderer action pointer metadata", () => {
  it("shares one immutable normalized pointer between action routes", () => {
    const invocation: CommandInvocation = Object.freeze({
      actionId: "7",
      arguments: {},
      button: "primary",
      commandId: "canvas.drag",
      gesture: "drag",
      inputRoute: "pointer",
      pointer: Object.freeze({
        column: 14,
        contactCount: 1,
        contactPolicy: "single-primary",
        deltaColumn: 2,
        deltaRow: -1,
        device: "mouse",
        isPrimary: true,
        modifiers: Object.freeze(["control", "meta"] as const),
        phase: "move",
        pointerId: 9,
        row: 2,
      }),
      targetId: 1n,
    });

    const pointer = requireActionPointer(normalizedActionPointer(invocation));

    const input = requirePointerInput(actionInput(invocation, pointer));
    const context = actionContext(invocation, { actionId: 7n, nodeId: 1n }, "canvas.drag", pointer);

    expect(input.pointer).toBe(pointer);
    expect(context.pointer).toBe(pointer);
    expect(pointer).toEqual({
      contactCount: 1,
      contactPolicy: "single-primary",
      device: "mouse",
      dx: 2,
      dy: -1,
      isPrimary: true,
      modifiers: ["control", "meta"],
      phase: "move",
      pointerId: 9,
      x: 14,
      y: 2,
    });
    expect(Object.isFrozen(pointer)).toBe(true);
    expect(Object.isFrozen(pointer.modifiers)).toBe(true);
  });

  it("preserves wheel direction and axis while sharing the normalized pointer", () => {
    const invocation: CommandInvocation = {
      actionId: "8",
      arguments: {},
      button: null,
      commandId: "list.scroll",
      gesture: "scroll",
      inputRoute: "pointer",
      pointer: {
        column: 3,
        deltaColumn: -2,
        deltaRow: 1,
        modifiers: [],
        phase: "wheel",
        row: 4,
      },
      targetId: 2n,
    };

    const pointer = requireActionPointer(normalizedActionPointer(invocation));
    expect(requirePointerInput(actionInput(invocation, pointer)).pointer).toBe(pointer);
    expect(
      actionContext(invocation, { actionId: 8n, nodeId: 2n }, "list.scroll", pointer).pointer,
    ).toBe(pointer);
    expect(pointer).toMatchObject({
      axis: "both",
      deltaColumn: -2,
      deltaRow: 1,
      wheel: {
        axis: "both",
        delta: -2,
        deltaColumn: -2,
        deltaRow: 1,
        direction: "left",
      },
    });
  });
});
