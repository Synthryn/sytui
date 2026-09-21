import {
  View as NativeView,
  type UIActionBinding,
  type UICommonProps,
  type UIElement,
} from "@sytui/jsx";

import { createActionBinding } from "./actions.ts";
import {
  cells,
  disableBindings,
  fraction,
  mergeInteraction,
  mergeLayout,
  mergeUIStyle,
  withRole,
} from "./component-helpers.ts";
import { cleanProps } from "./component-utils.ts";
import { Button, Text } from "./controls.ts";
import { boundedCell } from "./resizable-region-validation.ts";
import type {
  ResizableRegionAxis,
  ResizableRegionEdge,
  ResizableRegionPartStyles,
} from "./resizable-region-state.ts";

export interface ResizeHandleOptions {
  readonly id: string;
  readonly label: string;
  readonly axis: ResizableRegionAxis;
  readonly edge: ResizableRegionEdge;
  readonly corner: boolean;
  readonly horizontalEdge: "left" | "right" | null;
  readonly verticalEdge: "top" | "bottom" | null;
  readonly disabled: boolean;
  readonly bindings: UICommonProps["bindings"];
  readonly partStyles: ResizableRegionPartStyles["handle"];
  readonly resizeCommandId: string;
  readonly decreaseCommandId: string;
  readonly increaseCommandId: string;
  readonly resetCommandId: string;
  readonly cancelCommandId: string;
  readonly resizeStep: number;
}

export function handleSurface(options: ResizeHandleOptions): UIElement {
  const unavailable = options.disabled || options.partStyles?.style?.interaction?.disabled === true;
  const actionBindings =
    options.bindings === undefined
      ? resizeBindings({ ...options, disabled: unavailable })
      : unavailable
        ? disableBindings(options.bindings)
        : options.bindings;
  const style = mergeUIStyle(undefined, options.partStyles?.style);
  const fixedStyle = mergeLayout(style, {
    direction: options.axis === "vertical" ? "row" : "column",
    overflow: "clip",
    ...(options.corner
      ? { width: cells(1), height: cells(1) }
      : options.axis === "horizontal"
        ? { width: cells(1), height: fraction(1) }
        : { width: fraction(1), height: cells(1) }),
  });
  const marker = TextMarker(options.corner ? "+" : options.axis === "vertical" ? "─" : "│");
  const affordances =
    options.bindings === undefined && !options.corner
      ? resizePointerAffordances(options, unavailable)
      : Object.freeze([]);
  return NativeView(
    cleanProps({
      id: options.id,
      label: options.label,
      className: options.partStyles?.className,
      children: affordances.length === 0 ? marker : [marker, ...affordances],
      style: mergeInteraction(fixedStyle, {
        disabled: unavailable,
        focusable: !unavailable,
      }),
      semantics: withRole(
        {
          name: options.label,
          description: `use ${axisDescription(options.axis)} arrows or drag to resize; Escape cancels`,
          value: handleValue(options),
          state: { disabled: unavailable },
        },
        "separator",
        options.label,
      ),
      bindings: actionBindings,
    }),
  );
}

export function resizePointerAffordances(
  options: {
    readonly label: string;
    readonly decreaseCommandId: string;
    readonly increaseCommandId: string;
    readonly resetCommandId: string;
    readonly cancelCommandId: string;
  },
  disabled: boolean,
): readonly UIElement[] {
  const actions = [
    [options.decreaseCommandId, `decrease ${options.label}`, "-"],
    [options.increaseCommandId, `increase ${options.label}`, "+"],
    [options.resetCommandId, `reset ${options.label}`, "0"],
    [options.cancelCommandId, `cancel ${options.label}`, "x"],
  ] as const;
  return Object.freeze(
    actions.map(([commandId, label, glyph]) => pointerButton(commandId, label, glyph, disabled)),
  );
}

function pointerButton(
  commandId: string,
  label: string,
  glyph: string,
  disabled: boolean,
): UIElement {
  return Button({
    label,
    commandId,
    disabled,
    style: {
      layout: {
        direction: "row",
        width: cells(1),
        height: cells(1),
        padding: 0,
        overflow: "clip",
      },
      interaction: { focusable: false },
    },
    bindings: [
      createActionBinding({
        commandId,
        title: label,
        disabled,
        keyboardRoutes: Object.freeze([]),
        pointerRoutes: Object.freeze([{ gesture: "activate", button: "primary" }]),
      }),
    ],
    children: Text({ text: glyph, tone: "muted", selectable: false }),
  });
}

function TextMarker(text: string): UIElement {
  return Text({ text, tone: "muted" });
}

export function resizeBindings(options: {
  readonly label: string;
  readonly axis: ResizableRegionAxis;
  readonly resizeCommandId: string;
  readonly decreaseCommandId: string;
  readonly increaseCommandId: string;
  readonly resetCommandId: string;
  readonly cancelCommandId: string;
  readonly resizeStep: number;
  readonly disabled: boolean;
}): readonly UIActionBinding[] {
  const decreaseKeys =
    options.axis === "horizontal"
      ? ["ArrowLeft"]
      : options.axis === "vertical"
        ? ["ArrowUp"]
        : ["ArrowLeft", "ArrowUp"];
  const increaseKeys =
    options.axis === "horizontal"
      ? ["ArrowRight"]
      : options.axis === "vertical"
        ? ["ArrowDown"]
        : ["ArrowRight", "ArrowDown"];
  const step = String(boundedCell(options.resizeStep, 1));
  return Object.freeze([
    createActionBinding({
      commandId: options.decreaseCommandId,
      title: `decrease ${options.label} by ${step}`,
      disabled: options.disabled,
      keyboardRoutes: decreaseKeys.map((key) => ({ keys: [key] })),
      pointerRoutes: [],
    }),
    createActionBinding({
      commandId: options.increaseCommandId,
      title: `increase ${options.label} by ${step}`,
      disabled: options.disabled,
      keyboardRoutes: increaseKeys.map((key) => ({ keys: [key] })),
      pointerRoutes: [],
    }),
    createActionBinding({
      commandId: options.resetCommandId,
      title: `reset ${options.label}`,
      disabled: options.disabled,
      keyboardRoutes: [{ keys: ["Home"] }],
      pointerRoutes: [],
    }),
    createActionBinding({
      commandId: options.resizeCommandId,
      title: `drag ${options.label}`,
      disabled: options.disabled,
      keyboardRoutes: [{ keys: ["Enter"] }],
      pointerRoutes: [{ gesture: "drag", button: "primary" }],
    }),
    createActionBinding({
      commandId: options.cancelCommandId,
      title: `cancel ${options.label}`,
      disabled: options.disabled,
      keyboardRoutes: [{ keys: ["Escape"] }],
      pointerRoutes: [],
    }),
  ]);
}

export function axisDescription(axis: ResizableRegionAxis): string {
  if (axis === "horizontal") return "left and right";
  if (axis === "vertical") return "up and down";
  return "left, right, up, and down";
}

export function handleValue(options: {
  readonly axis: ResizableRegionAxis;
  readonly edge: ResizableRegionEdge;
  readonly corner: boolean;
  readonly horizontalEdge: "left" | "right" | null;
  readonly verticalEdge: "top" | "bottom" | null;
}): string {
  if (!options.corner) return `${options.axis} ${options.edge}`;
  return `${options.axis} ${options.verticalEdge ?? "bottom"}-${options.horizontalEdge ?? "right"}`;
}
