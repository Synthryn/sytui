import {
  createElement,
  View as NativeView,
  type UIChild,
  type UIElement,
  type UIKey,
  type UIPropValue,
  type UIStyle,
  type UISemantics,
} from "@sytui/jsx";

import { createActionBinding } from "./actions.ts";
import { mergeUIStyle } from "./component-helpers.ts";
import { cleanProps } from "./component-utils.ts";
import { dialogSurface, type DialogProps } from "./dialog.ts";
import type { CatalogueComponent, DialogPartStyles } from "./component-types.ts";
import { boundedColumns, boundedRows } from "./catalogue/shell-policy.ts";
import { withResponsiveColumns } from "./responsive.ts";

/** The four terminal edges a sheet can attach to. */
export type SheetSide = "bottom" | "left" | "right" | "top";

/** Decorative motion is opt-in; terminals render a stable cell surface either way. */
export type SheetMotion = "decorative" | "none";

export interface SheetProps extends Omit<DialogProps, "layer" | "modal"> {
  /** Edge to which the sheet is attached. */
  readonly side?: SheetSide;
  /** Size in terminal cells along the attached edge. */
  readonly size?: number;
  /** Maximum viewport rows used to bound top and bottom sheets. */
  readonly rows?: number;
  /** Optional presentation hint; no terminal timeline is required. */
  readonly motion?: SheetMotion;
  /** Keep decorative presentation static for reduced-motion users. */
  readonly reducedMotion?: boolean;
  /** Remote sessions do not receive decorative transitions. */
  readonly remoteSession?: boolean;
  /** Preserve the Drawer menu role while retaining Dialog lifecycle semantics. */
  readonly role?: "dialog" | "menu" | "region";
  readonly backdropLabel?: string;
  readonly backdropCommandId?: string;
}

/** A modal surface attached to one terminal edge. */
export const Sheet: CatalogueComponent<SheetProps> = (props: SheetProps): UIElement => {
  if (props.columns === undefined) {
    return withResponsiveColumns(props, (resolvedProps) => Sheet(resolvedProps));
  }
  const {
    children,
    label = "sheet",
    description: sourceDescription,
    side = "bottom",
    size: sourceSize,
    rows,
    motion: _motion,
    reducedMotion: _reducedMotion,
    remoteSession: _remoteSession,
    backdropLabel,
    backdropCommandId,
    role = "dialog",
    dismissible = true,
    closeOnEscape,
    closeOnOutsideClick,
    closeCommandId = "sheet.close",
    open = false,
    columns,
    partStyles,
    controller,
    invokerId,
    bindings,
    ...rest
  } = props;

  const viewportColumns = boundedColumns(columns);
  const viewportRows = boundedRows(rows);
  const maxSize = side === "left" || side === "right" ? viewportColumns : viewportRows;
  const size = sourceSize === undefined ? undefined : boundedSheetSize(sourceSize, maxSize);
  const direction = side === "left" || side === "right" ? "row" : "column";
  const backdrop = sheetBackdrop(
    label,
    backdropLabel,
    backdropCommandId ?? closeCommandId,
    dismissible,
    direction,
    partStyles?.backdrop,
  );
  const staticPresentation =
    _motion === "none" || _reducedMotion === true || _remoteSession === true;
  const semantics = sheetSemantics(rest.semantics, sourceDescription, staticPresentation);
  const sheet = dialogSurface(
    {
      ...rest,
      ...(columns === undefined ? {} : { columns }),
      children: children === undefined ? [backdrop] : [children, backdrop],
      label,
      description: sourceDescription,
      open,
      controller,
      invokerId,
      closeCommandId,
      closeOnEscape: closeOnEscape ?? dismissible,
      closeOnOutsideClick: closeOnOutsideClick ?? false,
      dismissible,
      partStyles: withoutContentStyle(partStyles),
      style: sheetStyle(rest.style, direction),
      semantics,
      bindings,
    },
    "bg-surface",
  );
  if (sheet.kind !== "overlay") return sheet;
  const body = sheet.children.filter((child) => !isBackdrop(child));
  const panel = sheetPanel(body, side, size, partStyles?.content);
  const edgeChildren = sheetChildren(side, panel, backdrop);
  const edgeSheet = createElement(sheet.kind, { ...sheet.props }, edgeChildren, sheet.key);
  const directedSheet = withDirection(edgeSheet, direction);
  return role === "dialog" ? directedSheet : withRole(directedSheet, role);
};

/** A left-edge Sheet retaining the historical Drawer menu contract. */
export interface DrawerProps extends SheetProps {
  /** Semantic-only accessible name for the drawer menu. */
  readonly label?: string;
  /** Terminal width resolved from the host viewport when omitted. */
  readonly columns?: number;
  /** Host focus-restoration target after the drawer closes. */
  readonly invokerId?: UIKey;
  /** Legacy name for the horizontal sheet size. */
  readonly panelWidth?: number;
}

