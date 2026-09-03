import type { DialogController } from "@sytui/controllers";
import {
  Overlay as NativeOverlay,
  View as NativeView,
  type UICommonProps,
  type UIElement,
} from "@sytui/jsx";

import { mergeUIStyle } from "./component-helpers.ts";
import { closedOverlayStyle, dialogSemantics, mergeDialogStyle } from "./dialog-style.ts";
import { applyPartStyleToChild, cleanProps } from "./component-utils.ts";
import type { CatalogueComponent, DialogPartStyles } from "./component-types.ts";
import { boundedColumns, responsiveMode } from "./catalogue/shell-policy.ts";
import { withResponsiveColumns } from "./responsive.ts";
import { dialogBindings, withModalBackdrop } from "./shell-render-helpers.ts";
import { mergeUIClassName } from "./theme.ts";

export interface DialogProps extends UICommonProps {
  /** Accessible name used when `semantics.name` is not supplied. */
  readonly label?: string;
  /** Optional accessible description for the dialog surface. */
  readonly description?: string;
  /** Layer assigned to the overlay; modal is the safe default. */
  readonly layer?: "chrome" | "popover" | "modal" | "system";
  /** Adds the standard Escape/secondary-click dismissal binding. */
  readonly dismissible?: boolean;
  /** Whether the dialog is visible when no controller supplies lifecycle state. */
  readonly open?: boolean;
  /** Opt into a transparent surface; modal dialogs are opaque by default. */
  readonly transparent?: boolean;
  /** Terminal width used to make a narrow dialog a full-width sheet. */
  readonly columns?: number;
  /** Optional headless dialog lifecycle state. */
  readonly controller?: DialogController;
  readonly partStyles?: DialogPartStyles;
}

/** Creates a modal-capable overlay with a stable dialog role. */
export const Dialog: CatalogueComponent<DialogProps> = (props: DialogProps): UIElement => {
  if (props.columns === undefined)
    return withResponsiveColumns(props, (resolvedProps) => Dialog(resolvedProps));
  const {
    children,
    label = "dialog",
    description,
    layer = "modal",
    dismissible = false,
    open = true,
    transparent = false,
    columns,
    controller,
    bindings,
    partStyles,
    ...rest
  } = props;
  if (!(controller?.snapshot.open ?? open)) {
    return NativeView(
      cleanProps({
        ...rest,
        children: undefined,
        semantics: undefined,
        bindings: undefined,
        style: closedOverlayStyle(),
      }),
    );
  }
  const narrow = responsiveMode(boundedColumns(columns)) === "narrow";
  const rootStyle = mergeUIStyle(rest.style, partStyles?.root?.style);
  return NativeOverlay(
    cleanProps({
      ...rest,
      children: withModalBackdrop(
        applyPartStyleToChild(children, partStyles?.content),
        layer,
        partStyles?.backdrop,
      ),
      layer,
      className: mergeUIClassName(
        mergeUIClassName(
          rootStyle?.recipe === undefined && !transparent ? "bg-surface" : undefined,
          rest.className,
        ),
        partStyles?.root?.className,
      ),
      style: mergeUIStyle(mergeDialogStyle(rest.style, narrow), partStyles?.root?.style),
      semantics: dialogSemantics(rest.semantics, label, description),
      bindings: bindings ?? (dismissible ? dialogBindings() : undefined),
    }),
  );
};
