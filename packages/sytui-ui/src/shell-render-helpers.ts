import { View as NativeView, type UIActionBinding, type UIChild, type UIStyle } from "@sytui/jsx";

import { createActionBinding } from "./actions.ts";
import { mergeUIStyle } from "./component-helpers.ts";
import type { UIPartStyle } from "./component-types.ts";

export function dialogBindings(): readonly UIActionBinding[] {
  return Object.freeze([
    createActionBinding({
      commandId: "dialog.close",
      title: "close dialog",
      keyboardRoutes: Object.freeze([{ keys: Object.freeze(["Escape"]) }]),
      pointerRoutes: Object.freeze([{ gesture: "context" as const, button: "secondary" as const }]),
    }),
  ]);
}

export function defaultDrawerBindings(
  commandId: string,
  label: string,
): readonly UIActionBinding[] {
  return Object.freeze([
    createActionBinding({
      commandId,
      title: `close ${label}`,
      keyboardRoutes: Object.freeze([{ keys: Object.freeze(["Escape"]) }]),
      pointerRoutes: Object.freeze([{ gesture: "context" as const, button: "secondary" as const }]),
    }),
  ]);
}

export function drawerStyle(style: UIStyle | undefined): UIStyle {
  return {
    ...style,
    layout: {
      ...style?.layout,
      direction: "row",
      width: { kind: "percent", basisPoints: 10_000 },
      height: { kind: "percent", basisPoints: 10_000 },
    },
  };
}

export function shellStyle(style: UIStyle | undefined, direction: "column" | "row"): UIStyle {
  return {
    ...style,
    layout: {
      ...style?.layout,
      direction,
      width: style?.layout?.width ?? { kind: "percent", basisPoints: 10_000 },
    },
  };
}

export function drawerCells(
  value: number,
): Readonly<{ readonly kind: "cells"; readonly value: number }> {
  return Object.freeze({
    kind: "cells",
    value: Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0,
  });
}

/** Keep modal overlays tied to a retained non-overlay owner for native scope derivation. */
export function withModalBackdrop(
  children: UIChild | undefined,
  layer: string,
  partStyle?: UIPartStyle,
): UIChild | undefined {
  if (layer !== "modal" || hasModalBackdrop(children)) return children;
  const backdrop = NativeView({
    stacking: "backdrop",
    ...(partStyle?.className === undefined ? {} : { className: partStyle.className }),
    style: mergeUIStyle(
      {
        layout: { width: drawerCells(0), height: drawerCells(0), overflow: "clip" },
        interaction: { disabled: false, focusable: false, pointerEvents: "none" },
      },
      partStyle?.style,
    ),
  });
  return children === undefined ? backdrop : [children, backdrop];
}

function hasModalBackdrop(children: UIChild | undefined): boolean {
  if (children === undefined || children === null || typeof children === "boolean") return false;
  if (isChildArray(children)) return children.some(hasModalBackdrop);
  if (typeof children !== "object") return false;
  return children.props.stacking === "backdrop";
}

function isChildArray(value: UIChild): value is readonly UIChild[] {
  return Array.isArray(value);
}