export const Drawer: CatalogueComponent<DrawerProps> = (props: DrawerProps): UIElement => {
  const { panelWidth, size, side = "left", ...rest } = props;
  return Sheet({
    ...rest,
    side,
    ...(size === undefined && panelWidth === undefined ? {} : { size: size ?? panelWidth }),
    role: props.role ?? "menu",
    closeCommandId: props.closeCommandId ?? "popover.close",
  });
};

function sheetPanel(
  children: readonly UIElement[],
  side: SheetSide,
  size: number | undefined,
  partStyle: DialogPartStyles["content"] | undefined,
): UIElement {
  const horizontal = side === "left" || side === "right";
  const style: UIStyle = {
    layout: {
      direction: "column",
      overflow: "clip",
      ...(horizontal
        ? {
            height: { kind: "percent" as const, basisPoints: 10_000 },
            ...(size === undefined ? {} : { width: cells(size) }),
          }
        : {
            width: { kind: "percent" as const, basisPoints: 10_000 },
            ...(size === undefined ? {} : { height: cells(size) }),
          }),
    },
  };
  return NativeView(
    cleanProps({
      children,
      className: partStyle?.className,
      style: mergeUIStyle(style, partStyle?.style),
    }),
  );
}

function isBackdrop(element: UIElement): boolean {
  return element.props.stacking === "backdrop";
}

function sheetBackdrop(
  label: string,
  sourceLabel: string | undefined,
  commandId: string,
  dismissible: boolean,
  direction: "column" | "row",
  partStyle: DialogPartStyles["backdrop"] | undefined,
): UIElement {
  const name = sourceLabel ?? `close ${label}`;
  const size =
    direction === "row"
      ? { width: fraction(1), height: { kind: "percent" as const, basisPoints: 10_000 } }
      : { height: fraction(1), width: { kind: "percent" as const, basisPoints: 10_000 } };
  return NativeView(
    cleanProps({
      // Keep the native view contract without promoting its semantic name to text.
      label: "",
      stacking: "backdrop",
      className: partStyle?.className,
      style: mergeUIStyle(
        {
          layout: { direction: "column", overflow: "clip", ...size },
          interaction: { pointerEvents: "auto", focusable: false, disabled: false },
        },
        partStyle?.style,
      ),
      semantics: { role: "region", name },
      bindings: dismissible
        ? [
            createActionBinding({
              commandId,
              title: `close ${label}`,
              pointerRoutes: Object.freeze([
                { gesture: "activate", button: "primary" },
                { gesture: "context", button: "secondary" },
              ]),
            }),
          ]
        : undefined,
    }),
  );
}

function sheetChildren(side: SheetSide, panel: UIElement, backdrop: UIElement): readonly UIChild[] {
  return side === "left" || side === "top" ? [panel, backdrop] : [backdrop, panel];
}

function sheetStyle(style: UIStyle | undefined, direction: "column" | "row"): UIStyle {
  return {
    ...style,
    layout: {
      ...style?.layout,
      direction,
      width: { kind: "percent", basisPoints: 10_000 },
      height: { kind: "percent", basisPoints: 10_000 },
    },
  };
}

function withDirection(element: UIElement, direction: "column" | "row"): UIElement {
  const sourceStyle = uiStyleValue(element.props.style);
  return createElement(
    element.kind,
    {
      ...element.props,
      style: mergeUIStyle(sourceStyle, { layout: { direction } }),
    },
    element.children,
    element.key,
  );
}

function sheetSemantics(
  source: UISemantics | undefined,
  description: string | undefined,
  staticPresentation: boolean,
): UISemantics | undefined {
  if (source === undefined && description === undefined && !staticPresentation) return undefined;
  const sourceDescription = source?.description ?? description;
  const staticDescription = staticPresentation
    ? sourceDescription === undefined
      ? "static presentation"
      : `${sourceDescription}; static presentation`
    : sourceDescription;
  return {
    ...source,
    role: "dialog",
    ...(staticDescription === undefined ? {} : { description: staticDescription }),
  };
}

function boundedSheetSize(value: number, maximum: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(maximum, Math.max(0, Math.floor(value)));
}

function cells(value: number): Readonly<{ readonly kind: "cells"; readonly value: number }> {
  return Object.freeze({ kind: "cells", value });
}

function fraction(
  weight: number,
): Readonly<{ readonly kind: "fraction"; readonly weight: number }> {
  return Object.freeze({ kind: "fraction", weight });
}

function withoutContentStyle(
  partStyles: DialogPartStyles | undefined,
): DialogPartStyles | undefined {
  if (partStyles === undefined || partStyles.content === undefined) return partStyles;
  const { content: _content, ...rest } = partStyles;
  return rest;
}

function withRole(element: UIElement, role: NonNullable<SheetProps["role"]>): UIElement {
  const semantics = element.props.semantics;
  if (!uiPropRecord(semantics)) return element;
  return createElement(
    element.kind,
    {
      ...element.props,
      semantics: Object.freeze({ ...semantics, role }),
    },
    element.children,
    element.key,
  );
}

function uiStyleValue(value: unknown): UIStyle | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  return value;
}

function uiPropRecord(
  value: UIPropValue | undefined,
): value is Readonly<Record<string, UIPropValue>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export type { DialogPartStyles };
